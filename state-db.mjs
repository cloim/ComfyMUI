// Shared app state (settings, presets, classifications) in one SQLite file.
// Every device reads and writes here, so the server copy is the single source of truth.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mergeById, mergeJobs, mergeFields } from './state-merge.mjs';

export const STATE_KEY = /^cm-[a-z0-9-]{1,60}$/;

export function openStateDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      data BLOB NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      last_modified INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reference_images (
      id TEXT PRIMARY KEY,
      hash TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      collection TEXT NOT NULL DEFAULT '기본',
      source_url TEXT NOT NULL DEFAULT '',
      source_site TEXT NOT NULL DEFAULT '',
      mime TEXT NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      data BLOB NOT NULL,
      thumb BLOB NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ref_created ON reference_images(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ref_hash ON reference_images(hash);
  `);
  // Older installations have no revision column. Adding it preserves every value.
  if (
    !db
      .prepare('PRAGMA table_info(state)')
      .all()
      .some((column) => column.name === 'revision')
  ) {
    db.exec('ALTER TABLE state ADD COLUMN revision INTEGER NOT NULL DEFAULT 1');
  }
  const selectAll = db.prepare(`SELECT key, value, updated_at, revision
  FROM state`);
  const selectOne = db.prepare(`SELECT value, updated_at, revision
  FROM state
 WHERE key = ?`);
  const upsert = db.prepare(
    `INSERT INTO state (key, value, updated_at, revision)
VALUES (?, ?, ?, 1)
    ON CONFLICT(key) DO UPDATE
   SET value = excluded.value, updated_at = excluded.updated_at, revision = state.revision + 1`,
  );
  const insertMissing = db.prepare(
    'INSERT OR IGNORE INTO state (key, value, updated_at) VALUES (?, ?, ?)',
  );
  const getMeta = db.prepare(`SELECT value
  FROM meta
 WHERE key = ?`);
  const putMeta = db.prepare(
    `INSERT INTO meta (key, value)
VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE
   SET value = excluded.value`,
  );
  if (!getMeta.get('state-epoch')) putMeta.run('state-epoch', randomUUID());
  const insertAttachment = db.prepare(
    `INSERT INTO attachments (id, name, mime, data, width, height, last_modified, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const selectAttachment = db.prepare(
    `SELECT name, mime, data, width, height, last_modified
  FROM attachments
 WHERE id = ?`,
  );
  const findRefByHash = db.prepare(
    `SELECT id, title, collection, source_url, source_site, mime, width, height, created_at
  FROM reference_images
 WHERE hash = ?
 LIMIT 1`,
  );
  const findRefById = db.prepare(
    `SELECT id, title, collection, source_url, source_site, mime, width, height, created_at
  FROM reference_images
 WHERE id = ?`,
  );
  const insertRef = db.prepare(
    `INSERT INTO reference_images (id, hash, title, collection, source_url, source_site, mime, width, height, data, thumb, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const selectRefImage = db.prepare(
    `SELECT title, mime, data
  FROM reference_images
 WHERE id = ?`,
  );
  const selectRefThumb = db.prepare(
    `SELECT title, thumb
  FROM reference_images
 WHERE id = ?`,
  );
  const updateRefMeta = db.prepare(
    `UPDATE reference_images
   SET title = ?, collection = ?
 WHERE id = ?`,
  );
  const deleteRefById = db.prepare(
    `DELETE FROM reference_images
 WHERE id = ?`,
  );
  const listRefCollections = db.prepare(
    `SELECT collection AS name, COUNT(*) AS count
  FROM reference_images
 GROUP BY collection
 ORDER BY count DESC, collection ASC`,
  );
  const countAllRefs = db.prepare(`SELECT COUNT(*) AS total FROM reference_images`);
  const formatRefRow = (row) =>
    row
      ? {
          id: row.id,
          title: row.title,
          collection: row.collection,
          sourceUrl: row.source_url,
          sourceSite: row.source_site,
          mime: row.mime,
          width: row.width,
          height: row.height,
          createdAt: row.created_at,
        }
      : null;
  const metadata = (key, fallback) => {
    try {
      return JSON.parse(getMeta.get(key)?.value ?? 'null') ?? fallback;
    } catch {
      return fallback;
    }
  };
  const saveMetadata = (key, value) => putMeta.run(key, JSON.stringify(value));
  const syncMetadata = () => ({
    epoch: getMeta.get('state-epoch')?.value,
    version: Number(getMeta.get('state-version')?.value || 0),
    syncConflicts: metadata('sync-conflicts', []).map((item) => {
      const row = selectOne.get(item.key);
      return row ? { ...item, server: JSON.parse(row.value), revision: row.revision } : item;
    }),
    syncArchive: metadata('sync-archive', []).slice(0, 20),
  });
  function archiveConflict(item) {
    saveMetadata('sync-archive', [item, ...metadata('sync-archive', [])].slice(0, 1000));
  }

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      work();
      putMeta.run('state-version', String(Number(getMeta.get('state-version')?.value || 0) + 1));
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  return {
    close() {
      db.close();
    },
    syncMetadata,
    addAttachment(info, data) {
      const id = randomUUID();
      insertAttachment.run(
        id,
        info.name,
        info.mime,
        data,
        info.width,
        info.height,
        info.lastModified,
        Date.now(),
      );
      return {
        id,
        name: info.name,
        type: info.mime,
        width: info.width,
        height: info.height,
        lastModified: info.lastModified,
      };
    },
    attachment(id) {
      return selectAttachment.get(id);
    },
    addReference(entry) {
      const existing = findRefByHash.get(entry.hash);
      if (existing) {
        return { item: formatRefRow(existing), deduplicated: true };
      }
      const id = randomUUID();
      const createdAt = Date.now();
      insertRef.run(
        id,
        entry.hash,
        entry.title,
        entry.collection,
        entry.sourceUrl,
        entry.sourceSite,
        entry.mime,
        entry.width,
        entry.height,
        entry.data,
        entry.thumb,
        createdAt,
      );
      return {
        item: {
          id,
          title: entry.title,
          collection: entry.collection,
          sourceUrl: entry.sourceUrl,
          sourceSite: entry.sourceSite,
          mime: entry.mime,
          width: entry.width,
          height: entry.height,
          createdAt,
        },
        deduplicated: false,
      };
    },
    listReferences({ collection = '', query = '', limit = 60, offset = 0 } = {}) {
      const clauses = [];
      const params = [];
      if (collection) {
        clauses.push('collection = ?');
        params.push(collection);
      }
      if (query) {
        clauses.push('(title LIKE ? OR collection LIKE ? OR source_site LIKE ? OR source_url LIKE ?)');
        const like = `%${query}%`;
        params.push(like, like, like, like);
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = db
        .prepare(
          `SELECT id, title, collection, source_url, source_site, mime, width, height, created_at
  FROM reference_images
 ${where}
 ORDER BY created_at DESC
 LIMIT ? OFFSET ?`,
        )
        .all(...params, limit, offset);
      const countRow = db
        .prepare(`SELECT COUNT(*) AS total FROM reference_images ${where}`)
        .get(...params);
      const collections = listRefCollections.all().map((row) => ({
        name: String(row.name),
        count: Number(row.count),
      }));
      return {
        items: rows.map(formatRefRow),
        total: Number(countRow?.total || 0),
        collections,
      };
    },
    referenceStats() {
      const total = Number(countAllRefs.get()?.total || 0);
      const collections = listRefCollections.all().map((row) => ({
        name: String(row.name),
        count: Number(row.count),
      }));
      return { total, collections };
    },
    referenceImage(id) {
      return selectRefImage.get(id) || null;
    },
    referenceThumb(id) {
      return selectRefThumb.get(id) || null;
    },
    updateReference(id, patch) {
      const existing = findRefById.get(id);
      if (!existing) return null;
      const title = patch.title !== undefined ? String(patch.title).trim().slice(0, 160) : existing.title;
      const collection =
        patch.collection !== undefined
          ? String(patch.collection).trim().slice(0, 40) || '기본'
          : existing.collection;
      updateRefMeta.run(title, collection, id);
      return formatRefRow({ ...existing, title, collection });
    },
    deleteReference(id) {
      const result = deleteRefById.run(id);
      return Number(result?.changes || 0) > 0;
    },
    deleteReferences(ids) {
      let deleted = 0;
      transaction(() => {
        for (const id of ids) {
          const result = deleteRefById.run(id);
          deleted += Number(result?.changes || 0);
        }
      });
      return deleted;
    },
    // { key: { value, updatedAt } }
    entries() {
      /** @type {Record<string, { value: unknown, updatedAt: number, revision: number }>} */
      const out = {};
      for (const row of selectAll.all()) {
        try {
          out[row.key] = {
            value: JSON.parse(row.value),
            updatedAt: row.updated_at,
            revision: row.revision,
          };
        } catch {
          // A broken row is skipped; the next write from a device replaces it.
        }
      }
      return out;
    },
    // Writes the given values and returns the stored time.
    write(values) {
      const now = Date.now();
      transaction(() => {
        for (const [key, value] of Object.entries(values)) {
          upsert.run(key, JSON.stringify(value), now);
        }
      });
      return now;
    },
    // Each key is checked under the same write lock. An outdated client can never
    // overwrite a row; non-conflicting keys from the request still make progress.
    compareAndWrite(values, revisions, options = {}) {
      /** @type {Record<string, { value: unknown, updatedAt: number, revision: number }>} */
      const entries = {};
      /** @type {Record<string, { value: unknown, updatedAt: number, revision: number }>} */
      const conflicts = {};
      transaction(() => {
        const writers = metadata('state-writers', {});
        let active = metadata('sync-conflicts', []);
        for (const [key, value] of Object.entries(values)) {
          if (!STATE_KEY.test(key)) throw new Error('Invalid state key');
          const row = selectOne.get(key);
          const revision = row?.revision ?? 0;
          const server = row ? JSON.parse(row.value) : null;
          const writer = writers[key];
          if (
            typeof options.clientId === 'string' &&
            Number.isSafeInteger(options.sequence) &&
            options.sequence <= (writer?.seen?.[options.clientId] ?? -1)
          ) {
            entries[key] = { value: server, updatedAt: row?.updated_at ?? 0, revision };
            continue;
          }
          const draft = active.find((item) => item.key === key);
          if (draft && options.conflictDrafts?.includes(key)) {
            if (draft.clientId !== options.clientId || options.sequence > (draft.sequence ?? 0))
              Object.assign(draft, {
                local: value,
                clientId: options.clientId,
                sequence: options.sequence,
              });
            conflicts[key] = { value: server, updatedAt: row?.updated_at ?? 0, revision };
            continue;
          }
          const owned =
            typeof options.clientId === 'string' &&
            Number.isSafeInteger(options.sequence) &&
            writer?.id === options.clientId;
          if (owned && options.sequence <= writer.sequence) {
            entries[key] = { value: server, updatedAt: row.updated_at, revision };
            continue;
          }
          let next = value;
          if (!Number.isSafeInteger(revisions?.[key]) || revisions[key] !== revision) {
            if (JSON.stringify(value) === JSON.stringify(server)) {
              entries[key] = { value: server, updatedAt: row?.updated_at ?? 0, revision };
              continue;
            }
            const merged =
              key === 'cm-scenarios'
                ? mergeById(options.bases?.[key] ?? [], value, server)
                : ['cm-jobs', 'cm-downloads'].includes(key)
                  ? mergeJobs(options.bases?.[key] ?? [], value, server)
                  : ['cm-settings', 'cm-modal-geometry', 'cm-gallery-view', 'cm-power'].includes(
                        key,
                      )
                    ? mergeFields(options.bases?.[key] ?? {}, value, server)
                    : null;
            if (merged !== null) next = merged;
            else if (!owned) {
              conflicts[key] = { value: server, updatedAt: row?.updated_at ?? 0, revision };
              const prior = active.find((item) => item.key === key);
              if (prior) archiveConflict(prior);
              active = [
                ...active.filter((item) => item.key !== key),
                {
                  key,
                  local: value,
                  server,
                  revision,
                  detectedAt: Date.now(),
                  clientId: options.clientId,
                  sequence: options.sequence,
                },
              ];
              continue;
            }
          }
          const updatedAt = Date.now();
          if (
            options.archivePrevious?.includes(key) &&
            row &&
            JSON.stringify(server) !== JSON.stringify(next)
          )
            archiveConflict({ key, local: server, server: next, revision, detectedAt: updatedAt });
          upsert.run(key, JSON.stringify(next), updatedAt);
          entries[key] = { value: next, updatedAt, revision: revision + 1 };
          if (typeof options.clientId === 'string' && Number.isSafeInteger(options.sequence))
            writers[key] = {
              id: options.clientId,
              sequence: options.sequence,
              seen: Object.fromEntries(
                Object.entries({ ...writer?.seen, [options.clientId]: options.sequence }).slice(
                  -100,
                ),
              ),
            };
          else writers[key] = { id: null, sequence: 0, seen: writer?.seen || {} };
        }
        saveMetadata('state-writers', writers);
        saveMetadata('sync-conflicts', active);
      });
      return { entries, conflicts, ...syncMetadata() };
    },
    resolveConflict(key, choice) {
      transaction(() => {
        const active = metadata('sync-conflicts', []);
        const item = active.find((candidate) => candidate.key === key);
        if (!item) return;
        const row = selectOne.get(key);
        const server = row ? JSON.parse(row.value) : null;
        archiveConflict({ ...item, server, revision: row?.revision ?? 0 });
        if (choice === 'local') upsert.run(key, JSON.stringify(item.local), Date.now());
        saveMetadata(
          'sync-conflicts',
          active.filter((candidate) => candidate.key !== key),
        );
        const writers = metadata('state-writers', {});
        writers[key] = { id: null, sequence: 0, seen: writers[key]?.seen || {} };
        saveMetadata('state-writers', writers);
      });
    },
    importBrowser(id, values, legacy = {}) {
      if (getMeta.get('browser-import:' + id)) return;
      transaction(() => {
        for (const [key, value] of Object.entries(values)) {
          if (!STATE_KEY.test(key)) continue;
          const row = selectOne.get(key);
          if (!row) upsert.run(key, JSON.stringify(value), Date.now());
          else if (JSON.stringify(value) !== row.value) {
            const server = JSON.parse(row.value);
            const lists =
              ['cm-scenarios', 'cm-jobs', 'cm-downloads'].includes(key) &&
              [value, server].every(
                (list) =>
                  Array.isArray(list) && list.every((item) => item && typeof item.id === 'string'),
              );
            const merged = lists ? mergeById([], value, server) : null;
            if (lists) {
              // Import distinct records even when another record has two versions.
              // Existing DB records win overlaps; the complete browser version is archived.
              const union = merged ?? [
                ...new Map([...value, ...server].map((item) => [item.id, item])).values(),
              ];
              upsert.run(key, JSON.stringify(union), Date.now());
            }
            if (merged === null)
              archiveConflict({
                key,
                local: value,
                server,
                revision: row.revision,
                detectedAt: Date.now(),
              });
          }
        }
        for (const item of [...(legacy.archive || []), ...(legacy.conflicts || [])])
          if (item && STATE_KEY.test(item.key)) archiveConflict(item);
        putMeta.run('browser-import:' + id, String(Date.now()));
      });
    },
    // Keeps rows that already exist; used for the one-time legacy import.
    importMissing(entries) {
      transaction(() => {
        for (const [key, entry] of Object.entries(entries)) {
          insertMissing.run(key, JSON.stringify(entry.value), entry.updatedAt || Date.now());
        }
      });
    },
    meta(key) {
      return getMeta.get(key)?.value ?? null;
    },
    setMeta(key, value) {
      putMeta.run(key, String(value));
    },
    reset() {
      db.exec('DELETE FROM state; DELETE FROM meta; DELETE FROM attachments; DELETE FROM reference_images;');
      putMeta.run('state-epoch', randomUUID());
      putMeta.run('state-version', '0');
    },
  };
}
