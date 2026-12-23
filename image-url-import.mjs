import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

const MAX_REDIRECTS = 6;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 12000;
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SUPPORTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const CONVERTIBLE_IMAGE_TYPES = new Set(['image/avif', 'image/gif', 'image/bmp', 'image/tiff']);

export class ImportImageError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ImportImageError';
    this.status = status;
  }
}

// Extracts the first http(s) URL from raw input (handles Pinterest mobile share text + URL).
export function extractHttpUrl(input) {
  const text = String(input || '').trim();
  if (!text) throw new ImportImageError('이미지 또는 핀터레스트 공유 링크를 입력해 주세요', 400);
  const match = /https?:\/\/[^\s<>"'`]+/i.exec(text);
  const candidate = (match ? match[0] : text).replace(/[),.;!?]+$/, '');
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new ImportImageError('올바른 웹 링크(http/https)를 입력해 주세요', 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ImportImageError('http 또는 https 링크만 지원해요', 400);
  }
  if (parsed.username || parsed.password) {
    throw new ImportImageError('인증 정보가 포함된 링크는 지원하지 않아요', 400);
  }
  return parsed;
}

const reserved = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
])
  reserved.addSubnet(net, prefix, 'ipv4');
// Public IPv6 addresses are all in 2000::/3. What is outside, and the ranges inside that
// carry another address (Teredo, 6to4) or are not routed, is refused.
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const specialV6 = new BlockList();
specialV6.addSubnet('2001::', 23, 'ipv6');
specialV6.addSubnet('2001:db8::', 32, 'ipv6');
specialV6.addSubnet('2002::', 16, 'ipv6');
specialV6.addSubnet('3fff::', 20, 'ipv6');

