// The database is authoritative. The current page keeps only a disposable memory view.
import { BASE_KEYS, LIST_KEYS, applyListPatch, diffList } from '../state-merge.mjs';

export type StateEntry = { value: unknown; revision: number; updatedAt?: number };
export type SyncConflict = {
  key: string;
  local: unknown;
  server: unknown;
  revision: number;
  detectedAt: number;
};
type Item = { id: string; [key: string]: unknown };
type ListPatch = { baseRevision: number; upsert: Item[]; remove: string[] };
// A record list arrives in full or as the records that changed since `baseRevision`.
type WireEntry = Omit<StateEntry, 'value'> & { value?: unknown; patch?: ListPatch };
type Snapshot = {
  full?: boolean;
  // The server accepts and returns record lists as changes only.
  listPatches?: boolean;
  epoch?: string;
  version?: number;
  entries: Record<string, WireEntry>;
  syncConflicts?: SyncConflict[];
  syncArchive?: SyncConflict[];
  migration?: { needed: boolean };
};
const URL = '/api/state';
const clientId = Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4)), (part) =>
  part.toString(16).padStart(8, '0'),
).join('');
const entries: Record<string, StateEntry> = {};
const values = new Map<string, unknown>();
const pending = new Map<string, unknown>();
const dirty = new Set<string>();
const ownConflicts = new Set<string>();
const archiveNext = new Set<string>();
const lastSent = new Map<string, number>();
const subscriptions = new Map<string, Set<() => void>>();
let conflicts: SyncConflict[] = [],
  archive: SyncConflict[] = [];
let status = { ready: false, saving: false, error: '' };
let sequence = 0;
let sending = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let flushing: Promise<void> | undefined;
let reading: Promise<Record<string, unknown> | null> | undefined;
let importing: Promise<Snapshot> | undefined;
let epoch: string | undefined;
let version = -1;
// True while this page holds everything up to `version`, so an unchanged server can say so.
let synced = false;
let resyncTimer: ReturnType<typeof setTimeout> | undefined;
let listPatches = false;
const sendWhole = new Set<string>();
// Newest revision of each key that arrived while the key had an unsaved edit here.
const missed = new Map<string, number>();

export function sameValue(a: unknown, b: unknown) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return (
      a.length === b.length &&
      a.every((item, i) => item === b[i] || JSON.stringify(item) === JSON.stringify(b[i]))
    );
  return JSON.stringify(a) === JSON.stringify(b);
}
// A change was skipped or belongs to a version this page never saw: read everything again.
function desync() {
  synced = false;
  resyncTimer ??= setTimeout(async () => {
    resyncTimer = undefined;
    await reading;
    if (!synced) await fetchServerState();
  }, 50);
}
function completeEntry(key: string, entry: WireEntry): StateEntry | null {
  const { patch, ...stamp } = entry;
  if (!patch) return entry as StateEntry;
  const current = entries[key];
  if (current?.revision === entry.revision) return current;
  if ((current?.revision ?? 0) !== patch.baseRevision) return null;
  const list = current ? current.value : [];
  return Array.isArray(list) ? { ...stamp, value: applyListPatch(list, patch) } : null;
}

// fetch() reports a lost connection in English and with a different text in each browser.
function errorText(error: unknown) {
  const { name, message } = error as Error;
  if (name === 'TypeError') return '서버에 연결할 수 없어요. 네트워크와 앱 서버를 확인해 주세요';
  if (name === 'TimeoutError' || name === 'AbortError') return '서버 응답이 늦어지고 있어요';
  return message || '서버 DB에 연결해 주세요';
}

