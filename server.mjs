import express from 'express';
import compression from 'compression';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { existsSync, readFileSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { listGallery, invalidateGallery, closeGalleryIndexes } from './gallery.mjs';
import { resolve, join, dirname, sep } from 'node:path';
import { openStateDb } from './state-db.mjs';
import { stateApi, SHARED_API_PATH } from './state-api.mjs';
import { objectInfoMiddleware } from './object-info.mjs';
import { imageUrlImportMiddleware } from './image-url-import.mjs';
import { createThumbnails, validOutputName } from './thumbnails.mjs';
import {
  APP_CSP,
  parseAllowedHosts,
  requestGuard,
  sameOrigin,
  trustedHost,
} from './request-guard.mjs';

const app = express();
app.disable('x-powered-by');
app.use(requestGuard({ allowedHosts: process.env.ALLOWED_HOSTS }));
// State events must reach the browser at once, so the stream is never buffered.
app.use(
  compression({
    filter: (req, res) =>
      !/^text\/event-stream/.test(String(res.getHeader('Content-Type') || '')) &&
      compression.filter(req, res),
  }),
);
const upstream = process.env.COMFY_URL || 'http://127.0.0.1:8188';
// DATABASE_URL points to the shared PostgreSQL (comfymui-db). Without it the server keeps
// its state in an embedded PostgreSQL folder (STATE_DB, default data/pglite).
const statePath = process.env.STATE_DB || resolve('data/pglite');
// With STATE_URL another app server owns the database and the output history, so every
// app server (Docker, dev) shows the same state and records, and changes arrive live.
const stateUrl = process.env.STATE_URL?.replace(/\/+$/, '') || '';
const stateDb = stateUrl ? undefined : await openStateDb(process.env.DATABASE_URL || statePath);
// Health checks run every few seconds, so this answers without reading the saved state.
app.get('/api/health', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    await stateDb?.ping();
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});
if (stateUrl) {
  app.use(
    createProxyMiddleware({
      target: stateUrl,
      changeOrigin: true,
      xfwd: true,
      ws: false,
      pathFilter: (path) => SHARED_API_PATH.test(path),
      on: {
        error: (_error, _req, res) => {
          if ('writeHead' in res && !res.headersSent) {
            res.writeHead(502, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: '상태 서버 연결을 확인해 주세요' } }));
          }
        },
      },
    }),
  );
}
const thumbnails = createThumbnails({
  dir: resolve(process.env.THUMB_CACHE_DIR || '.cache/thumbnails'),
  upstream,
  sameOrigin,
});
void thumbnails.prune();

