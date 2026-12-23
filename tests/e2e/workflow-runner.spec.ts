import { expect, test, type Page, type Request } from '@playwright/test';
import { savedState } from './database';
import { loadUiAudit } from './ui-audit';

const isPost = (request: Request) =>
  request.method() === 'POST' && request.url().endsWith('/prompt');
const isAssist = (request: Request) =>
  isPost(request) && request.postDataJSON().prompt?.['3']?.class_type === 'ComfyMUIGPUTextGenerate';
const isPrompt = (request: Request) => isPost(request) && !isAssist(request);
const workflow = (page: Page) => page.getByRole('combobox', { name: 'ComfyUI 워크플로' });
const run = (page: Page) => page.getByTestId('workflow-generate');

test.beforeEach(async ({ page, request }) => {
  expect((await request.post('/api/state/reset')).ok()).toBe(true);
  await page.goto('/settings');
  await page.getByRole('button', { name: '저장하고 연결 확인' }).click();
  await expect(page.getByText('서버에 연결했어요')).toBeVisible();
  await page.goto('/create');
});

test('저장된 워크플로의 입력을 채워 실행하고 다시 열어도 입력을 유지한다', async ({ page }) => {
  await workflow(page).selectOption({ label: 'Text to Image' });
  // Prompts start as Korean requests; this run types the prompt itself.
  await page.getByRole('button', { name: '프롬프트 직접 쓰기' }).click();
  const prompt = page.getByRole('textbox', { name: 'Scene', exact: true });
  await expect(prompt).toHaveValue('a lighthouse');
  // The negative prompt is folded under the prompt until it is opened.
  await page.locator('summary', { hasText: '네거티브 프롬프트' }).click();
  await expect(page.getByRole('textbox', { name: '네거티브 프롬프트' })).toHaveValue('blurry');
  // The size is set by ratio and megapixels; 512 × 768 reads as 2:3 at 0.38 MP.
  await expect(page.getByRole('spinbutton', { name: '너비' })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: '크기 비율' })).toHaveValue('2:3');
  await expect(page.getByRole('combobox', { name: '크기 메가픽셀' })).toHaveValue('0.38');
  await expect(page.getByLabel('크기 픽셀')).toHaveText('512 × 768');
  // The workflow saves its seed on randomize, so a new seed is drawn until switched off.
  const random = page.getByRole('switch', { name: 'Seed 매번 새로 만들기' });
  await expect(random).toBeChecked();

  await prompt.fill('a lighthouse at dusk');
  await page.getByRole('combobox', { name: '크기 메가픽셀' }).selectOption('1');
  await expect(page.getByLabel('크기 픽셀')).toHaveText('832 × 1248');
  await page.getByRole('combobox', { name: '크기 비율' }).selectOption('3:4');
  await expect(page.getByRole('combobox', { name: '크기 메가픽셀' })).toHaveValue('1');
  await random.uncheck();
  await page.getByRole('spinbutton', { name: 'Seed' }).fill('7');
  const submitted = page.waitForRequest(isPrompt);
  await run(page).click();
  const body = (await submitted).postDataJSON();
  expect(body.prompt['2'].inputs.text).toBe('a lighthouse at dusk');
  expect(body.prompt['3'].inputs.text).toBe('blurry');
  expect(body.prompt['4'].inputs).toMatchObject({ width: 880, height: 1184 });
  expect(body.prompt['5'].inputs).toMatchObject({ seed: 7, steps: 8, cfg: 4 });
  expect(body.prompt['7'].inputs).toEqual({ images: ['6', 0], filename_prefix: 'workflow' });
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });
  // The size is read from the saved image (768x1024 in the mock) and kept with the job,
  // since the profile settings do not describe a workflow.
  await expect(page.getByText('768 × 1024', { exact: true })).toBeVisible();
  await expect
    .poll(async () => (await savedState(page, 'cm-jobs'))?.[0]?.size)
    .toEqual({ width: 768, height: 1024 });
  // The create screen has only the workflow runner.
  await expect(page.getByRole('group', { name: '생성 작업' })).toHaveCount(0);
  const { auditDom } = await loadUiAudit();
  for (const width of [325, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => document.fonts.ready);
    const audit = (await page.evaluate(auditDom)) as { findings: { severity: string }[] };
    expect(audit.findings.filter(({ severity }) => severity === 'error')).toEqual([]);
  }
  await page.setViewportSize({ width: 390, height: 844 });

  await page.reload();
  await expect(workflow(page)).toHaveValue('Mock/Text to Image.json');
  // The preview starts empty after a reload; the result stays in the history.
  await expect(page.getByText('아직 생성한 이미지가 없어요')).toBeVisible();
  await expect(page.getByText('생성 완료', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Scene', exact: true })).toHaveValue(
    'a lighthouse at dusk',
  );
  await expect(page.getByRole('spinbutton', { name: 'Seed' })).toHaveValue('7');
  await expect(page.getByRole('combobox', { name: '크기 비율' })).toHaveValue('3:4');
  await expect(page.getByRole('combobox', { name: '크기 메가픽셀' })).toHaveValue('1');
});