function emit(key: string) {
  subscriptions.get(key)?.forEach((listener) => listener());
}
function setStatus(patch: Partial<typeof status>) {
  const next = { ...status, ...patch };
  if (JSON.stringify(next) !== JSON.stringify(status)) {
    status = next;
    emit('*');
  }
}
export const getStateStatus = () => status;
export function subscribeState(key: string, listener: () => void) {
  const listeners = subscriptions.get(key) || new Set();
  subscriptions.set(key, listeners);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const subscribeSyncConflicts = (listener: () => void) =>
  subscribeState('conflicts', listener);
export const getSyncConflicts = () => conflicts;
export const getSyncArchive = () => archive;
export const unsentKeys = () => new Set([...dirty, ...conflicts.map((item) => item.key)]);
export const stateRevision = (key: string) => entries[key]?.revision ?? 0;
export function readState<T>(key: string, fallback: T): T {
  return values.has(key) ? (values.get(key) as T) : fallback;
}
function publish(key: string, value: unknown) {
  if (values.has(key) && sameValue(values.get(key), value)) return;
  values.set(key, value);
  emit(key);
}
function receive(data: Snapshot, acknowledged?: Set<string>) {
  if (data.epoch && data.epoch !== epoch) {
    if (epoch)
      for (const key of Object.keys(entries))
        if (!dirty.has(key)) {
          delete entries[key];
          values.delete(key);
          emit(key);
        }
    epoch = data.epoch;
    version = -1;
    synced = false;
    missed.clear();
  }
  if (data.full) listPatches = Boolean(data.listPatches);
  // An event can overtake the answer to a save. The saved entries still count then, but
  // the older conflict list and archive do not.
  const late = typeof data.version === 'number' && data.version < version;
  if (late && !acknowledged) {
    if (!synced) desync();
    return;
  }
  if (typeof data.version === 'number' && !late) {
    if (data.full) synced = true;
    else if (data.version > version + 1) desync();
    version = data.version;
  }
  if (data.full)
    for (const key of Object.keys(entries))
      if (!(key in data.entries) && !dirty.has(key)) {
        delete entries[key];
        values.delete(key);
        emit(key);
      }
  if (data.syncConflicts && !late) {
    conflicts = data.syncConflicts;
    for (const key of ownConflicts)
      if (!conflicts.some((item) => item.key === key)) {
        ownConflicts.delete(key);
        if (!pending.has(key)) dirty.delete(key);
      }
  }
  for (const [key, received] of Object.entries(data.entries || {})) {
    if (!Number.isSafeInteger(received.revision)) continue;
    if (dirty.has(key) && !acknowledged?.has(key)) {
      missed.set(key, Math.max(missed.get(key) ?? 0, received.revision));
      continue;
    }
    if ((entries[key]?.revision ?? -1) > received.revision) continue;
    const entry = completeEntry(key, received);
    if (!entry) {
      desync();
      continue;
    }
    entries[key] = entry;
    if ((missed.get(key) ?? 0) > entry.revision) desync();
    missed.delete(key);
    if (!pending.has(key)) {
      let value = entry.value;
      if (key === 'cm-jobs' && Array.isArray(value)) {
        const local = new Map(readState<any[]>(key, []).map((job) => [job.id, job.livePreview]));
        value = value.map((job) =>
          local.get(job.id) && ['queued', 'running'].includes(job.status)
            ? { ...job, livePreview: local.get(job.id) }
            : job,
        );
      }
      publish(key, value);
    }
  }
  if (data.syncArchive && !late) archive = data.syncArchive;
  emit('conflicts');
  setStatus({ ready: true });
}

export async function fetchServerState(): Promise<Record<string, unknown> | null> {
  if (reading) return reading;
  reading = (async () => {
    try {
      const response = await fetch(URL, {
        cache: 'no-store',
        ...(synced && { headers: { 'If-None-Match': `"${epoch}:${version}"` } }),
        signal: AbortSignal.timeout(10000),
      });
      if (response.status === 304) {
        setStatus({ ready: true, error: '' });
        return Object.fromEntries(
          Object.entries(entries).map(([key, entry]) => [key, entry.value]),
        );
      }
      if (!response.ok) throw new Error(`DB 연결 실패 (${response.status})`);
      let data = (await response.json()) as Snapshot;
      if (!data.entries) throw new Error('DB 응답을 확인해 주세요');
      if (data.migration?.needed) {
        importing ??= (async () => {
          const { collectLegacyBrowserState } = await import('./legacy-browser-import');
          const legacy = await collectLegacyBrowserState();
          const imported = await fetch('/api/state/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(legacy),
            signal: AbortSignal.timeout(30000),
          });
          if (!imported.ok) throw new Error('기존 브라우저 데이터를 DB에 이관하지 못했습니다');
          return imported.json() as Promise<Snapshot>;
        })().finally(() => {
          importing = undefined;
        });
        data = await importing;
      }
      receive(data);
      setStatus({ error: '' });
      return Object.fromEntries(
        Object.entries(data.entries).map(([key, entry]) => [key, entry.value]),
      );
    } catch (error) {
      setStatus({ error: errorText(error) });
      return null;
    } finally {
      reading = undefined;
    }
  })();
  return reading;
}

