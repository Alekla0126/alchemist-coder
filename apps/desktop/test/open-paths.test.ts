import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OpenError, openPlace, openRequests, parseRequest } from '../src/main/open-paths';

const SCRIPT = join(import.meta.dirname, '../resources/bin/alchemist');

function tree() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ac-open-')));
  mkdirSync(join(root, 'repo', '.git'), { recursive: true });
  mkdirSync(join(root, 'repo', 'app', 'src'), { recursive: true });
  mkdirSync(join(root, 'loose'), { recursive: true });
  writeFileSync(join(root, 'repo', 'app', 'src', 'main.ts'), '');
  writeFileSync(join(root, 'loose', 'notes.md'), '');
  writeFileSync(join(root, 'loose', 'odd:3'), '');
  return root;
}

describe('opening paths from the alchemist command', () => {
  it('reads --open= arguments, with a line and column when the name with them is not a file', () => {
    const root = tree();
    const file = join(root, 'repo', 'app', 'src', 'main.ts');
    expect(openRequests(['/Applications/Alchemist Coder.app/Contents/MacOS/Alchemist Coder', '--allow-file-access', `--open=${file}:12:5`, `--open=${root}/loose`])).toEqual([
      { path: file, line: 12, column: 5 },
      { path: `${root}/loose` },
    ]);
    expect(parseRequest(`${root}/loose/odd:3`)).toEqual({ path: `${root}/loose/odd:3` });
    expect(parseRequest(`${root}/loose/odd:3:7`)).toEqual({ path: `${root}/loose/odd:3`, line: 7 });
    expect(parseRequest('relative/path.ts')).toBeNull();
  });

  it('opens a file in the innermost project that holds it, else its repository, else its folder', () => {
    const root = tree();
    const file = join(root, 'repo', 'app', 'src', 'main.ts');
    expect(openPlace({ path: file, line: 4 }, [join(root, 'repo'), join(root, 'repo', 'app')])).toEqual({ cwd: join(root, 'repo', 'app'), file, line: 4 });
    expect(openPlace({ path: file }, [])).toEqual({ cwd: join(root, 'repo'), file });
    expect(openPlace({ path: join(root, 'loose', 'notes.md') }, [])).toEqual({ cwd: join(root, 'loose'), file: join(root, 'loose', 'notes.md') });
    expect(openPlace({ path: join(root, 'loose') }, [])).toEqual({ cwd: join(root, 'loose'), file: null });
  });

  it.skipIf(process.platform === 'win32')('refuses what is gone, the home folder and system folders', () => {
    const root = tree();
    expect(() => openPlace({ path: join(root, 'nope.ts') }, [])).toThrow(OpenError);
    expect(() => openPlace({ path: '/usr' }, [])).toThrow(/outside/);
  });

  // The alchemist command is a shell script for macOS and Linux.
  it.skipIf(process.platform === 'win32')('the script turns its arguments into absolute --open= paths', () => {
    const root = tree();
    const run = (...args: string[]) => execFileSync('/bin/sh', [SCRIPT, ...args], { cwd: join(root, 'repo'), env: { ...process.env, ALCHEMIST_CLI_ECHO: '1' }, encoding: 'utf8' }).trim().split('\n');
    expect(run()).toEqual([`--open=${join(root, 'repo')}`]);
    expect(run('app/src/main.ts:3', '../loose')).toEqual([`--open=${join(root, 'repo', 'app', 'src', 'main.ts')}:3`, `--open=${join(root, 'loose')}`]);
    expect(() => run('missing.ts')).toThrow();
  });
});
