import { afterAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { compact } from '../src/index.ts';
import { migrate } from '../src/schema.ts';

const root = mkdtempSync(join(tmpdir(), 'ac-compact-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

it('gives the space of deleted rows back once most of the file is free, and keeps the rest', () => {
  const path = join(root, 'index.db');
  const db = new DatabaseSync(path);
  migrate(db);
  const insert = db.prepare('INSERT INTO message (session_id, agent_id, key, role, ts, byte_offset, byte_length, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  for (let i = 0; i < 4000; i++) insert.run(i < 200 ? 'kept' : 'gone', 'main', String(i), 'user', i, i, 1, `message ${i} ${'x'.repeat(400)}`);
  db.exec('COMMIT');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  // Not mostly free yet: nothing to do.
  expect(compact(db, 0)).toBe(false);
  db.exec("DELETE FROM message WHERE session_id = 'gone'");
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const before = statSync(path).size;
  // Below the size worth a rewrite: nothing to do either.
  expect(compact(db)).toBe(false);
  expect(compact(db, 0)).toBe(true);
  expect(statSync(path).size).toBeLessThan(before / 4);
  expect(db.prepare("SELECT COUNT(*) AS n FROM message WHERE session_id = 'kept'").get()).toEqual({ n: 200 });
  expect(db.prepare("SELECT COUNT(*) AS n FROM message_fts WHERE message_fts MATCH 'message'").get()).toEqual({ n: 200 });
  db.close();
});
