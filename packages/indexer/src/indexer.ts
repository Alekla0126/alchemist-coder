import { existsSync, readdirSync, readFileSync, statSync, watch, type Dirent, type FSWatcher } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { AgentStatus, IndexProgress, Source } from '@alchemist-coder/core';
import { readClaudeFile, type ClaudeProgress, type SubagentMeta } from './claude.ts';
import { readCodexFile, type CodexProgress } from './codex.ts';
import { geminiProjectRoot, grokSessionInfo, parseGeminiFile, parseGrokFile } from './acp-sources.ts';
import { kimiSessionDir, kimiSessionId, kimiSessionInfo, parseKimiFile } from './kimi-sources.ts';
import { migrate } from './schema.ts';
import { loadReadState, saveReadState } from './read-state.ts';
import type { FileSummary } from './summary.ts';

/** A transcript file still being written within this window counts as live. */
export const RECENT_MS = 90_000;
/** Transcripts at least this big have where they were left saved, so a restart doesn't read them whole again. */
const SAVE_STATE_BYTES = 1024 * 1024;
/** How often that's saved while transcripts grow (and once after the index is up to date). */
const SAVE_STATE_MS = 60_000;
/** The fallback poll stats files written within this window every time, the others every FULL_POLL-th time. */
const HOT_MS = 10 * 60_000;
const FULL_POLL = 5;

const AGENT_WORKTREE = /[\\/]\.alchemist[\\/]worktrees[\\/].*$/;

/** Organization agents with their own copy work in `<project>/.alchemist/worktrees/<team>/<agent>`; their sessions belong to `<project>`. */
export function projectCwd(cwd: string): string {
  return cwd.replace(AGENT_WORKTREE, '') || cwd;
}

export interface IndexerOptions {
  /** ~/.gemini/tmp (Gemini CLI chats) */
  geminiRoot?: string;
  /** ~/.grok/sessions (Grok Build sessions) */
  grokRoot?: string;
  /** ~/.kimi-code/sessions (Kimi Code 2.x sessions) */
  kimiRoot?: string;
  /** ~/.kimi/sessions (legacy Kimi CLI sessions) */
  kimiLegacyRoot?: string;
  /** Alchemist's backup mirror: sessions the CLIs deleted are read from here instead. */
  backupRoot?: string | null;
  dbPath: string;
  claudeRoot?: string;
  codexRoot?: string;
  now?: () => number;
  onError?: (error: unknown, context: string) => void;
  /** Transcripts from this size on have where they were left saved for the next launch (default 1 MB). */
  saveStateBytes?: number;
}

export interface SessionFile {
  agentId: string;
  path: string;
  metaPath: string | null;
}

export interface SessionTask {
  key: string;
  source: Source;
  id: string;
  mainPath: string;
  /** Kimi's state.json: title/cwd can change even when wire.jsonl does not. */
  metaPath?: string | null;
  subagents: SessionFile[];
  archived: boolean;
  /** Read from Alchemist's backup because the CLI deleted the original. */
  preserved?: boolean;
  /** Lossy cwd decoded from the Claude project folder, used only if no record carries a cwd. */
  fallbackCwd: string | null;
}

interface ParsedFile {
  summary: FileSummary;
  mtime: number;
  size: number;
  changed: boolean;
  /** Its rows are only the ones appended since the last read; the earlier ones are already stored. */
  appended?: boolean;
  /** Where an appended read started: rows from here on are replaced (a saved state may be older than the rows). */
  from?: number;
  /** Where a Claude or Codex transcript was left, to read only what's appended next time. */
  progress?: ClaudeProgress | CodexProgress;
  ino?: number;
}

interface AgentRow {
  id: string;
  parentId: string | null;
  toolUseId: string | null;
  type: string;
  description: string;
  depth: number;
  model: string | null;
  isFork: boolean;
  worktreePath: string | null;
  worktreeBranch: string | null;
  status: AgentStatus;
  startedTs: number | null;
  endedTs: number | null;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  filePath: string;
  fileMtime: number;
}

const promptTokens = (s: FileSummary) => s.usage.input + s.usage.cacheRead + s.usage.cacheWrite5m + s.usage.cacheWrite1h;

function readMeta(path: string | null): SubagentMeta {
  if (!path) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as SubagentMeta;
  } catch {
    return {};
  }
}

export function subagentStatus(parent: FileSummary | undefined, main: FileSummary, meta: SubagentMeta, own: FileSummary, mtime: number, now: number): AgentStatus {
  const toolUseId = meta.toolUseId;
  const result = toolUseId ? (parent?.results[toolUseId] ?? main.results[toolUseId]) : undefined;
  const note = toolUseId ? (parent?.notifications[toolUseId] ?? main.notifications[toolUseId]) : undefined;
  const notedAt = toolUseId ? (parent?.notifiedAt[toolUseId] ?? main.notifiedAt[toolUseId]) : undefined;
  // Resumed (SendMessage) after it reported back: its own transcript kept going, so the old
  // result or notification no longer says how it is.
  const reportedAt = Math.max(notedAt ?? 0, result && !result.isAsync ? (result.ts ?? 0) : 0);
  if (reportedAt > 0 && own.lastTs != null && own.lastTs > reportedAt + 1000) {
    if (own.lastStopReason === 'end_turn') return 'done';
    return now - mtime < RECENT_MS ? 'running' : 'interrupted';
  }
  if (result?.isError) return 'error';
  if (note) return note === 'completed' ? 'done' : note === 'failed' ? 'error' : 'interrupted'; // killed / stopped
  // A synchronous Agent call returns only when the subagent has finished.
  if (result && !result.isAsync) return 'done';
  if (own.lastStopReason === 'end_turn') return 'done';
  return now - mtime < RECENT_MS ? 'running' : 'interrupted';
}

