import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, promises as fs, statSync } from 'node:fs';
import { freemem, homedir, totalmem } from 'node:os';
import { delimiter, extname, join } from 'node:path';
import { MEDIA_SIZES, type MediaItem, type MediaJob, type MediaRequest, type MediaStatus } from '../shared/api';

/** Where a project's generated media goes, next to the rest of its marketing. */
export const MEDIA_DIR = join('marketing', 'media');
/** Below this much free memory a model isn't loaded: it would push the Mac into swap and freeze it. */
export const MIN_FREE_TO_START = 15;
/** A running job is stopped below this, before the whole Mac stalls. */
export const MIN_FREE_WHILE_RUNNING = 5;

const COMMAND = { image: 'mflux-generate-qwen', edit: 'mflux-generate-qwen-edit' } as const;
const IMAGE = /\.(png|jpe?g|webp)$/i;
const VIDEO = /\.(mp4|mov|webm)$/i;

/** An executable on the PATH (no `--version`: starting Python and MLX just to check takes seconds). */
export function onPath(bin: string, path = process.env.PATH ?? ''): string | null {
  for (const dir of [...path.split(delimiter), join(homedir(), '.local', 'bin')].filter(Boolean)) {
    const file = join(dir, bin);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch {
      // next folder
    }
  }
  return null;
}

/** How to install mflux with what this computer has: uv, pipx, else pip for the user. */
export function installCommand(has: (bin: string) => boolean): string {
  if (has('uv')) return 'uv tool install --upgrade mflux';
  if (has('pipx')) return 'pipx install mflux';
  return 'python3 -m pip install --user --upgrade mflux';
}

/** Free memory in percent, as macOS's `memory_pressure` says it (elsewhere: available over total). */
export function freeMemory(): Promise<number> {
  if (process.platform === 'darwin') {
    return new Promise((resolve) =>
      execFile('/usr/bin/memory_pressure', ['-Q'], { timeout: 5000 }, (error, stdout) => {
        const m = /free percentage:\s*(\d+)/i.exec(stdout ?? '');
        resolve(!error && m ? Number(m[1]) : Math.round((freemem() / totalmem()) * 100));
      }),
    );
  }
  return fs
    .readFile('/proc/meminfo', 'utf8')
    .then((text) => {
      const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? NaN);
      return Math.round((kb('MemAvailable') / kb('MemTotal')) * 100);
    })
    .catch(() => Math.round((freemem() / totalmem()) * 100));
}

/** mflux's arguments for a request: Qwen-Image 2512, or Qwen-Image-Edit 2511 on the given image, quantized for this Mac. */
export function mfluxArgs(request: MediaRequest, output: string, totalGb: number): string[] {
  const [width, height] = MEDIA_SIZES[request.size];
  const bits = totalGb <= 16 ? '3' : totalGb <= 32 ? '4' : '8';
  return [
    ...(request.kind === 'edit' ? ['--model', 'qwen-image-edit-2511', '--image-paths', request.image!] : []),
    '--prompt',
    request.prompt,
    '--width',
    String(width),
    '--height',
    String(height),
    '-q',
    bits,
    ...(totalGb <= 32 ? ['--low-ram'] : []),
    ...(request.seed != null ? ['--seed', String(request.seed)] : []),
    '--metadata',
    '--output',
    output,
  ];
}

/**
 * What a line of mflux's output says: a denoising step (tqdm's "12/30"), or the model being
 * downloaded (the first run fetches several GB from Hugging Face).
 */
