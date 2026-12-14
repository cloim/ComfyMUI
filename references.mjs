import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import express from 'express';
import sharp from 'sharp';
import { importImageFromUrl, ImportImageError } from './image-url-import.mjs';

const TOKEN_META_KEY = 'reference-api-token';
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const SUPPORTED_FORMATS = new Set(['jpeg', 'png', 'webp']);

export class ReferenceError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ReferenceError';
    this.status = status;
  }
}

function requestOrigin(req) {
  const forwardedProto =
    typeof req.headers['x-forwarded-proto'] === 'string'
      ? req.headers['x-forwarded-proto'].split(',')[0].trim()
      : '';
  const proto = forwardedProto || (req.secure ? 'https' : 'http');
  const forwardedHost =
    typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim()
      : '';
  const host = forwardedHost || req.headers.host || 'localhost:8189';
  return `${proto}://${host}`;
}

export function inferSourceSite(sourceUrl, explicitSite = '') {
  const cleaned = String(explicitSite || '').trim().slice(0, 40);
  if (cleaned) return cleaned;
  if (!sourceUrl) return '';
  try {
    const host = new URL(sourceUrl).hostname.toLowerCase().replace(/^www\./, '');
    if (host.includes('instagram.com') || host.includes('cdninstagram.com')) return 'Instagram';
    if (host === 'pin.it' || host.includes('pinterest.') || host.includes('pinimg.com'))
      return 'Pinterest';
    if (host === 'x.com' || host.endsWith('.x.com') || host.includes('twitter.com') || host.includes('twimg.com'))
      return 'X';
    if (host.includes('threads.net')) return 'Threads';
    if (host.includes('behance.net')) return 'Behance';
    if (host.includes('artstation.com')) return 'ArtStation';
    if (host.includes('pixiv.net')) return 'Pixiv';
    return host.slice(0, 40);
  } catch {
    return '';
  }
}

export function normalizeCollection(raw, sourceSite = '') {
  const cleaned = String(raw || '').trim().slice(0, 40);
  if (cleaned) return cleaned;
  if (sourceSite) return sourceSite;
  return '기본';
}

export function safeSourceUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href.slice(0, 1000);
    }
  } catch {
    // Ignore invalid URL
  }
  return '';
}

export function decodeBase64Image(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new ReferenceError('이미지 데이터가 비어 있어요', 400);
  const dataUrlMatch = /^data:([^;,]+);base64,(.+)$/i.exec(raw);
  const base64 = dataUrlMatch ? dataUrlMatch[2] : raw;
  const buf = Buffer.from(base64, 'base64');
  if (!buf.length) throw new ReferenceError('이미지 데이터를 읽을 수 없어요', 400);
  if (buf.length > MAX_IMAGE_BYTES) {
    throw new ReferenceError('20MB 이하의 이미지만 저장할 수 있어요', 413);
  }
  return buf;
}

