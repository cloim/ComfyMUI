import { loadUiAudit } from './ui-audit';
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { prepareAutomaticProfile } from '../../workflow-template.mjs';
import type { AutomaticProfile } from '../../src/automatic-profile';

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/automatic-templates.json', import.meta.url), 'utf8'),
);
const model = {
  name: 'Z-Image-Turbo/z_image_turbo_bf16.safetensors',
  loader: 'UNETLoader',
  field: 'unet_name',
  baseModel: 'Z-Image-Turbo',
};
const schemas = structuredClone(fixture.info);
schemas.UNETLoader.input.required.unet_name[0].push(model.name);
const profile = prepareAutomaticProfile(
  fixture.templates.image_z_image_turbo,
  { name: 'image_z_image_turbo', mediaType: 'image' },
  model,
  schemas,
  'a'.repeat(40),
) as unknown as AutomaticProfile;

async function connect(page: Page, missing = false, withoutAssist = false) {
  let polls = 0;
  await page.route('**/api/generation-profiles*', (route) => {
    const scanning = polls++ === 0;
    return route.fulfill({
      json: {
        profiles: !scanning && !missing ? [profile] : [],
        pending:
          !scanning && missing
            ? [
                {
                  name: model.name,
                  reason: 'ModelSamplingAuraFlow 노드를 설치하면 연결할 수 있어요',
                },
              ]
            : [],
        scanning,
        error: '',
      },
    });
  });
  await page.route('**/comfy/object_info*', async (route) => {
    const response = await route.fetch();
    const body = await response.body();
    const info = JSON.parse(
      (body[0] === 31 && body[1] === 139 ? gunzipSync(body) : body).toString('utf8'),
    );
    for (const [name, schema] of Object.entries(schemas) as [string, any][]) {
      const old = info[name];
      info[name] = structuredClone(schema);
      for (const [field, spec] of Object.entries(schema.input.required || {}) as [string, any][]) {
        if (Array.isArray(spec[0]) && Array.isArray(old?.input?.required?.[field]?.[0]))
          info[name].input.required[field][0] = [
            ...new Set([...spec[0], ...old.input.required[field][0]]),
          ];
      }
    }
    if (withoutAssist) {
      delete info.TextGenerate;
      delete info.PreviewAny;
    }
    if (missing) delete info.ModelSamplingAuraFlow;
    await route.fulfill({ json: info });
  });
  await page.goto('/create');
}
test.beforeEach(async ({ request }) => {
  expect((await request.post('/api/state/reset')).ok()).toBe(true);
});

test('AI 인코더가 없어도 자동 모델의 직접 프롬프트 생성은 사용할 수 있다', async ({ page }) => {
  await connect(page, false, true);
  await page.getByLabel('모델 계열', { exact: true }).selectOption(profile.id);
  await page.getByLabel('만들고 싶은 것').fill('맑은 호수와 숲');
  await page.getByTestId('generate').click();
  await expect(page.getByRole('alert')).toContainText('텍스트 인코더가 없어요');
  await page.getByText('변환문 미리보기 및 편집', { exact: true }).click();
  await page.getByRole('button', { name: '직접 작성', exact: true }).click();
  await page.getByRole('textbox', { name: '실행할 변환문' }).fill('A lake and a forest.');
  const submitted = page.waitForRequest(
    (r) => r.url().endsWith('/prompt') && Boolean(r.postDataJSON()?.prompt?.['7']),
  );
  await page.getByTestId('generate').click();
  const { prompt: graph } = (await submitted).postDataJSON();
  const prompt = profile.bindings.find((binding) => binding.key === 'positive')!;
  expect(graph[prompt.node].inputs[prompt.input]).toBe('A lake and a forest.');
  await expect(page.getByLabel('만들고 싶은 것')).toHaveValue('맑은 호수와 숲');
});

test('새 아키텍처를 자동 표시하고 공식 그래프로 생성하며 새로고침 후 재사용한다', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await connect(page);
  await expect(page.getByText('자동 등록된 프로필 1개')).toBeVisible();
  await page.getByLabel('모델 계열', { exact: true }).selectOption(profile.id);
  await expect(page.getByLabel('모델', { exact: true })).toHaveValue(`UNETLoader:${model.name}`);
  await expect(page.getByLabel('Steps', { exact: true })).toHaveValue('8');
  await expect(page.getByLabel('너비', { exact: true })).toHaveValue('1024');
  await expect(page.getByRole('link', { name: '연결된 템플릿' })).toBeVisible();
  await expect(page.locator('summary').filter({ hasText: /^LoRA/ })).toHaveCount(0);
  await page.getByLabel('만들고 싶은 것').fill('맑은 호수와 숲');
  const submitted = page.waitForRequest(
    (r) => r.url().endsWith('/prompt') && Boolean(r.postDataJSON()?.prompt?.['7']),
  );
  await page.getByTestId('generate').click();
  const graph = (await submitted).postDataJSON().prompt;
  const prompt = profile.bindings.find((b) => b.key === 'positive')!;
  expect(graph[prompt.node].inputs[prompt.input]).toBe(
    'A detailed mock prompt about a quiet harbor at dawn.',
  );
  expect(Object.values(graph).some((n: any) => n.class_type === 'ModelSamplingAuraFlow')).toBe(
    true,
  );
  await expect(page.getByRole('link', { name: '이미지 저장', exact: true })).toBeVisible({
    timeout: 15000,
  });
  await page.reload();
  await expect(page.getByLabel('모델 계열', { exact: true })).toHaveValue(profile.id);
  await expect(page.getByLabel('Steps', { exact: true })).toHaveValue('8');
  const { auditDom } = await loadUiAudit();
  for (const width of [325, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const audit = (await page.evaluate(auditDom)) as { findings: { severity: string }[] };
    expect(audit.findings.filter((finding) => finding.severity === 'error')).toEqual([]);
    await page.locator('h1').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `docs/automatic-profile-${width}.png` });
  }
  expect(errors).toEqual([]);
});

test('자동 연결 대기 모델에 필요한 노드를 표시한다', async ({ page }) => {
  await connect(page, true);
  await expect(
    page.getByLabel('모델 계열', { exact: true }).locator(`option[value="${profile.id}"]`),
  ).toHaveCount(0);
  await page
    .locator('summary')
    .filter({ hasText: /연결할 새 모델/ })
    .click();
  await expect(
    page.getByText('ModelSamplingAuraFlow 노드를 설치하면 연결할 수 있어요'),
  ).toBeVisible();
});
