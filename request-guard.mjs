// Request checks shared by the app server and the Vite dev server. The app has no login, so
// what keeps other web pages away from it is knowing which page a request came from.
import { isIP } from 'node:net';

const firstValue = (header) => (typeof header === 'string' ? header.split(',')[0].trim() : '');

// Browsers send Origin only with some requests. A cross-site image, link or form GET has
// none, so Sec-Fetch-Site (which page scripts cannot set) decides about those.
export function sameOrigin(req) {
  if (!req.headers.origin) return req.headers['sec-fetch-site'] !== 'cross-site';
  try {
    const host = new URL(req.headers.origin).host;
    return host === req.headers.host || host === firstValue(req.headers['x-forwarded-host']);
  } catch {
    return false;
  }
}

const PRIVATE_SUFFIX = /\.(?:localhost|local|lan|home|internal|home\.arpa|ts\.net)$/;

export function parseAllowedHosts(value) {
  return new Set(
    String(value || '')
      .split(',')
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean),
  );
}

// DNS rebinding points an attacker's own domain at this server, which makes the attacker's
// page look same-origin. That works over plain HTTP only, because the certificate would not
// match. Browsers send Sec-Fetch-* and an https: Origin only over HTTPS and scripts cannot
// forge them, so an HTTPS domain works without setup and an HTTP one needs ALLOWED_HOSTS.
export function trustedHost(req, allowed = new Set()) {
  if (!req.headers.host) return false;
  let name;
  try {
    name = new URL(`http://${req.headers.host}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (isIP(name.replace(/^\[|\]$/g, ''))) return true;
  if (!name.includes('.') || PRIVATE_SUFFIX.test(name) || allowed.has(name)) return true;
  return Boolean(req.headers['sec-fetch-site']) || /^https:/i.test(req.headers.origin || '');
}

// The app shows CivitAI images and may use a ComfyUI server on another address, so images,
// media and connections stay open. Scripts and frames are limited to the app itself.
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  'img-src * data: blob:',
  'media-src * data: blob:',
  'connect-src * ws: wss: data: blob:',
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

export function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
}

export function requestGuard({ allowedHosts = '' } = {}) {
  const allowed = parseAllowedHosts(allowedHosts);
  return (req, res, next) => {
    const path = req.url || '/';
    // ComfyUI's own pages keep the headers ComfyUI gives them.
    if (!/^\/comfy(?:[/?]|$)/.test(path)) setSecurityHeaders(res);
    if (/^\/(?:api|comfy|comfy-thumb)(?:[/?]|$)/.test(path) && !trustedHost(req, allowed)) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.end(
        JSON.stringify({
          error: {
            message:
              '허용되지 않은 주소예요. HTTPS로 접속하거나 ALLOWED_HOSTS에 이 주소를 추가해 주세요',
          },
        }),
      );
    }
    next();
  };
}
