import type { ClaudeProgress } from './claude.ts';
import type { CodexProgress } from './codex.ts';

/** Where a Claude or Codex transcript was left, as kept between launches (read_state). */
export type ReadProgress = { kind: 'claude'; progress: ClaudeProgress } | { kind: 'codex'; progress: CodexProgress };

/** Bumped whenever the readers change what they keep: a state of another version means reading the file whole. */
const VERSION = 1;
const SET = '\u0000set';
const MAP = '\u0000map';

export function saveReadState(state: ReadProgress): string {
  const { progress } = state;
  return JSON.stringify({ v: VERSION, kind: state.kind, progress: { ...progress, summary: { ...progress.summary, rows: [] } } }, (_key, value: unknown) =>
    value instanceof Set ? { [SET]: [...value] } : value instanceof Map ? { [MAP]: [...value] } : value,
  );
}

/** Null for anything that isn't a saved state of this version. */
export function loadReadState(json: string): ReadProgress | null {
  try {
    const o = JSON.parse(json, (_key, value: unknown) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
      const v = value as Record<string, unknown>;
      if (Array.isArray(v[SET])) return new Set(v[SET] as unknown[]);
      if (Array.isArray(v[MAP])) return new Map(v[MAP] as Array<[unknown, unknown]>);
      return value;
    }) as { v?: number; kind?: string; progress?: { summary?: { rows?: unknown } } };
    if (o?.v !== VERSION || (o.kind !== 'claude' && o.kind !== 'codex') || !o.progress?.summary) return null;
    return o as ReadProgress;
  } catch {
    return null;
  }
}
