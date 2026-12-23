// WebP thumbnails of ComfyUI images, cached on disk. Used by the app server and the Vite
// dev server, so it relies on plain Node requests and responses only.
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';

const DAY = 86400;
const YEAR = 31536000;
const PRUNE_EVERY = 500;

export function validOutputName(filename, subfolder, type) {
  if (typeof filename !== 'string' || !filename || /\.\.|[/\\\0]/.test(filename)) return false;
  if (subfolder && (typeof subfolder !== 'string' || /\.\.|[\\\0]/.test(subfolder))) return false;
  return !type || ['output', 'input', 'temp'].includes(type);
}

/**
 * @param {{ dir: string, upstream: string, sameOrigin: (req: any) => boolean, maxBytes?: number, fetcher?: typeof fetch }} options
 */
export function createThumbnails({
  dir,
  upstream,
  sameOrigin,
  maxBytes = 512 * 1024 * 1024,
  fetcher = fetch,
}) {
  const ready = mkdir(dir, { recursive: true });
  ready.catch(() => {});
  // The same image is often asked for by several screens at once; it is made one time.
  const pending = new Map();
  let written = 0;
  let pruning;

  // Files are named <hash of the image>-<version>.webp so a reused file name with a new
  // version never gets the old thumbnail, and every version can be removed together.
  const idOf = (filename, subfolder, type) =>
    createHash('sha256').update(`${filename}:${subfolder}:${type}`).digest('hex');

  // Drops the least recently used thumbnails once the folder is over its limit.
  function prune() {
    pruning ??= (async () => {
      await ready;
      const files = [];
      let total = 0;
      for (const name of await readdir(dir)) {
        const info = await stat(join(dir, name)).catch(() => null);
        if (!info?.isFile()) continue;
        files.push({ name, size: info.size, used: info.mtimeMs });
        total += info.size;
      }
      if (total <= maxBytes) return;
      files.sort((a, b) => a.used - b.used);
      for (const file of files) {
        if (total <= maxBytes * 0.9) break;
        await rm(join(dir, file.name), { force: true });
        total -= file.size;
      }
    })()
      .catch(() => {})
      .finally(() => {
        pruning = undefined;
      });
    return pruning;
  }

  async function make(path, params) {
    const viewUrl = new URL(`${upstream}/view`);
    for (const [key, value] of Object.entries(params)) if (value) viewUrl.searchParams.set(key, value);
    const response = await fetcher(viewUrl, { signal: AbortSignal.timeout(10000) });
    if (!response.ok)
      throw Object.assign(new Error('원본 이미지를 가져올 수 없습니다'), {
        status: response.status,
      });
    const webp = await sharp(Buffer.from(await response.arrayBuffer()))
      .resize(320, null, { withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    // A failed cache write still shows the image.
    try {
      await ready;
      const temp = `${path}.${process.pid}.tmp`;
      await writeFile(temp, webp);
      await rename(temp, path);
      if (++written % PRUNE_EVERY === 0) void prune();
    } catch {
      /* The thumbnail is made again next time. */
    }
    return webp;
  }

  async function read(path, params) {
    try {
      const cached = await readFile(path);
      const now = new Date();
      void utimes(path, now, now).catch(() => {});
      return cached;
    } catch {
      /* Not made yet. */
    }
    if (!pending.has(path))
      pending.set(
        path,
        make(path, params).finally(() => pending.delete(path)),
      );
    return pending.get(path);
  }

  async function handler(req, res) {
    const fail = (status, message) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({ error: { message } }));
    };
    if (!sameOrigin(req)) return fail(403, '같은 앱 주소에서 요청해 주세요');
    const query = new URL(req.originalUrl || req.url || '', 'http://localhost').searchParams;
    const filename = query.get('filename') || '';
    const subfolder = query.get('subfolder') || '';
    const type = query.get('type') || 'output';
    const version = query.get('v') || '';
    if (!validOutputName(filename, subfolder, type) || !/^\d{0,16}$/.test(version))
      return fail(400, '잘못된 썸네일 파라미터입니다');
    try {
      const path = join(dir, `${idOf(filename, subfolder, type)}-${version || 0}.webp`);
      const webp = await read(path, { filename, subfolder, type });
      res.statusCode = 200;
      res.setHeader('Content-Type', 'image/webp');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      // The version is the file's modified time, so a versioned address never changes.
      res.setHeader(
        'Cache-Control',
        version ? `private, max-age=${YEAR}, immutable` : `private, max-age=${DAY}`,
      );
      res.setHeader('Content-Length', webp.length);
      res.end(webp);
    } catch (error) {
      fail(error.status || 502, error.status ? error.message : '썸네일을 만들지 못했어요');
    }
  }

  // Removes every version of the given output files with one directory read.
  async function remove(files) {
    if (!files.length) return;
    const ids = new Set(files.map((file) => idOf(file.filename, file.subfolder, 'output')));
    await ready;
    const names = (await readdir(dir)).filter((name) => ids.has(name.slice(0, 64)));
    await Promise.all(names.map((name) => rm(join(dir, name), { force: true }).catch(() => {})));
  }

  return { handler, remove, prune };
}