export class Indexer {
  readonly db: DatabaseSync;
  readonly claudeRoot: string;
  readonly codexRoot: string;
  readonly geminiRoot: string;
  readonly grokRoot: string;
  readonly kimiRoot: string;
  readonly kimiLegacyRoot: string;
  backupRoot: string | null;
  private readonly now: () => number;
  private readonly onError: (error: unknown, context: string) => void;
  private readonly cache = new Map<string, ParsedFile>();
  /** Big transcripts read since their state was last saved. */
  private readonly unsaved = new Set<string>();
  private readonly saveStateBytes: number;
  private readonly watchers: FSWatcher[] = [];
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pollers: Array<ReturnType<typeof setInterval>> = [];
  private readonly stmt: Record<string, StatementSync>;

  constructor(options: IndexerOptions) {
    this.db = new DatabaseSync(options.dbPath);
    migrate(this.db);
    this.claudeRoot = options.claudeRoot ?? join(homedir(), '.claude', 'projects');
    this.codexRoot = options.codexRoot ?? join(homedir(), '.codex');
    this.backupRoot = options.backupRoot ?? null;
    this.geminiRoot = options.geminiRoot ?? join(homedir(), '.gemini', 'tmp');
    this.grokRoot = options.grokRoot ?? join(process.env.GROK_HOME ?? join(homedir(), '.grok'), 'sessions');
    this.kimiRoot = options.kimiRoot ?? join(homedir(), '.kimi-code', 'sessions');
    this.kimiLegacyRoot = options.kimiLegacyRoot ?? join(homedir(), '.kimi', 'sessions');
    this.now = options.now ?? Date.now;
    this.onError = options.onError ?? (() => {});
    this.saveStateBytes = options.saveStateBytes ?? SAVE_STATE_BYTES;
    const db = this.db;
    this.stmt = {
      project: db.prepare('INSERT INTO project(cwd, name) VALUES (?, ?) ON CONFLICT(cwd) DO UPDATE SET name = excluded.name RETURNING id'),
      session: db.prepare(`INSERT OR REPLACE INTO session
        (id, source, project_id, file_path, title, first_ts, last_ts, message_count, models, git_branch, cli_version,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, archived, has_prompt, context_tokens, context_window, edited_files)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      deleteAgents: db.prepare('DELETE FROM agent WHERE session_id = ?'),
      agent: db.prepare(`INSERT INTO agent
        (session_id, id, parent_id, tool_use_id, type, description, depth, model, is_fork, worktree_path, worktree_branch,
         status, started_ts, ended_ts, tool_calls, input_tokens, output_tokens, cost_usd, file_path, file_mtime)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      deleteMessages: db.prepare('DELETE FROM message WHERE session_id = ? AND agent_id = ?'),
      message: db.prepare('INSERT INTO message (session_id, agent_id, key, role, ts, byte_offset, byte_length, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
      file: db.prepare('INSERT OR REPLACE INTO indexed_file (path, session_id, agent_id, mtime, size) VALUES (?, ?, ?, ?, ?)'),
      knownFiles: db.prepare('SELECT path, session_id, mtime, size FROM indexed_file'),
      trimMessages: db.prepare('DELETE FROM message WHERE session_id = ? AND agent_id = ? AND byte_offset >= ?'),
      readState: db.prepare('SELECT ino, mtime, size, state FROM read_state WHERE path = ?'),
      saveState: db.prepare('INSERT OR REPLACE INTO read_state (path, ino, mtime, size, state) VALUES (?, ?, ?, ?, ?)'),
      sessionIds: db.prepare('SELECT id FROM session'),
    };
  }

  // ---------- discovery ----------

  discover(): SessionTask[] {
    const tasks: SessionTask[] = [];
    const claudeDirs = (root: string, archived: boolean, skip?: Set<string>) => {
      if (!existsSync(root)) return;
      for (const dir of readdirSync(root, { withFileTypes: true })) {
        if (!dir.isDirectory()) continue;
        for (const file of readdirSync(join(root, dir.name))) {
          if (!file.endsWith('.jsonl') || skip?.has(basename(file, '.jsonl'))) continue;
          const task = this.claudeTask(dir.name, basename(file, '.jsonl'), root, archived);
          if (task) tasks.push(skip ? { ...task, preserved: true } : task);
        }
      }
    };
    const codexDirs = (root: string, archived: (base: string) => boolean, skip?: Set<string>) => {
      for (const base of ['sessions', 'archived_sessions']) {
        const dir = join(root, base);
        if (!existsSync(dir)) continue;
        for (const path of walkRollouts(dir)) {
          const task = this.codexTask(path, archived(base));
          if (!skip?.has(task.id)) tasks.push(skip ? { ...task, preserved: true } : task);
        }
      }
    };
    claudeDirs(this.claudeRoot, false);
    codexDirs(this.codexRoot, (base) => base === 'archived_sessions');
    tasks.push(...this.geminiTasks(), ...this.grokTasks());
    const kimi = this.kimiTasks();
    const kimiIds = new Set(kimi.map((task) => task.id));
    // A session migrated from ~/.kimi to ~/.kimi-code is one conversation, not two.
    kimi.push(...this.kimiLegacyTasks().filter((task) => !kimiIds.has(task.id)));
    tasks.push(...kimi);
    if (this.backupRoot) {
      // Sessions the CLIs have deleted live on in the backup; a live copy always wins.
      const live = new Set(tasks.map((t) => t.id));
      claudeDirs(join(this.backupRoot, 'claude'), true, live);
      codexDirs(join(this.backupRoot, 'codex'), () => true, live);
      for (const task of [
        ...this.geminiTasks(join(this.backupRoot, 'gemini')),
        ...this.grokTasks(join(this.backupRoot, 'grok')),
        ...this.kimiTasks(join(this.backupRoot, 'kimi')),
        ...this.kimiLegacyTasks(join(this.backupRoot, 'kimi-legacy')),
      ]) {
        if (!live.has(task.id)) {
          tasks.push({ ...task, archived: true, preserved: true });
          live.add(task.id);
        }
      }
    }
    return tasks;
  }

  claudeTask(projectDir: string, sessionId: string, root = this.claudeRoot, archived = false): SessionTask | null {
    const mainPath = join(root, projectDir, `${sessionId}.jsonl`);
    if (!existsSync(mainPath)) return null;
    const subagents: SessionFile[] = [];
    const addAgents = (dir: string) => {
      for (const file of readdirSync(dir)) {
        if (!file.startsWith('agent-') || !file.endsWith('.jsonl')) continue;
        const agentId = file.slice('agent-'.length, -'.jsonl'.length);
        const metaPath = join(dir, `agent-${agentId}.meta.json`);
        subagents.push({ agentId, path: join(dir, file), metaPath: existsSync(metaPath) ? metaPath : null });
      }
    };
    const subDir = join(root, projectDir, sessionId, 'subagents');
    if (existsSync(subDir)) {
      addAgents(subDir);
      // Agents a workflow ran: subagents/workflows/<run>/agent-*.jsonl, counted with the conversation that ran it.
      const runs = join(subDir, 'workflows');
      if (existsSync(runs)) for (const run of readdirSync(runs, { withFileTypes: true })) if (run.isDirectory()) addAgents(join(runs, run.name));
    }
    return {
      key: `claude-code:${sessionId}`,
      source: 'claude-code',
      id: sessionId,
      mainPath,
      subagents,
      archived,
      fallbackCwd: projectDir.replace(/-/g, '/'),
    };
  }

  /** `~/.gemini/tmp/<project>/chats/session-*.jsonl` (or the same layout inside the backup) */
  geminiTasks(root = this.geminiRoot): SessionTask[] {
    const out: SessionTask[] = [];
    if (!existsSync(root)) return out;
    for (const dir of readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const chats = join(root, dir.name, 'chats');
      if (!existsSync(chats)) continue;
      for (const file of readdirSync(chats)) if (/^session-.*\.jsonl$/.test(file)) out.push(this.geminiTask(join(chats, file)));
    }
    return out;
  }

  geminiTask(path: string): SessionTask {
    return { key: `gemini:${path}`, source: 'gemini', id: basename(path, '.jsonl'), mainPath: path, subagents: [], archived: false, fallbackCwd: geminiProjectRoot(path) };
  }

  /** `~/.grok/sessions/<encoded cwd>/<session id>/updates.jsonl` (or the same layout inside the backup) */
  grokTasks(root = this.grokRoot): SessionTask[] {
    const out: SessionTask[] = [];
    if (!existsSync(root)) return out;
    for (const cwdDir of readdirSync(root, { withFileTypes: true })) {
      if (!cwdDir.isDirectory()) continue;
      for (const id of readdirSync(join(root, cwdDir.name))) {
        const updates = join(root, cwdDir.name, id, 'updates.jsonl');
        if (existsSync(updates)) out.push(this.grokTask(updates));
      }
    }
    return out;
  }

  grokTask(path: string): SessionTask {
    const id = basename(dirname(path));
    const cwd = grokSessionInfo(path)?.info?.cwd;
    let fallback: string | null = null;
    try {
      fallback = typeof cwd === 'string' ? cwd : decodeURIComponent(basename(dirname(dirname(path))));
    } catch {
      fallback = null;
    }
    return { key: `grok:${id}`, source: 'grok', id, mainPath: path, subagents: [], archived: false, fallbackCwd: fallback };
  }

  /** `~/.kimi-code/sessions/<workspace>/<session>/agents/main/wire.jsonl` */
  kimiTasks(root = this.kimiRoot): SessionTask[] {
    const out: SessionTask[] = [];
    if (!existsSync(root)) return out;
    for (const workspace of readdirSync(root, { withFileTypes: true })) {
      if (!workspace.isDirectory()) continue;
      for (const session of readdirSync(join(root, workspace.name), { withFileTypes: true })) {
        if (!session.isDirectory()) continue;
        const wire = join(root, workspace.name, session.name, 'agents', 'main', 'wire.jsonl');
        if (existsSync(wire)) out.push(this.kimiTask(wire));
      }
    }
    return out;
  }

  /** `~/.kimi/sessions/<workspace hash>/<session>/wire.jsonl` from the legacy CLI. */
  kimiLegacyTasks(root = this.kimiLegacyRoot): SessionTask[] {
    const out: SessionTask[] = [];
    if (!existsSync(root)) return out;
    for (const workspace of readdirSync(root, { withFileTypes: true })) {
      if (!workspace.isDirectory()) continue;
      for (const session of readdirSync(join(root, workspace.name), { withFileTypes: true })) {
        if (!session.isDirectory()) continue;
        const wire = join(root, workspace.name, session.name, 'wire.jsonl');
        if (existsSync(wire)) out.push(this.kimiTask(wire));
      }
    }
    return out;
  }

  kimiTask(path: string): SessionTask {
    const info = kimiSessionInfo(path);
    const id = kimiSessionId(path);
    const state = join(kimiSessionDir(path), 'state.json');
    return {
      key: `kimi:${id}`,
      source: 'kimi',
      id,
      mainPath: path,
      metaPath: existsSync(state) ? state : null,
      subagents: [],
      archived: info?.archived === true,
      fallbackCwd: typeof info?.cwd === 'string' ? info.cwd : null,
    };
  }

  codexTask(path: string, archived: boolean): SessionTask {
    const id = basename(path, '.jsonl').slice(-36);
    return { key: `codex:${path}`, source: 'codex', id, mainPath: path, subagents: [], archived, fallbackCwd: null };
  }

  // ---------- indexing ----------

  indexAll(onProgress?: (p: IndexProgress) => void): { indexed: number; skipped: number; removed: number } {
    onProgress?.({ phase: 'scanning', done: 0, total: 0 });
    const tasks = this.discover();
    const known = new Map<string, { sessionId: string; mtime: number; size: number }>();
    for (const row of this.stmt.knownFiles!.all() as Array<{ path: string; session_id: string; mtime: number; size: number }>) {
      known.set(row.path, { sessionId: row.session_id, mtime: row.mtime, size: row.size });
    }
    const seen = new Set<string>();
    let indexed = 0;
    let skipped = 0;
    tasks.forEach((task, i) => {
      const knownId = known.get(task.mainPath)?.sessionId;
      if (knownId && this.isUnchanged(task, known)) {
        seen.add(knownId);
        skipped++;
      } else {
        try {
          const id = this.indexSession(task);
          if (id) seen.add(id);
          indexed++;
        } catch (error) {
          this.onError(error, task.mainPath);
          if (knownId) seen.add(knownId);
        }
      }
      if (onProgress && (i % 10 === 0 || i === tasks.length - 1)) onProgress({ phase: 'indexing', done: i + 1, total: tasks.length });
    });
    let removed = 0;
    for (const { id } of this.stmt.sessionIds!.all() as Array<{ id: string }>) {
      if (!seen.has(id)) {
        this.removeSession(id);
        removed++;
      }
    }
    this.saveProgress();
    onProgress?.({ phase: 'ready', done: tasks.length, total: tasks.length });
    return { indexed, skipped, removed };
  }

  private isUnchanged(task: SessionTask, known: Map<string, { mtime: number; size: number }>): boolean {
    const paths = [task.mainPath, ...(task.metaPath ? [task.metaPath] : []), ...task.subagents.flatMap((s) => (s.metaPath ? [s.path, s.metaPath] : [s.path]))];
    return paths.every((path) => {
      const k = known.get(path);
      if (!k) return false;
      const st = statSync(path, { throwIfNoEntry: false });
      return !!st && Math.trunc(st.mtimeMs) === k.mtime && st.size === k.size;
    });
  }

  private parseFile(path: string, source: Source, metaPath: string | null = null): ParsedFile {
    const st = statSync(path);
    const mtime = Math.trunc(st.mtimeMs);
    const cached = this.cache.get(path);
    // indexAll checks Kimi's state.json too; a watcher can ask for a state-only refresh directly.
    if (!metaPath && cached && cached.mtime === mtime && cached.size === st.size) return { ...cached, changed: false };
    if (source === 'claude-code' || source === 'codex') {
      // A live transcript only grows: read what was appended, not the whole file again (after a restart,
      // from where the last launch left it).
      const grew = !!cached?.progress && cached.ino === st.ino && st.size > cached.size;
      const saved = cached ? undefined : this.savedProgress(path, source, st, mtime);
      // Not touched since the last launch: its totals as they were, nothing to read.
      if (saved?.same) {
        const summary = { ...saved.progress.summary, rows: [] };
        this.cache.set(path, { summary, mtime, size: st.size, changed: false, progress: saved.progress, ino: st.ino });
        return { summary, mtime, size: st.size, changed: false };
      }
      const from = grew ? cached!.progress : saved?.progress;
      const progress = source === 'codex' ? readCodexFile(path, from as CodexProgress | undefined) : readClaudeFile(path, from as ClaudeProgress | undefined);
      const summary = progress.summary;
      // A Codex rollout can need reading whole again (see readCodexFile): its rows then replace the stored ones.
      const appended = !!from && progress.from > 0;
      const parsed = { summary: { ...summary }, mtime, size: st.size, changed: true, appended, from: progress.from };
      summary.rows = [];
      this.cache.set(path, { summary, mtime, size: st.size, changed: false, progress, ino: st.ino });
      if (st.size >= this.saveStateBytes) this.unsaved.add(path);
      return parsed;
    }
    const summary =
      source === 'gemini'
        ? parseGeminiFile(path).summary
        : source === 'kimi'
          ? parseKimiFile(path).summary
          : parseGrokFile(path).summary;
    const parsed = { summary, mtime, size: st.size, changed: true };
    // Rows are written to the database; the cache keeps only what the agent tree needs.
    this.cache.set(path, { ...parsed, summary: { ...summary, rows: [] } });
    return parsed;
  }

  /** Where the last launch left a transcript that only grew since (`same`: untouched since). */
  private savedProgress(path: string, source: Source, st: { ino: number; size: number }, mtime: number): { progress: ClaudeProgress | CodexProgress; same: boolean } | undefined {
    const row = this.stmt.readState!.get(path) as { ino: number; mtime: number; size: number; state: string } | undefined;
    if (!row || row.ino !== st.ino || st.size < row.size) return undefined;
    const same = st.size === row.size;
    if (same && mtime !== row.mtime) return undefined;
    const saved = loadReadState(row.state);
    return saved && saved.kind === (source === 'codex' ? 'codex' : 'claude') && saved.progress.resumeAt <= st.size ? { progress: saved.progress, same } : undefined;
  }

  /** Saves where the big transcripts read lately were left, so the next launch reads only what's appended. */
  saveProgress(): void {
    if (!this.unsaved.size) return;
    this.db.exec('BEGIN');
    try {
      for (const path of this.unsaved) {
        const c = this.cache.get(path);
        if (!c?.progress || c.ino == null) continue;
        const state = 'replies' in c.progress ? saveReadState({ kind: 'claude', progress: c.progress }) : saveReadState({ kind: 'codex', progress: c.progress });
        this.stmt.saveState!.run(path, c.ino, c.mtime, c.size, state);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      this.onError(error, 'read state');
    }
    this.unsaved.clear();
  }

  /** Re-indexes one conversation (main transcript + subagents). Returns the session id. */
  indexSession(task: SessionTask): string | null {
    const now = this.now();
    const main = this.parseFile(task.mainPath, task.source, task.metaPath);
    const subs = task.subagents.map((f) => ({ file: f, parsed: this.parseFile(f.path, 'claude-code'), meta: readMeta(f.metaPath) }));
    const summaries = new Map<string, FileSummary>([['main', main.summary]]);
    for (const s of subs) summaries.set(s.file.agentId, s.parsed.summary);

    const m = main.summary;
    const sessionId = task.source === 'claude-code' || task.source === 'grok' || task.source === 'kimi' ? task.id : (m.sessionId ?? task.id);
    const title = m.customTitle ?? m.aiTitle ?? m.firstPrompt ?? m.firstReply ?? '(untitled)';
    const mainRecent = now - main.mtime < RECENT_MS;
    const mainStatus: AgentStatus =
      task.source === 'claude-code'
        ? mainRecent && m.lastStopReason !== 'end_turn' ? 'running' : 'idle'
        : mainRecent && !m.finished ? 'running' : 'idle';

    const agents: AgentRow[] = [
      {
        id: 'main',
        parentId: null,
        toolUseId: null,
        type: task.source === 'claude-code' ? 'main' : task.source,
        description: title,
        depth: 0,
        model: m.models.at(-1) ?? null,
        isFork: false,
        worktreePath: null,
        worktreeBranch: null,
        status: mainStatus,
        startedTs: m.firstTs,
        endedTs: m.lastTs,
        toolCalls: m.toolCalls,
        inputTokens: promptTokens(m),
        outputTokens: m.usage.output,
        costUsd: m.costUsd,
        filePath: task.mainPath,
        fileMtime: main.mtime,
      },
    ];
    const depthOf = new Map<string, number>([['main', 0]]);
    const pending = [...subs];
    // Parents are resolved before children so nested depths are correct.
    for (let guard = 0; pending.length > 0 && guard < subs.length + 1; guard++) {
      for (let i = 0; i < pending.length; i++) {
        const s = pending[i]!;
        const parentId = s.meta.parentAgentId && summaries.has(s.meta.parentAgentId) ? s.meta.parentAgentId : 'main';
        if (!depthOf.has(parentId) && guard < subs.length) continue;
        pending.splice(i--, 1);
        const own = s.parsed.summary;
        const parent = summaries.get(parentId);
        const spawn = s.meta.toolUseId ? parent?.spawns[s.meta.toolUseId] : undefined;
        const depth = s.meta.spawnDepth ?? (depthOf.get(parentId) ?? 0) + 1;
        depthOf.set(s.file.agentId, depth);
        agents.push({
          id: s.file.agentId,
          parentId,
          toolUseId: s.meta.toolUseId ?? null,
          type: s.meta.agentType ?? spawn?.type ?? 'agent',
          description: s.meta.description || spawn?.description || own.firstPrompt || s.file.agentId,
          depth,
          model: s.meta.model ?? own.models.at(-1) ?? null,
          isFork: s.meta.isFork === true,
          worktreePath: s.meta.worktreePath ?? null,
          worktreeBranch: s.meta.worktreeBranch ?? null,
          status: subagentStatus(parent, m, s.meta, own, s.parsed.mtime, now),
          startedTs: own.firstTs,
          endedTs: own.lastTs,
          toolCalls: own.toolCalls,
          inputTokens: promptTokens(own),
          outputTokens: own.usage.output,
          costUsd: own.costUsd,
          filePath: s.file.path,
          fileMtime: s.parsed.mtime,
        });
      }
    }

    const all = [m, ...subs.map((s) => s.parsed.summary)];
    const sum = (f: (s: FileSummary) => number) => all.reduce((acc, s) => acc + f(s), 0);
    const costs = all.map((s) => s.costUsd).filter((c): c is number => c != null);
    const firstTs = Math.min(...all.map((s) => s.firstTs ?? Infinity));
    const lastTs = Math.max(...all.map((s) => s.lastTs ?? -Infinity));
    const models = [...new Set(all.flatMap((s) => s.models))];
    const cwd = projectCwd(m.cwd ?? task.fallbackCwd ?? '(unknown)');

    this.db.exec('BEGIN');
    try {
      const { id: projectId } = this.stmt.project!.get(cwd, basename(cwd) || cwd) as { id: number };
      this.stmt.session!.run(
        sessionId, task.source, projectId, task.mainPath, title,
        Number.isFinite(firstTs) ? firstTs : null, Number.isFinite(lastTs) ? lastTs : null,
        m.userTurns + m.assistantMessages, JSON.stringify(models), m.gitBranch, m.cliVersion,
        sum((s) => s.usage.input), sum((s) => s.usage.output), sum((s) => s.usage.cacheRead),
        sum((s) => s.usage.cacheWrite5m + s.usage.cacheWrite1h),
        costs.length ? costs.reduce((a, b) => a + b, 0) : null, task.preserved ? 2 : task.archived ? 1 : 0, m.userTurns > 0 ? 1 : 0,
        m.contextTokens ?? 0, m.contextWindow ?? null,
        JSON.stringify([...new Set([m, ...subs.map((x) => x.parsed.summary)].flatMap((f) => [...(f.editedFiles ?? [])]))].slice(0, 500)),
      );
      this.stmt.deleteAgents!.run(sessionId);
      for (const a of agents) {
        this.stmt.agent!.run(
          sessionId, a.id, a.parentId, a.toolUseId, a.type, a.description, a.depth, a.model, a.isFork ? 1 : 0,
          a.worktreePath, a.worktreeBranch, a.status, a.startedTs, a.endedTs, a.toolCalls, a.inputTokens,
          a.outputTokens, a.costUsd, a.filePath, a.fileMtime,
        );
      }
      const files: Array<{ agentId: string; path: string; parsed: ParsedFile; metaPath: string | null }> = [
        { agentId: 'main', path: task.mainPath, parsed: main, metaPath: task.metaPath ?? null },
        ...subs.map((s) => ({ agentId: s.file.agentId, path: s.file.path, parsed: s.parsed, metaPath: s.file.metaPath })),
      ];
      for (const f of files) {
        if (f.parsed.changed) {
          if (!f.parsed.appended) this.stmt.deleteMessages!.run(sessionId, f.agentId);
          else this.stmt.trimMessages!.run(sessionId, f.agentId, f.parsed.from ?? 0);
          for (const r of f.parsed.summary.rows) {
            this.stmt.message!.run(sessionId, f.agentId, r.key, r.role, r.ts, r.offset, r.length, r.text);
          }
        }
        this.stmt.file!.run(f.path, sessionId, f.agentId, f.parsed.mtime, f.parsed.size);
        if (f.metaPath) {
          const st = statSync(f.metaPath, { throwIfNoEntry: false });
          if (st) this.stmt.file!.run(f.metaPath, sessionId, f.agentId, Math.trunc(st.mtimeMs), st.size);
        }
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      // What was read this time never reached the database: next time these files are read whole.
      for (const path of [task.mainPath, ...task.subagents.map((f) => f.path)]) this.cache.delete(path);
      throw error;
    }
    return sessionId;
  }

  removeSession(sessionId: string): void {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM message WHERE session_id = ?').run(sessionId);
      this.db.prepare('DELETE FROM agent WHERE session_id = ?').run(sessionId);
      this.db.prepare('DELETE FROM read_state WHERE path IN (SELECT path FROM indexed_file WHERE session_id = ?)').run(sessionId);
      this.db.prepare('DELETE FROM indexed_file WHERE session_id = ?').run(sessionId);
      this.db.prepare('DELETE FROM session WHERE id = ?').run(sessionId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // ---------- live updates ----------

  /** `source`: the CLI that wrote (its usage may have changed too). */
  watch(onChange: (sessionIds: string[], source: string) => void, debounceMs = 800, codexPollMs = 2000): void {
    const schedule = (task: SessionTask) => {
      // A streaming Codex rollout can be written several times a second. A trailing debounce
      // would postpone indexing until it stopped: coalesce writes within a bounded window.
      if (this.timers.has(task.key)) return;
      this.timers.set(
        task.key,
        setTimeout(() => {
          this.timers.delete(task.key);
          try {
            const id = this.indexSession(task);
            if (id) onChange([id], task.source);
          } catch (error) {
            this.onError(error, task.mainPath);
          }
        }, debounceMs),
      );
    };
    if (existsSync(this.claudeRoot)) {
      this.watchers.push(
        watch(this.claudeRoot, { recursive: true }, (_event, filename) => {
          if (!filename) return;
          const parts = filename.toString().split(sep);
          let task: SessionTask | null = null;
          if (parts.length === 2 && parts[1]!.endsWith('.jsonl')) {
            const id = basename(parts[1]!, '.jsonl');
            // Deleted by Claude Code (e.g. its 30-day cleanup): keep showing the backup copy.
            const kept = this.backupRoot ? this.claudeTask(parts[0]!, id, join(this.backupRoot, 'claude'), true) : null;
            task = this.claudeTask(parts[0]!, id) ?? (kept && { ...kept, preserved: true });
          }
          else if (parts.length >= 4 && parts[2] === 'subagents') task = this.claudeTask(parts[0]!, parts[1]!);
          if (task) schedule(task);
        }),
      );
    }
    if (existsSync(this.geminiRoot)) {
      this.watchers.push(
        watch(this.geminiRoot, { recursive: true }, (_event, filename) => {
          const f = filename?.toString();
          if (!f || !/chats[\\/]session-.*\.jsonl$/.test(f)) return;
          const path = join(this.geminiRoot, f);
          const kept = this.backupRoot ? join(this.backupRoot, 'gemini', f) : null;
          if (existsSync(path)) schedule(this.geminiTask(path));
          else if (kept && existsSync(kept)) schedule({ ...this.geminiTask(kept), archived: true, preserved: true });
        }),
      );
    }
    if (existsSync(this.grokRoot)) {
      this.watchers.push(
        watch(this.grokRoot, { recursive: true }, (_event, filename) => {
          const f = filename?.toString();
          if (!f || !f.endsWith('updates.jsonl')) return;
          const path = join(this.grokRoot, f);
          const kept = this.backupRoot ? join(this.backupRoot, 'grok', f) : null;
          if (existsSync(path)) schedule(this.grokTask(path));
          else if (kept && existsSync(kept)) schedule({ ...this.grokTask(kept), archived: true, preserved: true });
        }),
      );
    }
    const watchKimi = (root: string, backupName: string, legacy: boolean) => {
      if (!existsSync(root)) return;
      this.watchers.push(
        watch(root, { recursive: true }, (_event, filename) => {
          const f = filename?.toString();
          if (!f) return;
          const isWire = legacy ? /(^|[\\/])wire\.jsonl$/.test(f) : /agents[\\/]main[\\/]wire\.jsonl$/.test(f);
          const isState = !legacy && /(^|[\\/])session_[^\\/]+[\\/]state\.json$/.test(f);
          if (!isWire && !isState) return;
          const asWire = (base: string) => {
            const path = join(base, f);
            return isState ? join(dirname(path), 'agents', 'main', 'wire.jsonl') : path;
          };
          const path = asWire(root);
          const kept = this.backupRoot ? asWire(join(this.backupRoot, backupName)) : null;
          if (existsSync(path)) schedule(this.kimiTask(path));
          else if (kept && existsSync(kept)) schedule({ ...this.kimiTask(kept), archived: true, preserved: true });
        }),
      );
    };
    watchKimi(this.kimiRoot, 'kimi', false);
    watchKimi(this.kimiLegacyRoot, 'kimi-legacy', true);
    for (const base of ['sessions', 'archived_sessions']) {
      const root = join(this.codexRoot, base);
      if (!existsSync(root)) continue;
      this.watchers.push(
        watch(root, { recursive: true }, (_event, filename) => {
          if (!filename || !/rollout-.*\.jsonl$/.test(filename.toString())) return;
          const path = join(root, filename.toString());
          if (existsSync(path)) schedule(this.codexTask(path, base === 'archived_sessions'));
        }),
      );
    }
    // Some desktop/session writers don't deliver recursive fs.watch notifications on macOS.
    // Stat only: unchanged rollouts are never parsed again. This also discovers new date folders
    // and roots created after the IDE starts, without needing a restart. Every poll stats the files
    // written lately and lists where new sessions appear; every FULL_POLL-th one stats them all.
    const seen = new Map<string, string>();
    /** When each file was last seen changing: these are stat'ed on every poll. */
    const hot = new Map<string, number>();
    const started = this.now();
    for (const row of this.stmt.knownFiles!.all() as Array<{ path: string; mtime: number; size: number }>) {
      seen.set(row.path, `${row.mtime}:${row.size}`);
      if (started - row.mtime < HOT_MS) hot.set(row.path, row.mtime);
    }
    /** Stats `path`: null when it doesn't exist, else whether it changed since the last look. */
    const look = (path: string): { mtime: number; size: number; changed: boolean } | null => {
      const st = statSync(path, { throwIfNoEntry: false });
      if (!st) return null;
      const mtime = Math.trunc(st.mtimeMs);
      const stamp = `${mtime}:${st.size}`;
      if (seen.get(path) === stamp) return { mtime, size: st.size, changed: false };
      seen.set(path, stamp);
      hot.set(path, this.now());
      return { mtime, size: st.size, changed: true };
    };
    /** A folder's entries, listed again only once its own time changed (an entry came or went). */
    const listings = new Map<string, { mtime: number; entries: Dirent[] }>();
    const list: Lister = (dir) => {
      const st = statSync(dir, { throwIfNoEntry: false });
      if (!st) return [];
      const known = listings.get(dir);
      if (known?.mtime === st.mtimeMs) return known.entries;
      const entries = readdirSync(dir, { withFileTypes: true });
      listings.set(dir, { mtime: st.mtimeMs, entries });
      return entries;
    };
    let polls = 0;
    const poll = setInterval(() => {
      const full = polls++ % FULL_POLL === 0;
      const now = this.now();
      for (const [path, at] of hot) if (now - at >= HOT_MS) hot.delete(path);
      const hotUnder = (root: string) => [...hot.keys()].filter((path) => path.startsWith(root + sep));
      for (const base of ['sessions', 'archived_sessions']) {
        const root = join(this.codexRoot, base);
        if (!existsSync(root)) continue;
        try {
          for (const path of full ? walkRollouts(root, list) : [...newestRollouts(root, list), ...hotUnder(root)]) {
            const file = look(path);
            if (!file?.changed) continue;
            const cached = this.cache.get(path);
            if (cached?.mtime === file.mtime && cached.size === file.size) continue;
            schedule(this.codexTask(path, base === 'archived_sessions'));
          }
        } catch (error) {
          this.onError(error, root);
        }
      }
      try {
        // Kimi's folders are listed (cheap); its files are only read for a session that changed.
        let currentIds: Set<string> | null = null;
        for (const legacy of [false, true]) {
          for (const { wire, state } of kimiFiles(legacy ? this.kimiLegacyRoot : this.kimiRoot, legacy, list)) {
            if (!full && seen.has(wire) && !hot.has(wire) && !hot.has(state)) continue;
            const main = look(wire);
            if (!main) continue;
            if (!look(state)?.changed && !main.changed) continue;
            const task = this.kimiTask(wire);
            // A session migrated from ~/.kimi to ~/.kimi-code is one conversation, not two.
            if (legacy && (currentIds ??= new Set(this.kimiTasks().map((t) => t.id))).has(task.id)) continue;
            schedule(task);
          }
        }
      } catch (error) {
        this.onError(error, this.kimiRoot);
      }
    }, codexPollMs);
    poll.unref();
    this.pollers.push(poll);
    const save = setInterval(() => this.saveProgress(), SAVE_STATE_MS);
    save.unref();
    this.pollers.push(save);
  }

  close(): void {
    for (const w of this.watchers) w.close();
    for (const t of this.timers.values()) clearTimeout(t);
    for (const p of this.pollers) clearInterval(p);
    this.saveProgress();
    this.db.close();
  }
}

type Lister = (dir: string) => Dirent[];
const readFolder: Lister = (dir) => readdirSync(dir, { withFileTypes: true });

/** Rollouts where new ones are written: loose in `dir`, and in its newest two bottom folders (sessions/YYYY/MM/DD). */
function newestRollouts(dir: string, list: Lister = readFolder): string[] {
  const out: string[] = [];
  let leaves = 2;
  const visit = (at: string) => {
    const entries = list(at);
    for (const e of entries) if (!e.isDirectory() && e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) out.push(join(at, e.name));
    const folders = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort().reverse();
    if (!folders.length) leaves--;
    for (const name of folders) {
      if (leaves <= 0) return;
      visit(join(at, name));
    }
  };
  visit(dir);
  return out;
}

/** Kimi's session files (as kimiTasks finds them), by listing folders only. */
function kimiFiles(root: string, legacy: boolean, list: Lister = readFolder): Array<{ wire: string; state: string }> {
  const out: Array<{ wire: string; state: string }> = [];
  if (!existsSync(root)) return out;
  for (const workspace of list(root)) {
    if (!workspace.isDirectory()) continue;
    for (const session of list(join(root, workspace.name))) {
      if (!session.isDirectory()) continue;
      const dir = join(root, workspace.name, session.name);
      out.push({ wire: legacy ? join(dir, 'wire.jsonl') : join(dir, 'agents', 'main', 'wire.jsonl'), state: join(dir, 'state.json') });
    }
  }
  return out;
}

function* walkRollouts(dir: string, list: Lister = readFolder): Generator<string> {
  for (const entry of list(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walkRollouts(path, list);
    else if (entry.name.startsWith('rollout-') && entry.name.endsWith('.jsonl')) yield path;
  }
}
