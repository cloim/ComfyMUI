import express from 'express';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { STATE_KEY } from './state-db.mjs';
import { referencesApi } from './references.mjs';
import { googlePhotosApi } from './google-photos.mjs';

// Routes the shared state server (STATE_URL) answers for every app server: saved state,
// attachments, reference library, Google Photos OAuth/API, output history and thumbnails.
export const SHARED_API_PATH =
  /^\/(?:api\/(?:state|attachments|gallery|outputs|references|google-photos)|comfy\/thumb|comfy-thumb)(?:[/?]|$)/;

export function sameStateOrigin(req) {
  if (!req.headers.origin) return true;
  try {
    const host = new URL(req.headers.origin).host;
    const forwarded = req.headers['x-forwarded-host'];
    return (
      host === req.headers.host ||
      (typeof forwarded === 'string' && host === forwarded.split(',')[0].trim())
    );
  } catch {
    return false;
  }
}

export function stateApiMiddleware(api) {
  const app = express();
  app.disable('x-powered-by');
  app.use(api);
  return (req, res, next) => {
    if (!/^\/api\/(?:state|attachments|references|google-photos)(?:[/?]|$)/i.test(req.url || ''))
      return next();
    app(req, res);
  };
}

/**
 * @param {Awaited<ReturnType<import('./state-db.mjs').openStateDb>>} db
 * @param {{ upstream?: string, sameOrigin: (req: any) => boolean, testReset?: boolean, googlePhotosFetch?: typeof fetch, referenceFetch?: typeof fetch, referenceLookup?: any, env?: Record<string, string | undefined> }} options
 */
