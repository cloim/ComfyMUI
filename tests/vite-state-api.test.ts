import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createServer } from 'vite';
import sharp from 'sharp';
import { createServer as createHttpServer } from 'node:http';

afterEach(() => vi.unstubAllEnvs());

it('serves state and attachments in Vite', { timeout: 15_000 }, async ({ onTestFinished }) => {
  vi.stubEnv('STATE_DB', ':memory:');
  vi.stubEnv('STATE_TEST_RESET', '1');
  vi.stubEnv('STATE_TEST_SOURCE', undefined);
  vi.stubEnv('COMFY_URL', 'http://127.0.0.1:0');
  const cacheDir = await mkdtemp(join(tmpdir(), 'comfymui-vite-test-'));
  onTestFinished(() => rm(cacheDir, { recursive: true, force: true }));
  const server = await createServer({
    cacheDir,
    configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  });
  try {
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === 'string') throw new Error('Vite did not bind a TCP port');
    const base = `http://127.0.0.1:${address.port}`;

    const missing = await fetch(base + '/api/attachments/missing');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { message: expect.any(String) } });

    const state = await fetch(base + '/api/state');
    expect(state.status).toBe(200);
    expect(state.headers.get('set-cookie')).toContain('cm-browser=');
    expect(await state.json()).toMatchObject({ entries: {} });

    const update = await fetch(base + '/api/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        values: { 'cm-create-idea': '장면 초안' },
        revisions: { 'cm-create-idea': 0 },
      }),
    });
    expect(update.status).toBe(200);
    expect(await update.json()).toMatchObject({
      entries: { 'cm-create-idea': { value: '장면 초안' } },
    });

    const invalid = await fetch(base + '/api/attachments', {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: 'invalid image data',
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { message: expect.any(String) } });

    const png = await sharp({
      create: { width: 1, height: 1, channels: 3, background: 'white' },
    })
      .png()
      .toBuffer();
    const saved = await fetch(base + '/api/attachments?name=test.png', {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: new Uint8Array(png),
    });
    expect(saved.status).toBe(200);
    const { id } = await saved.json();
    const image = await fetch(base + '/api/attachments/' + id);
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await image.arrayBuffer())).toEqual(png);

    const frontend = await fetch(base + '/create');
    expect(frontend.status).toBe(200);
    expect(await frontend.text()).toContain('id="root"');
  } finally {
    await server.close();
  }
});

it(
  'forwards shared state and history to STATE_URL',
  { timeout: 15_000 },
  async ({ onTestFinished }) => {
    const seen: { url?: string; forwardedHost?: string | string[] }[] = [];
    const stateServer = createHttpServer((req, res) => {
      seen.push({ url: req.url, forwardedHost: req.headers['x-forwarded-host'] });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ shared: req.url }));
    });
    await new Promise<void>((done) => stateServer.listen(0, '127.0.0.1', done));
    onTestFinished(() => new Promise<void>((done) => stateServer.close(() => done())));
    const stateAddress = stateServer.address();
    if (!stateAddress || typeof stateAddress === 'string') throw new Error('No state port');
    vi.stubEnv('STATE_URL', `http://127.0.0.1:${stateAddress.port}/`);
    vi.stubEnv('COMFY_URL', 'http://127.0.0.1:0');
    const cacheDir = await mkdtemp(join(tmpdir(), 'comfymui-vite-test-'));
    onTestFinished(() => rm(cacheDir, { recursive: true, force: true }));
    const server = await createServer({
      cacheDir,
      configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
    });
    try {
      await server.listen();
      const address = server.httpServer?.address();
      if (!address || typeof address === 'string') throw new Error('Vite did not bind a TCP port');
      const base = `http://127.0.0.1:${address.port}`;
      for (const path of ['/api/state', '/api/gallery', '/comfy/thumb?filename=a.png']) {
        const response = await fetch(base + path);
        expect(await response.json()).toEqual({ shared: path });
      }
      expect(seen.every((r) => r.forwardedHost === `127.0.0.1:${address.port}`)).toBe(true);
    } finally {
      await server.close();
    }
  },
);
