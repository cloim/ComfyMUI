import { loadUiAudit } from './ui-audit';
import { savedState } from './database';
import { test, expect, type Page } from '@playwright/test';
import { deflateSync } from 'node:zlib';

test.beforeEach(async ({ request }) => {
  expect((await request.post('/api/state/reset')).ok()).toBe(true);
});

async function connect(page: Page) {
  await page.goto('/settings');
  await page.getByRole('button', { name: '저장하고 연결 확인' }).click();
  await expect(page.getByText('서버에 연결했어요')).toBeVisible();
  await page.goto('/create');
  await page
    .getByRole('combobox', { name: '모델', exact: true })
    .selectOption({ label: 'Flux1.D/test-model.safetensors' });
}

// A solid grey PNG of the given size, enough for the browser to read its dimensions.
function png(width: number, height: number) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((width + 1) * height, 128);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const helperRequest = (page: Page) =>
  page.waitForRequest(
    (r) =>
      r.url().endsWith('/prompt') &&
      r.method() === 'POST' &&
      r.postDataJSON()?.prompt?.['3']?.class_type === 'ComfyMUIGPUTextGenerate',
  );

test('만들고 싶은 내용은 새로고침과 화면 이동 후에도 유지하고 비운 값도 저장한다', async ({
  page,
}) => {
  await connect(page);
  const idea = page.getByLabel('만들고 싶은 것');
  const draft = '맑은 항구의 고요한 풍경\n따뜻한 햇살과 잔잔한 파도';
  await idea.fill(draft);
  await page.reload();
  await expect(idea).toHaveValue(draft);
  await page.goto('/gallery');
  await page.goto('/create');
  await expect(idea).toHaveValue(draft);
  await idea.fill('');
  await page.reload();
  await expect(idea).toHaveValue('');
});

test('첨부 사진의 크기와 참조 강도를 설정하고 새로고침 후 사진을 복원한다', async ({ page }) => {
  await connect(page);
  await page
    .getByLabel('시작할 사진 선택')
    .setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: png(640, 832) });
  await expect(page.getByLabel('너비', { exact: true })).toHaveValue('640');
  await expect(page.getByLabel('높이', { exact: true })).toHaveValue('832');
  await page.getByLabel('참조 이미지 강도', { exact: true }).fill('0.8');
  await page.getByLabel('참조 이미지 강도', { exact: true }).blur();
  await expect.poll(() => savedState(page, 'cm-create-attachment').then(Boolean)).toBe(true);
  await page.reload();
  await expect(page.getByAltText('넣은 사진')).toBeVisible();
  await expect(page.getByLabel('너비', { exact: true })).toHaveValue('640');
  await expect(page.getByLabel('높이', { exact: true })).toHaveValue('832');
  await expect(page.getByLabel('참조 이미지 강도', { exact: true })).toHaveValue('0.8');
  await expect(page.getByText('새로운 Seed를 켜면 생성 시 무작위 값으로 바뀌어요')).toHaveCount(0);
  await page.getByLabel('만들고 싶은 것').fill('맑은 항구');
  const sent = page.waitForRequest(
    (r) => r.url().endsWith('/prompt') && Boolean(r.postDataJSON()?.prompt?.['7']),
  );
  await page.getByTestId('generate').click();
  const graph = (await sent).postDataJSON().prompt;
  expect(graph['52'].class_type).toBe('VAEEncode');
  expect(graph['5'].inputs.denoise).toBeCloseTo(0.2);
  await expect(page.getByTestId('generate')).toBeEnabled();
  await page.getByRole('button', { name: '사진 빼기' }).click();
  await expect.poll(() => savedState(page, 'cm-create-attachment').then(Boolean)).toBe(false);
  await page.reload();
  await expect(page.getByAltText('넣은 사진')).toHaveCount(0);
});

