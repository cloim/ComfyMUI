import { describe, expect, it } from 'vitest';
import { parseAllowedHosts, requestGuard, sameOrigin, trustedHost } from '../request-guard.mjs';

const req = (headers: Record<string, string>, url = '/api/state') => ({ headers, url });

describe('request guard', () => {
  it('accepts its own pages and refuses other sites, with or without an Origin header', () => {
    expect(sameOrigin(req({ host: 'pc:8189', origin: 'http://pc:8189' }))).toBe(true);
    expect(sameOrigin(req({ host: 'pc:8189', origin: 'https://evil.example' }))).toBe(false);
    expect(sameOrigin(req({ host: 'pc:8189', origin: 'null' }))).toBe(false);
    expect(sameOrigin(req({ host: 'pc:8189', 'sec-fetch-site': 'cross-site' }))).toBe(false);
    expect(sameOrigin(req({ host: 'pc:8189', 'sec-fetch-site': 'same-origin' }))).toBe(true);
    expect(sameOrigin(req({ host: 'pc:8189' }))).toBe(true);
    // The Vite dev server and the state proxy pass the page's host on.
    expect(
      sameOrigin(
        req({ host: '127.0.0.1:8189', origin: 'http://pc:5173', 'x-forwarded-host': 'pc:5173' }),
      ),
    ).toBe(true);
  });

  it('refuses unknown plain HTTP domains, which DNS rebinding relies on', () => {
    for (const host of [
      'localhost:8189',
      '127.0.0.1:8189',
      '192.168.0.10:8189',
      '[::1]:8189',
      'comfymui-app:8189',
      'studio.local',
      'box.tailnet.ts.net',
    ])
      expect(trustedHost(req({ host })), host).toBe(true);
    expect(trustedHost(req({ host: 'evil.example:8189' }))).toBe(false);
    expect(trustedHost(req({ host: 'evil.example', origin: 'http://evil.example' }))).toBe(false);
    expect(trustedHost(req({ host: 'studio.example' }), parseAllowedHosts('Studio.Example, x'))).toBe(
      true,
    );
    expect(trustedHost(req({ host: 'studio.example', 'sec-fetch-site': 'same-origin' }))).toBe(true);
    expect(trustedHost(req({ host: 'studio.example', origin: 'https://studio.example' }))).toBe(true);
    expect(trustedHost(req({}))).toBe(false);
  });

  it('answers 403 for API paths only and leaves ComfyUI pages their own headers', () => {
    const run = (url: string, host: string) => {
      const headers: Record<string, string> = {};
      const res = {
        statusCode: 200,
        setHeader: (key: string, value: string) => void (headers[key] = value),
        end: () => {},
      };
      let passed = false;
      requestGuard()(req({ host }, url) as any, res as any, () => (passed = true));
      return { passed, status: res.statusCode, headers };
    };
    expect(run('/api/state', 'evil.example')).toMatchObject({ passed: false, status: 403 });
    expect(run('/comfy/prompt', 'evil.example')).toMatchObject({ passed: false, status: 403 });
    expect(run('/create', 'evil.example').passed).toBe(true);
    expect(run('/api/state', 'localhost').headers['X-Content-Type-Options']).toBe('nosniff');
    expect(run('/comfy/', 'localhost').headers).toEqual({});
  });
});