export function isPrivateIp(address) {
  const raw = String(address || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '');
  const version = isIP(raw);
  if (version === 4) return reserved.check(raw, 'ipv4');
  if (version === 6) {
    // The URL parser writes every form of a mapped address the same way (::ffff:7f00:1).
    const canonical = new URL(`http://[${raw}]`).hostname.slice(1, -1);
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
    if (mapped) {
      const [high, low] = [mapped[1], mapped[2]].map((part) => parseInt(part, 16));
      return reserved.check(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`, 'ipv4');
    }
    return !publicV6.check(canonical, 'ipv6') || specialV6.check(canonical, 'ipv6');
  }
  return true;
}

// Returns the checked addresses of the host, so the request can connect to exactly those.
export async function assertPublicUrl(url, lookup = dnsLookup) {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new ImportImageError('로컬 또는 내부 네트워크 주소는 불러올 수 없어요', 400);
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) {
      throw new ImportImageError('로컬 또는 사설 IP 주소는 불러올 수 없어요', 400);
    }
    return [{ address: host, family: isIP(host) }];
  }
  let records;
  try {
    records = await lookup(host, { all: true });
  } catch {
    throw new ImportImageError('링크의 서버 주소를 찾을 수 없어요', 502);
  }
  if (!Array.isArray(records) || !records.length) {
    throw new ImportImageError('링크의 서버 주소를 찾을 수 없어요', 502);
  }
  for (const record of records) {
    if (isPrivateIp(record.address)) {
      throw new ImportImageError('로컬 또는 사설 네트워크로 연결되는 링크는 불러올 수 없어요', 400);
    }
  }
  return records.map((record) => ({
    address: record.address,
    family: record.family || isIP(record.address),
  }));
}

// fetch() would look the name up again and could get another address than the checked one
// (DNS rebinding). This connects to the checked addresses only.
export function fetchPinned(href, { headers, signal, addresses, method = 'GET' }) {
  const url = new URL(href);
  const secure = url.protocol === 'https:';
  return new Promise((resolve, reject) => {
    const request = (secure ? httpsRequest : httpRequest)(
      url,
      {
        method,
        signal,
        agent: false,
        headers: { 'Accept-Encoding': 'gzip, deflate, br', ...headers },
        lookup: (_host, options, done) =>
          options?.all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family),
      },
      (message) => {
        const status = message.statusCode || 502;
        const responseHeaders = new Headers();
        for (let i = 0; i < message.rawHeaders.length; i += 2) {
          try {
            responseHeaders.append(message.rawHeaders[i], message.rawHeaders[i + 1]);
          } catch {
            /* A malformed header is not needed here. */
          }
        }
        if ([204, 205, 304].includes(status)) {
          message.resume();
          return resolve(new Response(null, { status, headers: responseHeaders }));
        }
        const encoding = String(message.headers['content-encoding'] || '').toLowerCase();
        const decoder = { gzip: createGunzip, 'x-gzip': createGunzip, deflate: createInflate, br: createBrotliDecompress }[encoding]?.();
        let body = message;
        if (decoder) {
          // The length belongs to the compressed bytes; the reader counts the real ones.
          responseHeaders.delete('content-length');
          responseHeaders.delete('content-encoding');
          message.on('error', (error) => decoder.destroy(error));
          decoder.on('close', () => message.destroy());
          body = message.pipe(decoder);
        }
        resolve(new Response(Readable.toWeb(body), { status, headers: responseHeaders }));
      },
    );
    request.on('error', reject);
    request.end();
  });
}

export function isPinterestHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return (
    host === 'pin.it' ||
    host === 'i.pinimg.com' ||
    /^(?:[a-z0-9-]+\.)*pinterest(?:\.co)?\.[a-z]{2,}$/i.test(host)
  );
}

export function extractPinterestPinId(url) {
  try {
    const parsed = url instanceof URL ? url : new URL(url);
    if (!isPinterestHost(parsed.hostname)) return '';
    const match = /\/pin\/(?:[^/?#]*--)?(\d+)(?:[/?#]|$)/i.exec(parsed.pathname);
    return match ? match[1] : '';
  } catch {
    return '';
  }
}

function upgradePinimgUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.toLowerCase() !== 'i.pinimg.com') return [];
    const sized = /^\/(?:236x|474x|564x|736x|1200x)\//i;
    if (sized.test(parsed.pathname)) {
      const variants = [];
      for (const prefix of ['/originals/', '/1200x/', '/736x/']) {
        const next = new URL(parsed.href);
        next.pathname = parsed.pathname.replace(sized, prefix);
        if (!variants.includes(next.href)) variants.push(next.href);
      }
      if (!variants.includes(parsed.href)) variants.push(parsed.href);
      return variants;
    }
    return [parsed.href];
  } catch {
    return [];
  }
}

function isIgnoredPinterestAsset(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.toLowerCase() === 's.pinimg.com') return true;
  } catch {
    // fall through to pattern checks
  }
  return /(?:pinterest[_-]?logo|facebook_share_image|default_open_graph|favicon|\/webapp\/|\/75x75_RS\/|\/30x30_RS\/|\/140x140_RS\/|\/60x60_RS\/|\/avatars\/)/i.test(
    rawUrl,
  );
}

export function isPinterestNonPinPage(url) {
  try {
    const parsed = url instanceof URL ? url : new URL(url);
    if (!isPinterestHost(parsed.hostname)) return false;
    if (parsed.hostname.toLowerCase() === 'i.pinimg.com') return false;
    if (parsed.searchParams.get('show_error') === 'true') return true;
    return !extractPinterestPinId(parsed);
  } catch {
    return false;
  }
}

function decodeHtmlEntity(text) {
  return text
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#x2F;', '/')
    .replaceAll('&#47;', '/');
}

function decodeJsonUrl(text) {
  return text.replaceAll('\\u002F', '/').replaceAll('\\u002f', '/').replaceAll('\\/', '/');
}

// Extracts candidate image URLs from an HTML page, preferring Pinterest originals when available.
export function extractImageUrlsFromHtml(html, pageUrl) {
  const candidates = [];
  const seen = new Set();
  // Strip inline CSS blocks so Pinterest UI button icons inside url(...) are never mistaken for the pin image.
  const cleanedHtml = html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  const push = (raw) => {
    if (!raw) return;
    let resolved;
    try {
      resolved = new URL(decodeHtmlEntity(raw.trim()), pageUrl).href;
    } catch {
      return;
    }
    if (!/^https?:\/\//i.test(resolved)) return;
    const onPinterest = isPinterestHost(new URL(pageUrl).hostname);
    if (onPinterest) {
      if (isIgnoredPinterestAsset(resolved)) return;
      if (new URL(resolved).hostname.toLowerCase() !== 'i.pinimg.com') return;
    }
    const expanded = upgradePinimgUrl(resolved);
    for (const item of expanded.length ? expanded : [resolved]) {
      if (!seen.has(item)) {
        seen.add(item);
        candidates.push(item);
      }
    }
  };

  // 1. Pinterest embedded JSON "orig" image object (full resolution)
  for (const match of cleanedHtml.matchAll(
    /"orig"\s*:\s*\{[^{}]{0,200}"url"\s*:\s*"(https?:\\?\/\\?\/i\.pinimg\.com[^"]+)"/gi,
  )) {
    push(decodeJsonUrl(match[1]));
  }

  // 2. OpenGraph / Twitter / high-priority preload image metadata
  const metaPatterns = [
    /<meta[^>]+(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image(?::src)?)["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image(?::src)?)["']/gi,
    /<link[^>]+rel=["']preload["'][^>]+as=["']image["'][^>]+href=["']([^"']+)["']/gi,
    /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']preload["'][^>]+as=["']image["']/gi,
  ];
  for (const pattern of metaPatterns) {
    for (const match of cleanedHtml.matchAll(pattern)) push(match[1]);
  }

  // 3. Fallback: pinimg URLs in body/JSON (after <style> stripped so UI icons are excluded)
  for (const match of cleanedHtml.matchAll(
    /https?:(?:\\\/|\/){2}i\.pinimg\.com(?:\\\/|\/)(?:originals|1200x|736x|564x)(?:\\\/|\/)[^"'\s<>\\)]+?\.(?:jpg|jpeg|png|webp)/gi,
  )) {
    push(decodeJsonUrl(match[0]));
  }

  return candidates;
}

export async function readLimitedBytes(response, maxBytes) {
  const length = Number(response.headers.get('content-length') || 0);
  if (length > maxBytes) {
    throw new ImportImageError('20MB 이하의 이미지만 불러올 수 있어요', 413);
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new ImportImageError('20MB 이하의 이미지만 불러올 수 있어요', 413);
    }
    return buf;
  }
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new ImportImageError('20MB 이하의 이미지만 불러올 수 있어요', 413);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

function sniffImageType(buffer, headerType = '') {
  const normalized = headerType.split(';')[0].trim().toLowerCase();
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buffer.length >= 6 && /^GIF8[79]a/.test(buffer.subarray(0, 6).toString('ascii'))) {
    return 'image/gif';
  }
  if (SUPPORTED_IMAGE_TYPES.has(normalized) || CONVERTIBLE_IMAGE_TYPES.has(normalized)) {
    return normalized;
  }
  return '';
}

function pinterestCookieHeader(targetUrl, explicitCookie) {
  const raw = (explicitCookie ?? process.env.PINTEREST_COOKIE ?? '').trim();
  if (!raw) return '';
  try {
    const host = (targetUrl instanceof URL ? targetUrl : new URL(targetUrl)).hostname.toLowerCase();
    if (/^(?:[a-z0-9-]+\.)*pinterest\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(host)) return raw;
  } catch {
    return '';
  }
  return '';
}

async function fetchSafely(
  initialUrl,
  { fetchImpl, lookup, accept, signal, headers: extraHeaders, stopOnPinterestPin = false, pinterestCookie },
) {
  let current = initialUrl instanceof URL ? initialUrl : new URL(initialUrl);
  const visitedUrls = [current.href];
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const addresses = await assertPublicUrl(current, lookup);
    const mergedHeaders = {
      'User-Agent': BROWSER_UA,
      Accept: accept,
      'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
      ...extraHeaders,
    };
    // Pinterest session cookies stay with Pinterest when a redirect leaves it.
    if (!isPinterestHost(current.hostname)) delete mergedHeaders.Cookie;
    const pinCookie = pinterestCookieHeader(current, pinterestCookie);
    if (pinCookie && !mergedHeaders.Cookie) {
      mergedHeaders.Cookie = pinCookie;
    }
    const response = await fetchImpl(current.href, {
      method: 'GET',
      redirect: 'manual',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
        : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: mergedHeaders,
      addresses,
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      const location = response.headers.get('location');
      if (!location) throw new ImportImageError('리다이렉트 주소를 찾을 수 없어요', 502);
      current = new URL(location, current);
      if (current.protocol !== 'http:' && current.protocol !== 'https:') {
        throw new ImportImageError('지원하지 않는 리다이렉트 주소예요', 400);
      }
      visitedUrls.push(current.href);
      if (stopOnPinterestPin && extractPinterestPinId(current)) {
        await assertPublicUrl(current, lookup);
        return { response: null, finalUrl: current, visitedUrls };
      }
      continue;
    }
    return { response, finalUrl: current, visitedUrls };
  }
  throw new ImportImageError('리다이렉트가 너무 많아 링크를 열 수 없어요', 502);
}

async function normalizeImageBuffer(buffer, headerType) {
  const detected = sniffImageType(buffer, headerType);
  if (!detected) return null;
  if (SUPPORTED_IMAGE_TYPES.has(detected)) {
    return { buffer, contentType: detected };
  }
  if (CONVERTIBLE_IMAGE_TYPES.has(detected)) {
    const sharp = (await import('sharp')).default;
    const png = await sharp(buffer, { limitInputPixels: 50_000_000 }).png().toBuffer();
    if (png.length > MAX_IMAGE_BYTES) {
      throw new ImportImageError('변환된 이미지가 20MB를 초과해요', 413);
    }
    return { buffer: png, contentType: 'image/png' };
  }
  return null;
}

async function tryDownloadCandidates(candidates, { fetchImpl, lookup, signal }) {
  for (const candidate of candidates.slice(0, 8)) {
    try {
      const { response: imgRes } = await fetchSafely(candidate, {
        fetchImpl,
        lookup,
        accept: 'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8',
        signal,
      });
      if (!imgRes.ok) continue;
      const buf = await readLimitedBytes(imgRes, MAX_IMAGE_BYTES);
      const normalized = await normalizeImageBuffer(buf, imgRes.headers.get('content-type') || '');
      if (normalized) return { ...normalized, sourceUrl: candidate };
    } catch (err) {
      if (err instanceof ImportImageError && err.status === 413) throw err;
    }
  }
  return null;
}

function collectPinCandidatesFromJson(data) {
  const candidates = [];
  const seen = new Set();
  const push = (raw) => {
    if (typeof raw !== 'string' || !raw) return;
    if (isIgnoredPinterestAsset(raw)) return;
    const expanded = upgradePinimgUrl(raw);
    for (const item of expanded.length ? expanded : [raw]) {
      if (!seen.has(item)) {
        seen.add(item);
        candidates.push(item);
      }
    }
  };
  if (data && typeof data === 'object') {
    const imgs = data.images;
    if (imgs && typeof imgs === 'object') {
      for (const key of ['orig', 'originals', '1200x', '736x', '564x', '474x', '236x']) {
        push(imgs[key]?.url);
      }
    }
    // Story / Idea pins store per-page images under story_pin_data.pages
    const pages = data.story_pin_data?.pages;
    if (Array.isArray(pages)) {
      for (const page of pages) {
        const pImgs = page?.image?.images || page?.blocks?.[0]?.image?.images;
        if (pImgs && typeof pImgs === 'object') {
          for (const key of ['originals', 'orig', '1200x', '736x', '564x']) {
            push(pImgs[key]?.url);
          }
        }
      }
    }
    // Video pins store a cover thumbnail under videos.video_list
    const videoList = data.videos?.video_list;
    if (videoList && typeof videoList === 'object') {
      for (const entry of Object.values(videoList)) {
        push(entry?.thumbnail);
      }
    }
  }
  return candidates;
}

async function fetchPinterestOembedCandidates(pinId, { fetchImpl, lookup, signal, pinterestCookie }) {
  const oembedUrl = `https://www.pinterest.com/oembed.json?url=${encodeURIComponent(
    `https://www.pinterest.com/pin/${pinId}/`,
  )}`;
  try {
    const { response } = await fetchSafely(oembedUrl, {
      fetchImpl,
      lookup,
      accept: 'application/json,*/*;q=0.8',
      signal,
      pinterestCookie,
    });
    if (!response?.ok) return [];
    const buf = await readLimitedBytes(response, 256 * 1024);
    const data = JSON.parse(buf.toString('utf8'));
    if (typeof data?.thumbnail_url !== 'string' || !data.thumbnail_url) return [];
    const expanded = upgradePinimgUrl(data.thumbnail_url);
    return expanded.length ? expanded : [data.thumbnail_url];
  } catch {
    return [];
  }
}

async function fetchPinterestResourceCandidates(
  pinId,
  { fetchImpl, lookup, signal, pinterestCookie },
) {
  try {
    const { response: bootRes } = await fetchSafely('https://www.pinterest.com/', {
      fetchImpl,
      lookup,
      accept: 'text/html,*/*;q=0.8',
      signal,
      pinterestCookie,
    });
    const setCookies =
      typeof bootRes?.headers?.getSetCookie === 'function' ? bootRes.headers.getSetCookie() : [];
    const cookiePairs = setCookies.map((c) => c.split(';')[0]).filter(Boolean);
    const extraCookie = pinterestCookieHeader('https://www.pinterest.com/', pinterestCookie);
    if (extraCookie) cookiePairs.push(extraCookie);
    const mergedCookie = cookiePairs.join('; ');
    const csrfMatch = /(?:^|;\s*)csrftoken=([^;]+)/i.exec(mergedCookie);
    const csrf = csrfMatch ? csrfMatch[1] : '';
    const data = encodeURIComponent(
      JSON.stringify({
        options: { id: pinId, field_set_key: 'unauth_react_main_pin' },
        context: {},
      }),
    );
    const apiUrl = `https://www.pinterest.com/resource/PinResource/get/?source_url=%2Fpin%2F${pinId}%2F&data=${data}`;
    const { response } = await fetchSafely(apiUrl, {
      fetchImpl,
      lookup,
      accept: 'application/json, text/javascript, */*; q=0.01',
      signal,
      pinterestCookie,
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        ...(csrf && { 'X-CSRFToken': csrf }),
        'X-Pinterest-AppState': 'active',
        'X-Pinterest-Source-Url': `/pin/${pinId}/`,
        'X-Pinterest-PWS-Handler': 'www/pin/[id].js',
        Referer: `https://www.pinterest.com/pin/${pinId}/`,
        ...(mergedCookie && { Cookie: mergedCookie }),
      },
    });
    if (!response) return { candidates: [], notFound: false };
    const buf = await readLimitedBytes(response, 512 * 1024);
    const payload = JSON.parse(buf.toString('utf8'));
    const errCode = payload?.resource_response?.error?.api_error_code;
    const httpStatus = payload?.resource_response?.error?.http_status;
    if (response.status === 404 || httpStatus === 404 || errCode === 50) {
      return { candidates: [], notFound: true };
    }
    if (!response.ok) return { candidates: [], notFound: false };
    return {
      candidates: collectPinCandidatesFromJson(payload?.resource_response?.data),
      notFound: false,
    };
  } catch {
    return { candidates: [], notFound: false };
  }
}

