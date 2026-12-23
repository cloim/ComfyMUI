import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openStateDb } from '../state-db.mjs';
import { stateApi, stateApiMiddleware } from '../state-api.mjs';
import { sameOrigin } from '../request-guard.mjs';
import { applyListPatch, diffList } from '../state-merge.mjs';

const job = (id: string, createdAt: number, extra = {}) => ({
  id,
  createdAt,
  status: 'running',
  progress: 0,
  ...extra,
});

describe('record list patches', () => {
  it('turns one list into another by its changed records only', () => {
    const before = [job('b', 2), job('a', 1)];
    const after = [job('c', 3), job('b', 2, { progress: 50 })];
    const patch = diffList(before, after)!;
    expect(patch.upsert.map((item: any) => item.id)).toEqual(['c', 'b']);
    expect(patch.remove).toEqual(['a']);
    expect(applyListPatch(before, patch)).toEqual(after);
    expect(diffList(before, structuredClone(before))).toEqual({ upsert: [], remove: [] });
    expect(diffList([{ name: 'no id' }], [])).toBeNull();
  });

  it('merges partial saves of two browsers and asks for the whole list when it has none', async () => {
    const db = await openStateDb(':memory:');
    try {
      const partial = { partial: ['cm-jobs'] };
      const empty = db.compareAndWrite({ 'cm-jobs': [job('a', 1)] }, { 'cm-jobs': 0 }, partial);
      expect(empty.resend).toEqual(['cm-jobs']);
      expect(db.entries()['cm-jobs']).toBeUndefined();

      db.compareAndWrite({ 'cm-jobs': [job('b', 2), job('a', 1)] }, { 'cm-jobs': 0 });
      const first = db.compareAndWrite(
        { 'cm-jobs': [job('a', 1, { status: 'complete', progress: 100 })] },
        { 'cm-jobs': 1 },
        { ...partial, bases: { 'cm-jobs': [job('a', 1)] } },
      );
      expect(first.patches['cm-jobs']).toMatchObject({ baseRevision: 1, remove: [] });
      expect(first.patches['cm-jobs'].upsert.map((item) => item.id)).toEqual(['a']);
      // The second browser still knows revision 1 and changes another record.
      db.compareAndWrite(
        { 'cm-jobs': [job('b', 2, { progress: 40 })] },
        { 'cm-jobs': 1 },
        { ...partial, bases: { 'cm-jobs': [job('b', 2)] } },
      );
      expect(db.entries()['cm-jobs'].value).toMatchObject([
        { id: 'b', progress: 40 },
        { id: 'a', status: 'complete' },
      ]);
      // Removing: the base names the record, the values do not.
      db.compareAndWrite(
        { 'cm-jobs': [] },
        { 'cm-jobs': 3 },
        { ...partial, bases: { 'cm-jobs': [job('a', 1, { status: 'complete', progress: 100 })] } },
      );
      expect((db.entries()['cm-jobs'].value as any[]).map((item) => item.id)).toEqual(['b']);
    } finally {
      await db.close();
    }
  });
});

