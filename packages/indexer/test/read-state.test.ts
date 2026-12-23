import { afterAll, describe, expect, it } from 'vitest';
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, rmSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Indexer, IndexReader } from '../src/index.ts';

const root = mkdtempSync(join(tmpdir(), 'ac-read-state-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ID = 'abababab-7777-4777-8777-abababababab';
const at = (s: number) => new Date(Date.UTC(2026, 11, 2, 10, 0, s)).toISOString();
const base = { sessionId: ID, cwd: '/tmp/read-state', version: '2.1.308' };
const reply = (uuid: string, id: string, s: number, text: string, stop = 'end_turn') => ({
  ...base, type: 'assistant', uuid, timestamp: at(s),
  message: { id, model: 'claude-sonnet-5', stop_reason: stop, usage: { input_tokens: 100 + s, output_tokens: 10 + s }, content: [{ type: 'text', text }] },
});
const prompt = (uuid: string, s: number, text: string) => ({ ...base, type: 'user', uuid, timestamp: at(s), message: { role: 'user', content: text } });
const records = [prompt('u1', 0, 'Index the history'), reply('a1', 'm1', 1, 'Indexing.'), prompt('u2', 2, 'Now the search'), reply('a2', 'm2', 3, 'Searching works.'), prompt('u3', 4, 'And the docs'), reply('a3', 'm3', 5, 'Docs written.'), prompt('u4', 6, 'Ship it'), reply('a4', 'm4', 7, 'Shipped.')];
const lines = records.map((r) => JSON.stringify(r) + '\n');

/** Each case: its own folder, the transcript growing in it, and a fresh index of the whole to compare with. */
function setup(name: string) {
  const claudeRoot = join(root, name, 'projects');
  const project = join(claudeRoot, '-tmp-read-state');
  mkdirSync(project, { recursive: true });
  const file = join(project, `${ID}.jsonl`);
  const opts = { claudeRoot, codexRoot: join(root, 'none'), geminiRoot: join(root, 'none'), grokRoot: join(root, 'none'), kimiRoot: join(root, 'none'), kimiLegacyRoot: join(root, 'none'), saveStateBytes: 0 };
  const dbPath = join(root, name, 'index.db');
  const view = (path: string) => {
    const r = new IndexReader(path);
    // What the index itself holds (a transcript's text is read from the file when shown).
    const out = { session: { ...r.getSession(ID)!, status: null }, rows: r.getTranscript(ID, 'main', 0, 1000).entries.map((e) => [e.role, e.ts]), stats: r.stats(), hits: ['index history', 'docs', 'shipped'].map((q) => r.search(q).length) };
    r.close();
    return out;
  };
  const fresh = () => {
    const whole = join(root, name, 'whole');
    const wholeProject = join(whole, '-tmp-read-state');
    mkdirSync(wholeProject, { recursive: true });
    writeFileSync(join(wholeProject, `${ID}.jsonl`), lines.join(''));
    const ix = new Indexer({ ...opts, claudeRoot: whole, dbPath: join(root, name, 'fresh.db') });
    ix.indexAll();
    ix.close();
    return view(join(root, name, 'fresh.db'));
  };
  return { file, opts, dbPath, view, fresh };
}

describe('a big transcript after a restart', () => {
  it('is read from where the last launch left it, not whole', () => {
    const { file, opts, dbPath, view, fresh } = setup('resume');
    writeFileSync(file, lines.slice(0, 4).join(''));
    const first = new Indexer({ ...opts, dbPath });
    first.indexAll();
    first.close();
    // What was already read is scribbled over (same size, same file): only a whole read would see it.
    const fd = openSync(file, 'r+');
    writeSync(fd, Buffer.from('Xndex'), 0, 5, Buffer.from(lines[0]!).indexOf('Index the history'));
    closeSync(fd);
    appendFileSync(file, lines.slice(4).join(''));
    const second = new Indexer({ ...opts, dbPath });
    second.indexAll();
    second.close();
    expect(view(dbPath)).toEqual(fresh());
  });

  it('keeps what it had for a subagent untouched since, without reading it', () => {
    const { file, opts, dbPath, view } = setup('untouched');
    const sub = join(file.replace(/\.jsonl$/, ''), 'subagents');
    mkdirSync(sub, { recursive: true });
    const agent = join(sub, 'agent-x1.jsonl');
    writeFileSync(agent, lines.slice(0, 2).join(''));
    // Whole seconds: utimes can't put back a time finer than a millisecond exactly.
    const when = Math.floor(Date.now() / 1000) - 60;
    utimesSync(agent, when, when);
    writeFileSync(file, lines.slice(0, 4).join(''));
    const first = new Indexer({ ...opts, dbPath });
    first.indexAll();
    first.close();
    const before = view(dbPath);
    // The subagent's bytes change but not its size or time: only a read would notice.
    const fd = openSync(agent, 'r+');
    writeSync(fd, Buffer.from('Xndex'), 0, 5, Buffer.from(lines[0]!).indexOf('Index the history'));
    closeSync(fd);
    utimesSync(agent, when, when);
    appendFileSync(file, lines.slice(4).join(''));
    const second = new Indexer({ ...opts, dbPath });
    second.indexAll();
    second.close();
    const r = new IndexReader(dbPath);
    expect(r.getAgentTree(ID)!.children.map((c) => c.description)).toEqual(['Index the history']);
    r.close();
    expect(view(dbPath).stats.messages).toBe(before.stats.messages + 4);
  });

  it('ends up the same as a fresh index when the app stopped after storing rows it never saved the state of', () => {
    const { file, opts, dbPath, view, fresh } = setup('crash');
    writeFileSync(file, lines.slice(0, 3).join(''));
    const first = new Indexer({ ...opts, dbPath });
    first.indexAll();
    first.close();
    // Rows past the saved state get stored as the transcript grows, then the app stops before saving again.
    const crashed = new Indexer({ ...opts, dbPath });
    crashed.indexAll();
    appendFileSync(file, lines.slice(3, 5).join(''));
    crashed.indexSession(crashed.claudeTask('-tmp-read-state', ID)!);
    (crashed as unknown as { unsaved: Set<string> }).unsaved.clear();
    crashed.close();
    appendFileSync(file, lines.slice(5).join(''));
    const next = new Indexer({ ...opts, dbPath });
    next.indexAll();
    next.close();
    expect(view(dbPath)).toEqual(fresh());
  });

  it('is read whole when it was rewritten, or its state is from another version', () => {
    const { file, opts, dbPath, view, fresh } = setup('rewritten');
    writeFileSync(file, lines.slice(0, 6).join('') + '{"padding":"' + 'p'.repeat(4000) + '"}\n');
    const first = new Indexer({ ...opts, dbPath });
    first.indexAll();
    first.close();
    // Shorter than what was read: a different file now.
    writeFileSync(file, lines.join(''));
    const second = new Indexer({ ...opts, dbPath });
    second.indexAll();
    second.db.exec(`UPDATE read_state SET state = replace(state, '"v":1', '"v":0')`);
    second.close();
    expect(view(dbPath)).toEqual(fresh());
  });
});
