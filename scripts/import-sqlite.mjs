// One-time move of an existing SQLite state DB (comfymui.db) into the comfymui schema of
// the shared PostgreSQL database. Stop the app server first: the import holds the same
// owner lock and refuses to write into tables that already have rows.
//
//   DATABASE_URL=postgres://comfymui:...@127.0.0.1:48432/comfymui node scripts/import-sqlite.mjs <comfymui.db>
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { openDatabase } from '../db-client.mjs';
import { SCHEMA_SQL } from '../state-db.mjs';

const TABLES = {
  state: ['key', 'value', 'updated_at', 'revision'],
  meta: ['key', 'value'],
  attachments: ['id', 'name', 'mime', 'data', 'width', 'height', 'last_modified', 'created_at'],
  reference_images: [
    'id', 'hash', 'title', 'collection', 'source_url', 'source_site', 'mime', 'width', 'height',
    'data', 'thumb', 'created_at',
  ],
};
const TIMES = new Set(['updated_at', 'last_modified', 'created_at']);

export async function importSqlite(file, target) {
  if (!existsSync(file)) throw new Error(`SQLite DB를 찾을 수 없어요: ${file}`);
  const source = new DatabaseSync(file);
  const db = await openDatabase(target, { schema: 'comfymui' });
  try {
    await db.claimOwner('comfymui-state-owner');
    await db.exec(SCHEMA_SQL);
    for (const table of Object.keys(TABLES)) {
      const { rows } = await db.query(`SELECT COUNT(*) AS count FROM ${table}`);
      if (rows[0].count > 0) throw new Error(`${table} 테이블에 이미 데이터가 있어 가져오지 않았어요`);
    }
    const report = {};
    await db.tx(async (q) => {
      for (const [table, columns] of Object.entries(TABLES)) {
        const present = new Set(source.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
        if (!present.size) {
          report[table] = { source: 0, imported: 0, bytes: 0 };
          continue;
        }
        const select = columns.filter((column) => present.has(column));
        const rows = source.prepare(`SELECT ${select.join(', ')} FROM ${table}`).all();
        const placeholders = columns.map((_, index) => `$${index + 1}`).join(', ');
        let bytes = 0;
        for (const row of rows) {
          const values = columns.map((column) => {
            if (column === 'revision' && !present.has(column)) return 1;
            const value = row[column];
            if (value instanceof Uint8Array) {
              bytes += value.length;
              return Buffer.from(value);
            }
            return TIMES.has(column) ? Math.round(Number(value) || 0) : value;
          });
          await q(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`, values);
        }
        report[table] = { source: rows.length, imported: rows.length, bytes };
      }
    });
    // Compare row counts and stored byte totals with the source after the commit.
    for (const [table, columns] of Object.entries(TABLES)) {
      const blobs = columns.filter((column) => ['data', 'thumb'].includes(column));
      const sum = blobs.length
        ? `, COALESCE(SUM(${blobs.map((c) => `OCTET_LENGTH(${c})`).join(' + ')}), 0) AS bytes`
        : ', 0 AS bytes';
      const { rows } = await db.query(`SELECT COUNT(*) AS count${sum} FROM ${table}`);
      report[table].stored = Number(rows[0].count);
      report[table].storedBytes = Number(rows[0].bytes);
      if (report[table].stored !== report[table].source || report[table].storedBytes !== report[table].bytes)
        throw new Error(`${table} 이관 결과가 원본과 달라요: ${JSON.stringify(report[table])}`);
    }
    return report;
  } finally {
    source.close();
    await db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const file = process.argv[2];
  if (!file || !process.env.DATABASE_URL) {
    console.error('사용법: DATABASE_URL=postgres://... node scripts/import-sqlite.mjs <comfymui.db>');
    process.exit(2);
  }
  importSqlite(resolve(file), process.env.DATABASE_URL)
    .then((report) => console.log(JSON.stringify(report, null, 2)))
    .catch((error) => {
      console.error(error.message);
      process.exit(1);
    });
}
