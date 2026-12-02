import { test, expect, type Page } from '@playwright/test';
import { savedState } from './database';

test.beforeEach(async ({ request }) => {
  expect((await request.post('/api/state/reset')).ok()).toBe(true);
});

async function connect(page: Page) {
  await page.goto('/settings');
  await page.getByRole('button', { name: '저장하고 연결 확인' }).click();
  await expect(page.getByText('서버에 연결했어요')).toBeVisible();
  await page.goto('/create');
  await page.locator('summary').filter({ hasText: '프롬프트' }).click();
}

test('만들기에서 영상 계열을 고르면 같은 화면이 영상 설정으로 바뀌고 MP4를 만든다', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await connect(page);
  // The video screen is part of 만들기 now.
  await expect(
    page.getByRole('navigation', { name: '모바일 메뉴' }).getByRole('link', { name: '영상' }),
  ).toHaveCount(0);

  await page.getByRole('combobox', { name: '모델 계열' }).selectOption({ label: 'LTX 2.5 (1)' });
  await expect(page.getByRole('combobox', { name: '모델', exact: true })).toHaveValue(
    'UNETLoader:LTX 2.5/REDGraft-ltx25-sulphur2-int8-convrot-ComfyMCP.safetensors',
  );
  await expect(page.getByRole('heading', { name: '상세 설정' })).toBeVisible();
  await expect(page.getByText('아직 생성한 영상이 없어요')).toBeVisible();
  // The portrait image default becomes a portrait HD video.
  await expect(page.getByLabel('너비', { exact: true })).toHaveValue('720');
  await expect(page.getByLabel('높이', { exact: true })).toHaveValue('1280');
  await page.getByRole('combobox', { name: '비율' }).selectOption({ label: 'HD 가로 (16:9)' });
  await page.getByLabel('길이 (초)', { exact: true }).fill('10');
  await expect(page.getByText('241프레임, 약 10.04초')).toBeVisible();
  await expect(page.getByLabel('MP4에 오디오 포함')).toBeChecked();

  await expect(page.getByLabel('Steps', { exact: true })).toHaveValue('8');
  await expect(page.getByRole('combobox', { name: 'Sampler' })).toHaveValue('euler_ancestral');
  await expect(page.getByRole('combobox', { name: 'Scheduler' })).toHaveCount(0);
  // Other step counts leave the distilled schedule, so the create screen warns.
  await page.getByLabel('Steps', { exact: true }).fill('11');
  await expect(page.getByText(/Steps 11은 증류 모델 전용 스케줄을 쓰지 않아/)).toBeVisible();
  await page.getByRole('button', { name: '8스텝으로 되돌리기' }).click();
  await expect(page.getByText(/증류 모델 전용 스케줄을 쓰지 않아/)).toHaveCount(0);

  await page.locator('#positive').fill('waves roll toward the shore');
  const submitted = page.waitForRequest(
    (r) => r.url().endsWith('/prompt') && r.method() === 'POST',
  );
  await page.getByTestId('generate').click();
  const body = (await submitted).postDataJSON();
  expect(body.prompt['18'].class_type).toBe('SaveVideo');
  expect(body.prompt['18'].inputs.filename_prefix).toMatch(/^video\/ComfyMUI_/);
  expect(body.prompt['8'].inputs).toMatchObject({ width: 1280, height: 736, length: 241 });
  expect(body.prompt['22'].inputs).toMatchObject({ width: 1280, height: 720 });
  expect(body.prompt['11'].inputs.sampler_name).toBe('euler_ancestral');
  expect(body.prompt_id).toBeTruthy();

  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('link', { name: 'MP4 저장' })).toHaveAttribute('href', /\.mp4/);
  await expect(page.getByLabel('생성한 영상')).toBeVisible();
  await expect(page.getByRole('button', { name: '업스케일' })).toHaveCount(0);

  // Image families show image results only.
  await page.getByRole('combobox', { name: '모델 계열' }).selectOption('flux');
  await expect(page.getByRole('heading', { name: '상세 설정' })).toBeVisible();
  await expect(page.getByText('아직 생성한 이미지가 없어요')).toBeVisible();
  await expect(page.getByLabel('너비', { exact: true })).toHaveValue('1024');

  await page.goto('/video');
  await expect(page).toHaveURL(/\/create$/);
  expect(errors).toEqual([]);
});

