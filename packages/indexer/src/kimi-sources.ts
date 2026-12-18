import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { TranscriptBlock, TranscriptEntry } from '@alchemist-coder/core';
import type { WholeFile } from './acp-sources.ts';
import { editsOf } from './edits.ts';
import { newSummary, num, summarizeToolInput, titleFrom, touchTs, tsOf, type FileSummary, type RowRole } from './summary.ts';

type Json = Record<string, any>;

const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : '')).join('');
  if (content && typeof (content as Json).text === 'string') return (content as Json).text;
  return '';
};

const preview = (value: unknown, max = 2000): string => {
  const text = typeof value === 'string' ? value : value == null ? '' : textOf(value) || JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

function finish(summary: FileSummary, entries: TranscriptEntry[]): WholeFile {
  summary.rows = entries.map((entry, offset) => ({
    key: entry.key,
    role: entry.role as RowRole,
    ts: entry.ts,
    offset,
    length: 0,
    text: entry.blocks
      .map((block) => (block.kind === 'text' || block.kind === 'notice' ? block.text : block.kind === 'tool_use' ? `${block.name} ${block.summary}` : ''))
      .filter(Boolean)
      .join('\n')
      .slice(0, 20_000),
  }));
  for (const entry of entries) touchTs(summary, entry.ts);
  return { summary, entries };
}

/** Kimi Code 2.x keeps state.json two levels above agents/main/wire.jsonl. */
export function kimiSessionDir(wireFile: string): string {
  const parent = dirname(wireFile);
  return basename(parent) === 'main' && basename(dirname(parent)) === 'agents' ? dirname(dirname(parent)) : parent;
}

export function kimiSessionInfo(wireFile: string): Json | null {
  try {
    return JSON.parse(readFileSync(join(kimiSessionDir(wireFile), 'state.json'), 'utf8')) as Json;
  } catch {
    return null;
  }
}

/** Current folders prefix the UUID with session_; legacy folders do not. */
export function kimiSessionId(wireFile: string): string {
  const info = kimiSessionInfo(wireFile);
  const id = typeof info?.id === 'string' && info.id ? info.id : basename(kimiSessionDir(wireFile));
  return id.replace(/^session_/, '');
}

function contentBlocks(content: unknown): TranscriptBlock[] {
  if (typeof content === 'string') return content.trim() ? [{ kind: 'text', text: content }] : [];
  const blocks: TranscriptBlock[] = [];
  for (const part of Array.isArray(content) ? content : []) {
    if (typeof part === 'string') {
      if (part.trim()) blocks.push({ kind: 'text', text: part });
      continue;
    }
    const thought = part?.type === 'think' || part?.type === 'thinking' ? (part.think ?? part.text) : null;
    if (typeof thought === 'string' && thought.trim()) blocks.push({ kind: 'thinking', text: thought });
    else if (typeof part?.text === 'string' && part.text.trim()) blocks.push({ kind: 'text', text: part.text });
  }
  return blocks;
}

function toolInput(call: Json): unknown {
  if (typeof call.arguments !== 'string') return call.arguments ?? call.input ?? {};
  try {
    return JSON.parse(call.arguments);
  } catch {
    return call.arguments;
  }
}

/**
 * Kimi Code's wire.jsonl contains the complete appended messages, not ACP session updates.
 * Internal context.append_message records duplicate the prompt and include injections, so only
 * user-originated appended messages and turn prompts are shown. Legacy TurnBegin rows are supported too.
 */
export function parseKimiFile(path: string): WholeFile {
  const summary = newSummary();
  const info = kimiSessionInfo(path);
  summary.sessionId = kimiSessionId(path);
  summary.cwd = typeof info?.cwd === 'string' ? info.cwd : null;
  if (typeof info?.title === 'string' && info.title.trim()) {
    if (info.isCustomTitle) summary.customTitle = info.title;
    else summary.aiTitle = info.title;
  }
  touchTs(summary, tsOf(info?.createdAt));
  touchTs(summary, tsOf(info?.updatedAt));

  const records: Json[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      // A partially written last line is picked up after Kimi finishes it.
    }
  }

  const appendedUsers = new Set<string>();
  for (const record of records) {
    if (record.type !== 'agent.message.appended') continue;
    const envelope = record.message ?? {};
    const message = envelope.message ?? {};
    const meta = envelope.meta ?? {};
    if (message.role !== 'user' || (meta.origin?.kind !== 'user' && meta.source !== 'input')) continue;
    for (const id of [meta.promptId, meta.userMessageId, message.id]) if (typeof id === 'string') appendedUsers.add(id);
  }

  const entries: TranscriptEntry[] = [];
  const tools = new Map<string, TranscriptEntry>();
  const fallbackUsage: Json[] = [];
  let currentModel: string | null = null;
  let usageSeen = false;
  let sequence = 0;

  const rememberModel = (model: unknown) => {
    if (typeof model !== 'string' || !model || model === 'agent-loop') return;
    currentModel = model;
    if (!summary.models.includes(model)) summary.models.push(model);
  };
  const rememberAlias = (model: unknown) => {
    if (!currentModel && typeof model === 'string' && model && model !== 'agent-loop') currentModel = model;
  };
  const addUsage = (usage: Json) => {
    const input = num(usage.inputOther ?? usage.input);
    const cacheRead = num(usage.inputCacheRead ?? usage.cacheRead);
    const cacheWrite = num(usage.inputCacheCreation ?? usage.cacheWrite);
    summary.usage.input += input;
    summary.usage.output += num(usage.output);
    summary.usage.cacheRead += cacheRead;
    summary.usage.cacheWrite5m += cacheWrite;
    summary.contextTokens = input + cacheRead + cacheWrite;
  };
  const addUser = (input: unknown, id: string, ts: number | null) => {
    const text = textOf(input).trim();
    if (!text) return;
    summary.userTurns++;
    summary.firstPrompt ??= titleFrom(text);
    entries.push({ key: `km-user-${id || sequence++}`, ts, role: 'user', model: null, blocks: [{ kind: 'text', text }] });
  };

  for (const record of records) {
    const ts = tsOf(record.time ?? record.timestamp ?? record.created_at);
    if (record.type === 'profile.bind') rememberAlias(record.modelAlias);
    if (record.type === 'llm.request') rememberModel(record.model ?? record.modelAlias);
    if (record.type === 'usage.record') {
      rememberAlias(record.model);
      if (record.usage && typeof record.usage === 'object') fallbackUsage.push(record.usage);
    }
    if (!summary.cwd && record.type === 'environment.set_binding' && typeof record.cwd === 'string') summary.cwd = record.cwd;

    if (record.type === 'turn.prompt' || record.type === 'turn.steer') {
      summary.finished = false;
      const id = String(record.promptId ?? record.messageId ?? '');
      if ((!record.origin?.kind || record.origin.kind === 'user') && !appendedUsers.has(id)) addUser(record.input, id, ts);
      continue;
    }
    if (record.type === 'turn.ended') {
      summary.finished = record.reason === 'completed';
      continue;
    }
    if (record.type === 'prompt.completed') {
      summary.finished = true;
      continue;
    }

    // Kimi CLI before the session/state.json layout.
    if (record.message?.type === 'TurnBegin') {
      summary.finished = false;
      addUser(record.message.payload?.user_input, `legacy-${sequence++}`, ts);
      continue;
    }
    if (record.message?.type === 'TurnEnd') {
      summary.finished = true;
      continue;
    }
    if (record.type !== 'agent.message.appended') continue;

    const envelope = record.message ?? {};
    const message = envelope.message ?? {};
    const meta = envelope.meta ?? {};
    if (message.role === 'user') {
      if (meta.origin?.kind === 'user' || meta.source === 'input') addUser(message.content, String(meta.promptId ?? meta.userMessageId ?? message.id ?? ''), ts);
      continue;
    }
    if (message.role === 'tool') {
      const entry = tools.get(String(message.toolCallId ?? ''));
      if (!entry) continue;
      entry.blocks.push({
        kind: 'tool_result',
        toolUseId: String(message.toolCallId ?? ''),
        isError: message.isError === true || message.is_error === true || meta.isError === true,
        preview: preview(message.content),
      });
      continue;
    }
    if (message.role !== 'assistant') continue;

    rememberModel(meta.model?.model ?? meta.model);
    const blocks = contentBlocks(message.content);
    const messageId = String(meta.messageId ?? message.id ?? sequence++);
    const entry: TranscriptEntry = { key: `km-${messageId}`, ts, role: 'assistant', model: currentModel, blocks };
    for (const [index, call] of (Array.isArray(message.toolCalls) ? message.toolCalls : []).entries()) {
      const id = String(call?.id ?? `${messageId}-tool-${index}`);
      const name = String(call?.name ?? call?.function?.name ?? 'tool');
      const input = toolInput(call ?? {});
      const diffs = editsOf(name, input);
      if (diffs) for (const diff of diffs) if (summary.editedFiles.size < 500) summary.editedFiles.add(diff.path);
      blocks.push({
        kind: 'tool_use',
        id,
        name,
        summary: summarizeToolInput(input),
        input: typeof input === 'string' ? input : JSON.stringify(input, null, 2),
        spawnsAgentId: null,
        edits: diffs,
      });
      tools.set(id, entry);
      summary.toolCalls++;
    }
    if (!blocks.length) continue;
    entries.push(entry);
    summary.assistantMessages++;
    const reply = blocks.find((block) => block.kind === 'text')?.text ?? '';
    if (reply) summary.firstReply ??= titleFrom(reply);
    if (meta.usage && typeof meta.usage === 'object') {
      addUsage(meta.usage);
      usageSeen = true;
    }
  }

  if (!usageSeen) for (const usage of fallbackUsage) addUsage(usage);
  if (!summary.models.length && currentModel) summary.models.push(currentModel);
  for (const entry of entries) {
    for (const block of entry.blocks) if (block.kind === 'text' || block.kind === 'thinking') block.text = block.text.trim();
  }
  return finish(summary, entries);
}
