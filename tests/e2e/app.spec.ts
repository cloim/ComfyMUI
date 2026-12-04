import { savedState } from './database';
import { test, expect, type Page } from '@playwright/test';
// Shared settings live in the app server's SQLite database; each test starts empty.
test.beforeEach(async ({ request }) => {
  expect((await request.post('/api/state/reset')).ok()).toBe(true);
});
const textToImage = 'Mock/Text to Image.json';
const scene = (page: Page) => page.getByRole('textbox', { name: 'Scene', exact: true });
const generate = (page: Page) => page.getByTestId('workflow-generate');
// Connects, opens the text to image workflow and types its prompt directly.
async function connect(page: Page, workflow = 'Text to Image') {
  await page.goto('/settings');
  await page.getByRole('button', { name: '저장하고 연결 확인' }).click();
  await expect(page.getByText('서버에 연결했어요')).toBeVisible();
  await expect(page.getByRole('link', { name: /ComfyUI 연결 문서/ })).toHaveCount(0);
  await page.goto('/create');
  await page.getByRole('combobox', { name: 'ComfyUI 워크플로' }).selectOption({ label: workflow });
  const direct = page.getByRole('button', { name: '프롬프트 직접 쓰기' });
  await expect(direct.or(scene(page))).toBeVisible();
  if (await direct.isVisible()) await direct.click();
}
test('menus lead to the workflow screen and old addresses open it', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await connect(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('만들기');
  const menu = page.getByRole('navigation', { name: '모바일 메뉴' });
  await expect(menu.getByRole('link')).toHaveText(['만들기', '모델', '기록', '설정']);
  // The model presets are gone; their old addresses open the create screen.
  await expect(page.getByRole('radio', { name: '새 이미지' })).toHaveCount(0);
  for (const path of ['/presets', '/video']) {
    await page.goto(path);
    await expect(page).toHaveURL(/create$/);
  }
  await page.goto('/models?tab=profiles');
  await expect(page.getByRole('tab')).toHaveText(['Checkpoints', 'LoRA']);
  await expect(page.getByRole('tab', { name: 'Checkpoints' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.goto('/create');
  await expect(page.getByText('아직 생성한 이미지가 없어요')).toBeVisible();
  await page.setViewportSize({ width: 325, height: 667 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
test('server validation errors and queued-only cancellation', async ({ page }) => {
  await connect(page);
  await scene(page).fill('reject');
  await generate(page).click();
  await expect(page.getByText('생성을 다시 확인해 주세요', { exact: true })).toBeVisible();
  await expect(page.getByText(/테스트 모델 검증 실패 \(400\)/).first()).toBeVisible();
  await scene(page).fill('slow');
  await generate(page).click();
  await expect(page.getByRole('button', { name: '대기 취소', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '대기 취소', exact: true }).click();
  await expect(page.getByText('생성 취소됨', { exact: true })).toBeVisible();
});
test('pending jobs resume after reload, execution errors recover and cross-origin calls are rejected', async ({
  page,
  request,
}) => {
  await connect(page);
  await scene(page).fill('slow');
  await generate(page).click();
  await expect(page.getByRole('button', { name: '대기 취소', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: '대기 취소', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '대기 취소', exact: true }).click();
  await expect(page.getByText('생성 취소됨', { exact: true })).toBeVisible();
  await scene(page).fill('execution-error');
  await generate(page).click();
  await expect(page.getByText('생성을 다시 확인해 주세요', { exact: true })).toBeVisible({
    timeout: 10000,
  });
  await expect(page.getByText(/mock out of memory/).first()).toBeVisible();
  await expect(generate(page)).toBeEnabled();
  const rejected = await request.post('/comfy/prompt', {
    headers: { Origin: 'https://example.com' },
    data: {},
  });
  expect(rejected.status()).toBe(403);
});
test('DB 연결을 기다리는 동안 기본값을 저장하지 않고 복구 후 기존 입력을 불러온다', async ({
  page,
  request,
}) => {
  await connect(page);
  await scene(page).fill('서버의 저장 입력');
  const saved = async () =>
    (await (await request.get('/api/state')).json()).entries['cm-workflow-inputs']?.value[
      textToImage
    ]?.values['2#text'];
  await expect.poll(saved).toBe('서버의 저장 입력');
  await page.route('**/api/state', (route) => route.abort('internetdisconnected'));
  await page.reload();
  await expect(page.getByText('연결이 복구되면 저장된 상태를 다시 불러옵니다.')).toBeVisible();
  expect(await saved()).toBe('서버의 저장 입력');
  await page.unroute('**/api/state');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(scene(page)).toHaveValue('서버의 저장 입력');
});
test('click image surface opens fullscreen viewer with zoom controls, pinch ready, and closes cleanly', async ({
  page,
}) => {
  await connect(page);
  await generate(page).click();
  await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 10000 });

  // 독립 확장 버튼 래퍼가 없는지 확인
  const expandIconWrapper = page.locator('.absolute.right-3.top-3.rounded-xl.bg-white\\/90');
  await expect(expandIconWrapper).toHaveCount(0);

  // 이미지 영역 클릭
  const imageSurface = page.getByRole('button', { name: '이미지 크게 보기' });
  await expect(imageSurface).toBeVisible();
  await imageSurface.click();

  // 바텀시트가 아닌 풀스크린 다이얼로그 뷰어 열림 확인
  const viewer = page.getByRole('dialog', { name: '이미지 전체 화면 뷰어' });
  await expect(viewer).toBeVisible();
  await expect(viewer).toHaveClass(/fixed inset-0/);

  // 닫기 버튼 표시 확인
  const closeBtn = viewer.getByRole('button', { name: '닫기' });
  await expect(closeBtn).toBeVisible();

  // 확대 및 배율 리셋 확인
  const zoomInBtn = viewer.getByRole('button', { name: '확대' });
  await zoomInBtn.click();
  const resetChip = viewer.getByRole('button', { name: '확대 초기화' });
  await expect(resetChip).toBeVisible();
  await resetChip.click();
  await expect(resetChip).toHaveCount(0);

  // ESC 키로 닫기
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
});
test('LoRA manager browses, updates metadata, adds to the workflow, and downloads from CivitAI', async ({
  page,
}) => {
  await connect(page, 'LoRA switch');
  await page.goto('/loras');

  await expect(page.getByRole('heading', { name: 'Flux Soft Portrait LoRA' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Krea2 Editorial Style' })).toBeVisible();

  // 업데이트 확인 실행
  await page.getByRole('button', { name: '업데이트 확인' }).click();
  await expect(page.getByText(/새 버전이 있어요/)).toBeVisible();

  // 제거한 필터와 체크박스가 남아 있지 않은지 확인
  await expect(page.getByLabel('베이스 모델 필터', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('정렬 기준', { exact: true })).toHaveCount(0);
  await expect(page.getByText('적용 시 트리거 워드 자동 추가')).toHaveCount(0);

  // 상태 드롭다운에서 즐겨찾기만 표시
  await page.getByLabel('상태 필터', { exact: true }).selectOption('favorites');
  await expect(page.getByRole('heading', { name: 'Flux Soft Portrait LoRA' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Krea2 Editorial Style' })).toHaveCount(0);
  await page.getByLabel('상태 필터', { exact: true }).selectOption('all');

  // 태그 멀티 셀렉트 드롭다운에서 #editorial 필터링
  await page.getByRole('button', { name: '태그 필터' }).click();
  const tagList = page.getByRole('listbox', { name: '태그 필터 목록' });
  await expect(tagList).toBeVisible();
  await tagList.getByRole('option', { name: /#editorial/ }).click();
  await expect(page.getByRole('heading', { name: 'Krea2 Editorial Style' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Flux Soft Portrait LoRA' })).toHaveCount(0);

  // 드롭다운의 선택 해제로 태그 필터 해제 후 Escape로 닫기
  await page.getByRole('button', { name: '선택 해제' }).click();
  await page.keyboard.press('Escape');
  await expect(tagList).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Flux Soft Portrait LoRA' })).toBeVisible();

  // 페이징 버튼(이전/다음)이 존재하지 않는지 확인
  await expect(page.getByRole('button', { name: '이전', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '다음', exact: true })).toHaveCount(0);

  // 목록 끝 안내 문구는 표시하지 않음
  await expect(page.getByText(/모든 LoRA\(\d+개\)/)).toHaveCount(0);

  // 상세 모달 열기, 예시 이미지 확인 및 원격 버전 조회
  await page.getByRole('heading', { name: 'Flux Soft Portrait LoRA' }).click();
  const detailDialog = page.getByRole('dialog');
  await expect(detailDialog).toBeVisible();
  const loraGallery = detailDialog.getByRole('region', { name: '예시 이미지' });
  await expect(loraGallery.getByRole('button', { name: /크게 보기$/ })).toHaveCount(2);
  await loraGallery.getByRole('button', { name: '예시 이미지 1 크게 보기' }).click();
  await expect(
    page
      .getByRole('dialog', { name: '예시 이미지 1 / 3' })
      .getByText('loras studio portrait, soft key light, 85mm'),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  const loraDefault = loraGallery.getByRole('checkbox', {
    name: '예시 이미지 1 기본 이미지로 설정',
  });
  await loraDefault.click();
  await expect(loraDefault).toHaveAttribute('aria-checked', 'true');
  await detailDialog.getByRole('button', { name: '원격 버전 조회' }).click();
  await expect(detailDialog.getByText('v2.0 HD')).toBeVisible();

  // 만들기에서 고른 워크플로의 LoRA 뒤에 이어 붙인다
  await detailDialog.getByRole('button', { name: '워크플로에 추가하고 만들기로' }).click();
  await expect(page).toHaveURL(/\/create$/);
  await expect
    .poll(() =>
      savedState(page, 'cm-workflow-inputs').then((value) => value['Mock/LoRA switch.json']?.loras),
    )
    .toEqual([{ name: 'Flux1.D/soft.safetensors', strength: expect.any(Number) }]);
  // The workflow's LoRA is switched off, so the added one waits for it.
  await expect(
    page.getByText(/추가한 LoRA 1개는 워크플로의 LoRA 노드가 실행될 때만/),
  ).toBeVisible();

  // 다시 LoRA 화면에서 CivitAI 다운로드 수행
  await page.goto('/loras');
  await expect(page.getByRole('button', { name: '추가됨' })).toHaveCount(1);
  await page.getByRole('button', { name: 'CivitAI 다운로드' }).click();
  const dlDialog = page.getByRole('dialog');
  await dlDialog
    .getByLabel('CivitAI AIR 코드', { exact: true })
    .fill('urn:air:flux1:lora:civitai:840370@990500');
  await dlDialog.getByRole('button', { name: 'CivitAI 조회' }).click();
  await expect(dlDialog.getByLabel('다운로드할 버전 선택')).toBeVisible();
  await dlDialog.getByRole('button', { name: '선택 버전 다운로드' }).click();

  await expect(
    page.getByRole('heading', { name: /Flux Soft Portrait v2 \(990500\)/ }),
  ).toBeVisible();
});
test('settings tabs and word breaks at 325px', async ({ page }) => {
  await page.goto('/create');
  await page
    .getByRole('navigation', { name: '모바일 메뉴' })
    .getByRole('link', { name: '설정', exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('설정');
  await expect(page.getByRole('tab')).toHaveCount(3);
  await expect(page.getByRole('tab', { name: 'AI 텍스트 모델', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: '기본 프롬프트 설정' })).toHaveCount(0);
  const connTab = page.getByRole('tab', { name: '연결 설정', exact: true });
  const appTab = page.getByRole('tab', { name: '앱 및 알림', exact: true });
  await expect(connTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'ComfyUI 연결' })).toBeVisible();
  await appTab.click();
  await expect(appTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: '앱 설치와 업데이트' })).toBeVisible();

  // 325px 뷰포트에서 어절 분절 0건 및 가로 넘침 없음 확인
  await page.setViewportSize({ width: 325, height: 667 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  const splitWords = await page.evaluate(() => {
    const bad: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode,
        parent = node.parentElement;
      if (!parent || parent.closest('.sr-only, script, style') || !parent.getClientRects().length)
        continue;
      for (const match of (node.textContent || '').matchAll(/[가-힣]{2,}/g)) {
        const range = document.createRange();
        range.setStart(node, match.index!);
        range.setEnd(node, match.index! + match[0].length);
        if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1)
          bad.push(match[0]);
      }
    }
    return bad;
  });
  expect(splitWords).toEqual([]);
});
test('Model manager browses checkpoints and diffusion models, filters, and downloads from CivitAI', async ({
  page,
}) => {
  await connect(page);
  await page.goto('/models');

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('모델');
  await expect(page.getByRole('heading', { name: 'Flux Studio Checkpoint FP8' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Krea2 Turbo 8-Step Diffusion' })).toBeVisible();

  // 업데이트 확인 실행
  await page.getByRole('button', { name: '업데이트 확인' }).click();
  await expect(page.getByText(/새 버전이 있어요/)).toBeVisible();

  // 민감 프리뷰 표시는 필터 끝의 아이콘 토글 버튼
  const nsfwToggle = page.getByRole('button', { name: '민감 프리뷰 표시', exact: true });
  await expect(nsfwToggle).toHaveAttribute('aria-pressed', 'false');
  const tagBox = await page.getByRole('button', { name: '태그 필터' }).boundingBox();
  const toggleBox = await nsfwToggle.boundingBox();
  expect(toggleBox!.x).toBeGreaterThan(tagBox!.x + tagBox!.width);
  expect(Math.abs(toggleBox!.y - tagBox!.y)).toBeLessThanOrEqual(2);
  await nsfwToggle.click();
  await expect(nsfwToggle).toHaveAttribute('aria-pressed', 'true');
  await nsfwToggle.click();

  // 제거한 필터가 남아 있지 않은지 확인
  for (const label of ['모델 유형 필터', '베이스 모델 필터', '정렬 기준']) {
    await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
  }

  // 상태 드롭다운에서 즐겨찾기만 표시
  await page.getByLabel('상태 필터', { exact: true }).selectOption('favorites');
  await expect(page.getByRole('heading', { name: 'Flux Studio Checkpoint FP8' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Krea2 Turbo 8-Step Diffusion' })).toHaveCount(0);
  await page.getByLabel('상태 필터', { exact: true }).selectOption('all');

  // 태그 멀티 셀렉트 드롭다운에서 #krea2 필터링
  await page.getByRole('button', { name: '태그 필터' }).click();
  const tagList = page.getByRole('listbox', { name: '태그 필터 목록' });
  await tagList.getByRole('option', { name: /#krea2/ }).click();
  await expect(page.getByRole('heading', { name: 'Krea2 Turbo 8-Step Diffusion' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Flux Studio Checkpoint FP8' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '태그 필터' })).toContainText('#krea2');

  // 같은 항목을 다시 눌러 해제
  await tagList.getByRole('option', { name: /#krea2/ }).click();
  await expect(page.getByRole('heading', { name: 'Flux Studio Checkpoint FP8' })).toBeVisible();
  await page.keyboard.press('Escape');

  // 상세 모달 열기와 원격 버전 조회. 모델은 워크플로에서 고르므로 생성 적용은 없다
  await page.getByRole('heading', { name: 'Krea2 Turbo 8-Step Diffusion' }).click();
  const detailDialog = page.getByRole('dialog');
  await expect(detailDialog).toBeVisible();

  // CivitAI 예시 이미지: 원본 비율 그대로, 민감한 이미지는 가림, 누르면 생성 정보와 함께 크게 보기
  const gallery = detailDialog.getByRole('region', { name: '예시 이미지' });
  const first = gallery.getByRole('button', { name: '예시 이미지 1 크게 보기' });
  await expect(first).toBeVisible();
  const firstBox = await first.boundingBox();
  expect(firstBox!.height / firstBox!.width).toBeCloseTo(1216 / 832, 1);
  const sensitive = gallery.getByRole('button', { name: '예시 이미지 3 민감한 이미지 보기' });
  await expect(sensitive).toBeVisible();
  await sensitive.click();
  await expect(gallery.getByRole('button', { name: '예시 이미지 3 크게 보기' })).toBeVisible();
  await first.click();
  const viewer = page.getByRole('dialog', { name: '예시 이미지 1 / 3' });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByText('checkpoints studio portrait, soft key light, 85mm')).toBeVisible();
  await expect(viewer.getByText('flux-studio')).toBeVisible();
  await expect(viewer.getByText('777', { exact: true })).toBeVisible();
  await expect(viewer.getByText('832 × 1216')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  const second = page.getByRole('dialog', { name: '예시 이미지 2 / 3' });
  await expect(second.getByText('이 이미지에는 작성자가 남긴 생성 정보가 없어요')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: /^예시 이미지/ })).toHaveCount(0);
  await expect(detailDialog).toBeVisible();

  // 예시 이미지 좌하단 체크박스로 카드 기본 이미지 교체
  const makeDefault = gallery.getByRole('checkbox', {
    name: '예시 이미지 2 기본 이미지로 설정',
  });
  await expect(makeDefault).toHaveAttribute('aria-checked', 'false');
  const defaultBox = await makeDefault.boundingBox();
  const secondCard = await gallery
    .getByRole('button', { name: '예시 이미지 2 크게 보기' })
    .boundingBox();
  expect(defaultBox!.x - secondCard!.x).toBeLessThan(16);
  expect(secondCard!.y + secondCard!.height - (defaultBox!.y + defaultBox!.height)).toBeLessThan(
    16,
  );
  await makeDefault.click();
  await expect(makeDefault).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('기본 이미지로 설정했어요')).toBeVisible();
  await expect(page.locator('img[src*="path=example-2.svg&v="]')).toHaveCount(1);

  await detailDialog.getByRole('button', { name: '원격 버전 조회' }).click();
  await expect(detailDialog.getByText('v3.0 Studio FP8')).toBeVisible();

  await expect(detailDialog.getByRole('button', { name: '적용 후 생성 화면으로' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '생성 적용' })).toHaveCount(0);

  // 다시 모델 화면으로 이동하여 CivitAI 모델 다운로드 수행
  await page.goto('/models');
  await page.getByRole('button', { name: 'CivitAI 다운로드' }).click();
  const dlDialog = page.getByRole('dialog');
  await dlDialog
    .getByLabel('CivitAI AIR 코드', { exact: true })
    .fill('urn:air:flux1:checkpoint:civitai:705606@992100+5501');
  await dlDialog.getByRole('button', { name: 'CivitAI 조회' }).click();
  await expect(dlDialog.getByLabel('다운로드할 버전 선택')).toBeVisible();
  await dlDialog.getByRole('button', { name: '선택 버전 다운로드' }).click();

  await expect(
    page.getByRole('heading', { name: /Flux Studio Checkpoint v3 \(992100\) file 5501/ }),
  ).toBeVisible();
});
test('sidebar cleanup and single-line gallery filters', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await connect(page);
  // 1. 사이드바 문구 제거와 연결 상태가 브랜딩 오른쪽에 있는지 확인
  const sidebar = page.getByRole('complementary');
  const badge = sidebar.getByRole('link', { name: '연결됨', exact: true });
  const brandBox = await sidebar.getByRole('link', { name: 'ComfyMUI 홈' }).boundingBox();
  const badgeBox = await badge.boundingBox();
  expect(badgeBox!.x).toBeGreaterThan(brandBox!.x + brandBox!.width);
  expect(
    Math.abs(badgeBox!.y + badgeBox!.height / 2 - (brandBox!.y + brandBox!.height / 2)),
  ).toBeLessThanOrEqual(2);
  await expect(page.getByRole('banner').getByRole('link', { name: '연결됨' })).toBeHidden();
  await expect(page.getByText('연결 관리')).toHaveCount(0);
  await expect(page.getByText('상상을 위한, 가벼운 작업실')).toHaveCount(0);
  // 기록 화면 넓은 화면에서 모델/LoRA 드롭다운 한줄 표시 확인
  await page.goto('/gallery');
  await expect(page.getByRole('button', { name: '즐겨찾기', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '전체 상태', exact: true })).toHaveCount(0);
  const favBtnBox = await page.getByLabel('모델 계열 필터', { exact: true }).boundingBox();
  const loraSelectBox = await page.getByLabel('LoRA 필터', { exact: true }).boundingBox();
  expect(favBtnBox).not.toBeNull();
  expect(loraSelectBox).not.toBeNull();
  expect(Math.abs(favBtnBox!.y - loraSelectBox!.y)).toBeLessThanOrEqual(2);
});
test('gallery lists the ComfyUI output folder and deleting removes the file', async ({ page }) => {
  await connect(page);
  type GalleryFile = {
    filename: string;
    subfolder: string;
    settings?: { positive?: string; seed?: number };
    summary?: { positive?: string };
  };
  const gallery = async () =>
    ((await (await page.request.get('/api/gallery')).json()) as { items: GalleryFile[] }).items;

  // 앱으로 2장을 만든다 (다른 테스트가 만든 파일은 기준 목록으로 제외)
  const baseline = new Set((await gallery()).map((f) => f.filename));
  const prompt = scene(page);
  await prompt.fill('갤러리 동기화 확인용 장면');
  // Each file appears when the app reads the finished job, so waiting for it per run keeps
  // the second job from being left running (the first run's 완료 text is still visible).
  for (let i = 0; i < 2; i++) {
    await generate(page).click();
    await expect
      .poll(async () => (await gallery()).filter((f) => !baseline.has(f.filename)).length, {
        timeout: 15000,
      })
      .toBe(i + 1);
    await expect(page.getByText('생성 완료', { exact: true })).toBeVisible({ timeout: 15000 });
  }
  const created = (await gallery()).filter((f) => !baseline.has(f.filename));
  // 앱 설정이 PNG에 저장되고 워크플로 요약도 읽힌다
  expect(created[0].settings).toMatchObject({
    positive: '갤러리 동기화 확인용 장면',
    workflowName: textToImage,
  });
  expect(created[0].summary?.positive).toBe('갤러리 동기화 확인용 장면');

  await page.goto('/gallery');
  const total = (await gallery()).length;
  const deleteButtons = page.getByRole('button', { name: '기록 삭제', exact: true });
  await expect(deleteButtons).toHaveCount(total);
  await expect(page.getByRole('button', { name: '즐겨찾기 등록' })).toHaveCount(0);

  // 검색과 필터는 한 줄, 다중 선택 버튼 대신 이미지마다 체크박스
  const searchBox = await page.getByLabel('기록 검색', { exact: true }).boundingBox();
  const loraBox = await page.getByLabel('LoRA 필터', { exact: true }).boundingBox();
  expect(Math.abs(searchBox!.y - loraBox!.y)).toBeLessThanOrEqual(2);
  // 개수는 넓은 화면에서 필터와 같은 줄 끝, 모바일에서는 다음 줄 오른쪽
  await page.setViewportSize({ width: 1280, height: 900 });
  const count = page.getByText(`표시 ${total} / ${total}개`, { exact: true });
  const wideLora = await page.getByLabel('LoRA 필터', { exact: true }).boundingBox();
  const countBox = await count.boundingBox();
  expect(countBox!.x).toBeGreaterThan(wideLora!.x + wideLora!.width);
  expect(
    Math.abs(countBox!.y + countBox!.height / 2 - (wideLora!.y + wideLora!.height / 2)),
  ).toBeLessThanOrEqual(3);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: '다중 선택', exact: true })).toHaveCount(0);
  const checks = page.getByRole('checkbox', { name: '이미지 선택' });
  await expect(checks).toHaveCount(total);
  await checks.nth(0).click();
  await expect(checks.nth(0)).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('1개 선택', { exact: true })).toBeVisible();
  await expect(deleteButtons).toHaveCount(0);
  await page.getByRole('button', { name: '선택 해제', exact: true }).first().click();
  await expect(page.getByText('1개 선택', { exact: true })).toHaveCount(0);
  await expect(deleteButtons).toHaveCount(total);

  // 앱 밖에서 파일이 지워지면 다시 불러올 때 목록에서 빠진다
  const removed = await page.request.post('/api/outputs/delete', {
    data: { files: [{ filename: created[0].filename, subfolder: '', type: 'output' }] },
  });
  expect((await removed.json()).deleted).toEqual([created[0].filename]);
  await page.reload();
  await expect(deleteButtons).toHaveCount(total - 1);

  // 파일에서 워크플로와 입력을 그대로 복원해 재사용한다
  await page.getByRole('button', { name: '완료 이미지 상세 보기' }).first().click();
  await page.getByRole('link', { name: '설정 재사용', exact: true }).click();
  await expect(page).toHaveURL(/\/create$/);
  await prompt.waitFor();
  await expect(prompt).toHaveValue('갤러리 동기화 확인용 장면');

  // 기록 화면에서 삭제하면 실제 파일이 지워진다
  await page.goto('/gallery');
  await deleteButtons.first().click();
  const dialog = page.getByRole('dialog', { name: '이미지를 삭제할까요?' });
  await expect(dialog).toContainText('output 폴더의 이미지 파일을 삭제');
  await dialog.getByRole('button', { name: '파일 삭제' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(deleteButtons).toHaveCount(total - 2);
  const remaining = new Set((await gallery()).map((f) => f.filename));
  expect(remaining.has(created[1].filename)).toBe(false);
});
test('generation count input runs once by default and repeats with new seeds', async ({ page }) => {
  await connect(page);
  const header = page.getByRole('banner');
  const runs = header.getByRole('spinbutton', { name: '생성 횟수' });
  await expect(runs).toHaveValue('1');
  await expect(header.getByTestId('workflow-generate')).toHaveText('만들기');
  const seeds: number[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/comfy/prompt') && r.method() === 'POST')
      seeds.push(r.postDataJSON().prompt['5'].inputs.seed);
  });
  await runs.fill('3');
  await generate(page).click();
  await expect.poll(() => seeds.length, { timeout: 45000 }).toBe(3);
  expect(new Set(seeds).size).toBe(3);
});
test('example default image syncs to other devices', async ({ page, browser }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await connect(page);
  await page.goto('/models');
  await page.getByRole('heading', { name: 'Krea2 Turbo 8-Step Diffusion' }).click();
  const gallery = page.getByRole('dialog').getByRole('region', { name: '예시 이미지' });
  const pick = gallery.getByRole('checkbox', { name: '예시 이미지 1 기본 이미지로 설정' });
  await pick.click();
  await expect(pick).toHaveAttribute('aria-checked', 'true');
  await page.waitForTimeout(500);

  // 다른 기기에서도 같은 예시가 기본 이미지로 체크되어 있음
  const other = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const otherPage = await other.newPage();
  await otherPage.goto('/models');
  await otherPage.getByRole('heading', { name: 'Krea2 Turbo 8-Step Diffusion' }).click();
  await expect(
    otherPage.getByRole('checkbox', { name: '예시 이미지 1 기본 이미지로 설정' }),
  ).toHaveAttribute('aria-checked', 'true');
  await other.close();

  // 예시의 생성 정보는 보기만 하고 만들기 화면으로 옮기지 않는다
  await gallery.getByRole('button', { name: '예시 이미지 1 크게 보기' }).click();
  await expect(
    page.getByRole('dialog', { name: '예시 이미지 1 / 3' }).getByText('생성 정보'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: '이 설정으로 만들기' })).toHaveCount(0);
});
test('old JSON sync file is imported into the database once, then the database wins', async ({
  page,
  request,
}) => {
  await request.post('/comfy/userdata/comfymui-state.json', {
    data: {
      entries: {
        'cm-model-order': { value: ['UNETLoader:예전.safetensors'], updatedAt: 5 },
        'not-an-app-key': { value: 1, updatedAt: 5 },
      },
    },
  });
  await request.post('/api/state/reset');
  const first = await (await request.get('/api/state')).json();
  expect(first.entries['cm-model-order'].value).toEqual(['UNETLoader:예전.safetensors']);
  expect(first.entries['not-an-app-key']).toBeUndefined();

  // The database keeps the imported value, and later edits to the old file are ignored
  await page.goto('/create');
  await expect
    .poll(() => savedState(page, 'cm-model-order'))
    .toEqual(['UNETLoader:예전.safetensors']);
  await request.post('/comfy/userdata/comfymui-state.json', {
    data: {
      entries: { 'cm-model-order': { value: ['UNETLoader:나중.safetensors'], updatedAt: 9 } },
    },
  });
  const again = await (await request.get('/api/state')).json();
  expect(again.entries['cm-model-order'].value).toEqual(['UNETLoader:예전.safetensors']);
  await request.post('/comfy/userdata/comfymui-state.json', { data: {} });
});
test('model download keeps tracking after the app loses the request', async ({ page }) => {
  await connect(page);
  await page.goto('/loras');

  // 요청은 서버에 전달되지만 응답 전에 연결이 끊긴 상황 (앱 최소화, 네트워크 전환)
  await page.route('**/comfy/api/lm/download-model', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });

  await page.getByRole('button', { name: 'CivitAI 다운로드' }).click();
  const dlDialog = page.getByRole('dialog');
  await dlDialog
    .getByLabel('CivitAI AIR 코드', { exact: true })
    .fill('urn:air:flux1:lora:civitai:840370@990777');
  await dlDialog.getByRole('button', { name: 'CivitAI 조회' }).click();
  await expect(dlDialog.getByLabel('다운로드할 버전 선택')).toBeVisible();
  await dlDialog.getByRole('button', { name: '선택 버전 다운로드' }).click();

  // 창은 바로 닫히고 진행 목록이 생긴다
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(
    page.getByText(/백그라운드에서 다운로드를 시작했어요|다운로드를 완료했어요/),
  ).toBeVisible();

  // 진행률 API와 라이브러리 등록을 확인해 완료 처리하고 목록을 새로고침한다
  await expect(page.getByText(/다운로드를 완료했어요/)).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('region', { name: '진행 중인 다운로드' })).toHaveCount(0);
  await expect(
    page.getByRole('heading', { name: /Flux Soft Portrait v2 \(990777\)/ }),
  ).toBeVisible();
  expect(await savedState(page, 'cm-downloads')).toEqual([]);
});
