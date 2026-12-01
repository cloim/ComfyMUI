// SQLite is authoritative. The current page keeps only a disposable memory view.
export type StateEntry = { value: unknown; revision: number; updatedAt?: number };
export type SyncConflict = {
  key: string;
  local: unknown;
  server: unknown;
  revision: number;
  detectedAt: number;
};
type Snapshot = {
  full?: boolean;
  epoch?: string;
  version?: number;
  entries: Record<string, StateEntry>;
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
  if (values.has(key) && JSON.stringify(values.get(key)) === JSON.stringify(value)) return;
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
  }
  if (typeof data.version === 'number') {
    if (data.version < version) return;
    version = data.version;
  }
  if (data.full)
    for (const key of Object.keys(entries))
      if (!(key in data.entries) && !dirty.has(key)) {
        delete entries[key];
        values.delete(key);
        emit(key);
      }
  if (data.syncConflicts) {
    conflicts = data.syncConflicts;
    for (const key of ownConflicts)
      if (!conflicts.some((item) => item.key === key)) {
        ownConflicts.delete(key);
        if (!pending.has(key)) dirty.delete(key);
      }
  }
  for (const [key, entry] of Object.entries(data.entries || {})) {
    if (!Number.isSafeInteger(entry.revision)) continue;
    if (dirty.has(key) && !acknowledged?.has(key)) continue;
    if ((entries[key]?.revision ?? -1) > entry.revision) continue;
    entries[key] = entry;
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
  if (data.syncArchive) archive = data.syncArchive;
  emit('conflicts');
  setStatus({ ready: true });
}

export async function fetchServerState(): Promise<Record<string, unknown> | null> {
  if (reading) return reading;
  reading = (async () => {
    try {
      const response = await fetch(URL, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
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
      setStatus({ error: (error as Error).message || '서버 DB에 연결해 주세요' });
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
      ? value.map(({ livePreview: _preview, ...job }) => job)
      : value;
  if (
    JSON.stringify(saved) ===
    JSON.stringify(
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
  const body = JSON.stringify({
    values: Object.fromEntries(batch),
    revisions: Object.fromEntries([...batch.keys()].map((key) => [key, stateRevision(key)])),
    bases: Object.fromEntries([...batch.keys()].map((key) => [key, entries[key]?.value])),
    clientId,
    sequence: sentSequence,
    archivePrevious: [...archiveNext].filter((key) => batch.has(key)),
    conflictDrafts: [...ownConflicts].filter((key) => batch.has(key)),
  });
  const operation = (async () => {
    try {
      const response = await fetch(URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        cache: 'no-store',
        keepalive: new Blob([body]).size < 60000,
        signal: keepalive ? undefined : AbortSignal.timeout(15000),
      });
      if (!response.ok && response.status !== 409)
        throw new Error(`DB 저장 실패 (${response.status})`);
      const data = (await response.json()) as Snapshot & { conflicts?: Record<string, StateEntry> };
      if (!data.entries) throw new Error('DB 저장 응답을 확인해 주세요');
      const acknowledged = new Set<string>();
      for (const key of batch.keys()) {
        if (lastSent.get(key) !== sentSequence) continue;
        acknowledged.add(key);
        if (data.conflicts?.[key]) {
          ownConflicts.add(key);
          dirty.add(key);
        } else if (!pending.has(key)) dirty.delete(key);
        archiveNext.delete(key);
      }
      const superseded = typeof data.version === 'number' && data.version < version;
      receive(data, acknowledged);
      for (const [key, entry] of Object.entries(data.conflicts || {})) {
        if ((entries[key]?.revision ?? -1) <= entry.revision) entries[key] = entry;
        // The conflicting draft is durable in the DB and visible in the conflict picker.
        // The author's visible draft stays until an explicit conflict choice.
      }
      setStatus({ error: '' });
      // An SSE event can overtake the POST acknowledgment. Read again after
      // clearing this write so the newest shared value is actually displayed.
      if (superseded) {
        await reading;
        await fetchServerState();
      }
    } catch (error) {
      let retry = false;
      for (const [key, value] of batch)
        if (lastSent.get(key) === sentSequence && !pending.has(key)) {
          pending.set(key, value);
          retry = true;
        }
      if (retry) setStatus({ error: (error as Error).message });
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
    if (stopped || source || !status.ready || typeof EventSource === 'undefined') return;
    source = new EventSource('/api/state/events');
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
