import { loadUiAudit } from './ui-audit';
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ request }) => {
  expect((await request.post('/api/state/reset')).ok()).toBe(true);
});

test('모델별 프로필 저장값은 같은 계열에서 모델을 바꿀 때 적용한다', async ({ page }) => {
  await page.goto('/create');
  await page.getByRole('button', { name: '생성 프로필 관리' }).click();
  await page.getByRole('combobox', { name: '프로필 필터' }).selectOption('model');
  await page.getByRole('button', { name: /^test-model\.safetensors/ }).click();
  await page.getByRole('spinbutton', { name: '기본 Steps' }).fill('13');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  await expect(page.getByText('프로필을 저장했어요')).toBeVisible();

  await page.goto('/create');
  const models = page.getByLabel('모델', { exact: true });
  const steps = page.getByLabel('Steps', { exact: true });
  await models.selectOption('CheckpointLoaderSimple:Flux1.D/another.safetensors');
  await expect(steps).toHaveValue('24');
  await models.selectOption('CheckpointLoaderSimple:Flux1.D/test-model.safetensors');
  await expect(steps).toHaveValue('13');
  await steps.fill('27');
  await steps.blur();
  await expect(steps).toHaveValue('27');
  await models.selectOption('CheckpointLoaderSimple:Flux1.D/another.safetensors');
  await expect(steps).toHaveValue('24');
  await models.selectOption('CheckpointLoaderSimple:Flux1.D/test-model.safetensors');
  await expect(steps).toHaveValue('13');
});

test('프로필 복제와 편집, 검증, 내보내기, 사용 여부와 삭제를 관리한다', async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/create');
  await page.getByRole('button', { name: '생성 프로필 관리' }).click();
  await expect(page.getByRole('tab', { name: '프로필', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page
    .getByRole('button')
    .filter({ hasText: /^Flux1\.d/ })
    .click();
  await page.getByRole('button', { name: '프로필 복제', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '프로필 이름' })).toHaveValue('Flux1.d 복사');
  await page.getByRole('textbox', { name: '프로필 이름' }).fill('참조용 이미지 프로필');
  await page.getByRole('spinbutton', { name: '기본 Steps' }).fill('12');
  const { auditDom } = await loadUiAudit();
  for (const width of [325, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready);
    const audit = (await page.evaluate(auditDom)) as {
      findings: { severity: string; message?: string }[];
    };
    expect(audit.findings.filter((finding) => finding.severity === 'error')).toEqual([]);
    await page.locator('h1').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `docs/profile-manager-${width}.png` });
  }
  await page.getByRole('button', { name: '검증', exact: true }).click();
  await expect(page.getByText('프로필의 노드와 입력 연결을 확인했어요')).toBeVisible();
  await page.getByRole('button', { name: '저장', exact: true }).click();
  await expect(page.getByText('프로필을 저장했어요')).toBeVisible();
  const saved = (await (await request.get('/api/generation-profiles')).json()).entries.find(
    (e: any) => e.profile.label === '참조용 이미지 프로필',
  );
  expect(saved.profile.defaults.steps).toBe(12);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '프로필 내보내기' }).click();
  expect((await download).suggestedFilename()).toBe('generation-profile.json');
  await page.reload();
  await expect(page.getByRole('button').filter({ hasText: /^참조용 이미지 프로필/ })).toBeVisible();
  await page.getByRole('checkbox', { name: '참조용 이미지 프로필 사용' }).uncheck();
  await expect
    .poll(async () =>
      (await (await request.get('/api/generation-profiles')).json()).profiles.some(
        (p: any) => p.id === saved.profile.id,
      ),
    )
    .toBe(false);
  await page.getByRole('checkbox', { name: '참조용 이미지 프로필 사용' }).check();
  await expect
    .poll(async () =>
      (await (await request.get('/api/generation-profiles')).json()).profiles.some(
        (p: any) => p.id === saved.profile.id,
      ),
    )
    .toBe(true);
  await page.goto('/create');
  await expect(
    page.getByLabel('모델 계열', { exact: true }).locator(`option[value="${saved.profile.id}"]`),
  ).toHaveCount(1);
  await page.getByLabel('모델 계열', { exact: true }).selectOption(saved.profile.id);
  await expect(page.getByLabel('Steps', { exact: true })).toHaveValue('12');
  await page.getByRole('button', { name: '생성 프로필 관리' }).click();
  await page
    .getByRole('button')
    .filter({ hasText: /^참조용 이미지 프로필/ })
    .click();
  await page.getByRole('button', { name: '프로필 삭제', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '프로필 삭제', exact: true });
  await dialog.getByRole('button', { name: '확인', exact: true }).click();
  await expect(page.getByRole('button').filter({ hasText: /^참조용 이미지 프로필/ })).toHaveCount(
    0,
  );
  await page.getByRole('button', { name: '워크플로 가져오기', exact: true }).click();
  const importer = page.getByRole('dialog', { name: '워크플로 가져오기', exact: true });
  await importer.getByLabel('JSON 파일').setInputFiles({
    name: 'exported-profile.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        format: 'comfymui-generation-profile',
        version: 1,
        profile: saved.profile,
      }),
    ),
  });
  await expect(importer.getByRole('textbox', { name: '워크플로 JSON' })).toHaveValue(
    /comfymui-generation-profile/,
  );
  await importer.getByRole('button', { name: '가져오기', exact: true }).click();
  await page.getByRole('textbox', { name: '프로필 이름' }).fill('가져온 프로필');
  const firstRole = page.getByLabel('연결 1 역할', { exact: true });
  await firstRole.selectOption('positive');
  await page.getByRole('button', { name: '검증', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('model');
  await firstRole.selectOption('model');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  await expect(page.getByText('프로필을 저장했어요')).toBeVisible();
  await page.getByRole('button', { name: '프로필 삭제', exact: true }).click();
  await page
    .getByRole('dialog', { name: '프로필 삭제', exact: true })
    .getByRole('button', { name: '확인', exact: true })
    .click();
  expect(errors).toEqual([]);
});

test('관리 API는 다른 출처의 변경 요청을 거절하고 잘못된 연결을 저장하지 않는다', async ({
  request,
}) => {
  const cross = await request.post('/api/generation-profiles/manage', {
    headers: { Origin: 'https://example.com' },
    data: { action: 'preferences', id: 'flux', preferences: { enabled: false } },
  });
  expect(cross.status()).toBe(403);
  const invalid = await request.post('/api/generation-profiles/manage', {
    data: { action: 'save', profile: { id: 'auto:invalid', label: '잘못된 연결', graph: {} } },
  });
  expect(invalid.status()).toBe(400);
});