export function stateApi(
  db,
  { upstream, sameOrigin, testReset = false, googlePhotosFetch, referenceFetch, referenceLookup, env },
) {
  const router = express.Router();
  const references = referencesApi(db, {
    sameOrigin,
    fetchImpl: referenceFetch,
    lookup: referenceLookup,
  });
  const googlePhotos = googlePhotosApi(db, { sameOrigin, fetchImpl: googlePhotosFetch, env });
  router.use(references);
  router.use(googlePhotos);
  const clients = new Set();
  const snapshot = () => ({ entries: db.entries(), full: true, ...db.syncMetadata() });
  const send = (response, entries) =>
    response.write(
      `event: state\ndata: ${JSON.stringify({ entries: entries || db.entries(), full: !entries, ...db.syncMetadata() })}\n\n`,
    );
  const broadcast = (entries) => {
    for (const client of clients) send(client, entries);
  };
  function browser(req, res) {
    const found = /(?:^|;\s*)cm-browser=([a-f0-9-]{36})(?:;|$)/.exec(req.headers.cookie || '');
    if (found) return found[1];
    const id = randomUUID();
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.append(
      'Set-Cookie',
      `cm-browser=${id}; Path=/; Max-Age=31536000; SameSite=Strict; HttpOnly${secure ? '; Secure' : ''}`,
    );
    return id;
  }
  router.use(['/api/state', '/api/attachments'], (req, res, next) => {
    if (!sameOrigin(req))
      return res.status(403).json({ error: { message: '같은 앱 주소에서 요청해 주세요' } });
    next();
  });
  let importing;
  async function importLegacy() {
    if (!upstream || db.meta('legacy-import')) return;
    importing ??= (async () => {
      try {
        const response = await fetch(`${upstream}/userdata/comfymui-state.json`, {
          signal: AbortSignal.timeout(3000),
        });
        if (response.ok) {
          const body = await response.json();
          db.importMissing(
            Object.fromEntries(
              Object.entries(body?.entries || {}).filter(
                ([key, value]) => STATE_KEY.test(key) && value && 'value' in value,
              ),
            ),
          );
        }
        if (response.ok || response.status === 404) db.setMeta('legacy-import', Date.now());
        await db.flush();
      } catch {
        /* Retry the one-time legacy file import on a later read. */
      }
    })().finally(() => {
      importing = undefined;
    });
    await importing;
  }
  router.get('/api/state', async (req, res) => {
    await importLegacy();
    const id = browser(req, res);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...snapshot(), migration: { needed: !db.meta('browser-import:' + id) } });
  });
  router.get('/api/state/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    send(res);
    clients.add(res);
    const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000);
    req.on('close', () => {
      clearInterval(heartbeat);
      clients.delete(res);
    });
  });
  router.post('/api/state', express.json({ limit: '8mb' }), async (req, res) => {
    const { values, revisions, bases, clientId, sequence, archivePrevious, conflictDrafts } =
      req.body || {};
    if (
      !values ||
      typeof values !== 'object' ||
      Array.isArray(values) ||
      Object.keys(values).some((key) => !STATE_KEY.test(key))
    )
      return res.status(400).json({ error: { message: '저장할 항목을 확인해 주세요' } });
    if (
      !revisions ||
      typeof revisions !== 'object' ||
      Object.keys(values).some((key) => !Number.isSafeInteger(revisions[key]) || revisions[key] < 0)
    )
      return res.status(428).json({ error: { message: '저장 전에 최신 설정을 확인해 주세요' } });
    const result = db.compareAndWrite(values, revisions, {
      bases: bases && typeof bases === 'object' ? bases : {},
      clientId: typeof clientId === 'string' && clientId.length <= 80 ? clientId : undefined,
      sequence: Number.isSafeInteger(sequence) && sequence > 0 ? sequence : undefined,
      archivePrevious: Array.isArray(archivePrevious) ? archivePrevious : [],
      conflictDrafts: Array.isArray(conflictDrafts) ? conflictDrafts : [],
    });
    await db.flush();
    broadcast(result.entries);
    res.status(Object.keys(result.conflicts).length ? 409 : 200).json(result);
  });
  router.post('/api/state/resolve', express.json({ limit: '8kb' }), async (req, res) => {
    const { key, choice } = req.body || {};
    if (!STATE_KEY.test(key) || !['local', 'server'].includes(choice))
      return res.status(400).json({ error: { message: '겹친 변경의 선택을 확인해 주세요' } });
    db.resolveConflict(key, choice);
    await db.flush();
    broadcast();
    res.json(snapshot());
  });
  async function addPhoto(data, name, mime, lastModified) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime) || data.length > 20 * 1024 * 1024)
      throw new Error('20MB 이하의 JPG, PNG 또는 WebP 사진을 넣어 주세요');
    const image = await sharp(data, { limitInputPixels: 50000000 }).metadata();
    if (!['png', 'jpeg', 'webp'].includes(image.format) || !image.width || !image.height)
      throw new Error('사진 파일을 확인해 주세요');
    return db.addAttachment(
      {
        name: String(name || 'reference.png').slice(0, 240),
        mime,
        width: image.width,
        height: image.height,
        lastModified: Number(lastModified) || Date.now(),
      },
      data,
    );
  }
  router.post('/api/state/import', express.json({ limit: '32mb' }), async (req, res, next) => {
    const id = browser(req, res);
    if (db.meta('browser-import:' + id)) return res.json(snapshot());
    try {
      const body = req.body || {};
      const values = Object.fromEntries(
        Object.entries(body.values || {}).filter(([key]) => STATE_KEY.test(key)),
      );
      if (body.photo && typeof body.photo.data === 'string')
        values['cm-create-attachment'] = await addPhoto(
          Buffer.from(body.photo.data, 'base64'),
          body.photo.name,
          body.photo.type,
          body.photo.lastModified,
        );
      db.importBrowser(id, values, body);
      await db.flush();
      broadcast();
      res.json(snapshot());
    } catch (error) {
      next(error);
    }
  });
  router.post(
    '/api/attachments',
    express.raw({ type: () => true, limit: '20mb' }),
    async (req, res, next) => {
      try {
        if (!Buffer.isBuffer(req.body)) throw new Error('사진 파일을 확인해 주세요');
        res.json(
          await addPhoto(
            req.body,
            req.query.name,
            req.headers['content-type'],
            req.query.lastModified,
          ),
        );
      } catch (error) {
        next(error);
      }
    },
  );
  router.get('/api/attachments/:id', async (req, res) => {
    const file = await db.attachment(req.params.id);
    if (!file)
      return res.status(404).json({ error: { message: 'DB에서 사진을 찾을 수 없습니다' } });
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.type(file.mime).send(Buffer.from(file.data));
  });
  if (testReset)
    router.post('/api/state/reset', async (_req, res) => {
      db.reset();
      await db.flush();
      broadcast();
      res.json({ ok: true });
    });
  router.use((error, _req, res, _next) =>
    res.status(error.status || 400).json({ error: { message: error.message } }),
  );
  router.googlePhotos = googlePhotos.client;
  router.close = () => {
    for (const client of clients) client.end();
    clients.clear();
  };
  return router;
}