test('만들기 배치와 접힘 상태, 사진 확대를 모바일과 PC에서 확인한다', async ({ page }) => {
  await connect(page);
  const model = page.getByRole('heading', { name: '모델', exact: true });
  const start = page.getByRole('heading', { name: '무엇을 만들까요?' });
  const prompt = page.locator('details').filter({ has: page.locator('#positive') });
  expect(
    await model.evaluate(
      (el, next) => Boolean(el.compareDocumentPosition(next!) & Node.DOCUMENT_POSITION_FOLLOWING),
      await start.elementHandle(),
    ),
  ).toBe(true);
  await expect(prompt).not.toHaveAttribute('open');
  await expect(page.locator('summary').filter({ hasText: /^LoRA/ })).toBeVisible();
  await expect(page.getByRole('banner').getByTestId('generate')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: /프롬프트만 쓰기|모델과 LoRA 계열 분류/ }),
  ).toHaveCount(0);
  await expect(page.getByPlaceholder(/한국어도 좋아요/)).toHaveCount(0);
  await prompt.locator('summary').click();
  const modelPadding = await model.evaluate((heading) => {
    const section = heading.closest('section')!;
    const box = section.getBoundingClientRect();
    const top = section.firstElementChild!.getBoundingClientRect();
    const bottom = section.lastElementChild!.getBoundingClientRect();
    return { top: top.top - box.top, bottom: box.bottom - bottom.bottom };
  });
  expect(Math.abs(modelPadding.top - modelPadding.bottom)).toBeLessThanOrEqual(1);
  await expect(page.getByLabel('프롬프트 요소')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: /고급 설정|프롬프트 조합|API 워크플로/ }),
  ).toHaveCount(0);
  await expect(page.getByLabel('Steps', { exact: true })).toBeVisible();
  await expect(page.getByLabel('CFG', { exact: true })).toBeVisible();
  await prompt.locator('summary').click();
  await page
    .getByLabel('시작할 사진 선택')
    .setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png(600, 800) });
  const { auditDom } = await loadUiAudit();
  for (const width of [325, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.evaluate(() => document.fonts.ready);
    const audit = (await page.evaluate(auditDom)) as { findings: { severity: string }[] };
    expect(audit.findings.filter((finding) => finding.severity === 'error')).toEqual([]);
    const controls = await page.getByLabel('생성 횟수').boundingBox();
    const make = await page.getByTestId('generate').boundingBox();
    expect(Math.abs(controls!.y - make!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(controls!.height - make!.height)).toBeLessThanOrEqual(1);
    await page.getByRole('button', { name: '첨부한 사진 크게 보기' }).click();
    const dialog = page.getByRole('dialog', { name: '첨부한 사진', exact: true });
    await expect(dialog.getByAltText('첨부한 사진 확대')).toBeVisible();
    const image = await dialog.getByAltText('첨부한 사진 확대').boundingBox();
    expect(image!.width).toBeGreaterThan(84);
    expect(image!.x + image!.width).toBeLessThanOrEqual(width);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: '첨부한 사진 크게 보기' })).toBeFocused();
    await page.screenshot({ path: `docs/create-layout-${width}.png` });
  }
});

test('아이디어는 한 번 작성하고 입력한 횟수만큼 서로 다른 Seed로 생성한다', async ({ page }) => {
  await connect(page);
  let helpers = 0;
  const seeds: number[] = [];
  page.on('request', (r) => {
    if (!r.url().endsWith('/prompt') || r.method() !== 'POST') return;
    const graph = r.postDataJSON().prompt;
    if (graph['3']?.class_type === 'ComfyMUIGPUTextGenerate') helpers++;
    else if (graph['5']?.inputs.seed !== undefined) seeds.push(graph['5'].inputs.seed);
  });
  await page.getByLabel('만들고 싶은 것').fill('새벽 항구');
  const count = page.getByLabel('생성 횟수');
  await count.fill('0');
  await count.blur();
  await expect(count).toHaveValue('1');
  await count.fill('3');
  await page.getByTestId('generate').click();
  await expect.poll(() => seeds.length, { timeout: 20000 }).toBe(3);
  expect(helpers).toBe(1);
  expect(new Set(seeds).size).toBe(3);
});

