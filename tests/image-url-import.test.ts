import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import {
  fetchPinned,
  readLimitedBytes,
  assertPublicUrl,
  extractHttpUrl,
  extractImageUrlsFromHtml,
  extractPinterestPinId,
  importImageFromUrl,
  isPrivateIp,
} from '../image-url-import.mjs';

const PNG_BYTES = Buffer.from(
  '89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000A49444154789C63000100000500010D0A2DB40000000049454E44AE426082',
  'hex',
);
const publicLookup = (async () => [
  { address: '151.101.1.69', family: 4 },
]) as unknown as Parameters<typeof assertPublicUrl>[1];

describe('image URL import', () => {
  it('extracts http/https URLs from mobile share text and rejects invalid schemes', () => {
    expect(extractHttpUrl('이 스타일 봐봐 https://pin.it/5AbCdEf!').href).toBe(
      'https://pin.it/5AbCdEf',
    );
    expect(extractHttpUrl('  https://www.pinterest.com/pin/123456789/  ').href).toBe(
      'https://www.pinterest.com/pin/123456789/',
    );
    expect(() => extractHttpUrl('file:///etc/passwd')).toThrow();
    expect(() => extractHttpUrl('https://user:pass@example.com/a.png')).toThrow();
    expect(() => extractHttpUrl('')).toThrow();
  });

  it('blocks private IPs, localhost, and DNS rebinding to internal addresses', async () => {
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('10.0.0.5')).toBe(true);
    expect(isPrivateIp('172.16.0.1')).toBe(true);
    expect(isPrivateIp('192.168.1.10')).toBe(true);
    expect(isPrivateIp('169.254.169.254')).toBe(true);
    expect(isPrivateIp('::1')).toBe(true);
    expect(isPrivateIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateIp('151.101.1.69')).toBe(false);

    await expect(assertPublicUrl(new URL('http://localhost:8188/view'))).rejects.toThrow(/로컬/);
    await expect(
      assertPublicUrl(new URL('https://evil.example/a.png'), (async () => [
        { address: '192.168.0.2', family: 4 },
      ]) as unknown as Parameters<typeof assertPublicUrl>[1]),
    ).rejects.toThrow(/사설/);
  });

  it('recognizes private addresses in every notation and keeps public ones open', () => {
    for (const address of [
      '10.0.0.1',
      '100.64.0.1',
      '169.254.169.254',
      '0.0.0.0',
      '::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '64:ff9b::7f00:1',
      '2002:7f00:1::',
      'fd00::1',
      'fe80::1',
      'not an address',
    ])
      expect(isPrivateIp(address), address).toBe(true);
    for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])
      expect(isPrivateIp(address), address).toBe(false);
  });

  it('connects to the checked address only, unpacks the body and stops at the size limit', async () => {
    const server = createServer((req, res) => {
      res.setHeader('Content-Encoding', 'gzip');
      res.end(gzipSync(`${req.headers.host} ${'y'.repeat(5000)}`));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      // The name does not exist, so an answer proves that DNS was not asked again.
      const get = () =>
        fetchPinned(`http://rebind.invalid:${port}/`, {
          headers: {},
          signal: AbortSignal.timeout(5000),
          addresses: [{ address: '127.0.0.1', family: 4 }],
        });
      expect(await (await get()).text()).toBe(`rebind.invalid:${port} ${'y'.repeat(5000)}`);
      await expect(readLimitedBytes(await get(), 1000)).rejects.toThrow();
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('extracts Pinterest originals ahead of sized variants and ignores CSS icons and avatars', () => {
    const html = `
      <html><head>
        <style>.btn{background:url(https://i.pinimg.com/originals/d5/3b/01/icon.png)}</style>
        <meta property="og:image" content="https://i.pinimg.com/736x/aa/bb/cc/abc123.jpg" />
        <meta property="twitter:image" content="https://i.pinimg.com/75x75_RS/avatar.jpg" />
      </head><body>
        <script>{"orig":{"width":1200,"height":1800,"url":"https:\\/\\/i.pinimg.com\\/originals\\/aa\\/bb\\/cc\\/abc123.png"}}</script>
      </body></html>
    `;
    const urls = extractImageUrlsFromHtml(html, 'https://www.pinterest.com/pin/999/');
    expect(urls[0]).toBe('https://i.pinimg.com/originals/aa/bb/cc/abc123.png');
    expect(urls).toContain('https://i.pinimg.com/originals/aa/bb/cc/abc123.jpg');
    expect(urls).toContain('https://i.pinimg.com/736x/aa/bb/cc/abc123.jpg');
    expect(urls.some((u) => u.includes('75x75_RS'))).toBe(false);
    expect(urls.some((u) => u.includes('icon.png'))).toBe(false);
    expect(
      extractPinterestPinId('https://kr.pinterest.com/pin/1092404453401557172/sent/?invite_code=1'),
    ).toBe('1092404453401557172');
  });

  it('resolves pin.it redirect via Pinterest oEmbed with originals upgrade and blocks private redirects', async () => {
    const visited: string[] = [];
    const mockFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      visited.push(url);
      if (url === 'https://pin.it/demo123') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://kr.pinterest.com/pin/123456/sent/?invite_code=abc' },
        });
      }
      if (url === 'https://kr.pinterest.com/pin/123456/sent/?invite_code=abc') {
        return new Response(
          '<style>.icon{background:url(https://i.pinimg.com/originals/d5/3b/01/icon.png)}</style>',
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
        );
      }
      if (url.startsWith('https://www.pinterest.com/oembed.json?')) {
        return new Response(
          JSON.stringify({
            thumbnail_url: 'https://i.pinimg.com/236x/11/22/33/pic.png',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === 'https://i.pinimg.com/originals/11/22/33/pic.png') {
        return new Response('not found', { status: 404 });
      }
      if (url === 'https://i.pinimg.com/1200x/11/22/33/pic.png') {
        return new Response('not found', { status: 404 });
      }
      if (url === 'https://i.pinimg.com/736x/11/22/33/pic.png') {
        return new Response(PNG_BYTES, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('nope', { status: 404 });
    }) as typeof fetch;

    const imported = await importImageFromUrl('공유 링크 https://pin.it/demo123', {
      fetchImpl: mockFetch,
      lookup: publicLookup,
    });
    expect(imported.contentType).toBe('image/png');
    expect(imported.buffer.equals(PNG_BYTES)).toBe(true);
    expect(imported.sourceUrl).toBe('https://i.pinimg.com/736x/11/22/33/pic.png');
    expect(visited).toEqual([
      'https://pin.it/demo123',
      'https://www.pinterest.com/oembed.json?url=https%3A%2F%2Fwww.pinterest.com%2Fpin%2F123456%2F',
      'https://i.pinimg.com/originals/11/22/33/pic.png',
      'https://i.pinimg.com/1200x/11/22/33/pic.png',
      'https://i.pinimg.com/736x/11/22/33/pic.png',
    ]);

    // A redirect pointing to localhost must be blocked.
    await expect(
      importImageFromUrl('https://pin.it/ssrf', {
        fetchImpl: (async () =>
          new Response(null, {
            status: 302,
            headers: { location: 'http://127.0.0.1:8188/view' },
          })) as typeof fetch,
        lookup: publicLookup,
      }),
    ).rejects.toThrow(/사설|로컬/);
  });

  it('falls back to PinResource when oEmbed fails and rejects secret/error pins instead of returning Pinterest share logo', async () => {
    // 1. oEmbed 400 -> PinResource returns true original PNG
    const pinResourceFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url === 'https://www.pinterest.com/') {
        return new Response('', {
          status: 200,
          headers: { 'set-cookie': 'csrftoken=tok123; Path=/' },
        });
      }
      if (url.startsWith('https://www.pinterest.com/oembed.json?')) {
        return new Response('not found', { status: 400 });
      }
      if (url.startsWith('https://www.pinterest.com/resource/PinResource/get/')) {
        return new Response(
          JSON.stringify({
            resource_response: {
              data: {
                images: {
                  orig: { url: 'https://i.pinimg.com/originals/aa/bb/cc/real.png' },
                },
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === 'https://i.pinimg.com/originals/aa/bb/cc/real.png') {
        return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      return new Response('nope', { status: 404 });
    }) as typeof fetch;

    const fromResource = await importImageFromUrl('https://www.pinterest.com/pin/987654321/', {
      fetchImpl: pinResourceFetch,
      lookup: publicLookup,
    });
    expect(fromResource.sourceUrl).toBe('https://i.pinimg.com/originals/aa/bb/cc/real.png');

    // 2. Private/secret board pin -> must NOT return s.pinimg.com/images/facebook_share_image.png
    const privatePinFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url === 'https://pin.it/secret1') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://www.pinterest.co.kr/pin/668432769742450662/sent/?sfo=1' },
        });
      }
      if (url.startsWith('https://www.pinterest.com/oembed.json?')) {
        return new Response(JSON.stringify({ error: 'Url was not found' }), { status: 400 });
      }
      if (url === 'https://www.pinterest.com/') {
        return new Response('', { status: 200 });
      }
      if (url.startsWith('https://www.pinterest.com/resource/PinResource/get/')) {
        return new Response(
          JSON.stringify({
            resource_response: { error: { http_status: 404, api_error_code: 50, message: 'Pin not found.' } },
          }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.startsWith('https://widgets.pinterest.com/')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url === 'https://www.pinterest.com/pin/668432769742450662/') {
        return new Response(
          '<meta property="og:image" content="https://s.pinimg.com/images/facebook_share_image.png" />',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      return new Response('nope', { status: 404 });
    }) as typeof fetch;

    await expect(
      importImageFromUrl('https://pin.it/secret1', {
        fetchImpl: privatePinFetch,
        lookup: publicLookup,
      }),
    ).rejects.toThrow(/비공개\(비밀 보드\)/);

    // s.pinimg.com share banner must be ignored by HTML extractor too
    const bannerUrls = extractImageUrlsFromHtml(
      '<meta property="og:image" content="https://s.pinimg.com/images/facebook_share_image.png" />',
      'https://kr.pinterest.com/?show_error=true',
    );
    expect(bannerUrls).toEqual([]);
  });
});