test('서버에서 지운 워크플로는 불러오지 않고 선택을 해제한다', async ({ page, request }) => {
  await request.post('/api/state', {
    data: { values: { 'cm-workflow-path': 'Gone.json' }, revisions: { 'cm-workflow-path': 0 } },
  });
  const requested: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/userdata/workflows%2F')) requested.push(r.url());
  });
  await page.reload();
  await expect(page.getByText('서버에 없는 워크플로라 선택을 해제했어요: Gone')).toBeVisible();
  await expect(workflow(page)).toHaveValue('');
  expect(requested).toEqual([]);
});

test('다른 기기에서 새 워크플로를 고르면 목록을 다시 확인해 선택을 유지한다', async ({
  page,
  request,
}) => {
  let added = false;
  await page.route('**/userdata?dir=workflows*', async (route) => {
    const response = await route.fetch();
    const entries = (await response.json()) as { path: string }[];
    if (!added) {
      await route.fulfill({
        response,
        json: entries.filter((e) => e.path !== 'Mock/Upscale.json'),
      });
      return;
    }
    await route.fulfill({ response, json: entries });
  });
  await page.reload();
  await expect(workflow(page)).toBeEnabled();
  await expect(workflow(page).locator('option[value="Mock/Upscale.json"]')).toHaveCount(0);

  // Another tab/device refreshes, sees the new workflow, and selects it via shared state.
  added = true;
  const state = (await (await request.get('/api/state')).json()) as {
    entries?: Record<string, { revision?: number }>;
  };
  const rev = state.entries?.['cm-workflow-path']?.revision ?? 0;
  expect(
    (
      await request.post('/api/state', {
        data: {
          values: { 'cm-workflow-path': 'Mock/Upscale.json' },
          revisions: { 'cm-workflow-path': rev },
        },
      })
    ).ok(),
  ).toBe(true);

  await expect(workflow(page)).toHaveValue('Mock/Upscale.json', { timeout: 10000 });
  await expect(page.getByRole('button', { name: '입력 이미지 사진 제거' })).toBeVisible();
  await expect(page.getByText(/서버에 없는 워크플로라 선택을 해제했어요/)).toHaveCount(0);
});