export function queueServerWrite(key: string, value: unknown, previous?: unknown) {
  if (!entries[key] && previous !== undefined) entries[key] = { value: previous, revision: 0 };
  const before = readState<unknown>(key, previous);
  const urgent =
    key === 'cm-create-idea' ||
    (key === 'cm-jobs' &&
      Array.isArray(value) &&
      (!Array.isArray(before) ||
        value.length !== before.length ||
        value.some(
          (job, index) => job.id !== before[index]?.id || job.status !== before[index]?.status,
        )));
  publish(key, value);
  const saved =
    key === 'cm-jobs' && Array.isArray(value)
      ? value.map((job) => {
          // Unchanged records keep their identity, so comparing the list stays cheap.
          if (!('livePreview' in job)) return job;
          const { livePreview: _preview, ...record } = job;
          return record;
        })
      : value;
  if (
    sameValue(
      saved,
      pending.has(key) ? pending.get(key) : dirty.has(key) ? before : entries[key]?.value,
    )
  )
    return;
  pending.set(key, saved);
  dirty.add(key);
  setStatus({ saving: true });
  if (timer && !urgent) return;
  clearTimeout(timer);
  timer = setTimeout(
    () => {
      timer = undefined;
      void flushServerWrites();
    },
    urgent ? 0 : key === 'cm-jobs' ? 1000 : 150,
  );
}
export async function flushServerWrites(keepalive = false): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  if (flushing && !keepalive) await flushing;
  const batch = new Map(pending);
  if (!batch.size) return;
  pending.clear();
  const sentSequence = ++sequence;
  for (const key of batch.keys()) lastSent.set(key, sentSequence);
  sending++;
  const sentValues: Record<string, unknown> = {};
  const bases: Record<string, unknown> = {};
  const partial: string[] = [];
  for (const [key, value] of batch) {
    const base = entries[key]?.value;
    const change =
      listPatches && LIST_KEYS.includes(key) && !sendWhole.has(key)
        ? diffList(base as Item[], value as Item[])
        : null;
    if (change) {
      const ids = new Set([...change.upsert.map((item: Item) => item.id), ...change.remove]);
      sentValues[key] = change.upsert;
      bases[key] = (base as Item[]).filter((item) => ids.has(item.id));
      partial.push(key);
    } else {
      sentValues[key] = value;
      if (BASE_KEYS.includes(key)) bases[key] = base;
    }
  }
  const patchRoute = listPatches;
  const body = JSON.stringify({
    values: sentValues,
    revisions: Object.fromEntries([...batch.keys()].map((key) => [key, stateRevision(key)])),
    bases,
    ...(partial.length > 0 && { partial }),
    clientId,
    sequence: sentSequence,
    archivePrevious: [...archiveNext].filter((key) => batch.has(key)),
    conflictDrafts: [...ownConflicts].filter((key) => batch.has(key)),
  });
  const operation = (async () => {
    try {
      const response = await fetch(patchRoute ? `${URL}/patch` : URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        cache: 'no-store',
        keepalive: new Blob([body]).size < 60000,
        signal: keepalive ? undefined : AbortSignal.timeout(15000),
      });
      // The server was replaced by a version that only takes whole values.
      if (patchRoute && response.status === 404) listPatches = false;
      if (!response.ok && response.status !== 409)
        throw new Error(`DB 저장 실패 (${response.status})`);
      const data = (await response.json()) as Snapshot & {
        conflicts?: Record<string, StateEntry>;
        resend?: string[];
      };
      if (!data.entries) throw new Error('DB 저장 응답을 확인해 주세요');
      const acknowledged = new Set<string>();
      for (const key of batch.keys()) {
        // The database has no list these changes could apply to, so send the whole list.
        if (data.resend?.includes(key)) {
          sendWhole.add(key);
          if (lastSent.get(key) === sentSequence && !pending.has(key))
            pending.set(key, batch.get(key));
          continue;
        }
        if (lastSent.get(key) !== sentSequence) continue;
        acknowledged.add(key);
        if (!partial.includes(key)) sendWhole.delete(key);
        if (data.conflicts?.[key]) {
          ownConflicts.add(key);
          dirty.add(key);
        } else if (!pending.has(key)) dirty.delete(key);
        archiveNext.delete(key);
      }
      receive(data, acknowledged);
      for (const [key, entry] of Object.entries(data.conflicts || {})) {
        if ((entries[key]?.revision ?? -1) <= entry.revision) entries[key] = entry;
        // The conflicting draft is durable in the DB and visible in the conflict picker.
        // The author's visible draft stays until an explicit conflict choice.
      }
      setStatus({ error: '' });
    } catch (error) {
      let retry = false;
      for (const [key, value] of batch)
        if (lastSent.get(key) === sentSequence && !pending.has(key)) {
          pending.set(key, value);
          retry = true;
        }
      if (retry) setStatus({ error: errorText(error) });
    } finally {
      sending--;
      setStatus({ saving: pending.size > 0 || sending > 0 });
    }
  })();
  flushing = operation;
  await operation;
  if (flushing === operation) flushing = undefined;
  if (pending.size && !keepalive)
    timer = setTimeout(() => void flushServerWrites(), status.error ? 3000 : 0);
}

