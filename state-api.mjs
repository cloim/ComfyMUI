import express from 'express';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { STATE_KEY } from './state-db.mjs';
import { referencesApi } from './references.mjs';
import { googlePhotosApi } from './google-photos.mjs';
import { sameOrigin } from './request-guard.mjs';

// Routes the shared state server (STATE_URL) answers for every app server: saved state,
// attachments, reference library, Google Photos OAuth/API, output history and thumbnails.
export const SHARED_API_PATH =
  /^\/(?:api\/(?:state|attachments|gallery|outputs|references|google-photos)|comfy\/thumb|comfy-thumb)(?:[/?]|$)/;

export { sameOrigin as sameStateOrigin };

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
  {
    upstream,
    sameOrigin,
    testReset = false,
    googlePhotosFetch,
    referenceFetch,
    referenceLookup,
    env,
  },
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
  /** @type {Map<import('express').Response, boolean>} Open event streams and whether each takes patches. */
  const clients = new Map();
  // `listPatches` tells the app that this server accepts record lists as changes only.
  const snapshot = () => ({
    entries: db.entries(),
    full: true,
    listPatches: true,
    ...db.syncMetadata(),
  });
  // The changed records of a list stand in for the whole list, and the draft archive is
  // left out while it is unchanged. Older app tabs still get every value in full.
  const wire = ({ archiveChanged, patches, ...result }, asPatches) => {
    if (!asPatches) return result;
    const { syncArchive, ...rest } = result;
    const entries = Object.fromEntries(
      Object.entries(result.entries).map(([key, entry]) => {
        if (!patches[key]) return [key, entry];
        const { value: _full, ...stamp } = entry;
        return [key, { ...stamp, patch: patches[key] }];
      }),
    );
    return { ...rest, entries, ...(archiveChanged && { syncArchive }) };
  };
  // The id lets a reconnecting browser say which version it already has.
  const send = (response, body) =>
    response.write(
      `id: ${body.epoch}:${body.version}\nevent: state\ndata: ${JSON.stringify(body)}\n\n`,
    );
  function broadcast(result) {
    if (!clients.size) return;
    const bodies = new Map();
    for (const [client, asPatches] of clients) {
      const mode = Boolean(result) && asPatches;
      if (!bodies.has(mode)) bodies.set(mode, result ? wire(result, mode) : snapshot());
      send(client, bodies.get(mode));
    }
  }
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
    const needed = !db.meta('browser-import:' + id);
    const { epoch, version } = db.syncMetadata();
    const etag = `"${epoch}:${version}"`;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('ETag', etag);
    if (!needed && String(req.headers['if-none-match'] || '').replace(/^W\//, '') === etag)
      return res.status(304).end();
    res.json({ ...snapshot(), migration: { needed } });
  });
  router.get('/api/state/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const { epoch, version } = db.syncMetadata();
    const known = req.headers['last-event-id'] || req.query.since;
    if (known === `${epoch}:${version}`) res.write(': up to date\n\n');
    else send(res, snapshot());
    clients.set(res, req.query.patch === '1');
    const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000);
    req.on('close', () => {
      clearInterval(heartbeat);
      clients.delete(res);
    });
  });
  const readState = express.json({ limit: '32mb' });
  async function writeState(req, res) {
    // Only the patch route takes partial lists. An older server has no such route, so it can
    // never store the changed records as if they were the whole list.
    const asPatches = req.path === '/api/state/patch';
    const {
      values,
      revisions,
      bases,
      partial,
      clientId,
      sequence,
      archivePrevious,
      conflictDrafts,
    } = req.body || {};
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
      partial: asPatches && Array.isArray(partial) ? partial : [],
      clientId: typeof clientId === 'string' && clientId.length <= 80 ? clientId : undefined,
      sequence: Number.isSafeInteger(sequence) && sequence > 0 ? sequence : undefined,
      archivePrevious: Array.isArray(archivePrevious) ? archivePrevious : [],
      conflictDrafts: Array.isArray(conflictDrafts) ? conflictDrafts : [],
    });
    await db.flush();
    broadcast(result);
    res
      .status(Object.keys(result.conflicts).length ? 409 : 200)
      .json(wire(result, asPatches));
  }
  router.post('/api/state', readState, writeState);
  router.post('/api/state/patch', readState, writeState);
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
  router.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const message =
      error.type === 'entity.too.large' ? '저장할 내용이 너무 커요' : error.message;
    res.status(error.status || 400).json({ error: { message } });
  });
  router.googlePhotos = googlePhotos.client;
  router.close = () => {
    for (const client of clients.keys()) client.end();
    clients.clear();
  };
  return router;
}
