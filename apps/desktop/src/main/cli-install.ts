import { execFile } from 'node:child_process';
import { accessSync, constants, lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export const CLI_NAME = 'alchemist';

/** Where the link goes, best first: a folder you own and already on your PATH. */
export function cliCandidates(home: string, platform: NodeJS.Platform): string[] {
  return [join(home, '.local', 'bin'), ...(platform === 'darwin' ? ['/opt/homebrew/bin'] : []), '/usr/local/bin', join(home, 'bin')];
}

const writable = (dir: string) => {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

export interface CliInstall {
  link: string;
  /** The folder is on your PATH: `alchemist` works in a new terminal. */
  onPath: boolean;
}

/**
 * Links `alchemist` to the script inside this copy of the app, in the first writable folder of your
 * PATH among the usual ones. None writable: macOS asks for an administrator to use /usr/local/bin;
 * elsewhere it goes to ~/.local/bin, to add to the PATH. Never replaces a command that isn't a link.
 */
export async function installCli(
  script: string,
  options: { home: string; path: string; platform: NodeJS.Platform; asAdmin?: (command: string) => Promise<void>; writable?: (dir: string) => boolean },
): Promise<CliInstall> {
  const onPath = new Set(options.path.split(delimiter).filter(Boolean).map((d) => d.replace(/\/+$/, '')));
  const candidates = cliCandidates(options.home, options.platform);
  const dir = candidates.find((d) => onPath.has(d) && (options.writable ?? writable)(d));
  if (dir) return { link: linkIn(dir, script), onPath: true };
  if (options.platform === 'darwin' && onPath.has('/usr/local/bin')) {
    const link = join('/usr/local/bin', CLI_NAME);
    refuseForeign(link);
    const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    await (options.asAdmin ?? asAdmin)(`mkdir -p /usr/local/bin && ln -sfn ${quote(script)} ${quote(link)}`);
    return { link, onPath: true };
  }
  const local = candidates[0]!;
  mkdirSync(local, { recursive: true });
  return { link: linkIn(local, script), onPath: false };
}

function refuseForeign(link: string) {
  const there = lstatSync(link, { throwIfNoEntry: false });
  if (there && !there.isSymbolicLink()) throw new CliTaken(link);
}

function linkIn(dir: string, script: string): string {
  const link = join(dir, CLI_NAME);
  refuseForeign(link);
  if (lstatSync(link, { throwIfNoEntry: false })) {
    if (readlinkSync(link) === script) return link;
    unlinkSync(link);
  }
  symlinkSync(script, link);
  return link;
}

function asAdmin(command: string): Promise<void> {
  const script = `do shell script ${JSON.stringify(command)} with administrator privileges`;
  return new Promise((resolve, reject) => execFile('/usr/bin/osascript', ['-e', script], (error) => (error ? reject(error) : resolve())));
}

export class CliTaken extends Error {
  constructor(readonly link: string) {
    super(`${link} already exists and isn't Alchemist Coder's`);
  }
}