test('결과에서 변형을 만들고 Seed나 입력을 되돌리며 결과 이미지를 다른 워크플로에 넣는다', async ({
  page,
}) => {
  await workflow(page).selectOption({ label: 'Text to Image' });
  await page.getByRole('button', { name: '프롬프트 직접 쓰기' }).click();
  const prompt = page.getByRole('textbox', { name: 'Scene', exact: true });
  const seed = page.getByRole('spinbutton', { name: 'Seed' });
  const random = page.getByRole('switch', { name: 'Seed 매번 새로 만들기' });
  await prompt.fill('a harbor');
  const first = page.waitForRequest(isPrompt);
  await run(page).click();
  const firstSeed = (await first).postDataJSON().prompt['5'].inputs.seed;
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });
  // The record keeps what the run used, including the random seed it drew.
  await expect
    .poll(async () => (await savedState(page, 'cm-jobs'))?.[0]?.settings.workflowRun)
    .toEqual({ values: { '2#text': 'a harbor' }, seeds: { '5#seed': firstSeed } });

  // A variation runs the same inputs with a new seed.
  const varied = page.waitForRequest(isPrompt);
  await page.getByRole('button', { name: '변형 생성' }).click();
  const variation = (await varied).postDataJSON().prompt;
  expect(variation['2'].inputs.text).toBe('a harbor');
  expect(variation['5'].inputs.seed).not.toBe(firstSeed);
  const variedSeed = variation['5'].inputs.seed;
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });

  // Pinning the seed keeps the current inputs; reuse restores everything the run used.
  await prompt.fill('a changed harbor');
  await page.getByRole('link', { name: '이 Seed 고정' }).click();
  await expect(seed).toHaveValue(String(variedSeed));
  await expect(random).not.toBeChecked();
  await expect(prompt).toHaveValue('a changed harbor');
  await prompt.fill('another harbor');
  await page.getByRole('link', { name: '설정 재사용' }).click();
  await expect(prompt).toHaveValue('a harbor');
  await expect(seed).toHaveValue(String(variedSeed));
  const again = page.waitForRequest(isPrompt);
  await run(page).click();
  expect((await again).postDataJSON().prompt['5'].inputs).toMatchObject({ seed: variedSeed });
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });

  // The result waits until a workflow with an image input is chosen, then becomes its input.
  await page.getByRole('link', { name: '워크플로에 넣기' }).click();
  await expect(page.getByText('입력 이미지가 있는 워크플로를 고르면')).toBeVisible();
  await workflow(page).selectOption({ label: 'Upscale' });
  const image = page.getByRole('img', { name: '입력 이미지' });
  await expect(image).toHaveAttribute('src', /type=output/);
  await expect(page.getByText(/\[output\]$/)).toBeVisible();
  const upscaled = page.waitForRequest(isPrompt);
  await run(page).click();
  expect((await upscaled).postDataJSON().prompt['1'].inputs.image).toMatch(/ \[output\]$/);
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });
});

test('한국어로 적은 내용을 프롬프트로 바꿔 실행하고 같은 내용은 다시 바꾸지 않는다', async ({
  page,
}) => {
  const assists: Request[] = [];
  page.on('request', (request) => {
    if (isAssist(request)) assists.push(request);
  });
  await workflow(page).selectOption({ label: 'Text to Image' });
  const intent = page.getByRole('textbox', { name: 'Scene 만들고 싶은 것' });
  await intent.fill('새벽의 조용한 항구');
  const submitted = page.waitForRequest(isPrompt);
  await run(page).click();
  const body = (await submitted).postDataJSON();
  expect(body.prompt['2'].inputs.text).toBe('A detailed mock prompt about a quiet harbor at dawn.');
  expect(body.extra_data.extra_pnginfo.comfymui.originalIntent).toBe('새벽의 조용한 항구');
  expect(assists).toHaveLength(1);
  const instruction = assists[0].postDataJSON().prompt['3'].inputs.prompt as string;
  expect(instruction).toContain('Request: 새벽의 조용한 항구');
  expect(instruction).toContain('Flux1.D/test-model.safetensors');
  expect(assists[0].postDataJSON().prompt['2']).toBeUndefined();

  // The written prompt can be checked and edited; an edited prompt is kept as is.
  await page.getByText('변환된 프롬프트').click();
  const written = page.getByRole('textbox', { name: 'Scene 변환된 프롬프트' });
  await expect(written).toHaveValue('A detailed mock prompt about a quiet harbor at dawn.');
  await written.fill('A quiet harbor at dawn, fog over the water.');
  await expect(page.getByTestId('workflow-generate')).toBeEnabled();
  const again = page.waitForRequest(isPrompt);
  await run(page).click();
  expect((await again).postDataJSON().prompt['2'].inputs.text).toBe(
    'A quiet harbor at dawn, fog over the water.',
  );
  expect(assists).toHaveLength(1);

  // A changed request is written again, here before running.
  await intent.fill('새벽의 조용한 항구, 배를 넣지 마세요');
  await expect(page.getByText('만들기 때 새로 바꿔요')).toBeVisible();
  await page.getByRole('button', { name: '지금 바꿔 보기' }).click();
  await expect(written).toHaveValue(
    'A detailed mock prompt about a quiet harbor at dawn. No boats.',
  );
  expect(assists).toHaveLength(2);
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Scene 만들고 싶은 것' })).toHaveValue(
    '새벽의 조용한 항구, 배를 넣지 마세요',
  );
});

