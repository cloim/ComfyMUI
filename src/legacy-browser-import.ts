// This module runs only when the DB says this browser has never been imported.
// Ordinary state reads and writes do not access browser persistence APIs.
const validKey = /^cm-[a-z0-9-]{1,60}$/;
const internal = /^cm-(sync-|unsent-|migrated-)/;

export async function collectLegacyBrowserState() {
  const values: Record<string, unknown> = {};
  const geometry: Record<string, unknown> = {};
  let conflicts: unknown[] = [],
    archive: unknown[] = [];
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try {
      const storage = window[name];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)!;
        const raw = storage.getItem(key);
        if (raw === null) continue;
        let value: unknown;
        try {
          value = JSON.parse(raw);
        } catch {
          value = raw;
        }
        if (key === 'cm-sync-conflicts' && Array.isArray(value)) conflicts = value;
        else if (key === 'cm-sync-archive' && Array.isArray(value)) archive = value;
        else if (validKey.test(key) && !internal.test(key)) values[key] = value;
        else if (key.startsWith('modal-geometry:')) geometry[key.slice(15)] = value;
      }
    } catch {
      /* Some browsers disable legacy storage. The DB remains usable. */
    }
  }
  if (Object.keys(geometry).length) values['cm-modal-geometry'] = geometry;
  let photo: { name: string; type: string; lastModified: number; data: string } | undefined;
  try {
    const saved = await new Promise<Record<string, unknown>>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        resolve({});
        return;
      }
      const request = indexedDB.open('comfymui-db');
      let settled = false;
      const finish = (value: Record<string, unknown>) => {
        settled = true;
        clearTimeout(timeout);
        resolve(value);
      };
      const fail = () => {
        settled = true;
        clearTimeout(timeout);
        reject(new Error('기존 사진 저장소를 읽는 중입니다. 다른 탭을 닫고 다시 연결해 주세요'));
      };
      const timeout = setTimeout(fail, 5000);
      request.onblocked = fail;
      request.onupgradeneeded = () => {
        request.transaction?.abort();
        finish({});
      };
      request.onerror = () => {
        if (settled) return;
        if (request.error?.name === 'SecurityError') finish({});
        else fail();
      };
      request.onsuccess = () => {
        const db = request.result;
        if (settled) {
          db.close();
          return;
        }
        if (!db.objectStoreNames.contains('keyval')) {
          db.close();
          finish({});
          return;
        }
        const store = db.transaction('keyval').objectStore('keyval');
        const keys = store.getAllKeys(),
          data = store.getAll();
        data.onsuccess = () => {
          const out = Object.fromEntries(
            keys.result.map((key, i) => [String(key), data.result[i]]),
          );
          db.close();
          finish(out);
        };
        data.onerror = () => {
          db.close();
          fail();
        };
      };
    });
    for (const [key, value] of Object.entries(saved)) {
      // The old app used IndexedDB as the final copy for jobs and its queue.
      const fromHistory = ['cm-jobs', 'cm-client-queue'].includes(key) && Array.isArray(value);
      if (
        validKey.test(key) &&
        !internal.test(key) &&
        (fromHistory || !(key in values)) &&
        key !== 'cm-create-attachment'
      )
        values[key] = value;
    }
    const oldPhoto = saved['cm-create-attachment'] as
      { file?: Blob; name?: string; lastModified?: number } | undefined;
    if (oldPhoto?.file instanceof Blob) {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(oldPhoto.file!);
      });
      photo = {
        name: oldPhoto.name || 'reference.png',
        type: oldPhoto.file.type,
        lastModified: oldPhoto.lastModified || Date.now(),
        data,
      };
    }
  } catch (error) {
    // Disabled browser storage has no readable data. A blocked or failed import
    // remains incomplete in the server DB so it can be retried without losing data.
    if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
  }
  const idea = values['cm-create-idea'];
  if (idea && typeof idea === 'object' && 'value' in idea) values['cm-create-idea'] = idea.value;
  return { values, conflicts, archive, photo };
}