test('이미지 결과의 영상으로 만들기는 첫 프레임과 영상 계열을 만들기 화면에 설정한다', async ({
  page,
}) => {
  await connect(page);
  await page
    .getByRole('combobox', { name: '모델', exact: true })
    .selectOption({ label: 'Flux1.D/test-model.safetensors' });
  await page.locator('#positive').fill('a quiet harbor at dawn');
  await page.getByTestId('generate').click();
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });
  await page.locator('#positive').fill('a different scene');

  await page.getByRole('link', { name: '영상으로 만들기' }).click();
  await expect(page).toHaveURL(/\/create$/);
  await expect(page.getByRole('combobox', { name: '모델 계열' })).toHaveValue('ltx2');
  await expect(page.getByRole('heading', { name: '상세 설정' })).toBeVisible();
  await expect(page.getByAltText('첫 프레임 이미지')).toBeVisible();
  // The image prompt comes along, even after the prompt was changed.
  await expect(page.locator('#positive')).toHaveValue('a quiet harbor at dawn');
  await expect(page.getByRole('spinbutton', { name: '첫 프레임 강도' })).toHaveValue('1');
  // The clip keeps the 768×1024 image size.
  await expect(page.getByLabel('너비', { exact: true })).toHaveValue('768');
  await expect(page.getByLabel('높이', { exact: true })).toHaveValue('1024');

  // Person lock pins the first frame again at the middle and the end.
  await page.getByLabel('인물 고정').check();
  await expect(page.getByRole('spinbutton', { name: '인물 고정 강도' })).toHaveValue('0.45');
  // Closing a real file dialog focuses the window, which re-checks the server, right
  // before the change event. The upload must not be refused as disconnected.
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="인물 기준 이미지 선택"]',
    )!;
    const files = new DataTransfer();
    files.items.add(
      new File([new Uint8Array([137, 80, 78, 71])], 'ref.png', { type: 'image/png' }),
    );
    input.files = files.files;
    window.dispatchEvent(new Event('focus'));
    setTimeout(() => input.dispatchEvent(new Event('change', { bubbles: true })), 0);
  });
  await expect(page.getByAltText('인물 기준 이미지')).toBeVisible();
  await expect(page.getByText('ComfyUI 서버 연결을 확인해 주세요')).toHaveCount(0);
  await page.getByRole('button', { name: '인물 기준 이미지 해제' }).click();
  const submitted = page.waitForRequest(
    (r) => r.url().endsWith('/prompt') && r.method() === 'POST',
  );
  await page.getByTestId('generate').click();
  const body = (await submitted).postDataJSON();
  expect(body.prompt['19'].inputs.image).toMatch(/^mock-.*\.png \[output\]$/);
  expect(body.prompt['21'].inputs.strength).toBe(1);
  expect(body.prompt['42']).toMatchObject({
    class_type: 'LTXVAddGuide',
    inputs: { strength: 0.45 },
  });
  expect(body.prompt['43'].inputs.frame_idx).toBe(-1);
  expect(body.prompt['15'].inputs.samples).toEqual(['45', 2]);

  await page.getByRole('button', { name: '첫 프레임 해제' }).click();
  await expect(page.getByAltText('첫 프레임 이미지')).toHaveCount(0);
  await expect(page.getByAltText('넣은 사진')).toHaveCount(0);
});

test('영상 생성본은 기록에 표시되고 상세 보기, 필터와 삭제를 이미지와 같이 사용한다', async ({
  page,
}) => {
  await connect(page);
  await page.getByRole('combobox', { name: '모델 계열' }).selectOption({ label: 'LTX 2.5 (1)' });
  await page.locator('#positive').fill('lanterns drift over a lake');
  await page.getByTestId('generate').click();
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });

  await page
    .getByRole('navigation', { name: '모바일 메뉴' })
    .getByRole('link', { name: '기록', exact: true })
    .click();
  // The output folder is shared by the tests, so the card is found by its prompt.
  const card = page
    .getByRole('article')
    .filter({ has: page.getByLabel('lanterns drift over a lake') });
  await expect(card).toHaveCount(1);
  await expect(card.getByText('영상', { exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: '대표 이미지로 설정' })).toHaveCount(0);

  await page.getByRole('combobox', { name: '모델 계열 필터' }).selectOption('ltx2');
  await expect(card).toHaveCount(1);
  // Only videos remain under the LTX 2.5 filter.
  await expect(page.getByRole('article').filter({ hasNotText: '영상' })).toHaveCount(0);

  await card.getByRole('button', { name: '완료 영상 상세 보기' }).click();
  const dialog = page.getByRole('dialog', { name: '생성 기록' });
  await expect(dialog.getByLabel('생성한 영상')).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'MP4 저장' })).toHaveAttribute('href', /\.mp4/);
  await expect(dialog.getByText('lanterns drift over a lake')).toBeVisible();
  await dialog.getByRole('button', { name: '기록 삭제' }).click();
  await expect(page.getByRole('dialog', { name: '영상을 삭제할까요?' })).toBeVisible();
  await page.getByRole('button', { name: '파일 삭제' }).click();
  await expect(card).toHaveCount(0);
});