test('입력 항목을 골라 저장하고 추천 항목으로 되돌린다', async ({ page }) => {
  await workflow(page).selectOption({ label: 'Text to Image' });
  await page.getByRole('button', { name: '입력 항목 편집' }).click();
  const editor = page.getByRole('dialog', { name: '입력 항목 편집' });
  await editor.getByRole('checkbox', { name: /스텝 수/ }).check();
  await editor.getByRole('checkbox', { name: /네거티브 프롬프트/ }).uncheck();
  // Steps was added last; the keyboard drag moves it to the top, the arrow swaps the size.
  const order = editor.getByRole('list', { name: '표시 순서' });
  // Width and height are one size item.
  await expect(order.getByRole('listitem')).toHaveText([/Scene/, /크기/, /Seed/, /스텝 수/]);
  await order.getByRole('button', { name: '스텝 수 순서 변경' }).focus();
  // dnd-kit moves one slot per key once the previous move has been measured.
  for (const key of ['Space', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'Space']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(150);
  }
  await order.getByRole('button', { name: '크기 아래로' }).click();
  await expect(order.getByRole('listitem')).toHaveText([/스텝 수/, /Scene/, /Seed/, /크기/]);
  await editor.getByRole('button', { name: '완료' }).click();
  const negative = page.locator('summary', { hasText: '네거티브 프롬프트' });
  await expect(negative).toHaveCount(0);
  const top = async (control: ReturnType<Page['getByRole']>) => (await control.boundingBox())!.y;
  const shown = [
    page.getByRole('spinbutton', { name: '스텝 수' }),
    page.getByRole('textbox', { name: 'Scene 만들고 싶은 것' }),
    page.getByRole('spinbutton', { name: 'Seed' }),
    page.getByRole('combobox', { name: '크기 비율' }),
  ];
  const positions = [];
  for (const control of shown) positions.push(await top(control));
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  await page.getByRole('spinbutton', { name: '스텝 수' }).fill('12');
  // Saved as changes to the suggestion and an order, not as a fixed list.
  const shownIds = ['5#steps', '2#text', '5#seed', '4#width', '4#height'];
  await expect
    .poll(async () => {
      const saved = (await savedState(page, 'cm-workflow-inputs'))?.['Mock/Text to Image.json'];
      return {
        added: saved?.added,
        hidden: saved?.hidden,
        values: saved?.values,
        order: saved?.order?.filter((id: string) => shownIds.includes(id)),
      };
    })
    .toEqual({
      added: ['5#steps'],
      hidden: ['3#text'],
      values: { '5#steps': 12 },
      order: shownIds,
    });
  const submitted = page.waitForRequest(isPrompt);
  await run(page).click();
  expect((await submitted).postDataJSON().prompt['5'].inputs.steps).toBe(12);

  await page.getByRole('button', { name: '입력 항목 편집' }).click();
  await editor.getByRole('button', { name: '추천 항목으로 되돌리기' }).click();
  await editor.getByRole('button', { name: '완료' }).click();
  await expect(page.getByRole('spinbutton', { name: '스텝 수' })).toHaveCount(0);
  await expect(negative).toBeVisible();
});