test('글로 적은 아이디어를 모델 프롬프트로 바꿔 프롬프트 칸에 넣는다', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await connect(page);
  await page.getByLabel('만들고 싶은 것').fill('새벽 항구의 고요한 풍경');
  const sent = helperRequest(page);
  const generated = page.waitForRequest(
    (r) => r.url().endsWith('/prompt') && Boolean(r.postDataJSON()?.prompt?.['7']),
  );
  await page.getByRole('button', { name: '만들기', exact: true }).click();
  const body = (await sent).postDataJSON();
  expect(body.front).toBe(true);
  expect(body.client_id).toMatch(/^comfymui-assist-/);
  expect(body.prompt['3'].inputs).toMatchObject({
    clip_name: 'Qwen/qwen3vl_4b.safetensors',
    type: 'krea2',
  });
  expect(body.prompt['3'].inputs.prompt).toContain('Request: 새벽 항구의 고요한 풍경');
  expect(body.prompt['2']).toBeUndefined();
  const graph = (await generated).postDataJSON().prompt;
  expect(JSON.stringify(graph)).toContain('Flux1.D/test-model.safetensors');
  expect(Object.values(graph).some((node: any) => node.class_type === 'LoadImage')).toBe(false);
  await expect(page.locator('#positive')).toHaveValue(
    'A detailed mock prompt about a quiet harbor at dawn.',
  );
  // The idea stays so it can be refined and written again.
  await expect(page.getByLabel('만들고 싶은 것')).toHaveValue('새벽 항구의 고요한 풍경');
  expect(errors).toEqual([]);
});

test('프롬프트를 쓰는 동안 다른 화면으로 가도 취소하지 않고 생성까지 보낸다', async ({ page }) => {
  await connect(page);
  await page.getByLabel('만들고 싶은 것').fill('새벽 항구의 고요한 풍경');
  // Hold the prompt helper until the create screen is gone.
  let left!: () => void;
  const away = new Promise<void>((resolve) => (left = resolve));
  await page.route('**/prompt', async (route) => {
    if (route.request().postDataJSON()?.prompt?.['3']?.class_type === 'ComfyMUIGPUTextGenerate')
      await away;
    await route.continue();
  });
  const cancels: string[] = [];
  page.on('request', (r) => {
    if (/\/cancel$|\/interrupt$/.test(r.url())) cancels.push(r.url());
  });
  const generated = page.waitForRequest(
    (r) => r.url().endsWith('/prompt') && Boolean(r.postDataJSON()?.prompt?.['7']),
  );
  await page.getByRole('button', { name: '만들기', exact: true }).click();
  await expect(page.getByText('프롬프트를 쓰고 생성 요청을 보내고 있어요')).toBeVisible();
  await page.getByRole('link', { name: '기록' }).first().click();
  await expect(page).toHaveURL(/\/gallery/);
  left();
  const graph = (await generated).postDataJSON().prompt;
  expect(JSON.stringify(graph)).toContain('A detailed mock prompt about a quiet harbor at dawn.');
  expect(cancels).toEqual([]);
  await page.getByRole('link', { name: '만들기' }).first().click();
  await expect(page.locator('#positive')).toHaveValue(
    'A detailed mock prompt about a quiet harbor at dawn.',
  );
  await expect(page.getByTestId('generate')).toBeEnabled();
});

test('Qwen 2.1을 선택한 상태에서 첨부한 사진을 편집 원본으로 생성한다', async ({ page }) => {
  await connect(page);
  await page
    .getByLabel('시작할 사진 선택')
    .setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: png(1200, 1600) });
  await expect(page.getByAltText('넣은 사진')).toBeVisible();
  // A photo over one megapixel is made at one megapixel with its aspect ratio.
  await expect(page.getByLabel('너비', { exact: true })).toHaveValue('886');
  await expect(page.getByLabel('높이', { exact: true })).toHaveValue('1182');
  await page.getByRole('combobox', { name: '모델 계열' }).selectOption('qwen21');
  await expect(page.getByRole('radiogroup', { name: '사진으로 할 일' })).toHaveCount(0);
  await page.getByLabel('만들고 싶은 것').fill('머리를 금발로');
  const helper = helperRequest(page);
  const generated = page.waitForRequest(
    (r) => r.url().endsWith('/prompt') && Boolean(r.postDataJSON()?.prompt?.['7']),
  );
  await page.getByRole('button', { name: '만들기', exact: true }).click();
  const assist = (await helper).postDataJSON();
  expect(assist.prompt['2'].inputs.image).toMatch(/\[input\]$/);
  expect(assist.prompt['3'].inputs.prompt).toContain('Requested change: 머리를 금발로');
  const body = (await generated).postDataJSON();
  expect(body.prompt['2'].class_type).toBe('TextEncodeQwenImage21');
  expect(body.prompt['2'].inputs.prompt).toBe(
    'Change the hair to platinum blonde; keep the face, pose and background.',
  );
  expect(body.prompt['50'].inputs.image).toBe(assist.prompt['2'].inputs.image);
  // The form keeps the limited size and only the submitted latent grid is aligned.
  expect(body.prompt['51'].inputs).toMatchObject({ width: 896, height: 1184 });
  await expect(page.getByRole('combobox', { name: '모델 계열' })).toHaveValue('qwen21');
  await expect(page.getByAltText('고칠 사진')).toBeVisible();
  await page.getByRole('button', { name: '사진 고치기 해제' }).click();
  await expect(page.getByAltText('고칠 사진')).toHaveCount(0);
});

