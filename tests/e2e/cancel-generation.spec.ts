import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
test('현재 생성만 취소하고 다른 작업과 재생성 기능을 유지한다', async ({ page, request }) => {
  expect((await request.post('/api/state/reset')).ok()).toBe(true);
  const foreign = randomUUID();
  await request.post('/comfy/prompt', {
    data: {
      prompt_id: foreign,
      client_id: 'another-user',
      prompt: {
        '2': { class_type: 'CLIPTextEncode', inputs: { text: 'hold-running another job' } },
        '7': { class_type: 'SaveImage', inputs: {} },
      },
    },
  });
  try {
    await page.goto('/create');
    await page
      .getByRole('combobox', { name: 'ComfyUI 워크플로' })
      .selectOption({ label: 'Text to Image' });
    await page.getByRole('button', { name: '프롬프트 직접 쓰기' }).click();
    const prompt = page.getByRole('textbox', { name: 'Scene', exact: true });
    await prompt.fill('hold-running own generation');
    const sent = page.waitForRequest(
      (r) => r.url().endsWith('/prompt') && Boolean(r.postDataJSON()?.prompt?.['7']),
    );
    await page.getByTestId('workflow-generate').click();
    const own = (await (await (await sent).response())!.json()).prompt_id;
    await expect(page.getByRole('button', { name: '생성 취소', exact: true })).toBeVisible();
    const cancelled = page.waitForRequest((r) => r.url().endsWith(`/api/jobs/${own}/cancel`));
    await page.getByRole('button', { name: '생성 취소', exact: true }).click();
    await cancelled;
    await expect(page.getByText('생성 취소됨', { exact: true })).toBeVisible();
    const queue = await (await request.get('/comfy/queue')).json();
    expect(queue.queue_running.some((row: any[]) => row[1] === foreign)).toBe(true);
    expect(queue.queue_running.some((row: any[]) => row[1] === own)).toBe(false);
    await prompt.fill('a new quiet harbor');
    await page.getByTestId('workflow-generate').click();
    await expect(page.getByRole('link', { name: '이미지 저장', exact: true })).toBeVisible({
      timeout: 15000,
    });
  } finally {
    await request.post(`/comfy/api/jobs/${foreign}/cancel`, { data: {} });
  }
});