test('스위치로 켜는 LoRA 뒤에 LoRA를 더 붙이고 스위치에 딸린 입력을 묶어 보여 준다', async ({
  page,
}) => {
  await workflow(page).selectOption({ label: 'LoRA switch' });
  await page.getByRole('button', { name: '입력 항목 편집' }).click();
  const editor = page.getByRole('dialog', { name: '입력 항목 편집' });
  await editor.getByRole('checkbox', { name: /Enable LoRA/ }).check();
  await editor.getByRole('button', { name: '완료' }).click();
  const group = page.getByRole('group', { name: 'Enable LoRA' });
  const enable = group.getByRole('switch', { name: 'Enable LoRA' });
  await expect(enable).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'LoRA 추가' })).toHaveCount(0);

  await enable.check();
  // The workflow's own LoRA field, once picked, shows in the group with the added ones after it.
  await page.getByRole('button', { name: '입력 항목 편집' }).click();
  await editor.getByRole('checkbox', { name: /lora_name/ }).check();
  await editor.getByRole('checkbox', { name: /strength_model/ }).check();
  await editor.getByRole('button', { name: '완료' }).click();
  // It shows as a card like the added ones: the file and its strength together.
  await expect(group.getByRole('combobox', { name: 'LoRA', exact: true })).toHaveValue(
    'Flux1.D/soft.safetensors',
  );
  await expect(group.getByRole('slider', { name: 'LoRA 강도' })).toHaveValue('0.8');
  await group.getByRole('button', { name: 'LoRA 추가' }).click();
  await group.getByRole('button', { name: 'LoRA 추가' }).click();
  await expect(group.getByRole('combobox', { name: '추가 LoRA 1' })).toHaveValue(
    'Flux1.D/film.safetensors',
  );
  await group
    .getByRole('combobox', { name: '추가 LoRA 2' })
    .selectOption('Flux1.D/style.safetensors');
  await group.getByRole('button', { name: '추가 LoRA 1 제거' }).click();
  await expect(group.getByRole('combobox', { name: '추가 LoRA 1' })).toHaveValue(
    'Flux1.D/style.safetensors',
  );
  const { auditDom } = await loadUiAudit();
  for (const width of [325, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const audit = (await page.evaluate(auditDom)) as { findings: { severity: string }[] };
    expect(audit.findings.filter(({ severity }) => severity === 'error')).toEqual([]);
  }
  await page.setViewportSize({ width: 390, height: 844 });

  const submitted = page.waitForRequest(isPrompt);
  await run(page).click();
  const prompt = (await submitted).postDataJSON().prompt;
  expect(prompt['8'].inputs.model).toEqual(['1', 0]);
  expect(prompt['cm-lora-1'].inputs).toEqual({
    model: ['8', 0],
    lora_name: 'Flux1.D/style.safetensors',
    strength_model: 1,
  });
  expect(prompt['5'].inputs.model).toEqual(['cm-lora-1', 0]);

  // Turned off, the LoRAs rest and the run uses the model without them.
  await enable.uncheck();
  await expect(page.getByRole('combobox', { name: '추가 LoRA 1' })).toHaveCount(0);
  const plain = page.waitForRequest(isPrompt);
  await run(page).click();
  const off = (await plain).postDataJSON().prompt;
  expect(off['cm-lora-1']).toBeUndefined();
  expect(off['5'].inputs.model).toEqual(['1', 0]);
  await enable.check();
  await expect(group.getByRole('combobox', { name: '추가 LoRA 1' })).toHaveValue(
    'Flux1.D/style.safetensors',
  );
});

