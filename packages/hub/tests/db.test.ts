import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/infra/db.ts';

describe('db', () => {
  test('reopening an existing database keeps applied migrations', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trasyi-db-'));
    try {
      const path = join(dir, 'hub.sqlite');
      openDb(path).close();
      const db = openDb(path);
      const rows = db.query('SELECT version FROM schema_migrations').all() as Array<{
        version: number;
      }>;
      expect(rows.map((row) => row.version)).toEqual([1]);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a database from a newer schema version is refused', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trasyi-db-'));
    try {
      const path = join(dir, 'hub.sqlite');
      const db = openDb(path);
      db.query('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        999,
        Date.now(),
      );
      db.close();
      expect(() => openDb(path)).toThrow('newer than this build supports');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
