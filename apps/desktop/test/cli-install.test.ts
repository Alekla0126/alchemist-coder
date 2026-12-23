import { mkdirSync, mkdtempSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CliTaken, installCli } from '../src/main/cli-install';

function home() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ac-cli-')));
  writeFileSync(join(dir, 'alchemist-script'), '#!/bin/sh\n');
  return dir;
}

describe('installing the alchemist command', () => {
  it('links it in ~/.local/bin when that folder is on the PATH', async () => {
    const h = home();
    mkdirSync(join(h, '.local', 'bin'), { recursive: true });
    const done = await installCli(join(h, 'alchemist-script'), { home: h, path: [join(h, '.local', 'bin'), '/usr/bin'].join(delimiter), platform: 'linux' });
    expect(done).toEqual({ link: join(h, '.local', 'bin', 'alchemist'), onPath: true });
    expect(readlinkSync(done.link)).toBe(join(h, 'alchemist-script'));
  });

  it('points an older link at this copy, and never replaces a command of something else', async () => {
    const h = home();
    const bin = join(h, '.local', 'bin');
    mkdirSync(bin, { recursive: true });
    symlinkSync('/old/Alchemist Coder.app/Contents/Resources/bin/alchemist', join(bin, 'alchemist'));
    const options = { home: h, path: bin, platform: 'linux' as const };
    await installCli(join(h, 'alchemist-script'), options);
    expect(readlinkSync(join(bin, 'alchemist'))).toBe(join(h, 'alchemist-script'));
    const other = home();
    mkdirSync(join(other, '.local', 'bin'), { recursive: true });
    writeFileSync(join(other, '.local', 'bin', 'alchemist'), 'someone else');
    await expect(installCli(join(other, 'alchemist-script'), { ...options, home: other, path: join(other, '.local', 'bin') })).rejects.toBeInstanceOf(CliTaken);
  });

  it.skipIf(process.platform === 'win32')('asks an administrator for /usr/local/bin on macOS when nothing else on the PATH is writable', async () => {
    const h = home();
    const commands: string[] = [];
    const done = await installCli(join(h, 'alchemist-script'), { home: h, path: '/usr/local/bin:/usr/bin', platform: 'darwin', asAdmin: async (c) => void commands.push(c), writable: () => false });
    expect(done).toEqual({ link: '/usr/local/bin/alchemist', onPath: true });
    expect(commands).toEqual([`mkdir -p /usr/local/bin && ln -sfn '${join(h, 'alchemist-script')}' '/usr/local/bin/alchemist'`]);
  });

  it('falls back to ~/.local/bin, saying it is not on the PATH yet', async () => {
    const h = home();
    const done = await installCli(join(h, 'alchemist-script'), { home: h, path: '/usr/bin', platform: 'linux' });
    expect(done).toEqual({ link: join(h, '.local', 'bin', 'alchemist'), onPath: false });
  });
});