export function progressOf(line: string): { phase: 'downloading' } | { phase: 'running'; step: number; steps: number } | null {
  if (/Fetching|Downloading|B\/s|\.safetensors/.test(line)) return { phase: 'downloading' };
  const m = /\|\s*(\d+)\/(\d+)\s*\[/.exec(line);
  return m ? { phase: 'running', step: Number(m[1]), steps: Number(m[2]) } : null;
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .split(/\s+/)
    .slice(0, 6)
    .join('-')
    .slice(0, 48) || 'media';

type Spawn = (command: string, args: string[], options: { cwd: string; detached: boolean; stdio: ['ignore', 'pipe', 'pipe'] }) => ChildProcess;

/**
 * Local image generation, one job at a time, each its own mflux process: its memory is all given
 * back when it ends, and stopping it ends it. Nothing starts while the Mac is short of memory.
 */
export class MediaService {
  private job: MediaJob | null = null;
  private child: ChildProcess | null = null;
  private watch: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly workspace: { projectFolder(cwd: unknown): string; resolveInside(path: unknown): string },
    private readonly emit: (job: MediaJob) => void,
    private readonly deps: { spawn?: Spawn; free?: () => Promise<number>; which?: (bin: string) => string | null; totalGb?: number; now?: () => number } = {},
  ) {}

  private get totalGb() {
    return this.deps.totalGb ?? Math.round(totalmem() / 2 ** 30);
  }

  private which(bin: string) {
    return (this.deps.which ?? onPath)(bin);
  }

  async status(): Promise<MediaStatus> {
    const engine = this.which(COMMAND.image);
    return {
      engine: engine ? { id: 'mflux', path: engine, edit: !!this.which(COMMAND.edit) } : null,
      install: engine ? null : installCommand((bin) => !!this.which(bin)),
      totalGb: this.totalGb,
      freePercent: await (this.deps.free ?? freeMemory)(),
      minFree: MIN_FREE_TO_START,
      // Wan 2.2's smallest model (5B) needs over 30 GB at 720p on Apple silicon; none fits in less.
      video: this.totalGb >= 32,
      job: this.job,
    };
  }

  async start(input: unknown): Promise<MediaJob> {
    if (this.job && (this.job.state === 'checking' || this.job.state === 'running' || this.job.state === 'downloading')) throw new Error('Another image is being made: wait for it or stop it.');
    const r = (input ?? {}) as Partial<MediaRequest>;
    const cwd = this.workspace.projectFolder(r.cwd);
    const prompt = typeof r.prompt === 'string' ? r.prompt.trim().slice(0, 4000) : '';
    if (!prompt) throw new Error('Describe the image first.');
    const kind = r.kind === 'edit' ? 'edit' : 'image';
    const size = r.size && r.size in MEDIA_SIZES ? r.size : 'small';
    let image: string | undefined;
    if (kind === 'edit') {
      image = this.workspace.resolveInside(r.image);
      if (!IMAGE.test(image) || !existsSync(image)) throw new Error('Choose the image to edit (PNG, JPEG or WebP in this project).');
    }
    const command = this.which(COMMAND[kind]);
    if (!command) throw new Error(`${COMMAND[kind]} isn't installed.`);
    const now = (this.deps.now ?? Date.now)();
    const job: MediaJob = { id: `media-${now.toString(36)}`, cwd, kind, prompt, size, state: 'checking', startedAt: now };
    this.update(job);
    const free = await (this.deps.free ?? freeMemory)();
    if (free < MIN_FREE_TO_START) return this.finish({ state: 'failed', error: `low-memory:${free}` });
    const dir = join(cwd, MEDIA_DIR);
    mkdirSync(dir, { recursive: true });
    const output = join(dir, `${new Date(now).toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${slug(prompt)}.png`);
    const args = mfluxArgs({ kind, prompt, size, image, seed: typeof r.seed === 'number' ? r.seed : undefined, cwd }, output, this.totalGb);
    const child = (this.deps.spawn ?? (spawn as unknown as Spawn))(command, args, { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    this.update({ ...job, state: 'running', output });
    let tail = '';
    const read = (chunk: Buffer) => {
      const text = chunk.toString();
      tail = (tail + text).slice(-2000);
      for (const line of text.split(/[\r\n]+/)) {
        const p = progressOf(line);
        if (!p || !this.job) continue;
        if (p.phase === 'downloading' && this.job.state !== 'downloading') this.update({ ...this.job, state: 'downloading' });
        if (p.phase === 'running') this.update({ ...this.job, state: 'running', step: p.step, steps: p.steps });
      }
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    this.watch = setInterval(() => {
      void (this.deps.free ?? freeMemory)().then((left) => {
        if (left < MIN_FREE_WHILE_RUNNING && this.child === child) {
          this.kill();
          this.finish({ state: 'failed', error: `low-memory:${left}` });
        }
      });
    }, 5000);
    child.on('error', (e) => this.finish({ state: 'failed', error: e.message }));
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      if (code === 0 && existsSync(output)) this.finish({ state: 'done', step: undefined });
      else if (signal) this.finish({ state: 'stopped' });
      else this.finish({ state: 'failed', error: tail.trim().split('\n').slice(-3).join('\n') || `mflux exited with ${code}` });
    });
    return this.job!;
  }

  stop(): MediaJob | null {
    if (!this.child) return this.job;
    this.kill();
    return this.finish({ state: 'stopped' });
  }

  /** The project's generated images and videos, newest first, with the prompt mflux saved beside each. */
  async list(cwdInput: unknown): Promise<MediaItem[]> {
    const dir = join(this.workspace.projectFolder(cwdInput), MEDIA_DIR);
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    const items = await Promise.all(
      names
        .filter((n) => IMAGE.test(n) || VIDEO.test(n))
        .map(async (name) => {
          const path = join(dir, name);
          const [stat, meta] = await Promise.all([fs.stat(path), fs.readFile(`${path.slice(0, -extname(path).length)}.metadata.json`, 'utf8').catch(() => fs.readFile(`${path}.metadata.json`, 'utf8')).catch(() => null)]);
          let prompt: string | null = null;
          try {
            prompt = meta ? (JSON.parse(meta) as { prompt?: unknown }).prompt?.toString() ?? null : null;
          } catch {
            // a sidecar someone edited: the file still shows
          }
          return { path, name, kind: VIDEO.test(name) ? ('video' as const) : ('image' as const), bytes: stat.size, modifiedAt: stat.mtimeMs, prompt };
        }),
    );
    return items.sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, 300);
  }

  dispose() {
    this.kill();
  }

  private kill() {
    const child = this.child;
    this.child = null;
    if (this.watch) clearInterval(this.watch);
    this.watch = null;
    if (!child?.pid) return;
    try {
      // Its whole group: mflux may have started helpers of its own.
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
  }

  private finish(patch: Partial<MediaJob>): MediaJob {
    if (this.watch) clearInterval(this.watch);
    this.watch = null;
    this.child = null;
    return this.update({ ...this.job!, ...patch, finishedAt: (this.deps.now ?? Date.now)() });
  }

  private update(job: MediaJob): MediaJob {
    this.job = job;
    this.emit(job);
    return job;
  }
}