async function fetchPinterestPidgetCandidates(pinId, { fetchImpl, lookup, signal }) {
  try {
    const { response } = await fetchSafely(
      `https://widgets.pinterest.com/v3/pidgets/pins/info/?pin_ids=${encodeURIComponent(pinId)}`,
      {
        fetchImpl,
        lookup,
        accept: 'application/json,*/*;q=0.8',
        signal,
      },
    );
    if (!response?.ok) return [];
    const buf = await readLimitedBytes(response, 256 * 1024);
    const payload = JSON.parse(buf.toString('utf8'));
    const first = Array.isArray(payload?.data) ? payload.data[0] : null;
    return collectPinCandidatesFromJson(first);
  } catch {
    return [];
  }
}

async function resolvePinterestPinById(pinId, opts) {
  // 1. Official oEmbed (fast single request for public pins)
  const oembedCandidates = await fetchPinterestOembedCandidates(pinId, opts);
  const fromOembed = await tryDownloadCandidates(oembedCandidates, opts);
  if (fromOembed) return { downloaded: fromOembed, notFound: false };

  // 2. PinResource API (returns exact orig URL, PNG/JPG/WebP, story/video covers, and 404 status)
  const resource = await fetchPinterestResourceCandidates(pinId, opts);
  const fromResource = await tryDownloadCandidates(resource.candidates, opts);
  if (fromResource) return { downloaded: fromResource, notFound: false };

  // 3. Pidgets API fallback
  const pidgetCandidates = await fetchPinterestPidgetCandidates(pinId, opts);
  const fromPidget = await tryDownloadCandidates(pidgetCandidates, opts);
  if (fromPidget) return { downloaded: fromPidget, notFound: false };

  // 4. Canonical pin page HTML (only when it stays on a real /pin/ URL)
  try {
    const canonical = await fetchSafely(`https://www.pinterest.com/pin/${pinId}/`, {
      ...opts,
      accept: 'text/html,*/*;q=0.8',
    });
    if (canonical.response?.ok && !isPinterestNonPinPage(canonical.finalUrl)) {
      const htmlBuf = await readLimitedBytes(canonical.response, MAX_HTML_BYTES);
      const htmlCandidates = extractImageUrlsFromHtml(
        htmlBuf.toString('utf8'),
        canonical.finalUrl.href,
      );
      const fromHtml = await tryDownloadCandidates(htmlCandidates, opts);
      if (fromHtml) return { downloaded: fromHtml, notFound: false };
    }
  } catch {
    // fall through
  }

  return { downloaded: null, notFound: resource.notFound };
}

