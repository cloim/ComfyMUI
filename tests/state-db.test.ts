import { describe, it, expect } from 'vitest';
import { openStateDb, STATE_KEY } from '../state-db.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('state database', () => {
  it('rejects stale versions while accepting unrelated keys', async () => {
    const db = await openStateDb(':memory:');
    const first = db.compareAndWrite({ 'cm-settings': { steps: 20 } }, { 'cm-settings': 0 });
    expect(first.entries['cm-settings'].revision).toBe(1);
    expect(first.conflicts).toEqual({});
    const second = db.compareAndWrite({ 'cm-settings': { steps: 30 } }, { 'cm-settings': 1 });
    expect(second.entries['cm-settings'].revision).toBe(2);
    const stale = db.compareAndWrite(
      { 'cm-settings': { steps: 10 }, 'cm-presets': [] },
      { 'cm-settings': 1, 'cm-presets': 0 },
    );
    expect(stale.conflicts['cm-settings']).toMatchObject({ value: { steps: 30 }, revision: 2 });
    expect(stale.entries['cm-presets'].revision).toBe(1);
    expect(db.entries()['cm-settings'].value).toEqual({ steps: 30 });
    await db.close();
  });

  it('never overwrites existing data when a client omits its version', async () => {
    const db = await openStateDb(':memory:');
    db.write({ 'cm-settings': 'saved' });
    const result = db.compareAndWrite({ 'cm-settings': 'outdated client' }, {});
    expect(result.conflicts['cm-settings'].value).toBe('saved');
    expect(db.entries()['cm-settings'].value).toBe('saved');
    await db.close();
  });

  it('stores JSON values per key and replaces them on write', async () => {
    const db = await openStateDb(':memory:');
    db.write({ 'cm-settings': { steps: 24 }, 'cm-presets': [] });
    db.write({ 'cm-settings': { steps: 30 } });
    const entries = db.entries();
    expect(entries['cm-settings'].value).toEqual({ steps: 30 });
    expect(entries['cm-presets'].value).toEqual([]);
    expect(typeof entries['cm-settings'].updatedAt).toBe('number');
    await db.close();
  });

  it('imports legacy entries only where the database has no row', async () => {
    const db = await openStateDb(':memory:');
    db.write({ 'cm-default-prompts': ['current'] });
    db.importMissing({
      'cm-default-prompts': { value: ['old'], updatedAt: 1 },
      'cm-model-order': { value: ['a'], updatedAt: 1 },
    });
    expect(db.entries()['cm-default-prompts'].value).toEqual(['current']);
    expect(db.entries()['cm-model-order'].value).toEqual(['a']);
    db.setMeta('legacy-import', 1);
    expect(db.meta('legacy-import')).toBe('1');
    db.reset();
    expect(db.entries()).toEqual({});
    expect(db.meta('legacy-import')).toBeNull();
    await db.close();
  });

  it('accepts only app keys', () => {
    expect(STATE_KEY.test('cm-example-defaults')).toBe(true);
    for (const key of ['settings', 'cm-', 'cm-Settings', 'cm-a/b', `cm-${'x'.repeat(61)}`])
      expect(STATE_KEY.test(key)).toBe(false);
  });

  it('keeps attachment bytes, imported state and conflict drafts after reopening the DB', { timeout: 60_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'comfymui-durable-db-'));
    let db = await openStateDb(dir);
    try {
      const photo = await db.addAttachment(
        { name: 'photo.png', mime: 'image/png', width: 640, height: 480, lastModified: 123 },
        Buffer.from('photo bytes'),
      );
      db.write({ 'cm-create-idea': 'server', 'cm-scenarios': [{ id: 'shared', name: 'server' }] });
      db.importBrowser('browser-a', {
        'cm-create-attachment': photo,
        'cm-create-idea': 'old browser',
        'cm-scenarios': [
          { id: 'shared', name: 'browser' },
          { id: 'unique', name: 'keep me' },
        ],
      });
      db.importBrowser('browser-a', { 'cm-create-idea': 'second import must be ignored' });
      const epoch = db.syncMetadata().epoch;
      const version = db.syncMetadata().version;
      await db.close();
      db = await openStateDb(dir);
      expect(db.syncMetadata().epoch).toBe(epoch);
      expect(db.syncMetadata().version).toBe(version);
      expect(db.entries()['cm-create-idea'].value).toBe('server');
      expect(db.entries()['cm-create-attachment'].value).toEqual(photo);
      expect(Buffer.from((await db.attachment(photo.id))!.data as Uint8Array)).toEqual(
        Buffer.from('photo bytes'),
      );
      expect(db.entries()['cm-scenarios'].value).toEqual([
        { id: 'shared', name: 'server' },
        { id: 'unique', name: 'keep me' },
      ]);
      expect(db.syncMetadata().syncArchive).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'cm-create-idea', local: 'old browser' }),
          expect.objectContaining({
            key: 'cm-scenarios',
            local: expect.arrayContaining([{ id: 'shared', name: 'browser' }]),
          }),
        ]),
      );
      expect(db.meta('browser-import:browser-a')).toBeTruthy();
    } finally {
      await db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps stored JSON text exactly, so key order survives a reopen', { timeout: 60_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'comfymui-order-db-'));
    let db = await openStateDb(dir);
    try {
      db.write({ 'cm-settings': { zeta: 1, alpha: 2 } });
      await db.close();
      db = await openStateDb(dir);
      expect(JSON.stringify(db.entries()['cm-settings'].value)).toBe('{"zeta":1,"alpha":2}');
    } finally {
      await db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves no partial change behind when a write throws', async () => {
    const db = await openStateDb(':memory:');
    db.write({ 'cm-settings': { steps: 20 } });
    const version = db.syncMetadata().version;
    expect(() =>
      db.compareAndWrite({ 'cm-settings': { steps: 30 }, 'Bad Key': 1 }, { 'cm-settings': 1 }),
    ).toThrow('Invalid state key');
    expect(db.entries()['cm-settings']).toMatchObject({ value: { steps: 20 }, revision: 1 });
    expect(db.syncMetadata().version).toBe(version);
    await db.close();
  });

  it('stores reference images and searches them without case sensitivity', async () => {
    const db = await openStateDb(':memory:');
    const entry = {
      hash: 'h1',
      title: 'Blue Coat',
      collection: 'Pinterest',
      sourceUrl: 'https://example.com/a',
      sourceSite: 'example.com',
      mime: 'image/png',
      width: 10,
      height: 20,
      data: Buffer.from('image'),
      thumb: Buffer.from('thumb'),
    };
    const first = await db.addReference(entry);
    const id = first.item!.id;
    expect((await db.addReference(entry)).deduplicated).toBe(true);
    const found = await db.listReferences({ query: 'blue' });
    expect(found.total).toBe(1);
    expect(found.items[0]).toMatchObject({ id, title: 'Blue Coat' });
    expect(found.collections).toEqual([{ name: 'Pinterest', count: 1 }]);
    expect(await db.updateReference(id, { collection: '' })).toMatchObject({
      collection: '기본',
    });
    expect(Buffer.from((await db.referenceImage(id))!.data)).toEqual(
      Buffer.from('image'),
    );
    expect(await db.deleteReferences([id, 'missing'])).toBe(1);
    expect((await db.referenceStats()).total).toBe(0);
    await db.close();
  });
});
