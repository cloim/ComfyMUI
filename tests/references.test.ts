import { createServer as createHttpServer } from 'node:http';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { openStateDb } from '../state-db.mjs';
import { SHARED_API_PATH, sameStateOrigin, stateApi, stateApiMiddleware } from '../state-api.mjs';
import { inferSourceSite } from '../references.mjs';

async function makePng(color: { r: number; g: number; b: number }, width = 200, height = 300) {
  return sharp({
    create: { width, height, channels: 3, background: color },
  })
    .png()
    .toBuffer();
}

async function startTestServer(opts: { referenceFetch?: typeof fetch } = {}) {
  const db = await openStateDb(':memory:');
  const router = stateApi(db, {
    upstream: 'http://127.0.0.1:0',
    sameOrigin: sameStateOrigin,
    referenceFetch: opts.referenceFetch,
    referenceLookup: async () => [{ address: '151.101.1.69', family: 4 }],
  });
  const middleware = stateApiMiddleware(router);
  const server = createHttpServer((req, res) => {
    middleware(req, res, () => {
      res.statusCode = 404;
      res.end('Not found');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind port');
  const base = `http://127.0.0.1:${address.port}`;
  return {
    db,
    base,
    close: async () => {
      router.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    },
  };
}

describe('Reference library and clipper API', () => {
  it('infers source sites and routes /api/references through SHARED_API_PATH', () => {
    expect(inferSourceSite('https://www.instagram.com/p/ABC123/')).toBe('Instagram');
    expect(inferSourceSite('https://scontent-icn2-1.cdninstagram.com/v/t51.jpg')).toBe('Instagram');
    expect(inferSourceSite('https://x.com/artist/status/1')).toBe('X');
    expect(inferSourceSite('https://example.org/photo.jpg')).toBe('example.org');
    expect(SHARED_API_PATH.test('/api/references')).toBe(true);
    expect(SHARED_API_PATH.test('/api/references/token')).toBe(true);
    expect(SHARED_API_PATH.test('/api/pinterest/status')).toBe(false);
  });

  it('protects token endpoints, supports Chrome extension CORS + token auth, deduplicates uploads, and serves WebP thumbnails', async ({
    onTestFinished,
  }) => {
    const pngA = await makePng({ r: 220, g: 80, b: 60 }, 240, 320);
    const pngB = await makePng({ r: 40, g: 140, b: 220 }, 400, 400);

    const mockFetch = (async (input: string | URL | Request) => {
      if (String(input) === 'https://example.org/ref.png') {
        return new Response(new Uint8Array(pngB), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;

    const srv = await startTestServer({ referenceFetch: mockFetch });
    onTestFinished(() => srv.close());

    // 1. Fetch auto-generated token from same-origin app; ensure it never leaks in /api/state
    const tokenRes = await fetch(`${srv.base}/api/references/token`);
    expect(tokenRes.status).toBe(200);
    const tokenInfo = await tokenRes.json();
    expect(tokenInfo.token).toMatch(/^cmref_/);
    expect(tokenInfo.total).toBe(0);

    const stateJson = await (await fetch(`${srv.base}/api/state`)).json();
    expect(JSON.stringify(stateJson)).not.toContain(tokenInfo.token);

    // 2. External Chrome extension origin is blocked from reading /token or uploading without token
    const extOrigin = 'chrome-extension://abcdefghijklmnop';
    const leakAttempt = await fetch(`${srv.base}/api/references/token`, {
      headers: { Origin: extOrigin },
    });
    expect(leakAttempt.status).toBe(403);

    const unauthUpload = await fetch(`${srv.base}/api/references/ping`, {
      headers: { Origin: extOrigin },
    });
    expect(unauthUpload.status).toBe(401);

    // Preflight OPTIONS returns CORS headers for extension
    const preflight = await fetch(`${srv.base}/api/references`, {
      method: 'OPTIONS',
      headers: { Origin: extOrigin },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(extOrigin);

    // 3. Authenticated Chrome extension uploads raw binary image with Instagram metadata
    const uploadRes = await fetch(
      `${srv.base}/api/references?title=${encodeURIComponent('인스타 포즈')}&sourceUrl=${encodeURIComponent('https://www.instagram.com/p/XYZ/')}`,
      {
        method: 'POST',
        headers: {
          Origin: extOrigin,
          'Content-Type': 'image/png',
          'X-ComfyMUI-Token': tokenInfo.token,
        },
        body: new Uint8Array(pngA),
      },
    );
    expect(uploadRes.status).toBe(201);
    expect(uploadRes.headers.get('access-control-allow-origin')).toBe(extOrigin);
    const uploaded = await uploadRes.json();
    expect(uploaded.deduplicated).toBe(false);
    expect(uploaded.item).toMatchObject({
      title: '인스타 포즈',
      collection: 'Instagram',
      sourceSite: 'Instagram',
      mime: 'image/png',
      width: 240,
      height: 320,
    });

    // Duplicate upload of same bytes deduplicates cleanly
    const dupRes = await fetch(`${srv.base}/api/references`, {
      method: 'POST',
      headers: {
        Origin: extOrigin,
        'Content-Type': 'application/json',
        'X-ComfyMUI-Token': tokenInfo.token,
      },
      body: JSON.stringify({
        imageDataUrl: `data:image/png;base64,${pngA.toString('base64')}`,
        collection: 'Instagram',
      }),
    });
    expect(dupRes.status).toBe(200);
    const dupJson = await dupRes.json();
    expect(dupJson.deduplicated).toBe(true);
    expect(dupJson.item.id).toBe(uploaded.item.id);

    // 4. URL import upload
    const urlRes = await fetch(`${srv.base}/api/references`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://example.org/ref.png',
        title: '배경 컬러',
        collection: '색감',
      }),
    });
    expect(urlRes.status).toBe(201);

    // 5. List, filter, search, thumbnail, original image
    const listAll = await (await fetch(`${srv.base}/api/references`)).json();
    expect(listAll.total).toBe(2);
    expect(listAll.collections).toHaveLength(2);

    const listInsta = await (
      await fetch(`${srv.base}/api/references?collection=Instagram`)
    ).json();
    expect(listInsta.items).toHaveLength(1);
    expect(listInsta.items[0].id).toBe(uploaded.item.id);

    const search = await (
      await fetch(`${srv.base}/api/references?q=${encodeURIComponent('배경')}`)
    ).json();
    expect(search.items).toHaveLength(1);
    expect(search.items[0].collection).toBe('색감');

    const thumbRes = await fetch(`${srv.base}/api/references/${uploaded.item.id}/thumb`);
    expect(thumbRes.status).toBe(200);
    expect(thumbRes.headers.get('content-type')).toBe('image/webp');
    const thumbMeta = await sharp(Buffer.from(await thumbRes.arrayBuffer())).metadata();
    expect(thumbMeta.format).toBe('webp');

    const imgRes = await fetch(`${srv.base}/api/references/${uploaded.item.id}/image`);
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await imgRes.arrayBuffer())).toEqual(pngA);

    // 6. Update & delete
    const patchRes = await fetch(`${srv.base}/api/references/${uploaded.item.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '수정된 포즈', collection: '인물' }),
    });
    expect(patchRes.status).toBe(200);
    expect((await patchRes.json()).item).toMatchObject({
      title: '수정된 포즈',
      collection: '인물',
    });

    const delRes = await fetch(`${srv.base}/api/references/${uploaded.item.id}`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(200);

    // 6b. Bulk delete
    const urlJson = await urlRes.json();
    const bulkBadRes = await fetch(`${srv.base}/api/references/bulk-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [] }),
    });
    expect(bulkBadRes.status).toBe(400);

    const bulkRes = await fetch(`${srv.base}/api/references/bulk-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [urlJson.item.id, 'nonexistent-id'] }),
    });
    expect(bulkRes.status).toBe(200);
    expect(await bulkRes.json()).toEqual({ deleted: 1 });

    const afterBulkList = await (await fetch(`${srv.base}/api/references`)).json();
    expect(afterBulkList.total).toBe(0);

    // 7. Rotating token invalidates the old token immediately
    const rotated = await (
      await fetch(`${srv.base}/api/references/token/rotate`, { method: 'POST' })
    ).json();
    expect(rotated.token).not.toBe(tokenInfo.token);

    const oldTokenCheck = await fetch(`${srv.base}/api/references/ping`, {
      headers: { Origin: extOrigin, 'X-ComfyMUI-Token': tokenInfo.token },
    });
    expect(oldTokenCheck.status).toBe(401);

    const newTokenCheck = await fetch(`${srv.base}/api/references/ping`, {
      headers: { Origin: extOrigin, 'X-ComfyMUI-Token': rotated.token },
    });
    expect(newTokenCheck.status).toBe(200);
  });
});
