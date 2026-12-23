import { basename } from 'node:path';
import { forEachLine } from './lines.ts';
import { addUsage, newSummary, num, summarizeToolInput, titleFrom, touchTs, tsOf, type FileSummary } from './summary.ts';
import { editsOf } from './edits.ts';
import { emptyUsage, type TokenUsage } from '@alchemist-coder/core';

type Json = Record<string, any>;

const TOOL_CALLS = new Set(['function_call', 'custom_tool_call', 'local_shell_call', 'web_search_call']);
const TOOL_OUTPUTS = new Set(['function_call_output', 'custom_tool_call_output', 'local_shell_call_output']);
const ITEM_TYPES = new Set(['message', 'reasoning', ...TOOL_CALLS, ...TOOL_OUTPUTS]);
const MAX_TEXT = 20_000;

function itemText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((c) => c && typeof c.text === 'string')
    .map((c) => c.text as string)
    .join('\n');
}

/** Codex injects environment and instruction blocks as user messages. */
export function isCodexContextMessage(text: string): boolean {
  const t = text.trimStart();
  return t.startsWith('<') || t.startsWith('# AGENTS.md') || t.startsWith('# Context from my IDE');
}

export function eventUserText(p: Json): string {
  if (p.type === 'user_message' && typeof p.message === 'string') return p.message;
  if (p.type === 'item_completed' && p.item?.type === 'UserMessage') return itemText(p.item.content);
  return '';
}

function toolArgs(item: Json): unknown {
  if (typeof item.arguments === 'string') {
    try {
      return JSON.parse(item.arguments);
    } catch {
      return item.arguments;
    }
  }
  return item.input ?? item.action ?? item.arguments;
}

/** What has been read of a Codex rollout, so the next read starts where this one stopped. */
export interface CodexProgress {
  /** The rollout as read so far; `rows` holds only the rows of the last read. */
  summary: FileSummary;
  /** Byte where the next read starts: after the last whole line. */
  resumeAt: number;
  /** Where the last read started (0: the whole file, so its rows replace the stored ones). */
  from: number;
  model: string | null;
  totals: Json | null;
  perResponse: TokenUsage;
  sawPerResponse: boolean;
  lastEvent: string;
  /** Prompts recorded only as events (newer rollouts): how many, and the first one. */
  eventPrompts: number;
  firstEventPrompt: string | null;
  /** Those prompts are the conversation's rows: no prompt came as a message. */
  eventRows: boolean;
  /** Prompts that came as messages (the summary's own count may be the events' instead). */
  messageTurns: number;
  /** A session id from the records themselves (the file name is only the fallback). */
  recordedId: string | null;
}

export function parseCodexFile(path: string): FileSummary {
  return readCodexFile(path).summary;
}

/**
 * Reads a Codex rollout from where `progress` stopped, or from the start without it. A live rollout
 * grows to many megabytes and is written several times a second: only what's appended is read.
 */