// ComfyUI has no file delete API, so the app server works on the output folder directly.
// It must run on the same machine as ComfyUI (or see the same folder).
let cachedOutputDir = null;
async function detectOutputDir() {
  if (process.env.COMFY_OUTPUT_DIR) {
    const dir = resolve(process.env.COMFY_OUTPUT_DIR);
    return existsSync(dir) ? dir : null;
  }
  const candidates = [];
  const read = (path) =>
    fetch(`${upstream}${path}`, { signal: AbortSignal.timeout(5000) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  const [folders, stats] = await Promise.all([
    read('/internal/folder_paths'),
    read('/system_stats'),
  ]);
  const customNodes = folders?.custom_nodes?.[0];
  const comfyRoot = typeof customNodes === 'string' ? dirname(customNodes) : null;
  const argv = Array.isArray(stats?.system?.argv) ? stats.system.argv : [];
  const flag = argv.indexOf('--output-directory');
  if (flag >= 0 && typeof argv[flag + 1] === 'string') {
    candidates.push(comfyRoot ? resolve(comfyRoot, argv[flag + 1]) : resolve(argv[flag + 1]));
  }
  if (comfyRoot) candidates.push(join(comfyRoot, 'output'));
  return candidates.find((dir) => existsSync(dir)) || null;
}
async function outputDir() {
  if (!cachedOutputDir) cachedOutputDir = await detectOutputDir();
  return cachedOutputDir;
}

app.use(imageUrlImportMiddleware({ sameOrigin }));

app.get('/api/gallery', async (req, res) => {
  if (!sameOrigin(req))
    return res.status(403).json({ error: { message: '같은 앱 주소에서 요청해 주세요' } });
  const dir = await outputDir();
  if (!dir) return res.json({ available: false, items: [] });
  try {
    // The browser keeps the list and asks whether it changed; Express answers 304 by ETag.
    res.setHeader('Cache-Control', 'private, no-cache');
    res.json({
      available: true,
      items: await listGallery(dir, { force: req.headers['x-gallery-refresh'] === '1' }),
    });
  } catch (err) {
    res.status(500).json({ error: { message: `output 폴더를 읽을 수 없습니다: ${err.message}` } });
  }
});

app.post('/api/outputs/delete', express.json({ limit: '256kb' }), async (req, res) => {
  if (!sameOrigin(req))
    return res.status(403).json({ error: { message: '같은 앱 주소에서 요청해 주세요' } });
  const dir = await outputDir();
  if (!dir)
    return res.status(409).json({ error: { message: 'ComfyUI output 폴더를 찾을 수 없습니다' } });
  const files = Array.isArray(req.body?.files) ? req.body.files.slice(0, 1000) : [];
  const result = { deleted: [], missing: [], failed: [] };
  const removed = [];
  for (const file of files) {
    const filename = file?.filename;
    const subfolder = file?.subfolder || '';
    const key = subfolder ? `${subfolder}/${filename}` : filename;
    if (file?.type !== 'output' || !validOutputName(filename, subfolder, 'output')) {
      result.failed.push(String(key));
      continue;
    }
    const target = resolve(dir, subfolder, filename);
    if (!target.startsWith(dir + sep)) {
      result.failed.push(key);
      continue;
    }
    try {
      await unlink(target);
      result.deleted.push(key);
    } catch (err) {
      if (err.code === 'ENOENT') result.missing.push(key);
      else result.failed.push(key);
    }
    removed.push({ filename, subfolder });
  }
  await thumbnails.remove(removed).catch(() => {});
  invalidateGallery(dir);
  res.json(result);
});

const stateRoutes =
  stateDb &&
  stateApi(stateDb, {
    upstream,
    sameOrigin,
    testReset: process.env.STATE_TEST_RESET === '1',
  });
if (stateRoutes) app.use(stateRoutes);

app.get(['/comfy/thumb', '/comfy-thumb'], thumbnails.handler);

app.use('/comfy', (req, res, next) => {
  // Following a link from another page may open ComfyUI or an image, which only reads.
  // Other GET routes can start downloads or scans, so they stay closed to other sites.
  const opensPage =
    req.method === 'GET' &&
    ['/', '/view'].includes(req.path) &&
    req.headers['sec-fetch-mode'] === 'navigate';
  if (!sameOrigin(req) && !opensPage)
    return res.status(403).json({ error: { message: '같은 앱 주소에서 요청해 주세요' } });
  next();
});
// A fixed upstream prevents the app from becoming an arbitrary network proxy.
const proxy = createProxyMiddleware({
  target: upstream,
  changeOrigin: true,
  ws: false,
  proxyTimeout: 30000,
  pathRewrite: (path) => path.replace(/^\/comfy/, ''),
  on: {
    // ComfyUI checks Host and Origin together, including the port.
    proxyReq: (outgoing, req) => {
      if (req.headers.origin) outgoing.setHeader('Origin', new URL(upstream).origin);
    },
    proxyReqWs: (outgoing, req) => {
      if (req.headers.origin) outgoing.setHeader('Origin', new URL(upstream).origin);
    },
    // An SVG or HTML output opened in its own tab must not run scripts as this app.
    proxyRes: (proxyRes, req) => {
      if (!/^\/comfy\/(?:api\/)?view(?:[/?]|$)/.test(req.originalUrl || req.url || '')) return;
      proxyRes.headers['content-security-policy'] = "script-src 'none'; object-src 'none'";
      proxyRes.headers['x-content-type-options'] = 'nosniff';
    },
    error: (_error, _req, res) => {
      if ('writeHead' in res && !res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'ComfyUI 서버 연결을 확인해 주세요' } }));
      }
    },
  },
});
// Model downloads answer only when the file is finished, so this route has no proxy timeout.
// If the client leaves, LoRA Manager keeps downloading and the app tracks it by download id.
const downloadProxy = createProxyMiddleware({
  target: upstream,
  changeOrigin: true,
  ws: false,
  pathFilter: (path) => path.startsWith('/api/lm/download-model'),
  on: {
    proxyReq: (outgoing, req) => {
      if (req.headers.origin) outgoing.setHeader('Origin', new URL(upstream).origin);
    },
    error: (_error, _req, res) => {
      if ('writeHead' in res && !res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'ComfyUI 서버 연결을 확인해 주세요' } }));
      }
    },
  },
});
app.use(objectInfoMiddleware(upstream, { prewarm: true }));
app.use('/comfy', downloadProxy);
app.use('/comfy', proxy);
if (process.env.STATE_TEST_RESET === '1' && process.env.STATE_TEST_SOURCE === '1') {
  const { createServer } = await import('vite');
  const vite = await createServer({
    cacheDir: join(dirname(statePath), 'vite'),
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: 'custom',
  });
  app.use(vite.middlewares);
  app.get('/{*path}', async (req, res) => {
    res
      .type('html')
      .send(await vite.transformIndexHtml(req.originalUrl, readFileSync('index.html', 'utf8')));
  });
} else {
  // Built files carry a content hash in their name, so browsers can keep them for good.
  const html = (res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Content-Security-Policy', APP_CSP);
  };
  app.use(
    express.static('dist', {
      setHeaders(res, path) {
        if (path.endsWith('index.html')) html(res);
        else if (path.endsWith('sw.js')) res.setHeader('Cache-Control', 'no-cache');
        else if (/[\\/]assets[\\/]/.test(path))
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      },
    }),
  );
  // A missing file is an error, not the app page: an old tab asking for a replaced script
  // must not get HTML back.
  app.use('/assets', (_req, res) => res.status(404).end());
  app.get('/{*path}', (_req, res) => {
    html(res);
    res.sendFile('dist/index.html', { root: process.cwd() });
  });
}
const server = app.listen(Number(process.env.PORT || 8189), process.env.HOST || '0.0.0.0', () =>
  console.log('ComfyMUI ready'),
);
const allowedHosts = parseAllowedHosts(process.env.ALLOWED_HOSTS);
server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => socket.destroy());
  if (
    !/^\/comfy\/ws(?:[/?]|$)/.test(req.url || '') ||
    !sameOrigin(req) ||
    !trustedHost(req, allowedHosts)
  ) {
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    return;
  }
  proxy.upgrade(req, socket, head);
});

// Docker stops the container with SIGTERM. Saved changes are written and the database lock
// is released first, so the next start does not wait for it.
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), 8000).unref();
  server.close();
  stateRoutes?.close();
  closeGalleryIndexes();
  await stateDb?.close().catch((error) => console.error('[DB] 종료 저장 실패:', error.message));
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
