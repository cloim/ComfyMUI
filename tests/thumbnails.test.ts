import { mkdtemp, readdir, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import sharp from 'sharp';
import { createThumbnails, validOutputName } from '../thumbnails.mjs';
import { sameOrigin } from '../request-guard.mjs';
import { removeLater } from './temp-dir';

const folders: string[] = [];
afterEach(() => folders.splice(0).forEach(removeLater));

async function setup(options: { maxBytes?: number; status?: number } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'comfymui-thumbs-'));
  folders.push(dir);
  const png = await sharp({ create: { width: 640, height: 320, channels: 3, background: 'red' } })
    .png()
    .toBuffer();
  let fetched = 0;
  const thumbnails = createThumbnails({
    dir,
    upstream: 'http://comfy.test',
    sameOrigin,
    maxBytes: options.maxBytes,
    fetcher: (async () => {
      fetched++;
      return new Response(options.status ? null : new Uint8Array(png), {
        status: options.status || 200,
      });
    }) as typeof fetch,
  });
  const get = async (query: string, headers: Record<string, string> = {}) => {
    const res = {
      statusCode: 0,
      headers: {} as Record<string, unknown>,
      body: undefined as unknown,
      setHeader(key: string, value: unknown) {
        this.headers[key] = value;
      },
      end(body: unknown) {
        this.body = body;
      },
    };
    await thumbnails.handler({ url: `/comfy/thumb?${query}`, headers }, res);
    return res;
  };
  return { dir, thumbnails, get, fetched: () => fetched };
}

it('makes one thumbnail for simultaneous requests and keeps versions apart', async () => {
  const { dir, get, fetched, thumbnails } = await setup();
  const [first, second] = await Promise.all([
    get('filename=a.png&v=100'),
    get('filename=a.png&v=100'),
  ]);
  expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
  expect(fetched()).toBe(1);
  expect((await sharp(first.body as Buffer).metadata()).width).toBe(320);
  expect(first.headers['Cache-Control']).toContain('immutable');
  await get('filename=a.png&v=100');
  expect(fetched()).toBe(1);
  await get('filename=a.png&v=200');
  await get('filename=b.png&v=100');
  expect(fetched()).toBe(3);
  await thumbnails.remove([{ filename: 'a.png', subfolder: '' }]);
  expect(await readdir(dir)).toHaveLength(1);
});

it('refuses other sites and unsafe names, and passes a missing image on', async () => {
  const { get } = await setup({ status: 404 });
  expect((await get('filename=a.png', { 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
  expect((await get('filename=..%2Fa.png')).statusCode).toBe(400);
  expect((await get('filename=a.png&v=..%2F..%2Fx')).statusCode).toBe(400);
  const missing = await get('filename=a.png');
  expect(missing.statusCode).toBe(404);
  expect(missing.headers['Cache-Control']).toBe('no-store');
  expect(validOutputName('a.png', 'set/one', 'output')).toBe(true);
  expect(validOutputName('a.png', '../one', 'output')).toBe(false);
  expect(validOutputName('a.png', '', 'secret')).toBe(false);
});

it('drops the least recently used thumbnails over the size limit', async () => {
  const { dir, thumbnails } = await setup({ maxBytes: 250 });
  for (const [name, age] of [['old', 300], ['mid', 200], ['new', 100]] as const) {
    await writeFile(join(dir, `${name}.webp`), Buffer.alloc(100));
    const time = new Date(Date.now() - age * 1000);
    await utimes(join(dir, `${name}.webp`), time, time);
  }
  await thumbnails.prune();
  expect((await readdir(dir)).sort()).toEqual(['mid.webp', 'new.webp']);
});
