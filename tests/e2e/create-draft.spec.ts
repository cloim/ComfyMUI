import { expect, test } from '@playwright/test';
import sharp from 'sharp';

test.beforeEach(async ({ request }) => {
  expect((await request.post('/api/state/reset')).ok()).toBe(true);
});

test('입력과 첨부 사진은 두 브라우저에 실시간으로 공유되고 새로고침 후 DB에서 복원한다', async ({
  browser,
  baseURL,
  request,
}) => {
  const a = await browser.newContext({ baseURL }),
    b = await browser.newContext({ baseURL });
  try {
    const first = await a.newPage(),
      second = await b.newPage();
    await first.goto('/create');
    const draft = '바닷가 마을의 아침\n한글과 줄바꿈';
    await first.getByLabel('만들고 싶은 것').fill(draft);
    await expect
      .poll(
        async () =>
          (await (await request.get('/api/state')).json()).entries['cm-create-idea']?.value,
      )
      .toBe(draft);
    await second.goto('/create');
    await expect(second.getByLabel('만들고 싶은 것')).toHaveValue(draft);
    await first.getByLabel('생성 횟수').fill('3');
    await expect(second.getByLabel('생성 횟수')).toHaveValue('3');
    await second.getByLabel('CFG', { exact: true }).fill('5.5');
    await expect(first.getByLabel('CFG', { exact: true })).toHaveValue('5.5');
    const image = await sharp({
      create: { width: 640, height: 480, channels: 3, background: '#808080' },
    })
      .png()
      .toBuffer();
    await first
      .getByLabel('시작할 사진 선택')
      .setInputFiles({ name: 'shared.png', mimeType: 'image/png', buffer: image });
    await expect(second.getByAltText('넣은 사진')).toBeVisible();
    await expect(second.getByLabel('너비', { exact: true })).toHaveValue('640');
    await second.getByLabel('만들고 싶은 것').fill('다른 브라우저에서 수정');
    await expect(first.getByLabel('만들고 싶은 것')).toHaveValue('다른 브라우저에서 수정');
    await first.reload();
    await expect(first.getByLabel('생성 횟수')).toHaveValue('3');
    await expect(first.getByLabel('CFG', { exact: true })).toHaveValue('5.5');
    await expect(first.getByLabel('만들고 싶은 것')).toHaveValue('다른 브라우저에서 수정');
    await expect(first.getByAltText('넣은 사진')).toBeVisible();
    await second.getByRole('button', { name: '사진 빼기' }).click();
    await expect(first.getByAltText('넣은 사진')).toHaveCount(0);
    await second.getByLabel('만들고 싶은 것').fill('');
    await expect(first.getByLabel('만들고 싶은 것')).toHaveValue('');
    await first.reload();
    await expect(first.getByLabel('만들고 싶은 것')).toHaveValue('');
  } finally {
    await a.close();
    await b.close();
  }
});

test('1회 이관이 끝난 브라우저는 브라우저 저장소가 차단되어도 DB만 사용한다', async ({ page }) => {
  await page.goto('/create');
  await expect(page.getByLabel('만들고 싶은 것')).toBeVisible();
  await page.context().addInitScript(() => {
    for (const key of ['localStorage', 'sessionStorage', 'indexedDB'])
      Object.defineProperty(window, key, {
        configurable: true,
        get() {
          throw new Error('Browser storage is disabled');
        },
      });
  });
  await page.reload();
  const input = page.getByLabel('만들고 싶은 것');
  await input.fill('DB에만 보관한 내용');
  await page.reload();
  await expect(input).toHaveValue('DB에만 보관한 내용');
});

test('기존 문자열, 사진과 화면 상태를 1회 이관하고 뒤의 브라우저 값은 다시 가져오지 않는다', async ({
  page,
  request,
}) => {
  const image = await sharp({
    create: { width: 320, height: 240, channels: 3, background: '#808080' },
  })
    .png()
    .toBuffer();
  await page.goto('/manifest.webmanifest');
  await page.evaluate(async (base64) => {
    localStorage.setItem('cm-create-idea', JSON.stringify('기존 브라우저 입력'));
    sessionStorage.setItem(
      'cm-gallery-view',
      JSON.stringify({ search: '바다', family: 'all', lora: 'all', scrollTop: 0 }),
    );
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('comfymui-db', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('keyval');
      open.onsuccess = () => {
        const db = open.result,
          tx = db.transaction('keyval', 'readwrite');
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
        tx.objectStore('keyval').put(
          {
            file: new Blob([bytes], { type: 'image/png' }),
            name: '기존 사진.png',
            lastModified: 1,
          },
          'cm-create-attachment',
        );
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  }, image.toString('base64'));
  await page.goto('/create');
  await expect(page.getByLabel('만들고 싶은 것')).toHaveValue('기존 브라우저 입력');
  await expect(page.getByAltText('넣은 사진')).toBeVisible();
  const saved = (await (await request.get('/api/state')).json()).entries;
  expect(saved['cm-create-attachment'].value.id).toBeTruthy();
  expect(saved['cm-gallery-view'].value.search).toBe('바다');
  await page.evaluate(() =>
    localStorage.setItem('cm-create-idea', JSON.stringify('이관 뒤의 오래된 브라우저 값')),
  );
  await page.reload();
  await expect(page.getByLabel('만들고 싶은 것')).toHaveValue('기존 브라우저 입력');
});
