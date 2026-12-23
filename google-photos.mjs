import { randomBytes } from 'node:crypto';
import express from 'express';
import { readLimitedBytes } from './image-url-import.mjs';

const GOOGLE_OAUTH_BASE = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const PICKER_API_BASE = 'https://photospicker.googleapis.com/v1';

const DEFAULT_SCOPES = [
  'https://www.googleapis.com/auth/photospicker.mediaitems.readonly',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
];

const STATE_TTL_MS = 10 * 60 * 1000;
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const SUPPORTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const CONVERTIBLE_IMAGE_TYPES = new Set(['image/avif', 'image/gif', 'image/bmp', 'image/tiff']);

const CONFIG_META_KEY = 'google-photos-config';
const TOKEN_META_KEY = 'google-photos-token';
const OAUTH_STATES_META_KEY = 'google-photos-oauth-states';

export class GooglePhotosError extends Error {
  constructor(message, status = 500, code = 'google_photos_error') {
    super(message);
    this.name = 'GooglePhotosError';
    this.status = status;
    this.code = code;
  }
}

function readMetaJson(db, key, fallback) {
  try {
    const raw = db.meta(key);
    return raw ? (JSON.parse(raw) ?? fallback) : fallback;
  } catch {
    return fallback;
  }
}

function writeMetaJson(db, key, value) {
  db.setMeta(key, JSON.stringify(value));
}

function isLocalhostHostname(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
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

export function isValidGoogleRedirectUri(uri) {
  if (!uri) return true;
  try {
    const parsed = new URL(uri);
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:' && isLocalhostHostname(parsed.hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

export function isGoogleUserContentUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'googleusercontent.com' || host.endsWith('.googleusercontent.com');
  } catch {
    return false;
  }
}

export function parseDurationSeconds(value, fallbackSeconds = 5) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value !== 'string') return fallbackSeconds;
  const match = /^(\d+(?:\.\d+)?)s$/i.exec(value.trim());
  if (!match) return fallbackSeconds;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallbackSeconds;
}

export function getGooglePhotosConfig(db, env = process.env) {
  const saved = readMetaJson(db, CONFIG_META_KEY, {}) || {};
  const envClientId = String(env.GOOGLE_PHOTOS_CLIENT_ID || '').trim();
  const envClientSecret = String(env.GOOGLE_PHOTOS_CLIENT_SECRET || '').trim();
  const envRedirectUri = String(env.GOOGLE_PHOTOS_REDIRECT_URI || '').trim();

  const savedClientId = typeof saved.clientId === 'string' ? saved.clientId.trim() : '';
  const savedClientSecret = typeof saved.clientSecret === 'string' ? saved.clientSecret.trim() : '';
  const savedRedirectUri = typeof saved.redirectUri === 'string' ? saved.redirectUri.trim() : '';

  const clientId = savedClientId || envClientId;
  const clientSecret = savedClientSecret || envClientSecret;
  const redirectUri = savedRedirectUri || envRedirectUri;
  const source =
    savedClientId || savedClientSecret
      ? 'saved'
      : envClientId || envClientSecret
        ? 'env'
        : 'none';

  return {
    clientId,
    clientSecret,
    redirectUri,
    configured: Boolean(clientId && clientSecret),
    hasSecret: Boolean(clientSecret),
    source,
  };
}

export function saveGooglePhotosConfig(db, input, env = process.env) {
  const current = readMetaJson(db, CONFIG_META_KEY, {}) || {};
  const envClientId = String(env.GOOGLE_PHOTOS_CLIENT_ID || '').trim();

  const nextClientId =
    input.clientId !== undefined
      ? String(input.clientId || '').trim()
      : String(current.clientId || '').trim();
  const nextRedirectUri =
    input.redirectUri !== undefined
      ? String(input.redirectUri || '').trim()
      : String(current.redirectUri || '').trim();

  let nextClientSecret = String(current.clientSecret || '').trim();
  if (input.clearSecret === true) {
    nextClientSecret = '';
  } else if (typeof input.clientSecret === 'string' && input.clientSecret.trim()) {
    nextClientSecret = input.clientSecret.trim();
  }

  if (nextClientId && !/^[0-9a-zA-Z._-]{8,200}$/.test(nextClientId)) {
    throw new GooglePhotosError('Google Client ID 형식을 확인해 주세요', 400, 'invalid_client_id');
  }
  if (nextRedirectUri && !isValidGoogleRedirectUri(nextRedirectUri)) {
    throw new GooglePhotosError(
      'Redirect URI는 https:// 주소 또는 http://localhost 주소만 사용할 수 있어요',
      400,
      'invalid_redirect_uri',
    );
  }
  if (!nextClientId && !envClientId && nextClientSecret) {
    throw new GooglePhotosError('Google Client ID를 함께 입력해 주세요', 400, 'missing_client_id');
  }

  writeMetaJson(db, CONFIG_META_KEY, {
    clientId: nextClientId,
    clientSecret: nextClientSecret,
    redirectUri: nextRedirectUri,
    updatedAt: Date.now(),
  });
  return getGooglePhotosConfig(db, env);
}

