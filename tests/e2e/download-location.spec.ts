import { test, expect } from '@playwright/test';

for (const kind of ['model', 'lora'] as const) {
  for (const storage of ['volume', 'local'] as const) {
    test(`${kind} CivitAI download keeps ${storage} destination in the family folder`, async ({
      page,
      request,
    }) => {
      expect((await request.post('/api/state/reset')).ok()).toBe(true);
      const folder = kind === 'model' ? 'diffusion_models' : 'loras';
      const volumeBase = storage === 'local' ? '/data/models-view' : '/data/models';
      const volumeRoot = `${volumeBase}/${folder}`;
      const localRoot = `/host-models/${folder}`;
      const endpoint = kind === 'model' ? 'checkpoints' : 'loras';
      await page.route(`**/comfy/api/lm/${endpoint}/roots`, (route) =>
        route.fulfill({
          json: {
            success: true,
            roots: [
              localRoot,
              `${volumeBase}/${kind === 'model' ? 'checkpoints' : 'loras'}`,
              volumeRoot,
            ],
          },
        }),
      );
      await page.goto('/settings');
      await page.getByRole('button', { name: '저장하고 연결 확인' }).click();
      await expect(page.getByText('서버에 연결했어요')).toBeVisible();
      await page.goto(kind === 'model' ? '/models' : '/loras');
      await page.getByRole('button', { name: 'CivitAI 다운로드' }).click();
      const dialog = page.getByRole('dialog');
      await dialog
        .getByLabel('CivitAI AIR 코드', { exact: true })
        .fill(
          kind === 'model'
            ? 'urn:air:flux1:checkpoint:civitai:705606@992100+5501'
            : 'urn:air:flux1:lora:civitai:840370@990500',
        );
      await dialog.getByRole('button', { name: 'CivitAI 조회' }).click();
      const location = dialog.getByLabel('다운로드 저장 위치');
      await expect(location).toHaveValue(volumeRoot);
      await expect(location.locator('option', { hasText: '로컬 모델 폴더' })).toHaveCount(1);
      const root = storage === 'local' ? localRoot : volumeRoot;
      await location.selectOption(root);
      for (const width of [325, 390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(location).toBeVisible();
        const box = await location.boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      }
      // Automatic sorting follows the family folder convention.
      await expect(dialog.getByText('Flux1.D 폴더에 저장해요')).toBeVisible();
      const download = page.waitForRequest(
        (r) => r.method() === 'POST' && r.url().endsWith('/api/lm/download-model'),
      );
      await dialog.getByRole('button', { name: '선택 버전 다운로드' }).click();
      expect((await download).postDataJSON()).toMatchObject({
        model_root: root,
        use_default_paths: false,
        use_save_dir_as_root: true,
        relative_path: 'Flux1.D',
      });
    });
  }
}

for (const kind of ['model', 'lora'] as const) {
  test(`${kind} download with an unknown base model asks for the folder`, async ({
    page,
    request,
  }) => {
    expect((await request.post('/api/state/reset')).ok()).toBe(true);
    const endpoint = kind === 'model' ? 'checkpoints' : 'loras';
    await page.route(`**/comfy/api/lm/${endpoint}/civitai/versions/*`, (route) =>
      route.fulfill({
        json: [
          {
            id: 777001,
            modelId: 705606,
            name: 'v1',
            baseModel: 'Other',
            existsLocally: false,
            files: [{ id: 1, name: 'mystery.safetensors', primary: true }],
            model: { name: 'Mystery', type: 'Checkpoint' },
          },
        ],
      }),
    );
    // The folder filter lists identifier folders that hold files, not empty or nested ones.
    await page.route(
      (url) =>
        url.pathname.endsWith(`/api/lm/${endpoint}/folders`) &&
        url.searchParams.get('include_empty') === 'false',
      (route) => route.fulfill({ json: { folders: ['Flux1.D', 'Flux1.D/Celeb', 'MiniMax H3'] } }),
    );
    await page.goto('/settings');
    await page.getByRole('button', { name: '저장하고 연결 확인' }).click();
    await expect(page.getByText('서버에 연결했어요')).toBeVisible();
    await page.goto(kind === 'model' ? '/models' : '/loras');
    const filter = page.getByLabel('폴더 필터');
    await expect(filter.locator('option')).toHaveText(['전체 폴더', 'Flux1.D', 'MiniMax H3']);

    await page.getByRole('button', { name: 'CivitAI 다운로드' }).click();
    const dialog = page.getByRole('dialog');
    await dialog
      .getByLabel('CivitAI AIR 코드', { exact: true })
      .fill(`urn:air:other:${kind === 'model' ? 'checkpoint' : 'lora'}:civitai:705606@777001`);
    await dialog.getByRole('button', { name: 'CivitAI 조회' }).click();
    await expect(dialog.getByText('다운로드할 때 저장 폴더를 확인해요')).toBeVisible();
    await dialog.getByRole('button', { name: '선택 버전 다운로드' }).click();

    const prompt = page.getByRole('dialog', { name: '베이스 모델 확인' });
    await expect(prompt).toBeVisible();
    await expect(prompt.getByRole('button', { name: '이 폴더에 다운로드' })).toBeDisabled();
    await prompt.getByLabel('베이스 모델 폴더', { exact: true }).selectOption('__custom__');
    await prompt.getByLabel('베이스 모델 폴더 직접 입력').fill('SDXL 1.0');
    const download = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url().endsWith('/api/lm/download-model'),
    );
    await prompt.getByRole('button', { name: '이 폴더에 다운로드' }).click();
    expect((await download).postDataJSON()).toMatchObject({
      model_version_id: 777001,
      use_default_paths: false,
      relative_path: 'SDXL 1.0',
    });
  });
}