const PINTEREST_PRIVATE_ERROR =
  '이 핀터레스트 링크는 비공개(비밀 보드) 또는 로그인 전용·삭제된 핀이라 공유 링크만으로 가져올 수 없어요. 핀터레스트에서 이미지를 우클릭해 "이미지 복사" 후 붙여넣기(Ctrl+V)하거나, "이미지 주소 복사" 또는 이미지를 드래그해서 넣어 주세요';

// Resolves a Pinterest share link (pin.it / pinterest.* / i.pinimg.com) or direct image URL
// into verified JPG/PNG/WebP bytes.
/**
 * @param {string} rawInput
 * @param {{ fetchImpl?: any, lookup?: typeof dnsLookup, signal?: AbortSignal, pinterestCookie?: string }} [options]
 */
export async function importImageFromUrl(
  rawInput,
  { fetchImpl = fetchPinned, lookup = dnsLookup, signal, pinterestCookie } = {},
) {
  const initialUrl = extractHttpUrl(rawInput);
  const opts = { fetchImpl, lookup, signal, pinterestCookie };

  // If the user pasted a direct i.pinimg.com URL, try upgrading to /originals/ first.
  const directCandidates = upgradePinimgUrl(initialUrl.href);
  if (directCandidates.length > 1) {
    const downloaded = await tryDownloadCandidates(directCandidates, opts);
    if (downloaded) return downloaded;
  }

  // If the user already pasted a pinterest.*/pin/<id> URL, resolve via Pinterest APIs first.
  const initialPinId = extractPinterestPinId(initialUrl);
  if (initialPinId) {
    const resolved = await resolvePinterestPinById(initialPinId, opts);
    if (resolved.downloaded) return resolved.downloaded;
    if (resolved.notFound) throw new ImportImageError(PINTEREST_PRIVATE_ERROR, 422);
  }

  const isShortPinIt = initialUrl.hostname.toLowerCase() === 'pin.it';
  let fetched;
  try {
    fetched = await fetchSafely(initialUrl, {
      ...opts,
      accept: 'image/avif,image/webp,image/png,image/jpeg,text/html;q=0.9,*/*;q=0.8',
      stopOnPinterestPin: isShortPinIt,
    });
  } catch (err) {
    if (err instanceof ImportImageError) throw err;
    throw new ImportImageError('링크에 연결하지 못했어요. 주소를 확인해 주세요', 502);
  }

  const { response, finalUrl, visitedUrls } = fetched;

  // Capture Pin ID from ANY redirect hop (pin.it -> /pin/<id>/sent/ -> /?show_error=true).
  const resolvedPinId =
    visitedUrls.map((u) => extractPinterestPinId(u)).find(Boolean) ||
    extractPinterestPinId(finalUrl);
  if (resolvedPinId && resolvedPinId !== initialPinId) {
    const resolved = await resolvePinterestPinById(resolvedPinId, opts);
    if (resolved.downloaded) return resolved.downloaded;
    if (resolved.notFound || isPinterestNonPinPage(finalUrl)) {
      throw new ImportImageError(PINTEREST_PRIVATE_ERROR, 422);
    }
  }

  if (!response) {
    throw new ImportImageError(PINTEREST_PRIVATE_ERROR, 422);
  }

  if (isPinterestNonPinPage(finalUrl)) {
    throw new ImportImageError(PINTEREST_PRIVATE_ERROR, 422);
  }

  if (!response.ok) {
    throw new ImportImageError(
      `링크를 불러오지 못했어요 (HTTP ${response.status}). 공개 링크인지 확인해 주세요`,
      502,
    );
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.startsWith('image/')) {
    const buf = await readLimitedBytes(response, MAX_IMAGE_BYTES);
    const normalized = await normalizeImageBuffer(buf, contentType);
    if (!normalized) {
      throw new ImportImageError('지원하지 않는 이미지 형식이에요 (JPG, PNG, WebP 지원)', 415);
    }
    return { ...normalized, sourceUrl: finalUrl.href };
  }

  // HTML page (Pinterest pin page or generic web page with og:image)
  const htmlBuf = await readLimitedBytes(response, MAX_HTML_BYTES);
  // Some servers send images without an image/* Content-Type header; check magic bytes too.
  const sniffedDirect = await normalizeImageBuffer(htmlBuf, contentType);
  if (sniffedDirect) {
    return { ...sniffedDirect, sourceUrl: finalUrl.href };
  }

  const html = htmlBuf.toString('utf8');
  const candidates = extractImageUrlsFromHtml(html, finalUrl.href);
  if (!candidates.length) {
    throw new ImportImageError(
      isPinterestHost(finalUrl.hostname)
        ? PINTEREST_PRIVATE_ERROR
        : '이 링크에서 이미지를 찾지 못했어요. 이미지 주소 또는 핀터레스트 핀 링크를 입력해 주세요',
      422,
    );
  }

  const downloaded = await tryDownloadCandidates(candidates, opts);
  if (downloaded) return downloaded;

  throw new ImportImageError(
    '링크의 이미지를 다운로드하지 못했어요. 잠시 후 다시 시도해 주세요',
    502,
  );
}