export async function resolveSyncConflict(key: string, choice: 'local' | 'server') {
  const response = await fetch('/api/state/resolve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, choice }),
  });
  if (!response.ok) throw new Error('겹친 변경을 다시 확인해 주세요');
  pending.delete(key);
  dirty.delete(key);
  ownConflicts.delete(key);
  receive(await response.json(), new Set([key]));
}
export async function restoreSyncDraft(item: SyncConflict, choice: 'local' | 'server' = 'local') {
  if (conflicts.some((conflict) => conflict.key === item.key))
    throw new Error('겹친 변경을 먼저 선택해 주세요');
  await fetchServerState();
  archiveNext.add(item.key);
  queueServerWrite(item.key, choice === 'local' ? item.local : item.server);
  await flushServerWrites();
}

export function startStateSync() {
  let source: EventSource | undefined;
  let stopped = false;
  const open = () => {
    if (stopped || !status.ready || typeof EventSource === 'undefined') return;
    // The browser reconnects a dropped stream, but gives up for good on an error answer.
    if (source && source.readyState !== EventSource.CLOSED) return;
    source?.close();
    const params = new URLSearchParams({ patch: '1' });
    if (synced) params.set('since', `${epoch}:${version}`);
    source = new EventSource(`/api/state/events?${params}`);
    source.addEventListener('state', (event) => {
      try {
        receive(JSON.parse((event as MessageEvent).data));
      } catch {
        /* Retry through the next event or GET. */
      }
    });
  };
  const refresh = () => {
    void fetchServerState().then(() => {
      open();
      return flushServerWrites();
    });
  };
  refresh();
  const onVisibility = () => {
    if (document.visibilityState === 'visible') refresh();
    else void flushServerWrites(true);
  };
  const onPageHide = () => {
    void flushServerWrites(true);
  };
  const poll = setInterval(() => {
    if (
      document.visibilityState !== 'hidden' &&
      (!source || source.readyState !== EventSource.OPEN)
    )
      refresh();
  }, 5000);
  window.addEventListener('focus', refresh);
  window.addEventListener('online', refresh);
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    stopped = true;
    source?.close();
    clearInterval(poll);
    window.removeEventListener('focus', refresh);
    window.removeEventListener('online', refresh);
    window.removeEventListener('pagehide', onPageHide);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
