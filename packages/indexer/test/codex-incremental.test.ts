import { afterAll, describe, expect, it } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Indexer, IndexReader } from '../src/index.ts';
import { readCodexFile, type CodexProgress } from '../src/codex.ts';

const ID = 'ffffffff-6666-4666-8666-ffffffffffff';
const root = mkdtempSync(join(tmpdir(), 'ac-codex-incr-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const at = (s: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, s)).toISOString();
const item = (s: number, payload: object) => ({ timestamp: at(s), type: 'response_item', payload });
const event = (s: number, payload: object) => ({ timestamp: at(s), type: 'event_msg', payload });
const said = (role: string, text: string) => ({ type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] });
const prompt = (text: string) => ({ type: 'user_message', message: text });

const messages = [
  { timestamp: at(0), type: 'session_meta', payload: { id: ID, cwd: '/tmp/codex-incr', cli_version: '0.150.1', git: { branch: 'main' } } },
  { timestamp: at(0), type: 'turn_context', payload: { cwd: '/tmp/codex-incr', model: 'gpt-5.6-sol' } },
  item(1, said('user', '<environment_context>cwd</environment_context>')),
  item(2, said('user', 'Fix the OCR crash')),
  event(2, { type: 'task_started' }),
  item(3, { type: 'function_call', name: 'shell', call_id: 'c1', arguments: '{"command":"pytest ocr"}' }),
  item(4, { type: 'function_call_output', call_id: 'c1', output: '1 failed' }),
  item(5, { type: 'custom_tool_call', name: 'apply_patch', call_id: 'c2', input: '*** Begin Patch\n*** Update File: /tmp/codex-incr/ocr.py\n@@\n-a\n+b\n*** End Patch' }),
  item(6, said('assistant', 'Fixed the tesseract call.')),
  event(7, { type: 'token_count', info: { total_token_usage: { input_tokens: 500, cached_input_tokens: 200, output_tokens: 40 }, last_token_usage: { input_tokens: 300 }, model_context_window: 272000 } }),
  event(8, { type: 'task_complete' }),
  item(9, said('user', 'Now the docs')),
  event(9, { type: 'task_started' }),
  item(10, said('assistant', 'Docs updated.')),
  event(11, { type: 'token_count', info: { total_token_usage: { input_tokens: 900, cached_input_tokens: 300, output_tokens: 90 } } }),
];
// Newer rollouts: the prompts are only events.
const events = [
  { timestamp: at(0), type: 'session_meta', payload: { id: ID, cwd: '/tmp/codex-incr' } },
  event(1, { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'Generate the weekly wallpapers' }] } }),
  item(2, said('assistant', 'Done: 7 wallpapers.')),
  event(3, prompt('And the monthly ones')),
  item(4, said('assistant', 'Done: 12 more.')),
  { timestamp: at(5), type: 'token_usage_record', payload: { usage: { input_tokens: 80, cached_input_tokens: 30, output_tokens: 9 } } },
  event(6, { type: 'turn_aborted' }),
];
// …and one where a prompt comes as a message after the first ones came as events.
const mixed = [...events.slice(0, 4), item(7, said('user', 'Then a real message')), item(8, said('assistant', 'Sure.'))];

const text = (records: object[]) => records.map((r) => JSON.stringify(r)).join('\n') + '\n';

/** Everything a rollout's summary says, rows by where they are. */
const shape = (p: CodexProgress, rows: Array<[number, string, string]>) => {
  const s = p.summary;
  return {
    rows,
    session: s.sessionId, cwd: s.cwd, branch: s.gitBranch, cli: s.cliVersion, first: s.firstTs, last: s.lastTs,
    title: s.firstPrompt, reply: s.firstReply, models: s.models, usage: s.usage, cost: s.costUsd, tools: s.toolCalls,
    prompts: s.userTurns, replies: s.assistantMessages, context: s.contextTokens, window: s.contextWindow,
    edited: [...s.editedFiles], finished: s.finished,
  };
};

describe('a Codex rollout read as it grows', () => {
  for (const [name, records] of [['messages', messages], ['events', events], ['mixed', mixed]] as const) {
    it(`gives the same summary and rows as reading it whole, wherever the writes stop (${name})`, () => {
      const path = join(root, `whole-${name}.jsonl`);
      writeFileSync(path, text(records));
      const whole = readCodexFile(path);
      const expected = shape(whole, whole.summary.rows.map((r) => [r.offset, r.role, r.text]));

      const bytes = Buffer.from(text(records));
      for (const cuts of [[1], [137, 900], [50, 51, 400, 401, 1200], Array.from({ length: 40 }, (_, i) => Math.round(((i + 1) * bytes.length) / 41))]) {
        const live = join(root, `live-${name}-${cuts.length}.jsonl`);
        writeFileSync(live, '');
        let p: CodexProgress | undefined;
        // The rows the index keeps: a read from the start replaces them.
        let rows = new Map<number, [number, string, string]>();
        let from = 0;
        for (const cut of [...cuts, bytes.length]) {
          appendFileSync(live, bytes.subarray(from, cut));
          from = cut;
          p = readCodexFile(live, p);
          if (p.from === 0) rows = new Map();
          for (const r of p.summary.rows) rows.set(r.offset, [r.offset, r.role, r.text]);
        }
        expect(shape(p!, [...rows.values()].sort((a, b) => a[0] - b[0]))).toEqual(expected);
      }
    });
  }
});

describe('the index of a live Codex conversation', () => {
  it('stores only the appended rows, the same as indexing it from scratch', () => {
    for (const [name, records] of [['messages', messages], ['mixed', mixed]] as const) {
      const codexRoot = join(root, `codex-${name}`);
      const dir = join(codexRoot, 'sessions', '2026', '12', '01');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `rollout-2026-12-01T10-00-00-${ID}.jsonl`);
      const all = text(records);
      const half = text(records.slice(0, 3));
      writeFileSync(file, half);
      const opts = { claudeRoot: join(root, 'none'), codexRoot, geminiRoot: join(root, 'gemini'), grokRoot: join(root, 'grok'), kimiRoot: join(root, 'kimi'), kimiLegacyRoot: join(root, 'kimi-legacy') };

      const live = new Indexer({ ...opts, dbPath: join(root, `live-${name}.db`) });
      live.indexAll();
      for (const line of all.slice(half.length).split(/(?<=\n)/)) {
        appendFileSync(file, line);
        live.indexAll();
      }
      live.close();
      const fresh = new Indexer({ ...opts, dbPath: join(root, `fresh-${name}.db`) });
      fresh.indexAll();
      fresh.close();

      const [a, b] = [new IndexReader(join(root, `live-${name}.db`)), new IndexReader(join(root, `fresh-${name}.db`))];
      const view = (r: IndexReader) => ({
        session: r.getSession(ID),
        rows: r.getTranscript(ID, 'main', 0, 1000).entries.map((e) => [e.role, e.ts]),
        stats: r.stats(),
      });
      expect(view(a)).toEqual(view(b));
      expect(a.search(name === 'mixed' ? 'real message' : 'docs').length).toBe(1);
      a.close();
      b.close();
    }
  });
});