export function readCodexFile(path: string, progress?: CodexProgress): CodexProgress {
  const p: CodexProgress = progress ?? {
    summary: newSummary(),
    resumeAt: 0,
    from: 0,
    model: null,
    totals: null,
    perResponse: emptyUsage(),
    sawPerResponse: false,
    lastEvent: '',
    eventPrompts: 0,
    firstEventPrompt: null,
    eventRows: false,
    messageTurns: 0,
    recordedId: null,
  };
  const s = p.summary;
  p.from = p.resumeAt;
  const rows: FileSummary['rows'] = [];
  // Newer rollouts record the user's turn as an event instead of a response item.
  const eventPrompts: Array<{ text: string; ts: number | null; offset: number; length: number }> = [];

  const handleItem = (item: Json, ts: number | null, offset: number, length: number) => {
    const key = String(offset);
    if (item.type === 'message') {
      const text = itemText(item.content);
      if (item.role === 'user') {
        if (!text || isCodexContextMessage(text)) {
          rows.push({ key, role: 'meta', ts, offset, length, text: '' });
          return;
        }
        p.messageTurns++;
        s.firstPrompt ??= titleFrom(text);
        rows.push({ key, role: 'user', ts, offset, length, text: text.slice(0, MAX_TEXT) });
      } else if (item.role === 'assistant') {
        s.assistantMessages++;
        if (text) s.firstReply ??= titleFrom(text);
        rows.push({ key, role: 'assistant', ts, offset, length, text: text.slice(0, MAX_TEXT) });
      }
      return;
    }
    if (TOOL_CALLS.has(item.type)) {
      s.toolCalls++;
      const name = String(item.name ?? item.type);
      if (name === 'apply_patch') for (const d of editsOf(name, toolArgs(item)) ?? []) if (s.editedFiles.size < 500) s.editedFiles.add(d.path);
      const summary = summarizeToolInput(toolArgs(item));
      rows.push({ key, role: 'assistant', ts, offset, length, text: `[${name}${summary ? ` ${summary}` : ''}]` });
      return;
    }
    if (TOOL_OUTPUTS.has(item.type)) rows.push({ key, role: 'user', ts, offset, length, text: '' });
  };

  forEachLine(path, (line, offset, length, complete) => {
    let d: Json;
    try {
      d = JSON.parse(line);
    } catch {
      // A last line still being written is read again next time.
      if (complete) p.resumeAt = offset + length + 1;
      return;
    }
    p.resumeAt = complete ? offset + length + 1 : offset + length;
    const ts = tsOf(d.timestamp);
    touchTs(s, ts);
    const pl: Json = d.payload ?? {};
    switch (d.type) {
      case 'session_meta':
        p.recordedId ??= pl.id ?? pl.session_id ?? null;
        if (typeof pl.cwd === 'string') s.cwd ??= pl.cwd;
        if (typeof pl.cli_version === 'string') s.cliVersion = pl.cli_version;
        if (typeof pl.model === 'string') p.model = pl.model;
        if (typeof pl.git?.branch === 'string') s.gitBranch = pl.git.branch;
        return;
      case 'turn_context':
        if (typeof pl.model === 'string') p.model = pl.model;
        if (typeof pl.cwd === 'string') s.cwd ??= pl.cwd;
        return;
      case 'world_state':
        p.model ??= typeof pl.state?.collaboration_mode?.model === 'string' ? pl.state.collaboration_mode.model : null;
        return;
      case 'response_item':
        handleItem(pl, ts, offset, length);
        return;
      case 'event_msg':
        if (pl.type === 'token_count' && pl.info?.total_token_usage) p.totals = pl.info.total_token_usage;
        if (pl.type === 'token_count' && pl.info?.last_token_usage) s.contextTokens = num(pl.info.last_token_usage.input_tokens) || s.contextTokens;
        if (pl.type === 'token_count' && num(pl.info?.model_context_window) > 0) s.contextWindow = num(pl.info.model_context_window);
        if (pl.type === 'task_started' || pl.type === 'task_complete' || pl.type === 'turn_aborted') p.lastEvent = pl.type;
        {
          const text = eventUserText(pl);
          if (text && !isCodexContextMessage(text)) eventPrompts.push({ text, ts, offset, length });
        }
        return;
      case 'token_usage_record':
        if (pl.usage) {
          p.sawPerResponse = true;
          const cached = num(pl.usage.cached_input_tokens);
          p.perResponse.input += Math.max(0, num(pl.usage.input_tokens) - cached);
          p.perResponse.cacheRead += cached;
          p.perResponse.output += num(pl.usage.output_tokens);
        }
        return;
      default:
        // Very old rollouts wrote items at the top level with no payload wrapper.
        if (!d.payload && ITEM_TYPES.has(d.type)) handleItem(d, ts, offset, length);
        else if (!d.type && typeof d.id === 'string' && !p.recordedId) p.recordedId = d.id;
    }
  }, p.resumeAt);

  // Prompts stored as events became rows earlier, and now one came as a message: read it whole, as if new.
  if (p.eventRows && p.messageTurns > 0 && p.from > 0) return readCodexFile(path);
  p.firstEventPrompt ??= eventPrompts[0]?.text ?? null;
  p.eventPrompts += eventPrompts.length;
  if (p.messageTurns === 0 && p.eventPrompts > 0) {
    p.eventRows = true;
    for (const e of eventPrompts) rows.push({ key: String(e.offset), role: 'user', ts: e.ts, offset: e.offset, length: e.length, text: e.text.slice(0, MAX_TEXT) });
    rows.sort((a, b) => a.offset - b.offset);
  }
  s.rows = rows;
  s.userTurns = p.eventRows ? p.eventPrompts : p.messageTurns;
  if (p.eventRows) s.firstPrompt = titleFrom(p.firstEventPrompt!);
  s.sessionId = p.recordedId ?? basename(path, '.jsonl').slice(-36);
  if (p.model) s.models = [p.model];
  s.usage = emptyUsage();
  s.costUsd = null;
  const t = p.totals;
  if (t) {
    const cached = num(t.cached_input_tokens);
    addUsage(s, p.model, { input: Math.max(0, num(t.input_tokens) - cached), output: num(t.output_tokens), cacheRead: cached, cacheWrite5m: 0, cacheWrite1h: 0 });
  } else if (p.sawPerResponse) {
    addUsage(s, p.model, p.perResponse);
  }
  s.finished = p.lastEvent === 'task_complete' || p.lastEvent === 'turn_aborted';
  return p;
}
