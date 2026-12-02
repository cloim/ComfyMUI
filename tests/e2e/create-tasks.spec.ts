import { expect, test, type Page, type Request } from '@playwright/test';
import { savedState } from './database';
import { loadUiAudit } from './ui-audit';

const isPrompt = (request: Request) =>
  request.method() === 'POST' && request.url().endsWith('/prompt');
const isAssist = (request: Request) =>
  isPrompt(request) &&
  request.postDataJSON().prompt?.['3']?.class_type === 'ComfyMUIGPUTextGenerate';
const waitForJob = (page: Page, node = '7') =>
  page.waitForRequest(
    (request) => isPrompt(request) && Boolean(request.postDataJSON().prompt?.[node]),
  );
const intent = (page: Page) => page.getByRole('textbox', { name: '만들고 싶은 것' });
const generate = (page: Page) => page.getByTestId('generate');

test.beforeEach(async ({ page, request }) => {
  expect((await request.post('/api/state/reset')).ok()).toBe(true);
  await page.goto('/settings');
  await page.getByRole('button', { name: '저장하고 연결 확인' }).click();
  await expect(page.getByText('서버에 연결했어요')).toBeVisible();
  await page.goto('/create');
  await page
    .getByRole('combobox', { name: '모델', exact: true })
    .selectOption({ label: 'Flux1.D/test-model.safetensors' });
});