test('서버에 없는 모델과 노드를 실행 전에 알려 준다', async ({ page }) => {
  let prompts = 0;
  page.on('request', (request) => {
    if (isPrompt(request)) prompts++;
  });
  await workflow(page).selectOption({ label: 'Other machine' });
  // The missing checkpoint shows under its readable name.
  const model = page.getByRole('combobox', { name: '모델', exact: true });
  await expect(page.getByText('서버에 없는 값이에요. 설치된 항목을 골라 주세요')).toBeVisible();
  await run(page).click();
  await expect(page.getByText(/서버에 없는 값이 있어요/)).toBeVisible();
  expect(prompts).toBe(0);
  await model.selectOption('Flux1.D/test-model.safetensors');
  await expect(page.getByText('서버에 없는 값이에요. 설치된 항목을 골라 주세요')).toHaveCount(0);
  const submitted = page.waitForRequest(isPrompt);
  await run(page).click();
  expect((await submitted).postDataJSON().prompt['1'].inputs.ckpt_name).toBe(
    'Flux1.D/test-model.safetensors',
  );

  await workflow(page).selectOption({ label: 'Custom node' });
  await expect(
    page.getByText('이 워크플로는 실행할 수 없어요. Fancy: 설치되지 않은 노드예요 (FancyUpscaler)'),
  ).toBeVisible();
  await expect(run(page)).toHaveCount(0);
});

test('첨부된 입력 이미지를 눌러 모달로 크게 보고 썸네일 우상단 제거 배지로 지울 수 있다', async ({
  page,
}) => {
  await workflow(page).selectOption({ label: 'Upscale' });
  const zoom = page.getByRole('button', { name: '입력 이미지 크게 보기' });
  const remove = page.getByRole('button', { name: '입력 이미지 사진 제거' });
  await expect(zoom).toBeVisible();
  await expect(remove).toBeVisible();
  const { auditDom } = await loadUiAudit();
  for (const width of [325, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const audit = (await page.evaluate(auditDom)) as { findings: { severity: string }[] };
    expect(audit.findings.filter(({ severity }) => severity === 'error')).toEqual([]);
  }
  await page.setViewportSize({ width: 390, height: 844 });

  await zoom.click();
  const viewer = page.getByRole('dialog', { name: '이미지 전체 화면 뷰어' });
  await expect(viewer).toBeVisible();
  await viewer.getByRole('button', { name: '닫기' }).click();
  await expect(viewer).toHaveCount(0);

  await remove.click();
  await expect(remove).toHaveCount(0);
  await expect(zoom).toHaveCount(0);
  await expect(page.getByText('사진 선택·드래그·붙여넣기(Ctrl+V)')).toBeVisible();
  await run(page).click();
  await expect(page.getByText('입력 이미지를 선택해 주세요')).toBeVisible();
});

test('다중 참조 워크플로에서 이미지 번호가 일치하고 숨긴 참조 이미지는 제외된다', async ({
  page,
}) => {
  await workflow(page).selectOption({ label: 'Qwen Reference' });
  await page.getByRole('button', { name: '프롬프트 직접 쓰기' }).click();

  // Both reference images show their exact slot badges in order, and adding one puts it after #2 as #3.
  await expect(page.getByText('이미지 1', { exact: true })).toBeVisible();
  await expect(page.getByText('이미지 2', { exact: true })).toBeVisible();
  const addRef = page.getByRole('button', { name: '참조 이미지 추가' });
  const img2Top = (await page
    .getByRole('button', { name: '참조 이미지 2 크게 보기' })
    .boundingBox())!.y;
  const addTop = (await addRef.boundingBox())!.y;
  expect(addTop).toBeGreaterThan(img2Top);

  await addRef.click();
  await expect(page.getByText('이미지 3', { exact: true })).toBeVisible();
  await expect(page.getByText('참조 이미지 3', { exact: true })).toBeVisible();
  const { auditDom } = await loadUiAudit();
  for (const width of [325, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const audit = (await page.evaluate(auditDom)) as { findings: { severity: string }[] };
    expect(audit.findings.filter(({ severity }) => severity === 'error')).toEqual([]);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '참조 이미지 3 제거' }).click();

  // Hiding 참조 이미지 2 removes dog.jpg from the graph; an added image becomes 이미지 2 (images.image_2).
  await page.getByRole('button', { name: '입력 항목 편집' }).click();
  const editor = page.getByRole('dialog', { name: '입력 항목 편집' });
  await editor.getByRole('checkbox', { name: /참조 이미지 2/ }).uncheck();
  await expect(editor.getByText(/꺼두면 참조에서 제외돼요/)).toBeVisible();
  await editor.getByRole('button', { name: '완료' }).click();

  await addRef.click();
  await expect(page.getByText('이미지 1', { exact: true })).toBeVisible();
  await expect(page.getByText('이미지 2', { exact: true })).toBeVisible();
  await expect(page.getByText('이미지 3', { exact: true })).toHaveCount(0);
  const png = Buffer.from(
    '89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000A49444154789C63000100000500010D0A2DB40000000049454E44AE426082',
    'hex',
  );
  await page.getByLabel('참조 이미지 2 선택').setInputFiles({
    name: 'person2.png',
    mimeType: 'image/png',
    buffer: png,
  });
  await expect(page.getByRole('button', { name: '참조 이미지 2 크게 보기' })).toBeVisible();

  const submitted = page.waitForRequest(isPrompt);
  await run(page).click();
  const prompt = (await submitted).postDataJSON().prompt;
  expect(prompt['3']).toBeUndefined();
  expect(prompt['4'].inputs['images.image_1']).toEqual(['2', 0]);
  expect(prompt['4'].inputs['images.image_2']).toEqual(['cm-image-1', 0]);
  expect(prompt['4'].inputs['images.image_3']).toBeUndefined();
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });
});