export function resolveGoogleRedirectUri(config, req) {
  const origin = requestOrigin(req);
  const suggested = `${origin}/api/google-photos/callback`;
  const effective = config.redirectUri || suggested;
  let needsHttpsWarning = false;
  try {
    const parsed = new URL(effective);
    needsHttpsWarning = parsed.protocol === 'http:' && !isLocalhostHostname(parsed.hostname);
  } catch {
    needsHttpsWarning = true;
  }
  return { origin, suggested, effective, needsHttpsWarning };
}

export function buildGoogleAuthorizeUrl({ clientId, redirectUri, state, scopes = DEFAULT_SCOPES }) {
  const url = new URL(GOOGLE_OAUTH_BASE);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', scopes.join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', state);
  return url.href;
}

function storeOauthState(db, record) {
  const now = Date.now();
  const list = readMetaJson(db, OAUTH_STATES_META_KEY, []);
  const fresh = (Array.isArray(list) ? list : [])
    .filter((item) => item && typeof item.state === 'string' && now - item.createdAt < STATE_TTL_MS)
    .slice(-19);
  fresh.push({ ...record, createdAt: now });
  writeMetaJson(db, OAUTH_STATES_META_KEY, fresh);
}

function consumeOauthState(db, state) {
  const now = Date.now();
  const list = readMetaJson(db, OAUTH_STATES_META_KEY, []);
  const items = Array.isArray(list) ? list : [];
  let matched = null;
  const remaining = [];
  for (const item of items) {
    if (!item || typeof item.state !== 'string' || now - item.createdAt >= STATE_TTL_MS) continue;
    if (!matched && item.state === state) {
      matched = item;
    } else {
      remaining.push(item);
    }
  }
  writeMetaJson(db, OAUTH_STATES_META_KEY, remaining);
  return matched;
}

async function parseJsonSafe(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 300) };
  }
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

async function normalizeDownloadedImage(buffer, headerType) {
  const detected = sniffImageType(buffer, headerType);
  if (!detected) return null;
  if (SUPPORTED_IMAGE_TYPES.has(detected)) {
    return { buffer, contentType: detected };
  }
  if (CONVERTIBLE_IMAGE_TYPES.has(detected)) {
    try {
      const sharp = (await import('sharp')).default;
      const png = await sharp(buffer, { limitInputPixels: 50_000_000 }).png().toBuffer();
      if (png.length > MAX_IMAGE_BYTES) {
        throw new GooglePhotosError('변환된 이미지가 20MB를 초과해요', 413, 'too_large');
      }
      return { buffer: png, contentType: 'image/png' };
    } catch (err) {
      if (err instanceof GooglePhotosError) throw err;
      return null;
    }
  }
  return null;
}

export function normalizePickedSession(session) {
  const pickerUri = typeof session?.pickerUri === 'string' ? session.pickerUri : '';
  return {
    id: String(session?.id || ''),
    pickerUri,
    pickerAutocloseUri: pickerUri ? `${pickerUri.replace(/\/+$/, '')}/autoclose` : '',
    mediaItemsSet: Boolean(session?.mediaItemsSet),
    expireTime: typeof session?.expireTime === 'string' ? session.expireTime : '',
    pollIntervalSeconds: parseDurationSeconds(session?.pollingConfig?.pollInterval, 3),
    timeoutSeconds: parseDurationSeconds(session?.pollingConfig?.timeoutIn, 300),
  };
}

