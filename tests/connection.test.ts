import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startConnection } from '../src/connection';
import { checkConnection, fetchInfo, request } from '../src/api';
import { gzipSync } from 'node:zlib';

const oldInfo = { Old: { input: { required: {} } } };
const newInfo = { New: { input: { required: {} } } };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const queue = () => Response.json({ queue_running: [], queue_pending: [] });

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function warmSchema() {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      Promise.resolve(url.endsWith('/queue') ? queue() : Response.json(oldInfo)),
    ),
  );
  const ready = vi.fn();
  const stop = startConnection('/comfy', { ready, error: vi.fn() });
  await vi.waitFor(() => expect(ready).toHaveBeenCalledWith(oldInfo));
  stop();
}

describe('connection readiness', () => {
  it('uses this page memory while a slow schema refresh is pending', async () => {
    await warmSchema();
    const schema = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => (url.endsWith('/queue') ? Promise.resolve(queue()) : schema.promise)),
    );
    const ready = vi.fn(),
      error = vi.fn();
    const stop = startConnection('/comfy', { ready, error });
    await vi.waitFor(() => expect(ready).toHaveBeenCalledWith(oldInfo));
    schema.resolve(Response.json(newInfo));
    await vi.waitFor(() => expect(ready).toHaveBeenLastCalledWith(newInfo));
    expect(error).not.toHaveBeenCalled();
    stop();
  });
  it('requires a live health response and keeps fresh information ahead of the cache', async () => {
    await warmSchema();
    const health = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.endsWith('/queue') ? health.promise : Promise.resolve(Response.json(newInfo)),
      ),
    );
    const ready = vi.fn(),
      error = vi.fn();
    const stop = startConnection('/comfy', { ready, error });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ready).not.toHaveBeenCalled();
    health.resolve(queue());
    await vi.waitFor(() => expect(ready).toHaveBeenCalledWith(newInfo));
    expect(
      ready.mock.calls.every(
        ([value]) => value === newInfo || JSON.stringify(value) === JSON.stringify(newInfo),
      ),
    ).toBe(true);
    expect(error).not.toHaveBeenCalled();
    stop();
  });
  it('reports an unreachable backend even with a warm schema', async () => {
    await warmSchema();
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.endsWith('/queue')
          ? Promise.reject(new Error('offline'))
          : Promise.resolve(Response.json(newInfo)),
      ),
    );
    const ready = vi.fn(),
      error = vi.fn();
    const stop = startConnection('/comfy', { ready, error });
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
    expect(ready).not.toHaveBeenCalled();
    stop();
  });
  it('ignores late results from a cancelled connection', async () => {
    const response = deferred<Response>();
    const fetcher = vi.fn(() => response.promise);
    vi.stubGlobal('fetch', fetcher);
    const ready = vi.fn(),
      error = vi.fn();
    const stop = startConnection('/comfy', { ready, error });
    stop();
    expect(fetcher).toHaveBeenCalledTimes(2);
    response.resolve(Response.json(newInfo));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ready).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
  it('connects after a full reload without browser schema persistence', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(url.endsWith('/queue') ? queue() : Response.json(newInfo)),
      ),
    );
    const ready = vi.fn();
    const stop = startConnection('/cold', { ready, error: vi.fn() });
    await vi.waitFor(() => expect(ready).toHaveBeenCalledWith(newInfo));
    stop();
  });
});

describe('connection requests', () => {
  it('accepts a reachable mobile connection that takes more than one second', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url, init) =>
          new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => resolve(queue()), 1200);
            init.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                reject(init.signal.reason);
              },
              { once: true },
            );
          }),
      ),
    );
    await expect(checkConnection('/comfy')).resolves.toBeUndefined();
  });

  it('recovers from one transient health request failure', async () => {
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new Error('temporary network loss'))
      .mockResolvedValue(queue());
    vi.stubGlobal('fetch', fetcher);
    await expect(checkConnection('/comfy')).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('reports permission errors without retrying them', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json({ error: 'Forbidden' }, { status: 403 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(checkConnection('/comfy')).rejects.toThrow('403');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('decodes the packed schema without depending on HTTP content encoding', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(
        async () =>
          new Response(gzipSync(JSON.stringify(newInfo)), {
            headers: { 'Content-Type': 'application/gzip' },
          }),
      ),
    );
    await expect(fetchInfo('/comfy')).resolves.toEqual(newInfo);
  });
  it('uses simple GET headers for direct CORS connections and propagates cancellation', async () => {
    const fetcher = vi.fn().mockResolvedValue(queue());
    vi.stubGlobal('fetch', fetcher);
    const controller = new AbortController();
    await request('https://comfy.example', '/queue', { signal: controller.signal });
    const init = fetcher.mock.calls[0][1];
    expect(init.headers).toEqual({});
    controller.abort();
    expect(init.signal.aborted).toBe(true);
  });

  it('bypasses the proxy schema cache only for an explicit model refresh', async () => {
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(Response.json(newInfo)));
    vi.stubGlobal('fetch', fetcher);
    await fetchInfo('/comfy', undefined, true);
    expect(fetcher.mock.calls[0][0]).toBe('/comfy/object_info?packed=1&refresh=1');
    await fetchInfo('https://comfy.example', undefined, true);
    expect(fetcher.mock.calls[1][0]).toBe('https://comfy.example/object_info');
  });

  it('rejects non-ComfyUI responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({})));
    await expect(checkConnection('/comfy')).rejects.toThrow('ComfyUI');
  });
});
