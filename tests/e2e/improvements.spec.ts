import { savedState } from './database';
import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  expect((await request.post('/api/state/reset')).ok()).toBe(true);
});

async function connect(page: Page) {
  await page.goto('/settings');
  await page.getByRole('button', { name: '저장하고 연결 확인' }).click();
  await expect(page.getByText('서버에 연결했어요')).toBeVisible();
  await page.goto('/create');
  await page
    .getByRole('combobox', { name: 'ComfyUI 워크플로' })
    .selectOption({ label: 'Text to Image' });
  await page.getByRole('button', { name: '프롬프트 직접 쓰기' }).click();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId('workflow-generate')).toBeEnabled();
}
const prompt = (page: Page) => page.getByRole('textbox', { name: 'Scene', exact: true });

test('memory recovery shrinks the workflow sizes before retrying with the same seed', async ({
  page,
}) => {
  await connect(page);
  await prompt(page).fill('execution-error portrait');
  const first = page.waitForRequest(
    (req) => req.url().endsWith('/comfy/prompt') && req.method() === 'POST',
  );
  await page.getByTestId('workflow-generate').click();
  const original = (await first).postDataJSON().prompt;
  await expect(page.getByText('mock out of memory', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '크기 줄여 재시도', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '크기 줄여 재시도' });
  await expect(dialog).toContainText('Seed와 프롬프트는 유지');
  const nextRequest = page.waitForRequest(
    (req) => req.url().endsWith('/comfy/prompt') && req.method() === 'POST',
  );
  await dialog.getByRole('button', { name: '확인하고 생성', exact: true }).click();
  const retry = (await nextRequest).postDataJSON().prompt;
  expect(retry['4'].inputs).toMatchObject({ width: 384, height: 576 });
  expect(retry['5'].inputs.seed).toBe(original['5'].inputs.seed);
  expect(retry['2'].inputs.text).toBe('execution-error portrait');
});

test('a lost submission response resumes the existing server job without another POST', async ({
  page,
}) => {
  await connect(page);
  let posts = 0;
  let serverId = '';
  page.on('request', (req) => {
    if (req.url().endsWith('/comfy/prompt') && req.method() === 'POST') posts++;
  });
  await page.route(
    '**/comfy/prompt',
    async (route) => {
      const response = await route.fetch();
      serverId = (await response.json()).prompt_id;
      await route.abort('failed');
    },
    { times: 1 },
  );
  await prompt(page).fill('slow response-loss test');
  await page.getByTestId('workflow-generate').click();
  await page.getByRole('button', { name: '서버 작업 확인', exact: true }).click();
  await expect.poll(() => savedState(page, 'cm-jobs').then((value) => value[0].id)).toBe(serverId);
  expect(posts).toBe(1);
  await expect(page.getByRole('button', { name: '서버 작업 확인', exact: true })).toHaveCount(0);
});

test('progress bursts coalesce history saves while preserving editable prompt focus', async ({
  page,
}) => {
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/comfy/ws**', (route) => {
    socket = route;
  });
  let historyWrites = 0;
  page.on('request', (request) => {
    if (
      ['/api/state', '/api/state/patch'].includes(new URL(request.url()).pathname) &&
      request.method() === 'POST' &&
      'cm-jobs' in (request.postDataJSON()?.values || {})
    )
      historyWrites++;
  });
  await connect(page);
  await expect.poll(() => Boolean(socket)).toBe(true);
  await prompt(page).fill('slow controlled progress');
  await page.getByTestId('workflow-generate').click();
  const job = await savedState(page, 'cm-jobs').then((value) => value[0]);
  socket!.send(JSON.stringify({ type: 'execution_start', data: { prompt_id: job.id } }));
  await expect(page.getByText('모델 준비', { exact: true })).toBeVisible();
  historyWrites = 0;
  const field = prompt(page);
  await field.focus();
  for (let value = 1; value <= 50; value++)
    socket!.send(
      JSON.stringify({ type: 'progress', data: { prompt_id: job.id, value, max: 100 } }),
    );
  await expect(page.getByText('50%', { exact: true })).toBeVisible();
  await expect(field).toBeFocused();
  await field.press('End');
  await field.pressSequentially(' editable');
  await expect(field).toHaveValue('slow controlled progress editable');
  await expect.poll(() => savedState(page, 'cm-jobs').then((value) => value[0].progress)).toBe(50);
  expect(historyWrites).toBeLessThanOrEqual(3);
});

test('a completed submission with a lost response is recovered from its saved PNG token', async ({
  page,
}) => {
  await connect(page);
  let posts = 0;
  page.on('request', (req) => {
    if (req.url().endsWith('/comfy/prompt') && req.method() === 'POST') posts++;
  });
  await page.route(
    '**/comfy/prompt',
    async (route) => {
      const response = await route.fetch();
      const id = (await response.json()).prompt_id;
      await expect
        .poll(async () => {
          const history = await page.request.get(`/comfy/history/${id}`);
          return Boolean((await history.json())[id]?.status?.completed);
        })
        .toBe(true);
      await route.abort('failed');
    },
    { times: 1 },
  );
  await page.route('**/comfy/queue', (route) =>
    route.fulfill({ json: { queue_running: [], queue_pending: [] } }),
  );
  await prompt(page).fill('completed response-loss test');
  await page.getByTestId('workflow-generate').click();
  await page.getByRole('button', { name: '서버 작업 확인', exact: true }).click();
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible();
  const recovered = await savedState(page, 'cm-jobs').then((value) => value[0]);
  expect(recovered.images).toHaveLength(1);
  expect(recovered.submissionUncertain).toBe(false);
  expect(posts).toBe(1);
});

test('power saving is the default and explicit power options persist', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).audioStarts = 0;
    Audio.prototype.play = async function () {
      (window as any).audioStarts++;
    };
  });
  await page.goto('/settings?tab=app');
  const saving = page.getByRole('switch', { name: '절전 모드', exact: true });
  const screen = page.getByRole('switch', { name: '생성 중 화면 유지', exact: true });
  const audio = page.getByRole('switch', { name: '백그라운드 연결 유지용 오디오', exact: true });
  await expect(saving).toBeChecked();
  await expect(screen).toBeDisabled();
  await expect(audio).toBeDisabled();
  await connect(page);
  await prompt(page).fill('slow power-policy check');
  await page.getByTestId('workflow-generate').click();
  await expect(page.getByText('서버 대기', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).audioStarts)).toBe(0);
  await page.goto('/settings?tab=app');
  await saving.uncheck();
  await screen.check();
  await audio.check();
  await expect.poll(() => page.evaluate(() => (window as any).audioStarts)).toBeGreaterThan(0);
  await saving.check();
  await page.reload();
  await expect(saving).toBeChecked();
  await expect(screen).toBeChecked();
  await expect(screen).toBeDisabled();
  await expect(audio).toBeChecked();
  await expect(audio).toBeDisabled();
});
