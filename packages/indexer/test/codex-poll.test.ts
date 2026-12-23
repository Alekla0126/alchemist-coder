import { afterAll, expect, it, vi } from 'vitest';
import { appendFileSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
vi.mock('node:fs', async (importActual) => ({ ...await importActual<typeof import('node:fs')>(), watch: () => ({ close: () => {} }) }));
import { Indexer, IndexReader } from '../src/index';
import { buildFixtures, CODEX_ID } from './fixtures';
const fx = buildFixtures();
afterAll(() => rmSync(fx.root, { recursive: true, force: true }));
it('refreshes streaming Codex sessions and discovers new rollouts without filesystem notifications', async () => {
  const db = new Indexer({ dbPath: fx.dbPath, claudeRoot: fx.claudeRoot, codexRoot: fx.codexRoot, geminiRoot: fx.geminiRoot, grokRoot: fx.grokRoot, kimiRoot: fx.kimiRoot, kimiLegacyRoot: fx.kimiLegacyRoot });
  db.indexAll();
  const reader = new IndexReader(fx.dbPath);
  const changed: string[] = [];
  db.watch((ids) => changed.push(...ids), 10, 40);
  const path = join(fx.codexRoot, 'sessions/2026/09/02', `rollout-2026-09-02T10-00-00-${CODEX_ID}.jsonl`);
  const record = (type: string) => JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type } }) + '\n';
  try {
    appendFileSync(path, record('task_started'));
    await vi.waitFor(() => expect(reader.getSession(CODEX_ID)?.status).toBe('running'));
    expect(changed).toContain(CODEX_ID);
    appendFileSync(path, record('task_complete'));
    await vi.waitFor(() => expect(reader.getSession(CODEX_ID)?.status).toBe('idle'));
    const newId = 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee';
    const folder = join(fx.codexRoot, 'sessions/2026/11/02');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `rollout-2026-11-02T00-00-00-${newId}.jsonl`), JSON.stringify({ timestamp: new Date().toISOString(), type: 'session_meta', payload: { id: newId, cwd: '/tmp/codex-poll-test' } }) + '\n' + JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'A fresh conversation' } }) + '\n' + record('task_started'));
    await vi.waitFor(() => expect(reader.getSession(newId)).toMatchObject({ title: 'A fresh conversation', status: 'running' }));
  } finally { reader.close(); db.close(); }
});

it('still catches a write to an old rollout outside the newest folders, without notifications', async () => {
  const fx2 = buildFixtures();
  const oldId = 'cccccccc-3333-4333-8333-cccccccccccc';
  const oldDir = join(fx2.codexRoot, 'sessions/2026/01/05');
  mkdirSync(oldDir, { recursive: true });
  const oldPath = join(oldDir, `rollout-2026-01-05T10-00-00-${oldId}.jsonl`);
  writeFileSync(oldPath, JSON.stringify({ timestamp: '2026-01-05T10:00:00.000Z', type: 'session_meta', payload: { id: oldId, cwd: '/tmp/codex-old' } }) + '\n' + JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'An old conversation' } }) + '\n');
  // Two newer day folders, so the old one is only looked at on full polls.
  for (const day of ['2026/10/01', '2026/10/02']) mkdirSync(join(fx2.codexRoot, 'sessions', day), { recursive: true });
  const old = new Date('2026-01-05T11:00:00.000Z');
  utimesSync(oldPath, old, old);
  const db = new Indexer({ dbPath: fx2.dbPath, claudeRoot: fx2.claudeRoot, codexRoot: fx2.codexRoot, geminiRoot: fx2.geminiRoot, grokRoot: fx2.grokRoot, kimiRoot: fx2.kimiRoot, kimiLegacyRoot: fx2.kimiLegacyRoot });
  db.indexAll();
  const reader = new IndexReader(fx2.dbPath);
  db.watch(() => {}, 10, 20);
  try {
    await new Promise((r) => setTimeout(r, 60));
    appendFileSync(oldPath, JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'user_message', message: 'Picked up again weeks later' } }) + '\n');
    await vi.waitFor(() => expect(reader.search('weeks later').map((h) => h.sessionId)).toContain(oldId), { timeout: 2000 });
    // Written lately: from now on it's looked at on every poll.
    appendFileSync(oldPath, JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'user_message', message: 'And once more' } }) + '\n');
    await vi.waitFor(() => expect(reader.search('once more').map((h) => h.sessionId)).toContain(oldId), { timeout: 2000 });
  } finally { reader.close(); db.close(); rmSync(fx2.root, { recursive: true, force: true }); }
});