describe('state sync over HTTP', () => {
  let base: string;
  let close: () => Promise<void>;
  let requests: { method: string; path: string; bytes: number; status: () => number }[];
  beforeEach(async () => {
    const db = await openStateDb(':memory:');
    const router = stateApi(db, { sameOrigin });
    const middleware = stateApiMiddleware(router);
    requests = [];
    const server = createServer((req, res) => {
      requests.push({
        method: req.method!,
        path: req.url!,
        bytes: Number(req.headers['content-length'] || 0),
        status: () => res.statusCode,
      });
      middleware(req, res, () => res.end());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
    close = async () => {
      router.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    };
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.resetModules();
    await close();
  });

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  it('answers 304 to a browser that is up to date and refuses other sites', async () => {
    const first = await fetch(`${base}/api/state`);
    const cookie = first.headers.get('set-cookie')!.split(';')[0];
    await first.json();
    await (await post('/api/state/import', { values: {} }, { Cookie: cookie })).json();
    const read = (etag?: string) =>
      fetch(`${base}/api/state`, {
        headers: { Cookie: cookie, ...(etag && { 'If-None-Match': etag }) },
      });
    const full = await read();
    const etag = full.headers.get('etag')!;
    expect(await full.json()).toMatchObject({ full: true, listPatches: true });
    expect((await read(etag)).status).toBe(304);
    await post('/api/state', {
      values: { 'cm-settings': { steps: 1 } },
      revisions: { 'cm-settings': 0 },
    });
    expect((await read(etag)).status).toBe(200);
    const foreign = await fetch(`${base}/api/state`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(foreign.status).toBe(403);
  });

  it('streams changed records to new tabs, whole lists to old ones, and skips a known snapshot', async () => {
    const open = async (query: string) => {
      const response = await fetch(`${base}/api/state/events${query}`);
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let text = '';
      return {
        until: async (part: string) => {
          while (!text.includes(part)) text += (await reader.read()).value;
          return text;
        },
        cancel: () => reader.cancel(),
      };
    };
    const saved = await (
      await post('/api/state', {
        values: { 'cm-jobs': [job('b', 2), job('a', 1)] },
        revisions: { 'cm-jobs': 0 },
      })
    ).json();
    const current = await open(`?patch=1&since=${saved.epoch}:${saved.version}`);
    const old = await open('');
    expect(await current.until('\n\n')).toBe(': up to date\n\n');
    await old.until('"full":true');
    await post('/api/state/patch', {
      values: { 'cm-jobs': [job('a', 1, { progress: 70 })] },
      revisions: { 'cm-jobs': 1 },
      bases: { 'cm-jobs': [job('a', 1)] },
      partial: ['cm-jobs'],
    });
    const patched = await current.until('"progress":70');
    expect(patched).toContain('"baseRevision":1');
    expect(patched).not.toContain('"id":"b"');
    const whole = (await old.until('"progress":70')).split('event: state').pop()!;
    expect(whole).toContain('"id":"b"');
    expect(whole).not.toContain('"baseRevision"');
    await Promise.all([current.cancel(), old.cancel()]);
  });

  it('sends one changed job instead of the whole list from the browser', async () => {
    let cookie = '';
    vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
      const { keepalive: _keepalive, cache: _cache, ...rest } = init;
      const response = await realFetch(base + path, {
        ...rest,
        headers: { ...(init.headers as Record<string, string>), Cookie: cookie },
      });
      cookie ||= response.headers.get('set-cookie')?.split(';')[0] || '';
      return response;
    });
    vi.doMock('../src/legacy-browser-import', () => ({
      collectLegacyBrowserState: async () => ({ values: {} }),
    }));
    const app = await import('../src/server-state');
    await app.fetchServerState();
    const graph = 'x'.repeat(20_000);
    const jobs = [3, 2, 1].map((n) => job(`job-${n}`, n, { graph }));
    app.queueServerWrite('cm-jobs', jobs, []);
    await app.flushServerWrites();
    // The first save finds no list in the DB and is repeated in full.
    await app.flushServerWrites();
    await vi.waitFor(() => expect(app.stateRevision('cm-jobs')).toBe(1));

    requests.length = 0;
    const next = jobs.map((item) => (item.id === 'job-2' ? { ...item, progress: 60 } : item));
    app.queueServerWrite('cm-jobs', next, jobs);
    await app.flushServerWrites();
    expect(requests).toHaveLength(1);
    expect(requests[0].path).toBe('/api/state/patch');
    // The changed job and its earlier version, not three of each.
    expect(requests[0].bytes).toBeLessThan(2.5 * graph.length);
    expect(app.stateRevision('cm-jobs')).toBe(2);
    expect(app.readState<any[]>('cm-jobs', []).map((item) => item.progress)).toEqual([0, 60, 0]);
    const stored = await (await realFetch(`${base}/api/state`)).json();
    expect(stored.entries['cm-jobs'].value).toEqual(next);

    requests.length = 0;
    await app.fetchServerState();
    expect(requests[0].status()).toBe(304);
  });
});
const realFetch = globalThis.fetch;
