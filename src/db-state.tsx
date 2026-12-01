import { useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import {
  getStateStatus,
  readState,
  queueServerWrite,
  startStateSync,
  subscribeState,
} from './storage';

export function useDatabaseState<T>(
  key: string,
  initial: T,
  options?: { migrate?: (value: T) => T },
) {
  const fallback = useRef(initial);
  const raw = useSyncExternalStore(
    (listener) => subscribeState(key, listener),
    () => readState<T>(key, fallback.current),
  );
  const value = useMemo(() => (options?.migrate ? options.migrate(raw) : raw), [raw]);
  useEffect(() => {
    if (JSON.stringify(value) !== JSON.stringify(raw)) queueServerWrite(key, value, raw);
  }, [key, raw, value]);
  const setValue = (update: T | ((current: T) => T)) => {
    const stored = readState<T>(key, fallback.current);
    const current = options?.migrate ? options.migrate(stored) : stored;
    const next = typeof update === 'function' ? (update as (current: T) => T)(current) : update;
    if (JSON.stringify(next) !== JSON.stringify(stored)) queueServerWrite(key, next, stored);
  };
  return [value, setValue] as const;
}

const subscribeStatus = (listener: () => void) => subscribeState('*', listener);
export const useDatabaseStatus = () => useSyncExternalStore(subscribeStatus, getStateStatus);

export function DatabaseStateProvider({ children }: { children: ReactNode }) {
  const status = useDatabaseStatus();
  useEffect(startStateSync, []);
  if (!status.ready)
    return (
      <main className="grid min-h-dvh place-content-center gap-3 p-6 text-center" role="status">
        <p>{status.error || '서버 DB의 설정을 불러오고 있어요'}</p>
        {status.error && <p>연결이 복구되면 저장된 상태를 다시 불러옵니다.</p>}
      </main>
    );
  return children;
}
