import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeLater } from './temp-dir';
import { importSqlite } from '../scripts/import-sqlite.mjs';
import { openStateDb } from '../state-db.mjs';

function legacyDb(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE attachments (id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, last_modified INTEGER NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE reference_images (id TEXT PRIMARY KEY, hash TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', collection TEXT NOT NULL DEFAULT '기본', source_url TEXT NOT NULL DEFAULT '', source_site TEXT NOT NULL DEFAULT '', mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, data BLOB NOT NULL, thumb BLOB NOT NULL, created_at INTEGER NOT NULL);
  `);
  db.prepare('INSERT INTO state VALUES (?, ?, ?, ?)').run('cm-settings', '{"zeta":1,"alpha":2}', 123, 7);
  db.prepare('INSERT INTO meta VALUES (?, ?)').run('state-epoch', 'epoch-from-sqlite');
  db.prepare('INSERT INTO meta VALUES (?, ?)').run('state-version', '42');
  db.prepare('INSERT INTO attachments VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    'photo-1', 'photo.png', 'image/png', Buffer.from('photo bytes'), 640, 480, 1700000000000.5, 9,
  );
  db.prepare('INSERT INTO reference_images VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'ref-1', 'hash-1', 'Coat', '기본', '', '', 'image/webp', 10, 20, Buffer.from('image'), Buffer.from('thumb'), 10,
  );
  db.close();
}

describe('SQLite import', () => {
  it('moves every row and byte into PostgreSQL and keeps the sync epoch', { timeout: 120_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'comfymui-import-'));
    try {
      const file = join(dir, 'comfymui.db');
      legacyDb(file);
      const target = join(dir, 'pglite');
      const report = (await importSqlite(file, target)) as Record<string, unknown>;
      expect(report.state).toMatchObject({ source: 1, stored: 1 });
      expect(report.reference_images).toMatchObject({ source: 1, stored: 1, bytes: 10, storedBytes: 10 });
      await expect(importSqlite(file, target)).rejects.toThrow('이미 데이터가 있어');
      const db = await openStateDb(target);
      try {
        expect(db.entries()['cm-settings']).toEqual({ value: { zeta: 1, alpha: 2 }, updatedAt: 123, revision: 7 });
        expect(JSON.stringify(db.entries()['cm-settings'].value)).toBe('{"zeta":1,"alpha":2}');
        expect(db.syncMetadata()).toMatchObject({ epoch: 'epoch-from-sqlite', version: 42 });
        const photo = await db.attachment('photo-1');
        expect(Buffer.from(photo!.data as Uint8Array)).toEqual(Buffer.from('photo bytes'));
        expect((await db.referenceStats()).total).toBe(1);
      } finally {
        await db.close();
      }
    } finally {
      removeLater(dir);
    }
  });
});