export async function processReferenceBuffer(rawBuffer) {
  if (!Buffer.isBuffer(rawBuffer) || !rawBuffer.length) {
    throw new ReferenceError('이미지 파일을 확인해 주세요', 400);
  }
  if (rawBuffer.length > MAX_IMAGE_BYTES) {
    throw new ReferenceError('20MB 이하의 이미지만 저장할 수 있어요', 413);
  }

  let metadata;
  try {
    metadata = await sharp(rawBuffer, { limitInputPixels: 50_000_000 }).metadata();
  } catch {
    throw new ReferenceError('지원하지 않는 이미지 형식이에요 (JPG, PNG, WebP 지원)', 415);
  }
  if (!metadata.format || !metadata.width || !metadata.height) {
    throw new ReferenceError('이미지 파일을 확인해 주세요', 415);
  }

  let data = rawBuffer;
  let mime;
  let width = metadata.width;
  let height = metadata.height;

  if (SUPPORTED_FORMATS.has(metadata.format)) {
    mime = metadata.format === 'jpeg' ? 'image/jpeg' : `image/${metadata.format}`;
  } else {
    data = await sharp(rawBuffer, { limitInputPixels: 50_000_000 }).png().toBuffer();
    if (data.length > MAX_IMAGE_BYTES) {
      throw new ReferenceError('변환된 이미지가 20MB를 초과해요', 413);
    }
    mime = 'image/png';
  }

  const thumb = await sharp(data, { limitInputPixels: 50_000_000 })
    .rotate()
    .resize(360, null, { withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer();

  // Account for EXIF rotation dimensions when present (orientations 5-8 swap width & height)
  if (metadata.orientation && metadata.orientation >= 5 && metadata.orientation <= 8) {
    [width, height] = [height, width];
  }

  const hash = createHash('sha256').update(data).digest('hex');
  return { data, thumb, mime, width, height, hash };
}

export function getOrCreateReferenceToken(db) {
  let token = db.meta(TOKEN_META_KEY);
  if (!token || token.length < 24) {
    token = `cmref_${randomBytes(24).toString('base64url')}`;
    db.setMeta(TOKEN_META_KEY, token);
  }
  return token;
}

export function rotateReferenceToken(db) {
  const token = `cmref_${randomBytes(24).toString('base64url')}`;
  db.setMeta(TOKEN_META_KEY, token);
  return token;
}

function extractRequestToken(req) {
  const headerToken = req.headers['x-comfymui-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) return headerToken.trim();
  const auth = req.headers.authorization;
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match) return match[1].trim();
  }
  return '';
}

function tokenMatches(actual, expected) {
  if (!actual || !expected) return false;
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function referencesApi(db, { sameOrigin, fetchImpl, lookup } = {}) {
  const router = express.Router();

  // CORS support for Chrome Extension / external clipper calls authenticated via API token.
  router.use('/api/references', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (!sameOrigin || !sameOrigin(req))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-ComfyMUI-Token, Authorization');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      return res.end();
    }
    next();
  });

  const requireAppOnly = (req, res, next) => {
    if (sameOrigin && !sameOrigin(req)) {
      return res.status(403).json({ error: { message: '같은 앱 주소에서 요청해 주세요' } });
    }
    next();
  };

  const requireAppOrToken = (req, res, next) => {
    const provided = extractRequestToken(req);
    const expected = getOrCreateReferenceToken(db);
    if (provided && tokenMatches(provided, expected)) {
      return next();
    }
    if (sameOrigin && sameOrigin(req)) {
      return next();
    }
    return res.status(401).json({
      error: { message: '연결 토큰이 올바르지 않아요. ComfyMUI 설정 > 연결에서 토큰을 확인해 주세요' },
    });
  };

  router.get('/api/references/token', requireAppOnly, async (req, res) => {
    const token = getOrCreateReferenceToken(db);
    await db.flush();
    const stats = await db.referenceStats();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      token,
      serverUrl: requestOrigin(req),
      total: stats.total,
      collections: stats.collections,
    });
  });

  router.post('/api/references/token/rotate', requireAppOnly, async (req, res) => {
    const token = rotateReferenceToken(db);
    await db.flush();
    const stats = await db.referenceStats();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      token,
      serverUrl: requestOrigin(req),
      total: stats.total,
      collections: stats.collections,
    });
  });

  router.get('/api/references/ping', requireAppOrToken, async (_req, res) => {
    const stats = await db.referenceStats();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, total: stats.total, collections: stats.collections });
  });

  router.get('/api/references', requireAppOrToken, async (req, res) => {
    const collection = typeof req.query.collection === 'string' ? req.query.collection.trim() : '';
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const limit = Math.min(Math.max(Number(req.query.limit) || 60, 1), 200);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    res.setHeader('Cache-Control', 'no-store');
    res.json(await db.listReferences({ collection, query, limit, offset }));
  });

  async function saveRawImage(rawBuffer, meta) {
    const processed = await processReferenceBuffer(rawBuffer);
    const sourceUrl = safeSourceUrl(meta.sourceUrl);
    const sourceSite = inferSourceSite(sourceUrl, meta.sourceSite);
    const collection = normalizeCollection(meta.collection, sourceSite);
    const title = String(meta.title || '').trim().slice(0, 160);
    return db.addReference({
      ...processed,
      title,
      collection,
      sourceUrl,
      sourceSite,
    });
  }

  // Raw binary image upload (Content-Type: image/*) OR JSON upload (imageDataUrl / imageBase64 / url).
  router.post(
    '/api/references',
    requireAppOrToken,
    (req, res, next) => {
      const ct = (req.headers['content-type'] || '').toLowerCase();
      if (ct.startsWith('image/') || ct === 'application/octet-stream') {
        return express.raw({ type: () => true, limit: '20mb' })(req, res, next);
      }
      return express.json({ limit: '28mb' })(req, res, next);
    },
    async (req, res) => {
      try {
        if (Buffer.isBuffer(req.body)) {
          const result = await saveRawImage(req.body, {
            title: req.query.title,
            collection: req.query.collection,
            sourceUrl: req.query.sourceUrl,
            sourceSite: req.query.sourceSite,
          });
          res.setHeader('Cache-Control', 'no-store');
          return res.status(result.deduplicated ? 200 : 201).json(result);
        }

        const body = req.body && typeof req.body === 'object' ? req.body : {};
        if (typeof body.imageDataUrl === 'string' || typeof body.imageBase64 === 'string') {
          const buf = decodeBase64Image(body.imageDataUrl || body.imageBase64);
          const result = await saveRawImage(buf, body);
          res.setHeader('Cache-Control', 'no-store');
          return res.status(result.deduplicated ? 200 : 201).json(result);
        }

        if (typeof body.url === 'string' && body.url.trim()) {
          const imported = await importImageFromUrl(body.url, {
            ...(fetchImpl && { fetchImpl }),
            ...(lookup && { lookup }),
          });
          const result = await saveRawImage(imported.buffer, {
            title: body.title,
            collection: body.collection,
            sourceUrl: body.sourceUrl || body.url,
            sourceSite: body.sourceSite,
          });
          res.setHeader('Cache-Control', 'no-store');
          return res.status(result.deduplicated ? 200 : 201).json(result);
        }

        throw new ReferenceError('저장할 이미지 파일 또는 링크를 보내 주세요', 400);
      } catch (error) {
        if (error instanceof ReferenceError || error instanceof ImportImageError) {
          return res.status(error.status).json({ error: { message: error.message } });
        }
        return res
          .status(500)
          .json({ error: { message: `레퍼런스 저장 중 오류가 발생했어요: ${error.message}` } });
      }
    },
  );

  router.patch(
    '/api/references/:id',
    requireAppOrToken,
    express.json({ limit: '8kb' }),
    async (req, res) => {
      const updated = await db.updateReference(req.params.id, req.body || {});
      if (!updated) {
        return res.status(404).json({ error: { message: '레퍼런스 이미지를 찾을 수 없어요' } });
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json({ item: updated });
    },
  );

  router.post(
    '/api/references/bulk-delete',
    requireAppOrToken,
    express.json({ limit: '64kb' }),
    async (req, res) => {
      const raw = req.body?.ids;
      if (!Array.isArray(raw)) {
        return res.status(400).json({ error: { message: '삭제할 이미지 목록을 선택해 주세요' } });
      }
      const ids = Array.from(
        new Set(raw.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)),
      ).slice(0, 500);
      if (!ids.length) {
        return res.status(400).json({ error: { message: '삭제할 이미지가 없어요' } });
      }
      const deleted = await db.deleteReferences(ids);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ deleted });
    },
  );

  router.delete('/api/references/:id', requireAppOrToken, async (req, res) => {
    const ok = await db.deleteReference(req.params.id);
    if (!ok) {
      return res.status(404).json({ error: { message: '레퍼런스 이미지를 찾을 수 없어요' } });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ deleted: true });
  });

  router.get('/api/references/:id/thumb', requireAppOrToken, async (req, res) => {
    const row = await db.referenceThumb(req.params.id);
    if (!row) {
      return res.status(404).json({ error: { message: '썸네일을 찾을 수 없어요' } });
    }
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.type('image/webp').send(Buffer.from(row.thumb));
  });

  router.get('/api/references/:id/image', requireAppOrToken, async (req, res) => {
    const row = await db.referenceImage(req.params.id);
    if (!row) {
      return res.status(404).json({ error: { message: '레퍼런스 이미지를 찾을 수 없어요' } });
    }
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('X-Reference-Title', encodeURIComponent(row.title || ''));
    res.type(row.mime).send(Buffer.from(row.data));
  });

  return router;
}
