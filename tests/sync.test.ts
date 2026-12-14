import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openStateDb } from '../state-db.mjs';

let db: Awaited<ReturnType<typeof openStateDb>>;
let offline = false;
beforeEach(async () => {
  vi.resetModules();
  db = await openStateDb(':memory:');
  vi.useFakeTimers();
  offline = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (offline && init?.method === 'POST') throw new Error('offline');
      if (url === '/api/state/resolve') {
        const body = JSON.parse(init!.body as string);
        db.resolveConflict(body.key, body.choice);
        return Response.json({ entries: db.entries(), full: true, ...db.syncMetadata() });
      }
      if (init?.method === 'POST') {
        const body = JSON.parse(init.body as string);
        const result = db.compareAndWrite(body.values, body.revisions, body);
        return Response.json(result, { status: Object.keys(result.conflicts).length ? 409 : 200 });
      }
      return Response.json({ entries: db.entries(), full: true, ...db.syncMetadata() });
    }),
  );
});
afterEach(async () => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await db.close();
});

describe('DB state synchronization', () => {
  it('preserves the original edit baseline on reconnect and stores both conflicting values in SQLite', async () => {
    db.write({ 'cm-settings': { steps: 20 } });
    const state = await import('../src/storage');
    await state.fetchServerState();
    offline = true;
    state.queueServerWrite('cm-settings', { steps: 10 });
    await state.flushServerWrites();
    db.write({ 'cm-settings': { steps: 30 } });
    await state.fetchServerState();
    offline = false;
    await state.flushServerWrites();
    expect(state.getSyncConflicts()).toMatchObject([
      { key: 'cm-settings', local: { steps: 10 }, server: { steps: 30 } },
    ]);
    expect(state.readState('cm-settings', {})).toEqual({ steps: 10 });
    expect(db.syncMetadata().syncConflicts[0].local).toEqual({ steps: 10 });
    state.queueServerWrite('cm-settings', { steps: 12 });
    await state.flushServerWrites();
    expect(db.entries()['cm-settings'].value).toEqual({ steps: 30 });
    expect(db.syncMetadata().syncConflicts[0].local).toEqual({ steps: 12 });
  });

  it('merges different scenario edits in the DB', async () => {
    const base = [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
    ];
    db.write({ 'cm-scenarios': base });
    const state = await import('../src/storage');
    await state.fetchServerState();
    state.queueServerWrite('cm-scenarios', [{ id: 'a', name: 'Local' }, base[1]]);
    db.write({ 'cm-scenarios': [base[0], { id: 'b', name: 'Server' }] });
    await state.flushServerWrites();
    expect(db.entries()['cm-scenarios'].value).toEqual([
      { id: 'a', name: 'Local' },
      { id: 'b', name: 'Server' },
    ]);
    expect(state.getSyncConflicts()).toEqual([]);
  });

  it('archives a conflicting draft when choosing server state, and restores it through the DB', async () => {
    db.write({ 'cm-settings': { steps: 20 } });
    const state = await import('../src/storage');
    await state.fetchServerState();
    state.queueServerWrite('cm-settings', { steps: 10 });
    db.write({ 'cm-settings': { steps: 35 } });
    await state.flushServerWrites();
    await state.resolveSyncConflict('cm-settings', 'server');
    expect(state.readState('cm-settings', {})).toEqual({ steps: 35 });
    expect(state.getSyncArchive()[0].local).toEqual({ steps: 10 });
    await state.restoreSyncDraft(state.getSyncArchive()[0]);
    expect(db.entries()['cm-settings'].value).toEqual({ steps: 10 });
    expect(state.getSyncArchive()[0].local).toEqual({ steps: 35 });
  });

  it('accepts a reset database without discarding a pending draft', async () => {
    db.write({ 'cm-settings': { steps: 20 }, 'cm-model-order': ['old'] });
    const state = await import('../src/storage');
    await state.fetchServerState();
    state.queueServerWrite('cm-settings', { steps: 42 });
    db.reset();
    await state.fetchServerState();
    expect(state.readState('cm-model-order', [])).toEqual([]);
    expect(state.readState('cm-settings', {})).toEqual({ steps: 42 });
    await state.flushServerWrites();
    expect(state.getSyncConflicts()[0].local).toEqual({ steps: 42 });
  });

  it('keeps a later pagehide write ahead of an older request, including after another browser edits', () => {
    const key = 'cm-create-idea';
    db.compareAndWrite({ [key]: 'newest' }, { [key]: 0 }, { clientId: 'a', sequence: 2 });
    db.compareAndWrite({ [key]: 'old' }, { [key]: 0 }, { clientId: 'a', sequence: 1 });
    expect(db.entries()[key].value).toBe('newest');
    db.compareAndWrite({ [key]: 'other browser' }, { [key]: 1 }, { clientId: 'b', sequence: 1 });
    const late = db.compareAndWrite({ [key]: 'old' }, { [key]: 0 }, { clientId: 'a', sequence: 1 });
    expect(late.conflicts).toEqual({});
    expect(db.entries()[key].value).toBe('other browser');
  });

  it('merges different setting fields and prevents stale job progress from undoing completion', () => {
    const base = { positive: 'before', steps: 20 };
    db.write({ 'cm-settings': base });
    db.compareAndWrite({ 'cm-settings': { ...base, positive: 'after' } }, { 'cm-settings': 1 });
    db.compareAndWrite(
      { 'cm-settings': { ...base, steps: 30 } },
      { 'cm-settings': 1 },
      { bases: { 'cm-settings': base } },
    );
    expect(db.entries()['cm-settings'].value).toEqual({ positive: 'after', steps: 30 });
    const job = { id: 'job', createdAt: 1, status: 'queued', progress: 0 };
    db.write({ 'cm-jobs': [job] });
    db.compareAndWrite(
      { 'cm-jobs': [{ ...job, status: 'complete', progress: 100 }] },
      { 'cm-jobs': 1 },
    );
    db.compareAndWrite(
      { 'cm-jobs': [{ ...job, status: 'running', progress: 25 }] },
      { 'cm-jobs': 1 },
      { bases: { 'cm-jobs': [job] } },
    );
    expect((db.entries()['cm-jobs'].value as any[])[0]).toMatchObject({
      status: 'complete',
      progress: 100,
    });
  });
});