test('핀터레스트 공유 링크로 참조 이미지를 추가하거나 교체할 수 있다', async ({ page }) => {
  const png = Buffer.from(
    '89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000A49444154789C63000100000500010D0A2DB40000000049454E44AE426082',
    'hex',
  );
  const requested: string[] = [];
  await page.route('**/api/import-image-url', async (route) => {
    const body = route.request().postDataJSON() as { url?: string };
    requested.push(body?.url || '');
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: png,
    });
  });

  await workflow(page).selectOption({ label: 'Qwen Reference' });
  await page.getByRole('button', { name: '링크로 추가' }).click();
  await page
    .getByRole('textbox', { name: '참조 이미지 링크 주소' })
    .fill('https://pin.it/demoPin1');
  await page.getByRole('button', { name: '가져오기' }).click();

  await expect(page.getByText('참조 이미지 3', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '참조 이미지 3 크게 보기' })).toBeVisible();
  expect(requested).toEqual(['https://pin.it/demoPin1']);

  await page.getByRole('button', { name: '참조 이미지 1 링크로 불러오기' }).click();
  await page
    .getByRole('textbox', { name: '참조 이미지 1 링크 주소' })
    .fill('https://www.pinterest.com/pin/123456789/');
  await page.getByRole('button', { name: '가져오기' }).click();
  await expect(page.getByRole('textbox', { name: '참조 이미지 1 링크 주소' })).toHaveCount(0);
  expect(requested).toEqual([
    'https://pin.it/demoPin1',
    'https://www.pinterest.com/pin/123456789/',
  ]);

  const { auditDom } = await loadUiAudit();
  for (const width of [325, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const audit = (await page.evaluate(auditDom)) as { findings: { severity: string }[] };
    expect(audit.findings.filter(({ severity }) => severity === 'error')).toEqual([]);
  }
  await page.setViewportSize({ width: 390, height: 844 });
});