test('즐겨찾기, 최근 LoRA와 강도 조합을 저장하고 수정한 변환문을 그대로 재사용한다', async ({
  page,
}) => {
  const soft = 'Flux1.D/soft.safetensors';
  const film = 'Flux1.D/film.safetensors';
  const loRA = page.getByRole('dialog', { name: 'LoRA 추가' });
  await page.getByRole('button', { name: '즐겨찾기', exact: true }).click();
  await expect(loRA.getByRole('button', { name: film, exact: true })).toHaveCount(0);
  await loRA.getByRole('button', { name: soft, exact: true }).click();
  await page.getByRole('button', { name: '추가', exact: true }).click();
  await loRA.getByRole('button', { name: film, exact: true }).click();
  await page.getByRole('slider', { name: 'LoRA 1 모델 강도', exact: true }).fill('0.45');
  await page.getByRole('slider', { name: 'LoRA 2 CLIP 강도', exact: true }).fill('0.2');
  await page.getByRole('textbox', { name: 'LoRA 조합 이름' }).fill('항구의 빛');
  await page.getByRole('button', { name: '조합 저장' }).click();
  await expect.poll(() => savedState(page, 'cm-lora-combinations')).toHaveLength(1);
  await page.getByRole('button', { name: 'LoRA 2 제거' }).click();
  await page.getByRole('button', { name: '최근', exact: true }).click();
  await expect(loRA.getByRole('button', { name: film, exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.reload();
  await page
    .getByRole('combobox', { name: '저장한 LoRA 조합' })
    .selectOption({ label: '항구의 빛 (2개)' });
  await expect(page.getByRole('slider', { name: 'LoRA 1 모델 강도', exact: true })).toHaveValue(
    '0.45',
  );
  await expect(page.getByRole('slider', { name: 'LoRA 2 CLIP 강도', exact: true })).toHaveValue(
    '0.2',
  );
  await page
    .getByRole('combobox', { name: '비율', exact: true })
    .selectOption({ label: '와이드 (16:9)' });

  const korean = '  새벽 항구만 그려 주세요.\n배를 넣지 마세요.  ';
  await intent(page).fill(korean);
  await page.getByText('변환문 미리보기 및 편집', { exact: true }).click();
  const requests: Request[] = [];
  let firstAssistId: string | undefined;
  page.on('request', (request) => {
    if (isPrompt(request)) requests.push(request);
    if (!firstAssistId && isAssist(request)) firstAssistId = request.postDataJSON().prompt_id;
  });
  await page.route('**/history/*', (route) =>
    firstAssistId && route.request().url().endsWith(`/${firstAssistId}`)
      ? route.fulfill({
          json: {
            [firstAssistId]: {
              outputs: { 4: { text: ['A quiet harbor.'] } },
              status: { completed: true, status_str: 'success' },
            },
          },
        })
      : route.continue(),
  );
  const helper = page.waitForRequest(isAssist);
  await page.getByRole('button', { name: '미리 변환하기' }).click();
  const instruction = (await helper).postDataJSON().prompt['3'].inputs.prompt;
  for (const part of [
    'Describe the scene first',
    'describe the composition',
    '배를 넣지 마세요',
    'every restriction',
    'soft studio glow',
    soft,
    film,
  ]) {
    expect(instruction).toContain(part);
  }
  const converted = page.getByRole('textbox', { name: '실행할 변환문' });
  await expect(converted).toHaveValue(
    'A detailed mock prompt about a quiet harbor at dawn. No boats.',
  );
  expect(requests).toHaveLength(2);
  expect(requests[1].postDataJSON().prompt['3'].inputs.prompt).toContain(
    'prior draft omitted a prohibition',
  );
  const changed = '  A dawn harbor.\n  No boats.  ';
  await converted.fill(changed);
  await expect
    .poll(() => savedState(page, 'cm-create-prompts').then((value) => value.image.text))
    .toBe(changed);
  await page.reload();
  await page.getByText('변환문 미리보기 및 편집', { exact: true }).click();
  await expect(converted).toHaveValue(changed);

  const submitted = waitForJob(page);
  await generate(page).click();
  const body = (await submitted).postDataJSON();
  expect(body.prompt['2'].inputs.text).toBe(changed);
  expect(body.prompt['100'].inputs.strength_model).toBe(0.45);
  expect(body.prompt['101'].inputs.strength_clip).toBe(0.2);
  expect(body.extra_data.extra_pnginfo.comfymui).toMatchObject({
    originalIntent: korean,
    positive: changed,
    width: 1024,
    height: 576,
  });
  expect(requests.filter(isAssist)).toHaveLength(2);
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible();
  await page.getByText('생성에 사용한 내용', { exact: true }).click();
  await expect(page.getByText('한국어 원문', { exact: true })).toBeVisible();
  await expect(page.locator('dd').filter({ hasText: '배를 넣지 마세요.' })).toBeVisible();
  await expect(page.locator('dd').filter({ hasText: 'No boats.' })).toHaveText(changed);
  await expect(page.getByText(`${soft} · 모델 0.45 · CLIP 0.8`, { exact: true })).toBeVisible();
  await page.getByRole('link', { name: '설정 재사용' }).click();
  await expect(intent(page)).toHaveValue(korean);
  const repeated = waitForJob(page);
  await generate(page).click();
  const replay = (await repeated).postDataJSON();
  expect(replay.prompt['2'].inputs.text).toBe(changed);
  expect(replay.prompt['5'].inputs.seed).toBe(body.prompt['5'].inputs.seed);
  expect(replay.extra_data.extra_pnginfo.comfymui.loras).toEqual(
    body.extra_data.extra_pnginfo.comfymui.loras,
  );
  expect(requests.filter(isAssist)).toHaveLength(2);
});

test('기록에서 편집 원본을 가져오고 최근 썸네일을 영상 첫 프레임으로 지정한다', async ({
  page,
}) => {
  await intent(page).fill('조용한 새벽 항구');
  await generate(page).click();
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible();
  const resultFile = await page
    .getByRole('link', { name: '이미지 저장', exact: true })
    .getAttribute('download');
  await page
    .getByRole('navigation', { name: '모바일 메뉴' })
    .getByRole('link', { name: '기록', exact: true })
    .click();
  const recentCard = page
    .getByRole('article')
    .filter({
      has: page.getByAltText('A detailed mock prompt about a quiet harbor at dawn.', {
        exact: true,
      }),
    })
    .first();
  await recentCard.getByRole('button', { name: '완료 이미지 상세 보기' }).click();
  await page
    .getByRole('dialog', { name: '생성 기록' })
    .getByRole('link', { name: '이 이미지 편집' })
    .click();
  await expect(page.getByRole('radio', { name: '이미지 편집' })).toBeChecked();
  await expect(intent(page)).toBeFocused();
  const original = page.getByAltText('넣은 사진');
  await expect(original).toHaveAttribute('src', /type=output/);
  await intent(page).fill('머리만 금발로 바꾸고 얼굴과 배경은 유지해 주세요');
  const helper = page.waitForRequest(isAssist);
  const edited = waitForJob(page);
  await generate(page).click();
  const assist = (await helper).postDataJSON().prompt;
  expect(assist['3'].inputs.prompt).toContain('original to edit (<image1>)');
  expect(assist['3'].inputs.prompt).toContain('what must stay the same in a separate sentence');
  const edit = (await edited).postDataJSON();
  expect(edit.prompt['50'].inputs.image).toBe(assist['2'].inputs.image);
  expect(edit.extra_data.extra_pnginfo.comfymui.createTask).toBe('edit');
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: '이 이미지로 영상' }).click();
  await expect(page.getByRole('radio', { name: '이미지로 영상' })).toBeChecked();
  await expect(intent(page)).toBeFocused();
  await page.getByRole('button', { name: '최근 생성 이미지', exact: true }).click();
  const sources = page.getByRole('dialog', { name: '최근 생성 이미지' });
  await sources.getByRole('button', { name: `${resultFile} 선택`, exact: true }).click();
  await expect(sources).toHaveCount(0);
  await expect(intent(page)).toBeFocused();
  await expect(original).toHaveAttribute('src', new RegExp(`filename=${resultFile}`));
  await page
    .getByRole('combobox', { name: '비율', exact: true })
    .selectOption({ label: 'HD 가로 (16:9)' });
  await page.getByRole('spinbutton', { name: '길이 (초)', exact: true }).fill('3');
  await intent(page).fill('인물만 천천히 고개를 돌리고 카메라는 고정해 주세요');
  const motionAssist = page.waitForRequest(isAssist);
  const videoJob = waitForJob(page, '18');
  await generate(page).click();
  const motion = (await motionAssist).postDataJSON().prompt;
  expect(motion['3'].inputs.prompt).toContain('first frame of a video');
  expect(motion['3'].inputs.prompt).toContain('subject motion');
  expect(motion['3'].inputs.prompt).toContain('camera movement or a locked camera');
  const video = (await videoJob).postDataJSON();
  expect(video.prompt['19'].inputs.image).toBe(motion['2'].inputs.image);
  expect(video.extra_data.extra_pnginfo.comfymui).toMatchObject({
    width: 1280,
    height: 720,
    seconds: 3,
    createTask: 'video',
  });

  const { auditDom } = await loadUiAudit();
  for (const width of [325, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => document.fonts.ready);
    const audit = (await page.evaluate(auditDom)) as { findings: { severity: string }[] };
    expect(audit.findings.filter(({ severity }) => severity === 'error')).toEqual([]);
  }
});

test('첨부한 원본과 한국어 조합을 보존하고 AI 오류 뒤 다시 생성한다', async ({ page }) => {
  await page.getByText('이미지 편집', { exact: true }).click();
  await expect(page.getByRole('radio', { name: '이미지 편집' })).toBeChecked();
  const image = await page.evaluate(() => document.createElement('canvas').toDataURL());
  await page.getByLabel('시작할 사진 선택').setInputFiles({
    name: 'edit-source.png',
    mimeType: 'image/png',
    buffer: Buffer.from(image.split(',')[1], 'base64'),
  });
  await expect(page.getByAltText('넣은 사진')).toBeVisible();
  await expect
    .poll(() => savedState(page, 'cm-create-edit-attachment'))
    .toMatchObject({ name: 'edit-source.png' });

  await intent(page).focus();
  const cdp = await page.context().newCDPSession(page);
  for (const final of ['한', '글']) {
    for (const text of final === '한' ? ['ㅎ', '하', '한'] : ['ㄱ', '그', '글']) {
      await cdp.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
    }
    await cdp.send('Input.insertText', { text: final });
  }
  await expect(intent(page)).toHaveValue('한글');
  await page.getByText('새 이미지', { exact: true }).click();
  await expect(intent(page)).toHaveValue('');
  await page.getByText('이미지 편집', { exact: true }).click();
  await expect(intent(page)).toHaveValue('한글');
  await expect(page.getByAltText('넣은 사진')).toBeVisible();

  let fail = true;
  let renders = 0;
  page.on('request', (request) => {
    if (isPrompt(request) && request.postDataJSON().prompt?.['7']) renders++;
  });
  await page.route('**/prompt', (route) =>
    fail && isAssist(route.request())
      ? route.fulfill({ status: 503, json: { error: '테스트 AI 오류' } })
      : route.continue(),
  );
  await generate(page).click();
  const alert = page.getByRole('alert').filter({ hasText: '테스트 AI 오류' });
  await expect(alert).toBeVisible();
  expect(renders).toBe(0);
  await expect(intent(page)).toHaveValue('한글');
  await expect(page.getByAltText('넣은 사진')).toBeVisible();
  fail = false;
  const submitted = waitForJob(page);
  await alert.getByRole('button', { name: '다시 시도' }).click();
  const body = (await submitted).postDataJSON();
  expect(body.extra_data.extra_pnginfo.comfymui.originalIntent).toBe('한글');
  expect(body.prompt['50'].inputs.image).toMatch(/\[input\]$/);
  await expect(alert).toHaveCount(0);
});