test('기록의 이미지에서 영상으로 만들기를 누르면 사진을 첨부하고 프롬프트를 함께 넘긴다', async ({
  page,
}) => {
  await connect(page);
  await page
    .getByRole('combobox', { name: '모델', exact: true })
    .selectOption({ label: 'Flux1.D/test-model.safetensors' });
  await page.locator('#positive').fill('a lighthouse in morning fog');
  await page.getByTestId('generate').click();
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });
  await page.locator('#positive').fill('an unrelated prompt');
  const oldPhoto = await page.evaluate(() => document.createElement('canvas').toDataURL());
  await page.getByLabel('시작할 사진 선택').setInputFiles({
    name: 'other.png',
    mimeType: 'image/png',
    buffer: Buffer.from(oldPhoto.split(',')[1], 'base64'),
  });
  await expect
    .poll(() => savedState(page, 'cm-create-attachment'))
    .toMatchObject({ name: 'other.png' });

  await page
    .getByRole('navigation', { name: '모바일 메뉴' })
    .getByRole('link', { name: '기록', exact: true })
    .click();
  await page
    .getByRole('article')
    .filter({ has: page.getByAltText('a lighthouse in morning fog') })
    .first()
    .getByRole('button', { name: '완료 이미지 상세 보기' })
    .click();
  await page
    .getByRole('dialog', { name: '생성 기록' })
    .getByRole('link', { name: '영상으로 만들기' })
    .click();
  await expect(page).toHaveURL(/\/create$/);
  await expect(page.getByRole('combobox', { name: '모델 계열' })).toHaveValue('ltx2');
  await expect(page.locator('#positive')).toHaveValue('a lighthouse in morning fog');
  const attachment = page.getByAltText('넣은 사진');
  const firstFrame = page.getByAltText('첫 프레임 이미지');
  await expect(firstFrame).toBeVisible();
  const url = (await firstFrame.getAttribute('src'))!;
  await expect(attachment).toHaveAttribute('src', url);
  await expect
    .poll(() => attachment.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  await expect.poll(() => savedState(page, 'cm-create-attachment')).toBeNull();
  await page.reload();
  await expect(attachment).toHaveAttribute('src', url);
  const expand = page.getByRole('button', { name: '첨부한 사진 크게 보기' });
  await expand.press('Enter');
  await expect(page.getByAltText('첨부한 사진 확대')).toHaveAttribute('src', url);
  await page.keyboard.press('Escape');
  await expect(expand).toBeFocused();

  const strength = page.getByRole('spinbutton', { name: '첫 프레임 강도' });
  await strength.fill('0.7');
  await strength.blur();
  await page.getByLabel('만들고 싶은 것').fill('안개가 걷히고 카메라가 등대로 다가가요');
  const assist = page.waitForRequest(
    (r) =>
      r.url().endsWith('/prompt') &&
      r.postDataJSON()?.prompt?.['3']?.class_type === 'ComfyMUIGPUTextGenerate',
  );
  const submitted = page.waitForRequest(
    (r) =>
      r.url().endsWith('/prompt') && r.postDataJSON()?.prompt?.['18']?.class_type === 'SaveVideo',
  );
  await page.getByTestId('generate').click();
  const image = (await assist).postDataJSON().prompt['2'].inputs.image;
  const filename = new URL(url, page.url()).searchParams.get('filename');
  expect(image).toBe(`${filename} [output]`);
  const workflow = (await submitted).postDataJSON().prompt;
  expect(workflow['19'].inputs.image).toBe(image);
  expect(workflow['21'].inputs.strength).toBe(0.7);
  await expect(attachment).toHaveAttribute('src', url);
  await page.getByRole('button', { name: '사진 빼기' }).click();
  await expect(attachment).toHaveCount(0);
  await expect(firstFrame).toHaveCount(0);
});

test('업스케일한 이미지로 영상을 만들면 업스케일 전 원본 크기를 쓴다', async ({ page }) => {
  await connect(page);
  await page
    .getByRole('combobox', { name: '모델', exact: true })
    .selectOption({ label: 'Flux1.D/test-model.safetensors' });
  await page.getByRole('combobox', { name: '비율' }).selectOption({ label: '와이드 (16:9)' });
  await page.locator('#positive').fill('a train crossing a bridge');
  await page.getByTestId('generate').click();
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });

  await page.getByRole('button', { name: '업스케일', exact: true }).click();
  await page.getByLabel('업스케일 모델', { exact: true }).selectOption('4x-UltraSharp.pth');
  await page.getByRole('radio', { name: '2x', exact: true }).click();
  await page.getByRole('radio', { name: '끄기', exact: true }).click();
  await page.getByRole('button', { name: '업스케일 시작', exact: true }).click();
  await expect(page.getByText('업스케일 1024 × 576 → 2048 × 1152')).toBeVisible();
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });

  await page.getByRole('link', { name: '영상으로 만들기' }).click();
  await expect(page.getByRole('combobox', { name: '모델 계열' })).toHaveValue('ltx2');
  await expect(page.getByLabel('너비', { exact: true })).toHaveValue('1024');
  await expect(page.getByLabel('높이', { exact: true })).toHaveValue('576');
  await expect(page.locator('#positive')).toHaveValue('a train crossing a bridge');
});
