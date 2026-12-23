import { createServer as createHttpServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { openStateDb } from '../state-db.mjs';
import { SHARED_API_PATH, stateApi, stateApiMiddleware } from '../state-api.mjs';
import {
  buildGoogleAuthorizeUrl,
  isGoogleUserContentUrl,
  isValidGoogleRedirectUri,
  parseDurationSeconds,
  safeReturnPath,
} from '../google-photos.mjs';

const PNG_BYTES = Buffer.from(
  '89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000A49444154789C63000100000500010D0A2DB40000000049454E44AE426082',
  'hex',
);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

async function startTestServer(mockFetch: typeof fetch, env: Record<string, string> = {}) {
  const db = await openStateDb(':memory:');
  const router = stateApi(db, {
    upstream: 'http://127.0.0.1:0',
    sameOrigin: () => true,
    googlePhotosFetch: mockFetch,
    env,
  });
  const middleware = stateApiMiddleware(router);
  const server = createHttpServer((req, res) => {
    middleware(req, res, () => {
      res.statusCode = 404;
      res.end('Not found');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind port');
  const base = `http://127.0.0.1:${address.port}`;
  return {
    db,
    router,
    base,
    close: async () => {
      router.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    },
  };
}

describe('Google Photos Picker OAuth and API integration', () => {
  it('validates redirect URIs, googleusercontent host allowlist, duration parsing, and SHARED_API_PATH', () => {
    expect(isValidGoogleRedirectUri('')).toBe(true);
    expect(isValidGoogleRedirectUri('http://localhost:5173/api/google-photos/callback')).toBe(true);
    expect(isValidGoogleRedirectUri('https://box.tailnet.ts.net/api/google-photos/callback')).toBe(
      true,
    );
    expect(isValidGoogleRedirectUri('http://100.64.0.9:8189/api/google-photos/callback')).toBe(
      false,
    );

    expect(isGoogleUserContentUrl('https://lh3.googleusercontent.com/a/test')).toBe(true);
    expect(isGoogleUserContentUrl('http://lh3.googleusercontent.com/a/test')).toBe(false);
    expect(isGoogleUserContentUrl('https://evil.example/googleusercontent.com')).toBe(false);

    expect(parseDurationSeconds('5.0s', 3)).toBe(5);
    expect(parseDurationSeconds('2.5s', 3)).toBe(2.5);
    expect(parseDurationSeconds('bad', 3)).toBe(3);

    expect(SHARED_API_PATH.test('/api/google-photos/status')).toBe(true);
    expect(SHARED_API_PATH.test('/api/google-photos/sessions/abc/items')).toBe(true);
  });

  it('builds Google OAuth authorize URL with Photos Picker scope and offline consent', () => {
    const url = new URL(
      buildGoogleAuthorizeUrl({
        clientId: '12345-abc.apps.googleusercontent.com',
        redirectUri: 'https://pc.tail.ts.net/api/google-photos/callback',
        state: 'xyz789',
      }),
    );
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('client_id')).toBe('12345-abc.apps.googleusercontent.com');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('scope')).toContain(
      'https://www.googleapis.com/auth/photospicker.mediaitems.readonly',
    );
  });

  it('completes OAuth, hides secrets, refreshes expired tokens, runs picker sessions, and falls back for HEIC downloads', async ({
    onTestFinished,
  }) => {
    let tokenCalls = 0;
    let sessionPolls = 0;
    let deletedSession = false;

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const headers = new Headers(init?.headers);

      if (url === 'https://oauth2.googleapis.com/token') {
        tokenCalls += 1;
        const body = new URLSearchParams(String(init?.body || ''));
        expect(body.get('client_id')).toBe('12345-demo.apps.googleusercontent.com');
        expect(body.get('client_secret')).toBe('GOCSPX-super-secret');
        if (body.get('grant_type') === 'authorization_code') {
          expect(body.get('code')).toBe('google-code-1');
          return new Response(
            JSON.stringify({
              access_token: 'g-access-1',
              refresh_token: 'g-refresh-1',
              expires_in: 60, // triggers auto-refresh right away
              token_type: 'Bearer',
              scope: 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (body.get('grant_type') === 'refresh_token') {
          expect(body.get('refresh_token')).toBe('g-refresh-1');
          return new Response(
            JSON.stringify({
              access_token: 'g-access-2',
              expires_in: 3600,
              token_type: 'Bearer',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
      }

      if (url === 'https://www.googleapis.com/oauth2/v2/userinfo') {
        return new Response(
          JSON.stringify({
            email: 'artist@example.com',
            name: 'Studio Artist',
            picture: 'https://lh3.googleusercontent.com/a/avatar.png',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url === 'https://photospicker.googleapis.com/v1/sessions' && method === 'POST') {
        expect(headers.get('authorization')).toBe('Bearer g-access-2');
        const body = JSON.parse(String(init?.body || '{}'));
        expect(body.pickingConfig?.maxItemCount).toBe(3);
        return new Response(
          JSON.stringify({
            id: 'sess-abc-123',
            pickerUri: 'https://photos.google.com/picker/v1/session/sess-abc-123',
            mediaItemsSet: false,
            pollingConfig: { pollInterval: '4.0s', timeoutIn: '300.0s' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url === 'https://photospicker.googleapis.com/v1/sessions/sess-abc-123' && method === 'GET') {
        sessionPolls += 1;
        return new Response(
          JSON.stringify({
            id: 'sess-abc-123',
            pickerUri: 'https://photos.google.com/picker/v1/session/sess-abc-123',
            mediaItemsSet: sessionPolls >= 2,
            pollingConfig: { pollInterval: '4.0s', timeoutIn: '300.0s' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (
        url === 'https://photospicker.googleapis.com/v1/sessions/sess-abc-123' &&
        method === 'DELETE'
      ) {
        deletedSession = true;
        return new Response(null, { status: 204 });
      }

      if (url.startsWith('https://photospicker.googleapis.com/v1/mediaItems?sessionId=sess-abc-123')) {
        return new Response(
          JSON.stringify({
            mediaItems: [
              {
                id: 'item-heic',
                type: 'PHOTO',
                createTime: '2026-12-01T10:00:00Z',
                mediaFile: {
                  baseUrl: 'https://lh3.googleusercontent.com/lr/item-heic',
                  mimeType: 'image/heic',
                  filename: 'IMG_0001.HEIC',
                  mediaFileMetadata: { width: '4032', height: '3024' },
                },
              },
              {
                id: 'item-png',
                type: 'PHOTO',
                mediaFile: {
                  baseUrl: 'https://lh3.googleusercontent.com/lr/item-png',
                  mimeType: 'image/png',
                  filename: 'ref.png',
                  mediaFileMetadata: { width: '1024', height: '1024' },
                },
              },
              {
                id: 'item-video',
                type: 'VIDEO',
                mediaFile: {
                  baseUrl: 'https://lh3.googleusercontent.com/lr/item-video',
                  mimeType: 'video/mp4',
                  filename: 'clip.mp4',
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      // HEIC original fails format sniffing -> automatically falls back to =w4096-h4096 JPEG
      if (url === 'https://lh3.googleusercontent.com/lr/item-heic=d') {
        expect(headers.get('authorization')).toBe('Bearer g-access-2');
        return new Response(Buffer.from('000000186674797068656963', 'hex'), {
          status: 200,
          headers: { 'content-type': 'image/heic' },
        });
      }
      if (url === 'https://lh3.googleusercontent.com/lr/item-heic=w4096-h4096') {
        expect(headers.get('authorization')).toBe('Bearer g-access-2');
        return new Response(new Uint8Array(JPEG_BYTES), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      if (url === 'https://lh3.googleusercontent.com/lr/item-png=w480-h480') {
        return new Response(new Uint8Array(PNG_BYTES), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as unknown as typeof fetch;

    const srv = await startTestServer(mockFetch);
    onTestFinished(() => srv.close());

    // 1. Save OAuth client credentials
    const savedRes = await fetch(`${srv.base}/api/google-photos/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: '12345-demo.apps.googleusercontent.com',
        clientSecret: 'GOCSPX-super-secret',
      }),
    });
    expect(savedRes.status).toBe(200);
    const savedJson = await savedRes.json();
    expect(savedJson.configured).toBe(true);
    expect(savedJson.hasSecret).toBe(true);
    expect(JSON.stringify(savedJson)).not.toContain('GOCSPX-super-secret');

    // 2. OAuth start & callback
    const { authUrl } = await (
      await fetch(`${srv.base}/api/google-photos/auth?format=json`)
    ).json();
    const state = new URL(authUrl).searchParams.get('state');
    expect(state).toBeTruthy();

    const cbRes = await fetch(
      `${srv.base}/api/google-photos/callback?code=google-code-1&state=${encodeURIComponent(state!)}`,
      { redirect: 'manual' },
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get('location')).toBe('/settings?tab=connection&gphotos=connected');

    // Secrets & tokens are never exposed in status or /api/state
    const statusJson = await (await fetch(`${srv.base}/api/google-photos/status`)).json();
    expect(statusJson.connected).toBe(true);
    expect(statusJson.user).toMatchObject({ email: 'artist@example.com', name: 'Studio Artist' });
    expect(JSON.stringify(statusJson)).not.toContain('g-access-1');
    expect(JSON.stringify(statusJson)).not.toContain('g-refresh-1');
    expect(JSON.stringify(statusJson)).not.toContain('GOCSPX-super-secret');

    const stateJson = await (await fetch(`${srv.base}/api/state`)).json();
    expect(JSON.stringify(stateJson)).not.toContain('g-access-1');
    expect(JSON.stringify(stateJson)).not.toContain('GOCSPX-super-secret');

    // 3. Create picker session (auto-refreshes expired token)
    const createdSession = await (
      await fetch(`${srv.base}/api/google-photos/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxItemCount: 3 }),
      })
    ).json();
    expect(tokenCalls).toBe(2);
    expect(createdSession.id).toBe('sess-abc-123');
    expect(createdSession.pickerAutocloseUri).toBe(
      'https://photos.google.com/picker/v1/session/sess-abc-123/autoclose',
    );
    expect(createdSession.pollIntervalSeconds).toBe(4);

    // 4. Poll session until mediaItemsSet becomes true
    const poll1 = await (await fetch(`${srv.base}/api/google-photos/sessions/sess-abc-123`)).json();
    expect(poll1.mediaItemsSet).toBe(false);
    const poll2 = await (await fetch(`${srv.base}/api/google-photos/sessions/sess-abc-123`)).json();
    expect(poll2.mediaItemsSet).toBe(true);

    // 5. List items — baseUrl is kept server-side and never leaked to client JSON
    const itemsJson = await (
      await fetch(`${srv.base}/api/google-photos/sessions/sess-abc-123/items`)
    ).json();
    expect(itemsJson.items).toHaveLength(3);
    expect(JSON.stringify(itemsJson)).not.toContain('lh3.googleusercontent.com');

    // 6. Download HEIC photo (automatically falls back to =w4096-h4096 JPEG)
    const heicRes = await fetch(
      `${srv.base}/api/google-photos/sessions/sess-abc-123/items/item-heic/media`,
    );
    expect(heicRes.status).toBe(200);
    expect(heicRes.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await heicRes.arrayBuffer())).toEqual(JPEG_BYTES);

    // 7. Download thumbnail & reject video item
    const thumbRes = await fetch(
      `${srv.base}/api/google-photos/sessions/sess-abc-123/items/item-png/media?thumb=1`,
    );
    expect(thumbRes.status).toBe(200);
    expect(thumbRes.headers.get('content-type')).toBe('image/png');

    const videoRes = await fetch(
      `${srv.base}/api/google-photos/sessions/sess-abc-123/items/item-video/media`,
    );
    expect(videoRes.status).toBe(415);

    // 8. Delete session & disconnect
    const delRes = await fetch(`${srv.base}/api/google-photos/sessions/sess-abc-123`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(200);
    expect(deletedSession).toBe(true);

    const discJson = await (
      await fetch(`${srv.base}/api/google-photos/disconnect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json();
    expect(discJson.connected).toBe(false);
    expect(discJson.configured).toBe(true);
  });

  it('warns and blocks OAuth start on remote HTTP (Tailscale IP without HTTPS)', async ({
    onTestFinished,
  }) => {
    const srv = await startTestServer(fetch, {
      GOOGLE_PHOTOS_CLIENT_ID: '12345-env.apps.googleusercontent.com',
      GOOGLE_PHOTOS_CLIENT_SECRET: 'GOCSPX-env-secret',
    });
    onTestFinished(() => srv.close());

    const statusJson = await (
      await fetch(`${srv.base}/api/google-photos/status`, {
        headers: {
          'x-forwarded-proto': 'http',
          'x-forwarded-host': '100.64.22.11:8189',
        },
      })
    ).json();
    expect(statusJson.source).toBe('env');
    expect(statusJson.needsHttpsWarning).toBe(true);

    const authRes = await fetch(`${srv.base}/api/google-photos/auth?format=json`, {
      headers: {
        'x-forwarded-proto': 'http',
        'x-forwarded-host': '100.64.22.11:8189',
      },
    });
    expect(authRes.status).toBe(400);
    expect((await authRes.json()).error.message).toContain('HTTPS');
  });

  it('keeps the account when Google is unreachable and drops it only when the token is refused', async ({
    onTestFinished,
  }) => {
    let answer: () => Response = () => {
      throw new TypeError('fetch failed');
    };
    const srv = await startTestServer((async () => answer()) as typeof fetch, {
      GOOGLE_PHOTOS_CLIENT_ID: 'demo.apps.googleusercontent.com',
      GOOGLE_PHOTOS_CLIENT_SECRET: 'demo',
    });
    onTestFinished(() => srv.close());
    srv.db.setMeta(
      'google-photos-token',
      JSON.stringify({ accessToken: 'old', refreshToken: 'keep', expiresAt: 1 }),
    );
    const start = () => fetch(`${srv.base}/api/google-photos/sessions`, { method: 'POST' });
    const connected = async () =>
      (await (await fetch(`${srv.base}/api/google-photos/status`)).json()).connected;

    expect((await start()).status).toBe(503);
    expect(await connected()).toBe(true);
    answer = () => Response.json({ error: 'backend_error' }, { status: 500 });
    expect((await start()).status).toBe(503);
    expect(await connected()).toBe(true);
    answer = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
    expect((await start()).status).toBe(401);
    expect(await connected()).toBe(false);
  });

  it('returns to pages of this app only', () => {
    expect(safeReturnPath('/create?x=1#y')).toBe('/create?x=1#y');
    for (const path of ['//evil.example', '/\\\\evil.example', '/.//evil.example', 'https://evil.example/', null])
      expect(safeReturnPath(path)).toBe('/settings?tab=connection');
  });
});
