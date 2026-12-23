// Shared app state (settings, presets, classifications) in the comfymui schema of the shared
// PostgreSQL database (comfymui-db). Every device reads and writes through one app server,
// so the database is the single source of truth.
//
// The app server is the only owner of this schema (enforced with a session lock). It keeps
// the small state and meta tables in memory for synchronous reads and writes every change
// to PostgreSQL in order. Routes wait for flush() before answering, so an answered write is
// stored. Image bytes (attachments, reference library) are read from the database directly.
import { randomUUID } from 'node:crypto';
import { openDatabase } from './db-client.mjs';
import {
  FIELD_KEYS,
  LIST_KEYS,
  applyListPatch,
  diffList,
  mergeById,
  mergeFields,
  mergeJobs,
} from './state-merge.mjs';

export const STATE_KEY = /^cm-[a-z0-9-]{1,60}$/;

// Values are stored as TEXT so JSON key order and the exact text stay as written.
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  data BYTEA NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  last_modified BIGINT NOT NULL,
  created_at BIGINT NOT NULL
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
  data BYTEA NOT NULL,
  thumb BYTEA NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ref_created ON reference_images (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ref_hash ON reference_images (hash);`;

const REF_COLUMNS = 'id, title, collection, source_url, source_site, mime, width, height, created_at';
const UPSERT_STATE = `INSERT INTO state (key, value, updated_at, revision)
VALUES ($1, $2, $3, $4)
    ON CONFLICT (key) DO UPDATE
   SET value = excluded.value, updated_at = excluded.updated_at, revision = excluded.revision`;
const UPSERT_META = `INSERT INTO meta (key, value)
VALUES ($1, $2)
    ON CONFLICT (key) DO UPDATE
   SET value = excluded.value`;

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

// The parsed value is kept with its row until the row is replaced. Callers only read it.
const valueOf = (row) => (row.parsed === undefined ? (row.parsed = JSON.parse(row.value)) : row.parsed);
const likePattern = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

/**
 * @param {string} target A postgres:// URL (shared comfymui-db) or a folder for the
 *   embedded PostgreSQL (PGlite). ':memory:' keeps everything in memory for tests.
 */
export async function openStateDb(target) {
  const db = await openDatabase(target, { schema: 'comfymui' });
  await db.claimOwner('comfymui-state-owner');
  await db.exec(SCHEMA_SQL);

  /** @typedef {{ value: string, updated_at: number, revision: number, parsed?: any }} Row */
  /** @type {Map<string, Row>} */
  const state = new Map();
  /** @type {Map<string, string>} */
  const meta = new Map();
  async function load() {
    state.clear();
    meta.clear();
    const rows = await db.query(`SELECT key, value, updated_at, revision
  FROM state`);
    for (const row of rows.rows)
      state.set(row.key, { value: row.value, updated_at: row.updated_at, revision: row.revision });
    for (const row of (
      await db.query(`SELECT key, value
  FROM meta`)
    ).rows)
      meta.set(row.key, row.value);
  }
  await load();

  // Changes are written in order. A failed write reloads the cache from the database.
  /** @type {Array<(q: any) => Promise<unknown>>} */
  const queue = [];
  let chain = Promise.resolve();
  let scheduled = null;
  function flush() {
    if (scheduled) {
      clearImmediate(scheduled);
      scheduled = null;
    }
    chain = chain
      .catch(() => {})
      .then(async () => {
        const ops = queue.splice(0);
        if (!ops.length) return;
        try {
          await db.tx(async (q) => {
            for (const op of ops) await op(q);
          });
        } catch (error) {
          console.error('[DB] 상태 저장 실패:', error.message);
          await load().catch(() => {});
          throw Object.assign(new Error('상태를 DB에 저장하지 못했어요. 잠시 후 다시 시도해 주세요'), {
            status: 503,
          });
        }
      });
    return chain;
  }
  function enqueue(op) {
    queue.push(op);
    scheduled ??= setImmediate(() => {
      scheduled = null;
      flush().catch(() => {});
    });
  }

  function putStateRow(key, row) {
    state.set(key, row);
    enqueue((q) => q(UPSERT_STATE, [key, row.value, row.updated_at, row.revision]));
  }
  function putMetaRow(key, value) {
    meta.set(key, value);
    enqueue((q) => q(UPSERT_META, [key, value]));
  }
  if (!meta.has('state-epoch')) putMetaRow('state-epoch', randomUUID());

  // Runs a change on a staged copy, so a change that throws leaves no partial state behind.
  function transaction(work) {
    /** @type {Map<string, Row>} */
    const stagedState = new Map();
    /** @type {Map<string, string>} */
    const stagedMeta = new Map();
    const ctx = {
      row: (key) => (stagedState.has(key) ? stagedState.get(key) : state.get(key)),
      metaValue: (key) => (stagedMeta.has(key) ? stagedMeta.get(key) : meta.get(key)),
      upsert(key, text, now) {
        const current = ctx.row(key);
        stagedState.set(key, { value: text, updated_at: now, revision: (current?.revision ?? 0) + 1 });
      },
      insertMissing(key, text, now) {
        if (!ctx.row(key)) stagedState.set(key, { value: text, updated_at: now, revision: 1 });
      },
      putMeta(key, value) {
        stagedMeta.set(key, String(value));
      },
      metadata(key, fallback) {
        try {
          return JSON.parse(ctx.metaValue(key) ?? 'null') ?? fallback;
        } catch {
          return fallback;
        }
      },
      saveMetadata(key, value) {
        const text = JSON.stringify(value);
        if (text !== ctx.metaValue(key)) ctx.putMeta(key, text);
      },
      archiveConflict(item) {
        ctx.saveMetadata('sync-archive', [item, ...ctx.metadata('sync-archive', [])].slice(0, 1000));
      },
    };
    const result = work(ctx);
    ctx.putMeta('state-version', String(Number(ctx.metaValue('state-version') || 0) + 1));
    for (const [key, row] of stagedState) putStateRow(key, row);
    for (const [key, value] of stagedMeta) putMetaRow(key, value);
    return result;
  }

  // Every answer carries this, and the archive can hold many drafts, so an unchanged text is
  // not parsed again. The result is only read.
  /** @type {Map<string, { text: string | undefined, value: any }>} */
  const parsedMeta = new Map();
  const metadata = (key, fallback) => {
    const text = meta.get(key);
    const cached = parsedMeta.get(key);
    if (cached && cached.text === text) return cached.value ?? fallback;
    let value = null;
    try {
      value = JSON.parse(text ?? 'null');
    } catch {
      /* Broken metadata counts as empty. */
    }
    parsedMeta.set(key, { text, value });
    return value ?? fallback;
  };
  const syncMetadata = () => ({
    epoch: meta.get('state-epoch'),
    version: Number(meta.get('state-version') || 0),
    syncConflicts: metadata('sync-conflicts', []).map((item) => {
      const row = state.get(item.key);
      return row ? { ...item, server: valueOf(row), revision: row.revision } : item;
    }),
    syncArchive: metadata('sync-archive', []).slice(0, 20),
  });

  const listRefCollections = async () =>
    (
      await db.query(`SELECT collection AS name, COUNT(*) AS count
  FROM reference_images
 GROUP BY collection
 ORDER BY count DESC, collection ASC`)
    ).rows.map((row) => ({ name: String(row.name), count: Number(row.count) }));

  return {
    kind: db.kind,
    flush,
    async ping() {
      await db.query('SELECT 1');
    },
    async close() {
      await flush().catch(() => {});
      await db.close();
    },
    syncMetadata,
    async addAttachment(info, data) {
      const id = randomUUID();
      const lastModified = Math.round(Number(info.lastModified) || Date.now());
      await db.query(
        `INSERT INTO attachments (id, name, mime, data, width, height, last_modified, created_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, info.name, info.mime, data, info.width, info.height, lastModified, Date.now()],
      );
      return {
        id,
        name: info.name,
        type: info.mime,
        width: info.width,
        height: info.height,
        lastModified,
      };
    },
    async attachment(id) {
      const { rows } = await db.query(
        `SELECT name, mime, data, width, height, last_modified
  FROM attachments
 WHERE id = $1`,
        [id],
      );
      return rows[0] || null;
    },
    async addReference(entry) {
      const existing = (
        await db.query(
          `SELECT ${REF_COLUMNS}
  FROM reference_images
 WHERE hash = $1
 LIMIT 1`,
          [entry.hash],
        )
      ).rows[0];
      if (existing) {
        return { item: formatRefRow(existing), deduplicated: true };
      }
      const id = randomUUID();
      const createdAt = Date.now();
      await db.query(
        `INSERT INTO reference_images (id, hash, title, collection, source_url, source_site, mime, width, height, data, thumb, created_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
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
        ],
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
    async listReferences({ collection = '', query = '', limit = 60, offset = 0 } = {}) {
      const clauses = [];
      const params = [];
      if (collection) {
        params.push(collection);
        clauses.push(`collection = $${params.length}`);
      }
      if (query) {
        params.push(likePattern(query));
        const n = params.length;
        clauses.push(
          `(title ILIKE $${n} OR collection ILIKE $${n} OR source_site ILIKE $${n} OR source_url ILIKE $${n})`,
        );
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = (
        await db.query(
          `SELECT ${REF_COLUMNS}
  FROM reference_images
 ${where}
 ORDER BY created_at DESC
 LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, limit, offset],
        )
      ).rows;
      const countRow = (
        await db.query(`SELECT COUNT(*) AS total FROM reference_images ${where}`, params)
      ).rows[0];
      return {
        items: rows.map(formatRefRow),
        total: Number(countRow?.total || 0),
        collections: await listRefCollections(),
      };
    },
    async referenceStats() {
      const total = Number(
        (await db.query('SELECT COUNT(*) AS total FROM reference_images')).rows[0]?.total || 0,
      );
      return { total, collections: await listRefCollections() };
    },
    async referenceImage(id) {
      const { rows } = await db.query(
        `SELECT title, mime, data
  FROM reference_images
 WHERE id = $1`,
        [id],
      );
      return rows[0] || null;
    },
    async referenceThumb(id) {
      const { rows } = await db.query(
        `SELECT title, thumb
  FROM reference_images
 WHERE id = $1`,
        [id],
      );
      return rows[0] || null;
    },
    async updateReference(id, patch) {
      const existing = (
        await db.query(
          `SELECT ${REF_COLUMNS}
  FROM reference_images
 WHERE id = $1`,
          [id],
        )
      ).rows[0];
      if (!existing) return null;
      const title =
        patch.title !== undefined ? String(patch.title).trim().slice(0, 160) : existing.title;
      const collection =
        patch.collection !== undefined
          ? String(patch.collection).trim().slice(0, 40) || '기본'
          : existing.collection;
      await db.query(
        `UPDATE reference_images
   SET title = $1, collection = $2
 WHERE id = $3`,
        [title, collection, id],
      );
      return formatRefRow({ ...existing, title, collection });
    },
    async deleteReference(id) {
      const { rowCount } = await db.query(
        `DELETE FROM reference_images
 WHERE id = $1`,
        [id],
      );
      return rowCount > 0;
    },
    async deleteReferences(ids) {
      const { rowCount } = await db.query(
        `DELETE FROM reference_images
 WHERE id = ANY($1::text[])`,
        [ids],
      );
      return rowCount;
    },
    // { key: { value, updatedAt, revision } }
    entries() {
      /** @type {Record<string, { value: unknown, updatedAt: number, revision: number }>} */
      const out = {};
      for (const [key, row] of state) {
        try {
          out[key] = {
            value: valueOf(row),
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
      transaction((t) => {
        for (const [key, value] of Object.entries(values)) t.upsert(key, JSON.stringify(value), now);
      });
      return now;
    },
    // Each key is checked under the same write lock. An outdated client can never
    // overwrite a row; non-conflicting keys from the request still make progress.
    // `options.partial` names record lists sent as changed records only. `patches` holds
    // what changed in each record list, and `resend` the lists needed in full because the
    // database has no list to change.
    compareAndWrite(values, revisions, options = {}) {
      /** @type {Record<string, { value: unknown, updatedAt: number, revision: number }>} */
      const entries = {};
      /** @type {Record<string, { value: unknown, updatedAt: number, revision: number }>} */
      const conflicts = {};
      /** @type {Record<string, { baseRevision: number, upsert: any[], remove: string[] }>} */
      const patches = {};
      /** @type {string[]} */
      const resend = [];
      const archiveBefore = meta.get('sync-archive');
      transaction((t) => {
        const writers = t.metadata('state-writers', {});
        let active = t.metadata('sync-conflicts', []);
        for (const [key, value] of Object.entries(values)) {
          if (!STATE_KEY.test(key)) throw new Error('Invalid state key');
          const row = t.row(key);
          const revision = row?.revision ?? 0;
          const server = row ? valueOf(row) : null;
          const writer = writers[key];
          const partial = LIST_KEYS.includes(key) && options.partial?.includes(key);
          if (partial && !diffList(server, [])) {
            resend.push(key);
            continue;
          }
          if (LIST_KEYS.includes(key)) patches[key] = { baseRevision: revision, upsert: [], remove: [] };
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
          if (partial) {
            const merged = mergeJobs(options.bases?.[key] ?? [], value, server);
            const change = merged && diffList(server, merged);
            if (!change) throw new Error('Invalid record list');
            next = applyListPatch(server, change);
          } else if (!Number.isSafeInteger(revisions?.[key]) || revisions[key] !== revision) {
            if (JSON.stringify(value) === JSON.stringify(server)) {
              entries[key] = { value: server, updatedAt: row?.updated_at ?? 0, revision };
              continue;
            }
            const merged =
              key === 'cm-scenarios'
                ? mergeById(options.bases?.[key] ?? [], value, server)
                : LIST_KEYS.includes(key)
                  ? mergeJobs(options.bases?.[key] ?? [], value, server)
                  : FIELD_KEYS.includes(key)
                    ? mergeFields(options.bases?.[key] ?? {}, value, server)
                    : null;
            if (merged !== null) next = merged;
            else if (!owned) {
              conflicts[key] = { value: server, updatedAt: row?.updated_at ?? 0, revision };
              const prior = active.find((item) => item.key === key);
              if (prior) t.archiveConflict(prior);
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
            t.archiveConflict({ key, local: server, server: next, revision, detectedAt: updatedAt });
          t.upsert(key, JSON.stringify(next), updatedAt);
          entries[key] = { value: next, updatedAt, revision: revision + 1 };
          const patch = LIST_KEYS.includes(key) && diffList(server ?? [], next);
          if (patch) patches[key] = { baseRevision: revision, ...patch };
          else delete patches[key];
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
        t.saveMetadata('state-writers', writers);
        t.saveMetadata('sync-conflicts', active);
      });
      return {
        entries,
        conflicts,
        patches,
        resend,
        archiveChanged: meta.get('sync-archive') !== archiveBefore,
        ...syncMetadata(),
      };
    },
    resolveConflict(key, choice) {
      transaction((t) => {
        const active = t.metadata('sync-conflicts', []);
        const item = active.find((candidate) => candidate.key === key);
        if (!item) return;
        const row = t.row(key);
        const server = row ? valueOf(row) : null;
        t.archiveConflict({ ...item, server, revision: row?.revision ?? 0 });
        if (choice === 'local') t.upsert(key, JSON.stringify(item.local), Date.now());
        t.saveMetadata(
          'sync-conflicts',
          active.filter((candidate) => candidate.key !== key),
        );
        const writers = t.metadata('state-writers', {});
        writers[key] = { id: null, sequence: 0, seen: writers[key]?.seen || {} };
        t.saveMetadata('state-writers', writers);
      });
    },
    importBrowser(id, values, legacy = {}) {
      if (meta.get('browser-import:' + id)) return;
      transaction((t) => {
        for (const [key, value] of Object.entries(values)) {
          if (!STATE_KEY.test(key)) continue;
          const row = t.row(key);
          if (!row) t.upsert(key, JSON.stringify(value), Date.now());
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
              t.upsert(key, JSON.stringify(union), Date.now());
            }
            if (merged === null)
              t.archiveConflict({
                key,
                local: value,
                server,
                revision: row.revision,
                detectedAt: Date.now(),
              });
          }
        }
        for (const item of [...(legacy.archive || []), ...(legacy.conflicts || [])])
          if (item && STATE_KEY.test(item.key)) t.archiveConflict(item);
        t.putMeta('browser-import:' + id, String(Date.now()));
      });
    },
    // Keeps rows that already exist; used for the one-time legacy import.
    importMissing(entries) {
      transaction((t) => {
        for (const [key, entry] of Object.entries(entries)) {
          t.insertMissing(key, JSON.stringify(entry.value), Math.round(Number(entry.updatedAt) || Date.now()));
        }
      });
    },
    meta(key) {
      return meta.get(key) ?? null;
    },
    setMeta(key, value) {
      putMetaRow(key, String(value));
    },
    reset() {
      state.clear();
      meta.clear();
      enqueue((q) =>
        q('TRUNCATE state, meta, attachments, reference_images'),
      );
      putMetaRow('state-epoch', randomUUID());
      putMetaRow('state-version', '0');
    },
  };
}