export function normalizePickedMediaItem(item) {
  const file = item?.mediaFile || {};
  const meta = file.mediaFileMetadata || {};
  const width = Number(meta.width || 0);
  const height = Number(meta.height || 0);
  return {
    id: String(item?.id || ''),
    type: String(item?.type || 'TYPE_UNSPECIFIED').toUpperCase(),
    createTime: typeof item?.createTime === 'string' ? item.createTime : '',
    filename: typeof file.filename === 'string' ? file.filename : '',
    mimeType: typeof file.mimeType === 'string' ? file.mimeType : '',
    baseUrl: typeof file.baseUrl === 'string' ? file.baseUrl : '',
    width: Number.isFinite(width) && width > 0 ? width : null,
    height: Number.isFinite(height) && height > 0 ? height : null,
  };
}

export function createGooglePhotosClient(db, { fetchImpl = fetch, env = process.env } = {}) {
  let refreshing = null;
  // Maps sessionId -> Map<itemId, normalizedItem> so download endpoint never accepts arbitrary URLs.
  const sessionItemsCache = new Map();

  function getToken() {
    const token = readMetaJson(db, TOKEN_META_KEY, null);
    if (!token || typeof token.accessToken !== 'string' || !token.accessToken) return null;
    return token;
  }

  function saveToken(token) {
    writeMetaJson(db, TOKEN_META_KEY, token);
  }

  function clearToken() {
    writeMetaJson(db, TOKEN_META_KEY, null);
    sessionItemsCache.clear();
  }

  async function exchangeToken(params, config) {
    const body = new URLSearchParams({
      ...params,
      client_id: config.clientId,
      client_secret: config.clientSecret,
    });
    const response = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const payload = await parseJsonSafe(response);
    if (!response.ok || !payload?.access_token) {
      const detail =
        payload?.error_description || payload?.error || payload?.message || `HTTP ${response.status}`;
      // Google refuses a revoked or expired grant with 400/401. Anything else (429, 5xx,
      // an unreadable answer) says nothing about the saved connection.
      const rejected = response.status === 400 || response.status === 401;
      throw new GooglePhotosError(
        `Google 인증 토큰 발급에 실패했어요: ${detail}`,
        502,
        rejected ? 'token_rejected' : 'token_exchange_failed',
      );
    }
    const now = Date.now();
    const expiresIn = Number(payload.expires_in || 3600);
    return {
      accessToken: payload.access_token,
      refreshToken: typeof payload.refresh_token === 'string' ? payload.refresh_token : '',
      tokenType: payload.token_type || 'Bearer',
      scope: typeof payload.scope === 'string' ? payload.scope : DEFAULT_SCOPES.join(' '),
      expiresAt: now + expiresIn * 1000,
      updatedAt: now,
    };
  }

  async function refreshAccessToken() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const token = getToken();
      const config = getGooglePhotosConfig(db, env);
      if (!token?.refreshToken || !config.configured) {
        clearToken();
        throw new GooglePhotosError(
          'Google 포토 연결이 만료되었어요. 설정 > 연결에서 다시 연결해 주세요',
          401,
          'token_expired',
        );
      }
      try {
        const refreshed = await exchangeToken(
          {
            grant_type: 'refresh_token',
            refresh_token: token.refreshToken,
          },
          config,
        );
        const merged = {
          ...token,
          ...refreshed,
          refreshToken: refreshed.refreshToken || token.refreshToken,
          connectedAt: token.connectedAt || Date.now(),
        };
        saveToken(merged);
        return merged;
      } catch (err) {
        // A network failure must not disconnect the account; the next request tries again.
        if (err?.code !== 'token_rejected')
          throw new GooglePhotosError(
            'Google에 연결하지 못했어요. 잠시 후 다시 시도해 주세요',
            503,
            'token_refresh_unavailable',
          );
        clearToken();
        throw new GooglePhotosError(
          'Google 포토 연결이 만료되었어요. 설정 > 연결에서 다시 연결해 주세요',
          401,
          'token_expired',
        );
      }
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  async function getValidAccessToken() {
    const token = getToken();
    if (!token) {
      throw new GooglePhotosError(
        'Google 포토 계정이 연결되어 있지 않아요. 설정 > 연결에서 연결해 주세요',
        401,
        'not_connected',
      );
    }
    if (token.expiresAt && Date.now() >= token.expiresAt - TOKEN_REFRESH_MARGIN_MS) {
      const updated = await refreshAccessToken();
      return updated.accessToken;
    }
    return token.accessToken;
  }

  async function pickerRequest(path, { method = 'GET', body, retryOnUnauthorized = true } = {}) {
    const accessToken = await getValidAccessToken();
    const response = await fetchImpl(`${PICKER_API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.status === 401 && retryOnUnauthorized) {
      await refreshAccessToken();
      return pickerRequest(path, { method, body, retryOnUnauthorized: false });
    }

    if (response.status === 204 || method === 'DELETE') {
      if (response.ok) return null;
    }

    const payload = await parseJsonSafe(response);
    if (!response.ok) {
      const detail = payload?.error?.message || payload?.message || `HTTP ${response.status}`;
      throw new GooglePhotosError(
        `Google 포토 요청에 실패했어요: ${detail}`,
        response.status >= 400 && response.status < 600 ? response.status : 502,
        'picker_api_error',
      );
    }
    return payload;
  }

  async function fetchUserInfo(accessToken) {
    const response = await fetchImpl(GOOGLE_USERINFO_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const payload = await parseJsonSafe(response);
    if (!response.ok || !payload) return null;
    return {
      email: typeof payload.email === 'string' ? payload.email : '',
      name: typeof payload.name === 'string' ? payload.name : '',
      picture: typeof payload.picture === 'string' ? payload.picture : '',
    };
  }

  async function completeOAuthCallback({ code, state }) {
    if (!code || !state) {
      throw new GooglePhotosError('Google 인증 응답이 올바르지 않아요', 400, 'invalid_callback');
    }
    const stored = consumeOauthState(db, state);
    if (!stored) {
      throw new GooglePhotosError(
        '인증 요청이 만료되었거나 유효하지 않아요. 다시 연결을 시도해 주세요',
        400,
        'invalid_state',
      );
    }
    const config = getGooglePhotosConfig(db, env);
    if (!config.configured) {
      throw new GooglePhotosError('Google OAuth 앱 설정을 먼저 저장해 주세요', 400, 'not_configured');
    }
    const token = await exchangeToken(
      {
        grant_type: 'authorization_code',
        code,
        redirect_uri: stored.redirectUri,
      },
      config,
    );
    const user = await fetchUserInfo(token.accessToken).catch(() => null);
    const saved = {
      ...token,
      user,
      connectedAt: Date.now(),
    };
    saveToken(saved);
    return { token: saved, returnTo: stored.returnTo || '/settings?tab=connection' };
  }

  async function createSession({ maxItemCount } = {}) {
    const body = {};
    if (Number.isInteger(maxItemCount) && maxItemCount > 0) {
      body.pickingConfig = { maxItemCount: Math.min(maxItemCount, 2000) };
    }
    const payload = await pickerRequest('/sessions', { method: 'POST', body });
    return normalizePickedSession(payload);
  }

  async function getSession(sessionId) {
    if (!sessionId || !/^[a-zA-Z0-9._-]{4,256}$/.test(sessionId)) {
      throw new GooglePhotosError('잘못된 Google 포토 세션 ID예요', 400, 'invalid_session_id');
    }
    const payload = await pickerRequest(`/sessions/${encodeURIComponent(sessionId)}`);
    return normalizePickedSession(payload);
  }

  async function deleteSession(sessionId) {
    if (!sessionId || !/^[a-zA-Z0-9._-]{4,256}$/.test(sessionId)) return;
    sessionItemsCache.delete(sessionId);
    try {
      await pickerRequest(`/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
    } catch {
      // Best-effort cleanup
    }
  }

  function cacheSessionItems(sessionId, items) {
    if (sessionItemsCache.size > 30) {
      const oldest = sessionItemsCache.keys().next().value;
      if (oldest) sessionItemsCache.delete(oldest);
    }
    const map = sessionItemsCache.get(sessionId) || new Map();
    for (const item of items) {
      if (item.id && item.baseUrl) map.set(item.id, item);
    }
    sessionItemsCache.set(sessionId, map);
  }

  async function listMediaItems(sessionId, { pageSize = 50, pageToken = '' } = {}) {
    if (!sessionId || !/^[a-zA-Z0-9._-]{4,256}$/.test(sessionId)) {
      throw new GooglePhotosError('잘못된 Google 포토 세션 ID예요', 400, 'invalid_session_id');
    }
    const params = new URLSearchParams({
      sessionId,
      pageSize: String(Math.min(Math.max(Number(pageSize) || 50, 1), 100)),
    });
    if (pageToken) params.set('pageToken', pageToken);
    const payload = await pickerRequest(`/mediaItems?${params}`);
    const items = Array.isArray(payload?.mediaItems)
      ? payload.mediaItems.map(normalizePickedMediaItem)
      : [];
    cacheSessionItems(sessionId, items);
    return {
      items: items.map(({ baseUrl: _omitted, ...publicItem }) => publicItem),
      nextPageToken: typeof payload?.nextPageToken === 'string' ? payload.nextPageToken : '',
    };
  }

  async function resolveSessionItem(sessionId, itemId) {
    const cached = sessionItemsCache.get(sessionId)?.get(itemId);
    if (cached) return cached;
    // Fetch from API if the server restarted or cache expired
    let pageToken = '';
    for (let page = 0; page < 5; page++) {
      const params = new URLSearchParams({ sessionId, pageSize: '100' });
      if (pageToken) params.set('pageToken', pageToken);
      const payload = await pickerRequest(`/mediaItems?${params}`);
      const items = Array.isArray(payload?.mediaItems)
        ? payload.mediaItems.map(normalizePickedMediaItem)
        : [];
      cacheSessionItems(sessionId, items);
      const found = items.find((item) => item.id === itemId);
      if (found) return found;
      pageToken = typeof payload?.nextPageToken === 'string' ? payload.nextPageToken : '';
      if (!pageToken) break;
    }
    return null;
  }

  async function fetchAuthorizedMediaBytes(url, { retryOnUnauthorized = true } = {}) {
    if (!isGoogleUserContentUrl(url)) {
      throw new GooglePhotosError('허용되지 않은 Google 포토 미디어 주소예요', 400, 'invalid_media_url');
    }
    const accessToken = await getValidAccessToken();
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 401 && retryOnUnauthorized) {
      await refreshAccessToken();
      return fetchAuthorizedMediaBytes(url, { retryOnUnauthorized: false });
    }
    if (!response.ok) {
      throw new GooglePhotosError(
        `Google 포토 이미지를 내려받지 못했어요 (HTTP ${response.status})`,
        502,
        'media_download_failed',
      );
    }
    let buffer;
    try {
      buffer = await readLimitedBytes(response, MAX_IMAGE_BYTES);
    } catch (err) {
      if (err?.status !== 413) throw err;
      throw new GooglePhotosError('20MB 이하의 이미지만 불러올 수 있어요', 413, 'too_large');
    }
    return {
      buffer,
      contentType: (response.headers.get('content-type') || '').toLowerCase(),
    };
  }

  async function downloadMediaItem(sessionId, itemId, { thumb = false } = {}) {
    const item = await resolveSessionItem(sessionId, itemId);
    if (!item || !item.baseUrl) {
      throw new GooglePhotosError('선택한 Google 포토 항목을 찾을 수 없어요', 404, 'item_not_found');
    }
    if (item.type === 'VIDEO' && !thumb) {
      throw new GooglePhotosError(
        '동영상은 참조 이미지로 사용할 수 없어요. 사진 항목을 선택해 주세요',
        415,
        'video_not_supported',
      );
    }

    if (thumb) {
      const raw = await fetchAuthorizedMediaBytes(`${item.baseUrl}=w480-h480`);
      const normalized = await normalizeDownloadedImage(raw.buffer, raw.contentType);
      if (!normalized) {
        throw new GooglePhotosError('썸네일 형식을 확인할 수 없어요', 415, 'unsupported_format');
      }
      return { ...normalized, filename: item.filename || 'google-photo.jpg' };
    }

    // Try original download (=d) first; fall back to high-res transcoded (=w4096-h4096)
    // so iPhone HEIC/RAW photos are automatically served by Google CDN as standard JPEG.
    const candidates = [`${item.baseUrl}=d`, `${item.baseUrl}=w4096-h4096`];
    let lastError = null;
    for (const candidateUrl of candidates) {
      try {
        const raw = await fetchAuthorizedMediaBytes(candidateUrl);
        const normalized = await normalizeDownloadedImage(raw.buffer, raw.contentType);
        if (normalized) {
          return { ...normalized, filename: item.filename || 'google-photo.jpg' };
        }
      } catch (err) {
        if (err instanceof GooglePhotosError && err.status === 413 && candidateUrl.endsWith('=d')) {
          lastError = err;
          continue;
        }
        lastError = err;
      }
    }
    if (lastError instanceof GooglePhotosError) throw lastError;
    throw new GooglePhotosError(
      '지원하지 않는 이미지 형식이에요 (JPG, PNG, WebP 지원)',
      415,
      'unsupported_format',
    );
  }

  return {
    getToken,
    clearToken,
    completeOAuthCallback,
    createSession,
    getSession,
    deleteSession,
    listMediaItems,
    downloadMediaItem,
    isConnected: () => Boolean(getToken()),
  };
}

