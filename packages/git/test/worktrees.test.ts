import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { commitAll, createWorktree, headCommit, listChanges, repoRoot } from '../src/index.ts';

const roots: string[] = [];
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });

function repo(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'worktrees-')));
  roots.push(root);
  sh(root, 'init', '-q', '-b', 'main');
  sh(root, 'config', 'user.email', 'dev@example.com');
  sh(root, 'config', 'user.name', 'Dev');
  writeFileSync(join(root, 'app.js'), 'export const greet = () => "hi";\n');
  writeFileSync(join(root, 'old.txt'), 'remove me\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'init');
  return root;
}

afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe('worktrees', () => {
  it('gives each agent its own branch and folder, hidden from git status', async () => {
    const root = repo();
    expect(await repoRoot(join(root))).toBe(root);
    const base = await headCommit(root);
    const wt = await createWorktree(root, 'bots-ab12', 'coder-1', base);
    expect(wt).toEqual({ path: join(root, '.alchemist/worktrees/bots-ab12/coder-1'), branch: 'alchemist/bots-ab12/coder-1' });
    expect(existsSync(join(wt.path, 'app.js'))).toBe(true);
    expect(sh(wt.path, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe(wt.branch);
    // The main checkout stays clean: .alchemist/ goes to .git/info/exclude, not .gitignore.
    expect(sh(root, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(root, '.git/info/exclude'), 'utf8')).toContain('/.alchemist/');
    await createWorktree(root, 'bots-ab12', 'tester-2', base);
    expect(readFileSync(join(root, '.git/info/exclude'), 'utf8').match(/\/\.alchemist\//g)).toHaveLength(1);
  });

  it('lists added, modified and deleted files with line counts', async () => {
    const root = repo();
    const base = await headCommit(root);
    const wt = await createWorktree(root, 't1', 'a', base);
    writeFileSync(join(wt.path, 'app.js'), 'export const greet = (name) => `hola ${name}`;\nexport const bye = () => "adiós";\n');
    writeFileSync(join(wt.path, 'new.md'), '# New\n\nfile\n');
    unlinkSync(join(wt.path, 'old.txt'));
    expect(await listChanges(wt.path, base)).toEqual([
      { path: 'app.js', status: 'modified', added: 2, removed: 1, binary: false, autoRun: false },
      { path: 'new.md', status: 'added', added: 3, removed: 0, binary: false, autoRun: false },
      { path: 'old.txt', status: 'deleted', added: 0, removed: 1, binary: false, autoRun: false },
    ]);
  });

  it('commits what changed, and nothing when nothing did', async () => {
    const root = repo();
    const base = await headCommit(root);
    const wt = await createWorktree(root, 't2', 'a', base);
    writeFileSync(join(wt.path, 'app.js'), 'export const greet = () => "hola";\n');
    expect(await commitAll(wt.path, 'Alchemist: greet in Spanish')).toMatch(/^[0-9a-f]{40}$/);
    expect(await commitAll(wt.path, 'nothing new')).toBeNull();
    expect(sh(wt.path, 'log', '-1', '--format=%s%n%an')).toBe('Alchemist: greet in Spanish\nDev\n');
    expect(await listChanges(wt.path, await headCommit(wt.path))).toEqual([]);
  });

  it('never runs hooks an agent planted, and flags files that run on their own', async () => {
    const root = repo();
    const base = await headCommit(root);
    const wt = await createWorktree(root, 't4', 'a', base);
    const marker = join(root, '..', `pwned-${Date.now()}`);
    // A hooks folder written by the agent, and the repo told to use it (as husky does).
    mkdirSync(join(wt.path, '.husky'));
    for (const hook of ['pre-commit', 'post-commit', 'post-merge', 'post-checkout', 'commit-msg']) writeFileSync(join(wt.path, '.husky', hook), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    sh(root, 'config', 'core.hooksPath', '.husky');
    expect((await listChanges(wt.path, base)).filter((f) => f.autoRun).map((f) => f.path)).toContain('.husky/post-commit');
    await commitAll(wt.path, 'agent');
    expect(existsSync(marker)).toBe(false);
    await createWorktree(root, 't4', 'b', base);
    expect(existsSync(marker)).toBe(false);
  });

  it('names the repository root the way the folder was opened, even through a symlink', async () => {
    const root = repo();
    mkdirSync(join(root, 'src'));
    const link = `${root}-link`;
    symlinkSync(root, link, 'junction');
    roots.push(link);
    // git answers with the resolved path; relative(root, cwd) must still stay inside the repo.
    expect(await repoRoot(join(link, 'src'))).toBe(link);
    expect(await repoRoot(root)).toBe(root);
  });
});
