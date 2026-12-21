import { existsSync, mkdirSync, readFileSync, appendFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { git } from './git';

const WORKTREES_DIR = join('.alchemist', 'worktrees');

export interface Worktree {
  path: string;
  branch: string;
}

export interface FileChange {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  added: number;
  removed: number;
  binary: boolean;
  /** A file other tools run on their own (git hooks, direnv, CI, editor tasks): review it closely. */
  autoRun: boolean;
}

const AUTO_RUN = [
  /^\.husky\//,
  /^\.git-?hooks\//,
  /^\.pre-commit-config\.ya?ml$/,
  /^\.?lefthook(-local)?\.(ya?ml|json|toml)$/,
  /^\.envrc$/,
  /^\.github\/workflows\//,
  /^\.vscode\/(tasks|settings|launch)\.json$/,
  /(^|\/)\.gitattributes$/,
];
/** Whether tools run `path` without being asked (see FileChange.autoRun). */
export const runsOnItsOwn = (path: string) => AUTO_RUN.some((re) => re.test(path));

/** Keeps .alchemist/ out of `git status` without touching the project's .gitignore. */
async function excludeWorkspaceDir(root: string) {
  const common = (await git(root, ['rev-parse', '--git-common-dir'])).trim();
  const file = join(isAbsolute(common) ? common : join(root, common), 'info', 'exclude');
  mkdirSync(join(file, '..'), { recursive: true });
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (!current.split('\n').some((l) => l.trim() === '/.alchemist/' || l.trim() === '.alchemist/')) {
    appendFileSync(file, `${current && !current.endsWith('\n') ? '\n' : ''}# Alchemist Coder worktrees\n/.alchemist/\n`);
  }
}

/** A new branch and worktree at `base`, for a copy of the project a bot works in on its own. */
export async function createWorktree(root: string, ownerId: string, memberKey: string, base: string): Promise<Worktree> {
  const path = join(root, WORKTREES_DIR, ownerId, memberKey);
  const branch = `alchemist/${ownerId}/${memberKey}`;
  await excludeWorkspaceDir(root);
  mkdirSync(join(path, '..'), { recursive: true });
  await git(root, ['worktree', 'add', '-b', branch, path, base]);
  return { path, branch };
}

/** Everything changed in the worktree since `base`, including new files (staged in its own worktree). */
export async function listChanges(worktree: string, base: string): Promise<FileChange[]> {
  await git(worktree, ['add', '-A']);
  const [numstat, names] = await Promise.all([
    git(worktree, ['diff', '--cached', '--numstat', '-z', '-M', base]),
    git(worktree, ['diff', '--cached', '--name-status', '-z', '-M', base]),
  ]);
  const status = new Map<string, FileChange['status']>();
  const parts = names.split('\0');
  for (let i = 0; i < parts.length - 1; ) {
    const code = parts[i]!;
    if (code.startsWith('R')) {
      status.set(parts[i + 2]!, 'renamed');
      i += 3;
    } else {
      status.set(parts[i + 1]!, code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified');
      i += 2;
    }
  }
  const out: FileChange[] = [];
  const rows = numstat.split('\0');
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (!row) continue;
    const [a, r, file] = row.split('\t');
    // Renames print "a\tr\t" followed by the old and the new path as separate fields.
    const path = file ? file : (i += 2, rows[i]!);
    const binary = a === '-';
    out.push({ path, status: status.get(path) ?? 'modified', added: binary ? 0 : Number(a), removed: binary ? 0 : Number(r), binary, autoRun: runsOnItsOwn(path) });
  }
  return out.sort((x, y) => x.path.localeCompare(y.path));
}

/** Commits everything in the worktree; returns the new commit, or null when nothing changed. */
export async function commitAll(worktree: string, message: string): Promise<string | null> {
  await git(worktree, ['add', '-A']);
  const staged = await git(worktree, ['diff', '--cached', '--name-only']);
  if (!staged.trim()) return null;
  await git(worktree, [...(await identity(worktree)), 'commit', '--no-verify', '-q', '-m', message]);
  return (await git(worktree, ['rev-parse', 'HEAD'])).trim();
}

/** The user's git identity when they have one, otherwise a stand-in so commits never fail. */
async function identity(cwd: string): Promise<string[]> {
  const has = await git(cwd, ['config', 'user.email']).then((v) => !!v.trim(), () => false);
  return has ? [] : ['-c', 'user.name=Alchemist Coder', '-c', 'user.email=agents@alchemist.local'];
}
