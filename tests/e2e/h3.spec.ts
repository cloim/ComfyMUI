import { loadUiAudit } from './ui-audit';
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const h3 = JSON.parse(
  readFileSync(new URL('../fixtures/h3-object-info.json', import.meta.url), 'utf8'),
);
const erosTurbo = 'MiniMax H3/10Eros_Max_8stepTurbo_v1.0_ref2va_w3_Micro.safetensors';

async function connect(page: Page, missingNode = false, withErosTurbo = false) {
  await page.route('**/comfy/object_info*', async (route) => {
    const response = await route.fetch();
    const body = await response.body();
    const info = JSON.parse(
      (body[0] === 31 && body[1] === 139 ? gunzipSync(body) : body).toString('utf8'),
    );
    for (const [name, schema] of Object.entries(h3) as [string, any][]) {
      if (!info[name]) info[name] = schema;
      else
        for (const [field, spec] of Object.entries(schema.input.required || {}) as [
          string,
          any,
        ][]) {
          const existing = info[name].input.required?.[field];
          const choices = Array.isArray(spec[0])
            ? spec[0]
            : spec[0] === 'COMBO'
              ? spec[1]?.options
              : null;
          if (Array.isArray(existing?.[0]) && Array.isArray(choices))
            existing[0] = [...new Set([...existing[0], ...choices])];
        }
    }
    if (withErosTurbo) info.UNETLoader.input.required.unet_name[0].push(erosTurbo);
    if (missingNode) delete info.MiniMaxH3ImageToVideo;
    await route.fulfill({ json: info });
  });
  await page.goto('/settings');
  await page.getByRole('button', { name: '저장하고 연결 확인' }).click();
  await expect(page.getByText('서버에 연결했어요')).toBeVisible();
  await page.goto('/create');
  await page.getByLabel('모델 계열', { exact: true }).selectOption('minimax_h3');
}

test.beforeEach(async ({ request }) => {
  expect((await request.post('/api/state/reset')).ok()).toBe(true);
});

test('새 H3 계열을 자동 표시하고 선택한 FL2VA와 Ref2VA로 영상을 생성한다', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await connect(page);
  await expect(page.getByLabel('Steps', { exact: true })).toHaveValue('20');
  await expect(page.getByLabel('Sampler', { exact: true })).toHaveValue('res_multistep');
  await expect(page.getByLabel('FPS', { exact: true })).toHaveValue('24');
  await expect(page.getByLabel('CFG', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Scheduler', { exact: true })).toBeVisible();
  await expect(page.locator('summary').filter({ hasText: /연결할 새 모델/ })).toBeVisible();
  await page.locator('summary').filter({ hasText: '텍스트 인코더와 VAE' }).click();
  await expect(page.getByRole('button', { name: '텍스트 인코더 선택', exact: true })).toHaveText(
    /qwen3vl_32b_minimax_h3/,
  );
  await expect(page.getByRole('button', { name: '영상 VAE 선택', exact: true })).toHaveText(
    /video_vae/,
  );
  await expect(page.getByRole('button', { name: '오디오 VAE 선택', exact: true })).toHaveText(
    /audio_vae/,
  );
  for (const reference of [false, true]) {
    await page
      .getByLabel('모델', { exact: true })
      .selectOption(
        `UNETLoader:MiniMax H3/minimax_h3_${reference ? 'ref2va' : 'fl2va'}_pruned_int8_convrot.safetensors`,
      );
    await page.getByLabel('만들고 싶은 것').fill('햇살이 비치는 조용한 항구');
    const submitted = page.waitForRequest(
      (r) =>
        r.url().endsWith('/prompt') && r.postDataJSON()?.prompt?.['18']?.class_type === 'SaveVideo',
    );
    await page.getByTestId('generate').click();
    const graph = (await submitted).postDataJSON().prompt;
    expect(graph['5'].class_type).toBe(
      reference ? 'MiniMaxH3ReferenceToVideo' : 'MiniMaxH3ImageToVideo',
    );
    expect(graph['2'].inputs.type).toBe('minimax');
    expect(graph['13'].class_type).toBe('SamplerCustomAdvanced');
    expect(graph['5'].inputs.length).toBe(124);
    await expect(page.getByRole('link', { name: 'MP4 저장' })).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('generate')).toBeEnabled();
  }
  const { auditDom } = await loadUiAudit();
  for (const width of [325, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const audit = (await page.evaluate(auditDom)) as { findings: { severity: string }[] };
    expect(audit.findings.filter((finding) => finding.severity === 'error')).toEqual([]);
    await page.locator('h1').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `docs/h3-${width}.png` });
  }
  expect(errors).toEqual([]);
});

test('Eros Max Turbo는 8스텝과 낮은 부하의 세로 프리셋으로 영상을 요청한다', async ({ page }) => {
  await connect(page, false, true);
  await page.getByLabel('모델', { exact: true }).selectOption(`UNETLoader:${erosTurbo}`);
  await expect(page.getByLabel('Steps', { exact: true })).toHaveValue('8');
  await expect(page.getByLabel('Sampler', { exact: true })).toHaveValue('euler');
  await page.getByLabel('비율', { exact: true }).selectOption('576x1024');
  await page.getByLabel('만들고 싶은 것').fill('호수 위를 움직이는 종이배');
  const submitted = page.waitForRequest(
    (r) => r.url().endsWith('/prompt') && r.postDataJSON()?.prompt?.['18']?.class_type === 'SaveVideo',
  );
  await page.getByTestId('generate').click();
  const graph = (await submitted).postDataJSON().prompt;
  expect(graph['5'].inputs).toMatchObject({ width: 576, height: 1024 });
  expect(graph['9'].inputs).toMatchObject({ scheduler: 'simple', steps: 8 });
  await expect(page.getByRole('link', { name: 'MP4 저장' })).toBeVisible();
});

test('서버에 H3 생성 노드가 없으면 요청을 보내기 전에 필요한 노드를 알려준다', async ({ page }) => {
  await connect(page, true);
  const submitted: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/prompt')) submitted.push(r.url());
  });
  await page.getByTestId('generate').click();
  await expect(page.getByText(/MiniMaxH3ImageToVideo 노드가 서버에 없습니다/)).toBeVisible();
  expect(submitted).toEqual([]);
});