test('LTX 모델과 사진으로 생성한 뒤 사진 없이 입력하면 신규 영상을 생성한다', async ({ page }) => {
  await connect(page);
  await page
    .getByLabel('시작할 사진 선택')
    .setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: png(600, 800) });
  await page.getByRole('combobox', { name: '모델 계열' }).selectOption('ltx2');
  const helper = helperRequest(page);
  await page.getByRole('button', { name: '만들기', exact: true }).click();
  expect((await helper).postDataJSON().prompt['3'].inputs.prompt).toContain(
    'first frame of a video',
  );
  await expect(page.locator('#positive')).toHaveValue(
    'She slowly turns toward the camera as the light flickers.',
  );
  await expect(page.getByRole('combobox', { name: '모델 계열' })).toHaveValue('ltx2');
  await expect(page.getByAltText('첫 프레임 이미지')).toBeVisible();
  await expect(page.getByLabel('너비', { exact: true })).toHaveValue('600');
  await expect(page.getByLabel('높이', { exact: true })).toHaveValue('800');
  await expect(page.getByTestId('generate')).toBeEnabled();
  await page.getByRole('button', { name: '사진 빼기' }).click();
  await page.getByLabel('만들고 싶은 것').fill('구름 위를 날아가는 새');
  const generated = page.waitForRequest(
    (r) =>
      r.url().endsWith('/prompt') && r.postDataJSON()?.prompt?.['18']?.class_type === 'SaveVideo',
  );
  await page.getByTestId('generate').click();
  const graph = (await generated).postDataJSON().prompt;
  expect(Object.values(graph).some((node: any) => node.class_type === 'LoadImage')).toBe(false);
  await expect(page.getByAltText('첫 프레임 이미지')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: '모델 계열' })).toHaveValue('ltx2');
});

test('고화질 마무리는 같은 생성 안에서 키우고 디테일을 다시 그린다', async ({ page }) => {
  await connect(page);
  await page.getByLabel('너비', { exact: true }).fill('768');
  await page.getByLabel('높이', { exact: true }).fill('1024');
  const finish = page.getByRole('checkbox', { name: /고화질 마무리/ });
  await expect(finish).toBeChecked();
  await expect(page.getByText(/1152×1536로 키우고/)).toHaveCount(0);
  await page.locator('summary').filter({ hasText: '프롬프트' }).click();
  await page.locator('#positive').fill('a quiet harbor at dawn');
  const submitted = page.waitForRequest(
    (r) => r.url().endsWith('/prompt') && Boolean(r.postDataJSON()?.prompt?.['7']),
  );
  await page.getByTestId('generate').click();
  const body = (await submitted).postDataJSON();
  expect(body.prompt['70'].inputs.model_name).toBe('4x-UltraSharp.pth');
  expect(body.prompt['72'].inputs).toMatchObject({ width: 1152, height: 1536 });
  expect(body.prompt['74'].inputs.denoise).toBe(0.35);
  expect(body.prompt['7'].inputs.images).toEqual(['75', 0]);
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });

  await finish.uncheck();
  await page.reload();
  await expect(page.getByRole('checkbox', { name: /고화질 마무리/ })).not.toBeChecked();
  const plain = page.waitForRequest(
    (r) => r.url().endsWith('/prompt') && Boolean(r.postDataJSON()?.prompt?.['7']),
  );
  await page.getByTestId('generate').click();
  const plainBody = (await plain).postDataJSON();
  expect(plainBody.prompt['70']).toBeUndefined();
  expect(plainBody.prompt['7'].inputs.images).toEqual(['6', 0]);
});