export function safeReturnPath(raw) {
  if (typeof raw !== 'string') return '/settings?tab=connection';
  // Resolving first catches forms such as `/.//host`, which a browser reads as `//host`.
  try {
    const url = new URL(raw.trim(), 'http://localhost');
    const path = `${url.pathname}${url.search}${url.hash}`;
    if (url.origin === 'http://localhost' && /^\/(?![/\\])/.test(path)) return path;
  } catch {
    /* Use the settings page. */
  }
  return '/settings?tab=connection';
}

function appendQuery(path, params) {
  const url = new URL(path, 'http://localhost');
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

export function googlePhotosApi(db, { sameOrigin, fetchImpl = fetch, env = process.env } = {}) {
  const router = express.Router();
  const client = createGooglePhotosClient(db, { fetchImpl, env });

  const checkOrigin = (req, res, next) => {
    if (sameOrigin && !sameOrigin(req)) {
      return res.status(403).json({ error: { message: '같은 앱 주소에서 요청해 주세요' } });
    }
    next();
  };

  function statusPayload(req) {
    const config = getGooglePhotosConfig(db, env);
    const token = client.getToken();
    const uri = resolveGoogleRedirectUri(config, req);
    return {
      connected: Boolean(token),
      configured: config.configured,
      clientId: config.clientId,
      hasSecret: config.hasSecret,
      source: config.source,
      redirectUri: config.redirectUri,
      effectiveRedirectUri: uri.effective,
      suggestedRedirectUri: uri.suggested,
      needsHttpsWarning: uri.needsHttpsWarning,
      user: token?.user || null,
      scope: token?.scope || '',
      connectedAt: token?.connectedAt || null,
      expiresAt: token?.expiresAt || null,
    };
  }

  router.get('/api/google-photos/status', checkOrigin, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(statusPayload(req));
  });

  router.post(
    '/api/google-photos/config',
    checkOrigin,
    express.json({ limit: '16kb' }),
    (req, res) => {
      try {
        saveGooglePhotosConfig(db, req.body || {}, env);
        res.setHeader('Cache-Control', 'no-store');
        res.json(statusPayload(req));
      } catch (error) {
        const status = error instanceof GooglePhotosError ? error.status : 400;
        res.status(status).json({ error: { message: error.message } });
      }
    },
  );

  router.get('/api/google-photos/auth', checkOrigin, (req, res) => {
    const config = getGooglePhotosConfig(db, env);
    if (!config.configured) {
      const message = 'Google Client ID와 Client Secret을 먼저 저장해 주세요';
      if (req.query.format === 'json') return res.status(400).json({ error: { message } });
      return res.redirect(
        302,
        appendQuery('/settings?tab=connection', { gphotos: 'error', message }),
      );
    }
    const { effective, needsHttpsWarning } = resolveGoogleRedirectUri(config, req);
    if (needsHttpsWarning) {
      const message =
        '원격 접속(Tailscale 등)에서는 HTTPS Redirect URI가 필요해요. Tailscale Serve(HTTPS) 주소로 접속하거나 Redirect URI에 HTTPS 주소를 입력해 주세요';
      if (req.query.format === 'json') return res.status(400).json({ error: { message } });
      return res.redirect(
        302,
        appendQuery('/settings?tab=connection', { gphotos: 'error', message }),
      );
    }
    const state = randomBytes(24).toString('base64url');
    const returnTo = safeReturnPath(req.query.returnTo);
    storeOauthState(db, { state, redirectUri: effective, returnTo });
    const authUrl = buildGoogleAuthorizeUrl({
      clientId: config.clientId,
      redirectUri: effective,
      state,
    });
    if (req.query.format === 'json') {
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ authUrl });
    }
    return res.redirect(302, authUrl);
  });

  router.get('/api/google-photos/callback', async (req, res) => {
    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
    const oauthErrorDesc =
      typeof req.query.error_description === 'string' ? req.query.error_description : '';
    if (oauthError) {
      const msg =
        oauthError === 'access_denied'
          ? 'Google 포토 연결을 취소했어요'
          : oauthErrorDesc || `Google 로그인 오류 (${oauthError})`;
      return res.redirect(
        302,
        appendQuery('/settings?tab=connection', { gphotos: 'error', message: msg }),
      );
    }
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    try {
      const { returnTo } = await client.completeOAuthCallback({ code, state });
      return res.redirect(302, appendQuery(returnTo, { gphotos: 'connected' }));
    } catch (error) {
      return res.redirect(
        302,
        appendQuery('/settings?tab=connection', {
          gphotos: 'error',
          message: error.message || 'Google 포토 연결에 실패했어요',
        }),
      );
    }
  });

  router.post(
    '/api/google-photos/disconnect',
    checkOrigin,
    express.json({ limit: '8kb' }),
    (req, res) => {
      client.clearToken();
      if (req.body?.clearConfig === true) {
        writeMetaJson(db, CONFIG_META_KEY, {});
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json(statusPayload(req));
    },
  );

  router.post(
    '/api/google-photos/sessions',
    checkOrigin,
    express.json({ limit: '8kb' }),
    async (req, res) => {
      try {
        const rawMax = Number(req.body?.maxItemCount);
        const maxItemCount = Number.isInteger(rawMax) && rawMax > 0 ? rawMax : undefined;
        const session = await client.createSession({ maxItemCount });
        res.setHeader('Cache-Control', 'no-store');
        res.json(session);
      } catch (error) {
        const status = error instanceof GooglePhotosError ? error.status : 502;
        res.status(status).json({ error: { message: error.message, code: error.code } });
      }
    },
  );

  router.get('/api/google-photos/sessions/:sessionId', checkOrigin, async (req, res) => {
    try {
      const session = await client.getSession(req.params.sessionId);
      res.setHeader('Cache-Control', 'no-store');
      res.json(session);
    } catch (error) {
      const status = error instanceof GooglePhotosError ? error.status : 502;
      res.status(status).json({ error: { message: error.message, code: error.code } });
    }
  });

  router.delete('/api/google-photos/sessions/:sessionId', checkOrigin, async (req, res) => {
    await client.deleteSession(req.params.sessionId);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  router.get('/api/google-photos/sessions/:sessionId/items', checkOrigin, async (req, res) => {
    try {
      const pageSize = Number(req.query.pageSize || 50);
      const pageToken = typeof req.query.pageToken === 'string' ? req.query.pageToken : '';
      const data = await client.listMediaItems(req.params.sessionId, { pageSize, pageToken });
      res.setHeader('Cache-Control', 'no-store');
      res.json(data);
    } catch (error) {
      const status = error instanceof GooglePhotosError ? error.status : 502;
      res.status(status).json({ error: { message: error.message, code: error.code } });
    }
  });

  router.get(
    '/api/google-photos/sessions/:sessionId/items/:itemId/media',
    checkOrigin,
    async (req, res) => {
      try {
        const thumb = req.query.thumb === '1';
        const { buffer, contentType, filename } = await client.downloadMediaItem(
          req.params.sessionId,
          req.params.itemId,
          { thumb },
        );
        res.statusCode = 200;
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', thumb ? 'private, max-age=300' : 'no-store');
        res.setHeader('X-Media-Filename', encodeURIComponent(filename));
        res.end(buffer);
      } catch (error) {
        const status = error instanceof GooglePhotosError ? error.status : 502;
        res.status(status).json({ error: { message: error.message, code: error.code } });
      }
    },
  );

  router.client = client;
  return router;
}
