import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('reads and writes DB state when browser persistence APIs are unavailable', async () => {
  const browserStorage = vi.fn(() => {
    throw new Error('Browser storage must not be used');
  });
  vi.stubGlobal('localStorage', { getItem: browserStorage, setItem: browserStorage });
  vi.stubGlobal('indexedDB', undefined);
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        entries: { 'cm-create-idea': { value: 'DB 초안', revision: 2 } },
        migration: { needed: false },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ entries: { 'cm-create-idea': { value: '수정한 초안', revision: 3 } } }),
    );
  vi.stubGlobal('fetch', fetcher);
  const storage = await import('../src/storage');
  await storage.fetchServerState();
  expect(storage.readState('cm-create-idea', '')).toBe('DB 초안');
  storage.queueServerWrite('cm-create-idea', '수정한 초안');
  await storage.flushServerWrites();
  expect(JSON.parse(fetcher.mock.calls[1][1].body).revisions['cm-create-idea']).toBe(2);
  expect(storage.readState('cm-create-idea', '')).toBe('수정한 초안');
  expect(storage.unsentKeys().size).toBe(0);
  expect(browserStorage).not.toHaveBeenCalled();
});

it('keeps unsent changes in memory on network failure and sends them after reconnect', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ entries: { 'cm-create-idea': { value: '서버', revision: 1 } } }),
      )
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(
        Response.json({ entries: { 'cm-create-idea': { value: '새 입력', revision: 2 } } }),
      ),
  );
  const storage = await import('../src/storage');
  await storage.fetchServerState();
  storage.queueServerWrite('cm-create-idea', '새 입력');
  await storage.flushServerWrites();
  expect(storage.unsentKeys().has('cm-create-idea')).toBe(true);
  expect(storage.readState('cm-create-idea', '')).toBe('새 입력');
  await storage.flushServerWrites();
  expect(storage.unsentKeys().size).toBe(0);
});

it('does not let a late failed save requeue an older draft after pagehide sends a newer one', async () => {
  let failOld!: (error: Error) => void;
  let acceptNew!: (response: Response) => void;
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ entries: { 'cm-create-idea': { value: 'initial', revision: 1 } } }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failOld = reject;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          acceptNew = resolve;
        }),
    );
  vi.stubGlobal('fetch', fetcher);
  const state = await import('../src/storage');
  await state.fetchServerState();
  state.queueServerWrite('cm-create-idea', 'old draft');
  const old = state.flushServerWrites();
  state.queueServerWrite('cm-create-idea', 'new draft');
  const newest = state.flushServerWrites(true);
  failOld(new Error('old request failed'));
  await old;
  expect(state.unsentKeys().has('cm-create-idea')).toBe(true);
  acceptNew(Response.json({ entries: { 'cm-create-idea': { value: 'new draft', revision: 2 } } }));
  await newest;
  await state.flushServerWrites();
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(state.readState('cm-create-idea', '')).toBe('new draft');
  expect(state.unsentKeys().size).toBe(0);
});

it('saves an edit back to the original value while the previous save is in flight', async () => {
  let accept!: (response: Response) => void;
  const entry = (value: string, revision: number) =>
    Response.json({ entries: { 'cm-create-idea': { value, revision } } });
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(entry('initial', 1))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = resolve;
        }),
    )
    .mockResolvedValueOnce(entry('initial', 3));
  vi.stubGlobal('fetch', fetcher);
  const state = await import('../src/storage');
  await state.fetchServerState();
  state.queueServerWrite('cm-create-idea', 'intermediate');
  const first = state.flushServerWrites();
  state.queueServerWrite('cm-create-idea', 'initial');
  accept(entry('intermediate', 2));
  await first;
  await state.flushServerWrites();
  expect(JSON.parse(fetcher.mock.calls[2][1].body).values).toEqual({ 'cm-create-idea': 'initial' });
  expect(state.readState('cm-create-idea', '')).toBe('initial');
});
