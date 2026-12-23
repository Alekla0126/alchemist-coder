import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { Indexer, IndexReader } from '../src/index.ts';

const jsonl = (rows: object[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
const appended = (message: object, meta: object, time: number) => ({ type: 'agent.message.appended', message: { message, meta }, time, kind: 'event' });
const user = (text: string, id: string, time: number) => [
  { type: 'turn.prompt', input: [{ type: 'text', text }], origin: { kind: 'user' }, promptId: id, turnId: 0, time },
  { type: 'context.append_message', message: { role: 'user', content: [{ type: 'text', text }], origin: { kind: 'user' } }, time },
  appended({ role: 'user', content: [{ type: 'text', text }] }, { source: 'input', promptId: id, origin: { kind: 'user' }, tracked: true }, time + 1),
];

const root = mkdtempSync(join(tmpdir(), 'ac-kimi-src-'));
const kimiRoot = join(root, 'kimi-sessions');
const kimiLegacyRoot = join(root, 'kimi-legacy-sessions');
const sessionDir = join(kimiRoot, 'wd_demo_1234', 'session_kimi-1');
const wire = join(sessionDir, 'agents', 'main', 'wire.jsonl');
const state = join(sessionDir, 'state.json');
mkdirSync(join(sessionDir, 'agents', 'main'), { recursive: true });
writeFileSync(state, JSON.stringify({ id: 'session_kimi-1', cwd: '/work/kimi-demo', title: 'Repair the Kimi history', titleKind: 'replaceable', isCustomTitle: false, createdAt: 1794123000000, updatedAt: 1794123000100 }));
writeFileSync(
  wire,
  jsonl([
    { type: 'metadata', protocol_version: '1.5', created_at: 1794123000000 },
    { type: 'profile.bind', modelAlias: 'kimi-for-coding', time: 1794123000001 },
    ...user('Please restore my Kimi conversation', 'prompt-1', 1794123000010),
    { type: 'context.append_message', message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>internal only</system-reminder>' }], origin: { kind: 'injection' } }, time: 1794123000012 },
    { type: 'llm.request', model: 'k2p6', modelAlias: 'kimi-for-coding', time: 1794123000020 },
    appended(
      {
        role: 'assistant',
        content: [{ type: 'think', think: 'The indexer needs a Kimi reader.' }, { type: 'text', text: 'I found the history reader.' }],
        toolCalls: [{ type: 'function', id: 'tool-1', name: 'Edit', arguments: JSON.stringify({ file_path: '/work/kimi-demo/indexer.ts', old_string: 'old', new_string: 'new' }) }],
      },
      { model: { provider: 'kimi', model: 'agent-loop' }, messageId: 'assistant-1', usage: { inputOther: 100, output: 10, inputCacheRead: 20, inputCacheCreation: 5 } },
      1794123000030,
    ),
    appended({ role: 'tool', content: [{ type: 'text', text: 'indexer.ts updated' }], toolCallId: 'tool-1' }, { source: 'tool' }, 1794123000040),
    appended(
      { role: 'assistant', content: [{ type: 'text', text: 'The Kimi conversation is now searchable.' }], toolCalls: [] },
      { model: { provider: 'kimi', model: 'agent-loop' }, messageId: 'assistant-2', usage: { inputOther: 120, output: 8, inputCacheRead: 20, inputCacheCreation: 0 } },
      1794123000050,
    ),
    { type: 'turn.ended', reason: 'completed', time: 1794123000060 },
  ]),
);

const legacyDir = join(kimiLegacyRoot, 'workspace-hash', 'legacy-1');
mkdirSync(legacyDir, { recursive: true });
writeFileSync(
  join(legacyDir, 'wire.jsonl'),
  jsonl([
    { type: 'metadata', protocol_version: '1.9' },
    { timestamp: 1776149265.9, message: { type: 'TurnBegin', payload: { user_input: [{ type: 'text', text: 'Legacy Kimi prompt' }] } } },
    { timestamp: 1776149266, message: { type: 'TurnEnd', payload: {} } },
  ]),
);
// A migrated copy must not replace or duplicate the current session with the same UUID.
const migratedDir = join(kimiLegacyRoot, 'old-workspace', 'kimi-1');
mkdirSync(migratedDir, { recursive: true });
writeFileSync(join(migratedDir, 'wire.jsonl'), jsonl([{ timestamp: 1776149265, message: { type: 'TurnBegin', payload: { user_input: 'Duplicate old copy' } } }]));

const dbPath = join(root, 'index.db');
const roots = () => ({ claudeRoot: join(root, 'none-claude'), codexRoot: join(root, 'none-codex'), geminiRoot: join(root, 'none-gemini'), grokRoot: join(root, 'none-grok'), kimiRoot, kimiLegacyRoot });
const indexer = new Indexer({ dbPath, ...roots() });
indexer.indexAll();
const reader = new IndexReader(dbPath);
afterAll(() => {
  indexer.close();
  reader.close();
  rmSync(root, { recursive: true, force: true });
});

describe('Kimi Code sessions', () => {
  it('indexes current and legacy conversations with their transcript and tools', () => {
    const session = reader.getSession('kimi-1')!;
    expect(session).toMatchObject({ source: 'kimi', title: 'Repair the Kimi history', models: ['k2p6'], messageCount: 3, inputTokens: 220, outputTokens: 18, status: 'idle' });
    expect(session.editedFiles).toContain('/work/kimi-demo/indexer.ts');
    expect(reader.listProjects().find((project) => project.cwd === '/work/kimi-demo')).toBeTruthy();
    expect(reader.listSessions().filter((item) => item.id === 'kimi-1')).toHaveLength(1);

    const transcript = reader.getTranscript('kimi-1', 'main');
    expect(transcript.total).toBe(3);
    expect(transcript.entries.map((entry) => entry.role)).toEqual(['user', 'assistant', 'assistant']);
    expect(transcript.entries[0]!.blocks).toEqual([{ kind: 'text', text: 'Please restore my Kimi conversation' }]);
    expect(transcript.entries[1]!.blocks.map((block) => block.kind)).toEqual(['thinking', 'text', 'tool_use', 'tool_result']);
    expect(transcript.entries[1]!.blocks[3]).toMatchObject({ toolUseId: 'tool-1', preview: 'indexer.ts updated' });
    expect(transcript.entries[2]!.blocks[0]).toMatchObject({ kind: 'text', text: 'The Kimi conversation is now searchable.' });
    expect(JSON.stringify(transcript.entries)).not.toContain('internal only');
    expect(reader.search('now searchable').map((hit) => hit.sessionId)).toContain('kimi-1');

    expect(reader.getSession('legacy-1')).toMatchObject({ source: 'kimi', title: 'Legacy Kimi prompt' });
    expect(reader.getTranscript('legacy-1', 'main').entries[0]).toMatchObject({ role: 'user', blocks: [{ kind: 'text', text: 'Legacy Kimi prompt' }] });
  });

  it('refreshes appended messages and state-only title changes', () => {
    writeFileSync(state, JSON.stringify({ id: 'session_kimi-1', cwd: '/work/kimi-demo', title: 'My renamed Kimi session', isCustomTitle: true, createdAt: 1794123000000, updatedAt: 1794123001000 }));
    appendFileSync(
      wire,
      jsonl([
        ...user('Add an incremental update', 'prompt-2', 1794123001001),
        appended({ role: 'assistant', content: [{ type: 'text', text: 'Incremental Kimi update is visible.' }], toolCalls: [] }, { messageId: 'assistant-3', usage: { inputOther: 10, output: 4, inputCacheRead: 0, inputCacheCreation: 0 } }, 1794123001002),
        { type: 'turn.ended', reason: 'completed', time: 1794123001003 },
      ]),
    );
    indexer.indexAll();
    expect(reader.getSession('kimi-1')).toMatchObject({ title: 'My renamed Kimi session', messageCount: 5 });
    expect(reader.search('Incremental Kimi update').map((hit) => hit.sessionId)).toContain('kimi-1');
    expect(indexer.indexAll()).toMatchObject({ indexed: 0, skipped: 2 });
  });

  it('keeps current and legacy conversations available from the backup', () => {
    const backupRoot = join(root, 'backup');
    cpSync(kimiRoot, join(backupRoot, 'kimi'), { recursive: true });
    cpSync(kimiLegacyRoot, join(backupRoot, 'kimi-legacy'), { recursive: true });
    rmSync(sessionDir, { recursive: true });
    rmSync(kimiLegacyRoot, { recursive: true });
    const withBackup = new Indexer({ dbPath, ...roots(), backupRoot });
    withBackup.indexAll();
    expect(reader.getSession('kimi-1')).toMatchObject({ source: 'kimi', title: 'My renamed Kimi session', preserved: true, archived: true });
    expect(reader.getSession('legacy-1')).toMatchObject({ source: 'kimi', preserved: true, archived: true });
    expect(reader.getTranscript('kimi-1', 'main').total).toBe(5);
    withBackup.close();
  });
});

it('discovers live Kimi updates through polling', async () => {
  const liveRoot = mkdtempSync(join(tmpdir(), 'ac-kimi-live-'));
  const liveKimiRoot = join(liveRoot, 'kimi');
  const dir = join(liveKimiRoot, 'wd_live_hash', 'session_live-1');
  const liveWire = join(dir, 'agents', 'main', 'wire.jsonl');
  const liveState = join(dir, 'state.json');
  mkdirSync(join(dir, 'agents', 'main'), { recursive: true });
  writeFileSync(liveState, JSON.stringify({ id: 'session_live-1', cwd: '/work/live-kimi', title: 'Live Kimi', isCustomTitle: false }));
  writeFileSync(liveWire, jsonl([...user('Initial live prompt', 'live-prompt-1', Date.now()), { type: 'turn.ended', reason: 'completed', time: Date.now() }]));
  const db = join(liveRoot, 'live.db');
  const live = new Indexer({ dbPath: db, claudeRoot: join(liveRoot, 'claude'), codexRoot: join(liveRoot, 'codex'), geminiRoot: join(liveRoot, 'gemini'), grokRoot: join(liveRoot, 'grok'), kimiRoot: liveKimiRoot, kimiLegacyRoot: join(liveRoot, 'legacy') });
  const liveReader = new IndexReader(db);
  try {
    live.indexAll();
    live.watch(() => {}, 10, 40);
    writeFileSync(liveState, JSON.stringify({ id: 'session_live-1', cwd: '/work/live-kimi', title: 'Live title changed', isCustomTitle: true }));
    appendFileSync(liveWire, jsonl([...user('A polling-only Kimi update', 'live-prompt-2', Date.now()), { type: 'turn.ended', reason: 'completed', time: Date.now() }]));
    await vi.waitFor(() => {
      expect(liveReader.getSession('live-1')).toMatchObject({ title: 'Live title changed', messageCount: 2 });
      expect(liveReader.search('polling-only').map((hit) => hit.sessionId)).toContain('live-1');
    }, { timeout: 4000, interval: 50 });
  } finally {
    liveReader.close();
    live.close();
    rmSync(liveRoot, { recursive: true, force: true });
  }
}, 5000);
