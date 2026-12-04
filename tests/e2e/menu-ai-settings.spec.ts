import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  expect((await request.post('/api/state/reset')).ok()).toBe(true);
});

test('모델 메뉴는 Checkpoints와 LoRA 탭으로 나뉘고 기존 LoRA 주소를 옮긴다', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: '저장하고 연결 확인' }).click();
  await expect(page.getByText('서버에 연결했어요')).toBeVisible();

  const mobileNav = page.getByRole('navigation', { name: '모바일 메뉴' });
  await expect(mobileNav.getByRole('link', { name: 'LoRA', exact: true })).toHaveCount(0);
  await mobileNav.getByRole('link', { name: '모델', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('모델');
  const checkpoints = page.getByRole('tab', { name: 'Checkpoints' });
  const lora = page.getByRole('tab', { name: 'LoRA' });
  await expect(checkpoints).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Flux Studio Checkpoint FP8' })).toBeVisible();

  await lora.click();
  await expect(page).toHaveURL(/\/models\?tab=lora$/);
  await expect(lora).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Flux Soft Portrait LoRA' })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'LoRA 검색' })).toBeVisible();

  await lora.press('ArrowLeft');
  await expect(checkpoints).toBeFocused();
  await expect(page).toHaveURL(/\/models$/);

  await page.goto('/loras');
  await expect(page).toHaveURL(/\/models\?tab=lora$/);
  await expect(page.getByRole('tab', { name: 'LoRA' })).toHaveAttribute('aria-selected', 'true');
});

test('설정의 AI 텍스트 모델에서 ComfyUI 텍스트 인코더를 고른다', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: '저장하고 연결 확인' }).click();
  await expect(page.getByText('서버에 연결했어요')).toBeVisible();
  await page.goto('/settings?tab=ai');
  await expect(page.getByRole('tab', { name: 'AI 텍스트 모델' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const select = page.getByLabel('AI 텍스트 인코더');
  // Automatic picks the 4B Qwen3-VL first; the LTX Gemma encoder cannot write and is not listed.
  await expect(select.locator('option').first()).toHaveText(/자동 \(Qwen3-VL 4B · /);
  await expect(select.locator('option', { hasText: 'Qwen3-VL 8B' })).toHaveCount(1);
  await expect(select.locator('option', { hasText: 'Qwen3.5' })).toHaveCount(1);
  await expect(select.locator('option', { hasText: /gemma/i })).toHaveCount(0);

  const eight = await select.locator('option', { hasText: 'Qwen3-VL 8B' }).getAttribute('value');
  await select.selectOption(eight!);
  await page.reload();
  await expect(page.getByLabel('AI 텍스트 인코더')).toHaveValue(eight!);

  // The workflow's prompt writer then loads the chosen encoder.
  let encoder = '';
  page.on('request', (r) => {
    const body = r.postDataJSON?.();
    if (
      r.url().endsWith('/prompt') &&
      body?.prompt?.['3']?.class_type === 'ComfyMUIGPUTextGenerate'
    )
      encoder = body.prompt['3'].inputs.clip_name;
  });
  await page.goto('/create');
  await page
    .getByRole('combobox', { name: 'ComfyUI 워크플로' })
    .selectOption({ label: 'Text to Image' });
  await page.getByRole('textbox', { name: 'Scene 만들고 싶은 것' }).fill('조용한 항구의 새벽');
  await page.getByTestId('workflow-generate').click();
  await page.getByText('변환된 프롬프트').click();
  await expect(page.getByRole('textbox', { name: 'Scene 변환된 프롬프트' })).toHaveValue(
    /quiet harbor/,
  );
  expect(encoder).toBe(eight);
});
