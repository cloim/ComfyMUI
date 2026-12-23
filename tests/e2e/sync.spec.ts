import { test, expect, type APIRequestContext, type Page, type Route } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  expect((await request.post('/api/state/reset')).ok()).toBe(true);
});

// Saves go to /api/state or, with changed records only, to /api/state/patch.
const STATE_URL = /\/api\/state(\/patch)?$/;
const blockWrites = (route: Route) =>
  route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue();
async function reconnect(page: Page) {
  await page.unroute(STATE_URL, blockWrites);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
}
// Both devices edit the prompt of the same workflow, which is stored by workflow path.
const serverPrompt = async (request: APIRequestContext) =>
  (await (await request.get('/api/state')).json()).entries['cm-workflow-inputs']?.value[
    'Mock/Text to Image.json'
  ]?.values['2#text'];
async function openWorkflow(page: Page) {
  await page.goto('/create');
  await page
    .getByRole('combobox', { name: 'ComfyUI 워크플로' })
    .selectOption({ label: 'Text to Image' });
  const scene = page.getByRole('textbox', { name: 'Scene', exact: true });
  const direct = page.getByRole('button', { name: '프롬프트 직접 쓰기' });
  await expect(direct.or(scene)).toBeVisible();
  if (await direct.isVisible()) await direct.click();
  return scene;
}

test('two devices preserve conflicting settings and recover an archived device draft', async ({
  browser,
  request,
  baseURL,
}) => {
  const a = await browser.newContext({ baseURL });
  const b = await browser.newContext({ baseURL });
  try {
    const first = await a.newPage();
    const firstScene = await openWorkflow(first);
    await firstScene.fill('공통 시작 설정');
    await expect.poll(() => serverPrompt(request)).toBe('공통 시작 설정');
    const second = await b.newPage();
    const secondScene = await openWorkflow(second);
    await expect(secondScene).toHaveValue('공통 시작 설정');
    await second.route(STATE_URL, blockWrites);
    await secondScene.fill('휴대폰 오프라인 초안');
    await expect(second.getByText(/서버 DB 연결을 확인해 주세요/)).toBeVisible();
    await firstScene.fill('PC에서 바꾼 설정');
    await expect.poll(() => serverPrompt(request)).toBe('PC에서 바꾼 설정');
    await reconnect(second);
    await second.getByRole('button', { name: '변경 비교', exact: true }).click();
    const dialog = second.getByRole('dialog');
    await expect(dialog.getByText('휴대폰 오프라인 초안', { exact: true })).toBeVisible();
    await expect(dialog.getByText('PC에서 바꾼 설정', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: '서버 설정 사용', exact: true }).click();
    await expect(secondScene).toHaveValue('PC에서 바꾼 설정');
    await dialog.getByRole('button', { name: '복원', exact: true }).click();
    await expect.poll(() => serverPrompt(request)).toBe('휴대폰 오프라인 초안');
    await second.keyboard.press('Escape');
    await second.reload();
    await expect(secondScene).toHaveValue('휴대폰 오프라인 초안');
  } finally {
    await a.close();
    await b.close();
  }
});

test('two devices editing the same setting can keep this device draft', async ({
  browser,
  request,
  baseURL,
}) => {
  const a = await browser.newContext({ baseURL });
  const b = await browser.newContext({ baseURL });
  try {
    const first = await a.newPage();
    const firstPrompt = await openWorkflow(first);
    await firstPrompt.fill('같은 설정');
    await expect.poll(() => serverPrompt(request)).toBe('같은 설정');
    const second = await b.newPage();
    const secondPrompt = await openWorkflow(second);
    await expect(secondPrompt).toHaveValue('같은 설정');
    await second.route(STATE_URL, blockWrites);
    await secondPrompt.fill('휴대폰 버전');
    await expect(second.getByText(/서버 DB 연결을 확인해 주세요/)).toBeVisible();
    await firstPrompt.fill('PC 버전');
    await expect.poll(() => serverPrompt(request)).toBe('PC 버전');
    await reconnect(second);
    await second.getByRole('button', { name: '변경 비교', exact: true }).click();
    await second
      .getByRole('dialog')
      .getByRole('button', { name: '이 기기 초안 사용', exact: true })
      .click();
    await expect.poll(() => serverPrompt(request)).toBe('휴대폰 버전');
    expect(
      (await (await request.get('/api/state')).json()).syncArchive[0].server[
        'Mock/Text to Image.json'
      ].values['2#text'],
    ).toBe('PC 버전');
  } finally {
    await a.close();
    await b.close();
  }
});
