import { afterEach, expect, it, vi } from 'vitest';
import { cancelPrompt } from '../src/api';
afterEach(() => vi.unstubAllGlobals());
it('cancels only the requested job through the targeted endpoint', async () => {
  const fetcher = vi.fn(async (_url: string) => new Response(JSON.stringify({ cancelled: true })));
  vi.stubGlobal('fetch', fetcher);
  expect(await cancelPrompt('/comfy', 'own-job')).toBe(true);
  expect(fetcher.mock.calls[0][0]).toBe('/comfy/api/jobs/own-job/cancel');
});
it('keeps an already completed request complete', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ cancelled: false }))),
  );
  expect(await cancelPrompt('/comfy', 'finished')).toBe(false);
});
it('uses queue deletion for an older server and never sends a global interrupt', async () => {
  const calls: string[] = [];
  let queueReads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url.includes('/api/jobs/')) return new Response('{}', { status: 404 });
      return new Response(
        JSON.stringify({ queue_running: [], queue_pending: queueReads++ ? [] : [[1, 'queued']] }),
      );
    }),
  );
  expect(await cancelPrompt('/comfy', 'queued')).toBe(true);
  expect(calls.some((url) => url.includes('interrupt'))).toBe(false);
});
it('requests a server update when targeted running cancellation is unavailable', async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(url);
      return url.includes('/api/jobs/')
        ? new Response('{}', { status: 404 })
        : new Response(JSON.stringify({ queue_running: [[1, 'running']], queue_pending: [] }));
    }),
  );
  await expect(cancelPrompt('/comfy', 'running')).rejects.toThrow(/업데이트/);
  expect(calls).toHaveLength(2);
});