// Express / Connect middleware handling POST /api/import-image-url.
export function imageUrlImportMiddleware({ sameOrigin, fetchImpl, lookup } = {}) {
  return async (req, res, next) => {
    const url = new URL(req.url || '', 'http://localhost');
    if (req.method !== 'POST' || url.pathname !== '/api/import-image-url') return next();
    const sendJson = (status, body) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(body));
    };
    if (sameOrigin && !sameOrigin(req)) {
      return sendJson(403, { error: { message: '같은 앱 주소에서 요청해 주세요' } });
    }
    try {
      let rawUrl = '';
      if (req.body && typeof req.body === 'object') {
        rawUrl = req.body.url;
      } else {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 16 * 1024) {
            return sendJson(413, { error: { message: '요청 크기가 너무 커요' } });
          }
          chunks.push(chunk);
        }
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        rawUrl = parsed.url;
      }
      const { buffer, contentType, sourceUrl } = await importImageFromUrl(rawUrl, {
        ...(fetchImpl && { fetchImpl }),
        ...(lookup && { lookup }),
      });
      res.statusCode = 200;
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Image-Source', encodeURIComponent(sourceUrl));
      res.end(buffer);
    } catch (err) {
      if (err instanceof ImportImageError) {
        return sendJson(err.status, { error: { message: err.message } });
      }
      return sendJson(500, {
        error: { message: `이미지를 불러오는 중 오류가 발생했어요: ${err.message}` },
      });
    }
  };
}
