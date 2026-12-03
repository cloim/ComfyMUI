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
  await page.getByText('워크플로', { exact: true }).click();
});

test('저장된 워크플로의 입력을 채워 실행하고 다시 열어도 입력을 유지한다', async ({ page }) => {
  await workflow(page).selectOption({ label: 'Text to Image' });
  // Prompts start as Korean requests; this run types the prompt itself.
  await page.getByRole('button', { name: '프롬프트 직접 쓰기' }).click();
  const prompt = page.getByRole('textbox', { name: 'Scene', exact: true });
  await expect(prompt).toHaveValue('a lighthouse');
  await expect(page.getByRole('textbox', { name: '네거티브 프롬프트' })).toHaveValue('blurry');
  await expect(page.getByRole('spinbutton', { name: '너비' })).toHaveValue('512');
  await expect(page.getByRole('spinbutton', { name: '높이' })).toHaveValue('768');
  // The workflow saves its seed on randomize, so a new seed is drawn until switched off.
  const random = page.getByRole('checkbox', { name: 'Seed 매번 새로 만들기' });
  await expect(random).toBeChecked();

  await prompt.fill('a lighthouse at dusk');
  await page.getByRole('spinbutton', { name: '너비' }).fill('640');
  await random.uncheck();
  await page.getByRole('spinbutton', { name: 'Seed' }).fill('7');
  const submitted = page.waitForRequest(isPrompt);
  await run(page).click();
  const body = (await submitted).postDataJSON();
  expect(body.prompt['2'].inputs.text).toBe('a lighthouse at dusk');
  expect(body.prompt['3'].inputs.text).toBe('blurry');
  expect(body.prompt['4'].inputs).toMatchObject({ width: 640, height: 768 });
  expect(body.prompt['5'].inputs).toMatchObject({ seed: 7, steps: 8, cfg: 4 });
  expect(body.prompt['7'].inputs).toEqual({ images: ['6', 0], filename_prefix: 'workflow' });
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });
  // Profile-only actions would overwrite the profile settings with the workflow's.
  await expect(page.getByRole('button', { name: '변형 생성' })).toHaveCount(0);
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
  await expect(page.getByRole('textbox', { name: 'Scene', exact: true })).toHaveValue(
    'a lighthouse at dusk',
  );
  await expect(page.getByRole('spinbutton', { name: 'Seed' })).toHaveValue('7');
  // Switching back shows the profile screen again.
  await page.getByText('새 이미지', { exact: true }).click();
  await expect(page.getByRole('combobox', { name: '모델', exact: true })).toBeVisible();
  await expect(workflow(page)).toHaveCount(0);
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
  await editor.getByRole('checkbox', { name: /KSampler · steps/ }).check();
  await editor.getByRole('checkbox', { name: /네거티브 프롬프트/ }).uncheck();
  await editor.getByRole('button', { name: '완료' }).click();
  await expect(page.getByRole('textbox', { name: '네거티브 프롬프트' })).toHaveCount(0);
  await page.getByRole('spinbutton', { name: 'KSampler · steps' }).fill('12');
  await expect
    .poll(async () => (await savedState(page, 'cm-workflow-inputs'))?.['Mock/Text to Image.json'])
    .toMatchObject({ fields: expect.arrayContaining(['5#steps']), values: { '5#steps': 12 } });
  const submitted = page.waitForRequest(isPrompt);
  await run(page).click();
  expect((await submitted).postDataJSON().prompt['5'].inputs.steps).toBe(12);

  await page.getByRole('button', { name: '입력 항목 편집' }).click();
  await editor.getByRole('button', { name: '추천 항목으로 되돌리기' }).click();
  await editor.getByRole('button', { name: '완료' }).click();
  await expect(page.getByRole('spinbutton', { name: 'KSampler · steps' })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: '네거티브 프롬프트' })).toBeVisible();
});

test('서버에 없는 모델과 노드를 실행 전에 알려 준다', async ({ page }) => {
  let prompts = 0;
  page.on('request', (request) => {
    if (isPrompt(request)) prompts++;
  });
  await workflow(page).selectOption({ label: 'Other machine' });
  const model = page.getByRole('combobox', { name: /Load Checkpoint|CheckpointLoaderSimple/ });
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
