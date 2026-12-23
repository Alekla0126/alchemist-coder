import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { browsableRoot } from './workspace';

/** A file or folder to open: from `alchemist path[:line[:column]]`, Finder's Open With or the Dock. */
export interface OpenRequest {
  path: string;
  line?: number;
  column?: number;
}

/** Where a request opens: the project folder, and the file in it (none for a folder). */
export interface OpenPlace {
  cwd: string;
  file: string | null;
  line?: number;
  column?: number;
}

const realOrNull = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};
const within = (path: string, root: string) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

/** The `--open=` arguments the `alchemist` script passes (absolute paths, maybe with `:line[:column]`). */
export function openRequests(argv: readonly string[]): OpenRequest[] {
  return argv.filter((a) => a.startsWith('--open=')).map((a) => parseRequest(a.slice(7))).filter((r): r is OpenRequest => !!r);
}

export function parseRequest(text: string): OpenRequest | null {
  if (!isAbsolute(text) || text.includes('\0')) return null;
  if (existsSync(text)) return { path: text };
  const line = /^(.+):(\d+)$/.exec(text);
  if (line && existsSync(line[1]!)) return { path: line[1]!, line: Number(line[2]) };
  const column = /^(.+):(\d+):(\d+)$/.exec(text);
  if (column && existsSync(column[1]!)) return { path: column[1]!, line: Number(column[2]), column: Number(column[3]) };
  return { path: text };
}

/**
 * A folder opens as its own project. A file opens in the innermost project you have that holds it,
 * else in its git repository, else in its folder. Throws when that folder is one the app never opens
 * (home, system folders) or the path is gone.
 */
export function openPlace(request: OpenRequest, projects: readonly string[]): OpenPlace {
  const real = realOrNull(request.path);
  if (!real) throw new OpenError('missing', request.path);
  const folder = statSync(real).isDirectory();
  const at = { ...(request.line ? { line: request.line } : {}), ...(request.column ? { column: request.column } : {}) };
  if (folder) {
    if (!browsableRoot(real)) throw new OpenError('outside', real);
    return { cwd: real, file: null };
  }
  const known = projects
    .map(realOrNull)
    .filter((root): root is string => !!root && within(real, root) && browsableRoot(root))
    .sort((a, b) => b.length - a.length);
  if (known[0]) return { cwd: known[0], file: real, ...at };
  for (let dir = dirname(real); dir !== dirname(dir); dir = dirname(dir)) {
    if (existsSync(join(dir, '.git')) && browsableRoot(dir)) return { cwd: dir, file: real, ...at };
  }
  if (!browsableRoot(dirname(real))) throw new OpenError('outside', real);
  return { cwd: dirname(real), file: real, ...at };
}

export class OpenError extends Error {
  constructor(
    readonly reason: 'missing' | 'outside',
    readonly path: string,
  ) {
    super(`${reason}: ${path}`);
  }
}
