import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { openStateDb } from './state-db.mjs';

// Existing JSON is imported once. All later profile and catalog writes use SQLite.
export function profileStorage(file, database) {
  const key = 'profile-data:' + basename(file);
  const use = (operation) => {
    const db = database || openStateDb(file + '.sqlite');
    try {
      return operation(db);
    } finally {
      if (!database) db.close();
    }
  };
  return {
    async load() {
      let raw = use((db) => db.meta(key));
      if (raw !== null) return JSON.parse(raw);
      try {
        raw = await readFile(file, 'utf8');
      } catch (error) {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      }
      const value = JSON.parse(raw);
      use((db) => db.setMeta(key, JSON.stringify(value)));
      return value;
    },
    async save(value) {
      use((db) => db.setMeta(key, JSON.stringify(value)));
    },
  };
}
