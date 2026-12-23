import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, promises as fs, statSync } from 'node:fs';
import { freemem, homedir, totalmem } from 'node:os';
import { delimiter, extname, join, relative } from 'node:path';
import type { SecretStore } from '@alchemist-coder/core';
import { MEDIA_SIZES, type MediaEngine, type MediaItem, type MediaJob, type MediaKind, type MediaRequest, type MediaSize, type MediaStatus } from '../shared/api';
import { cloudCost, CLOUD_VIDEO_MODELS, VIDEO_LIMITS, VIDEO_RATIOS, VIDEO_RESOLUTIONS, type MediaVideoOptions } from '../shared/media-cloud';
import { cloudError, DashScopeClient, imageBody, isApiKey, videoTaskBody, workspaceHost, type DashScopeDeps } from './dashscope';

/** Where a project's generated media goes, next to the rest of its marketing. */
export const MEDIA_DIR = join('marketing', 'media');
/** Below this much free memory a model isn't loaded: it would push the Mac into swap and freeze it. */
export const MIN_FREE_TO_START = 15;
/** A running job is stopped below this, before the whole Mac stalls. */
export const MIN_FREE_WHILE_RUNNING = 5;
/** Where the Model Studio key and workspace host are kept, in the system keychain. */
export const CLOUD_KEY = 'dashscope.apiKey';
export const CLOUD_HOST = 'dashscope.host';
/** Model Studio takes images up to 10 MB (and the DashScope domain bodies up to 16 MB, base64 included). */
const MAX_UPLOAD = 10 * 1024 * 1024;

const COMMAND = { image: 'mflux-generate-qwen', edit: 'mflux-generate-qwen-edit' } as const;
const IMAGE = /\.(png|jpe?g|webp)$/i;
const VIDEO = /\.(mp4|mov|webm)$/i;
const WORKING: ReadonlyArray<MediaJob['state']> = ['checking', 'downloading', 'queued', 'running'];
const working = (job: MediaJob | null | undefined): boolean => !!job && WORKING.includes(job.state);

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

/** A video request's options, checked against what its model makes (Wan 3.0 unless Wan 2.6 Flash is asked for). */
export function videoOptions(input: unknown, hasImage: boolean): MediaVideoOptions {
  const v = (input ?? {}) as Partial<MediaVideoOptions>;
  const model = v.model && CLOUD_VIDEO_MODELS.includes(v.model) ? v.model : 'wan3.0-video';
  const limits = VIDEO_LIMITS[model];
  if (limits.needsImage && !hasImage) throw new Error('Wan 2.6 Flash makes video from a first frame: choose an image.');
  const resolution = v.resolution && VIDEO_RESOLUTIONS.includes(v.resolution) ? v.resolution : '720P';
  if (!limits.resolutions.includes(resolution)) throw new Error(`${model} makes ${limits.resolutions.join(' or ')} video.`);
  const duration = v.duration == null ? 5 : Number(v.duration);
  if (!Number.isInteger(duration) || duration < limits.min || duration > limits.max) throw new Error(`A ${model} video lasts ${limits.min} to ${limits.max} seconds.`);
  const ratio = v.ratio && VIDEO_RATIOS.includes(v.ratio) ? v.ratio : hasImage ? 'adaptive' : '16:9';
  return { model, resolution, ratio, duration, audio: v.audio !== false };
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

/** `<marketing/media>/<time>-<slug><ext>`, numbered when a file of that name is already there. */
function mediaPath(dir: string, startedAt: number, prompt: string, ext: string): string {
  const base = join(dir, `${new Date(startedAt).toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${slug(prompt)}`);
  for (let n = 1; ; n++) {
    const path = `${base}${n > 1 ? `-${n}` : ''}${ext}`;
    if (!existsSync(path)) return path;
  }
}

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
const EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };

/** An image Model Studio sent inline (`data:image/png;base64,…`), as bytes. */
export function decodeDataUri(uri: string): { bytes: Buffer; ext: string } | null {
  const m = /^data:(image\/[\w.+-]+);base64,/i.exec(uri);
  return m ? { bytes: Buffer.from(uri.slice(m[0].length), 'base64'), ext: EXT[m[1]!.toLowerCase()] ?? '.png' } : null;
}

type Spawn = (command: string, args: string[], options: { cwd: string; detached: boolean; stdio: ['ignore', 'pipe', 'pipe'] }) => ChildProcess;

/** A cloud request once checked: what it makes, from what, and its estimated price. */
interface CloudPlan {
  cwd: string;
  kind: MediaKind;
  prompt: string;
  size: MediaSize;
  image?: string;
  video?: MediaVideoOptions;
  seed?: number;
  cost: { model: string; usd: number };
}

/**
 * Images and videos for a project's marketing. Local images come from mflux, one job at a time,
 * each its own process: its memory is all given back when it ends, and stopping it ends it; nothing
 * starts while the Mac is short of memory. Cloud jobs (Alibaba Cloud Model Studio, billed to the
 * user's account) need no memory here, so one can run beside a local one, also one at a time.
 */
export class MediaService {
  private readonly jobs: Record<MediaEngine, MediaJob | null> = { local: null, cloud: null };
  private child: ChildProcess | null = null;
  private watch: ReturnType<typeof setInterval> | null = null;
  private abort: AbortController | null = null;
  private cloudStarting = false;
  private readonly ended = new Map<string, MediaJob>();
  private readonly waiting = new Map<string, Array<(job: MediaJob) => void>>();

  constructor(
    private readonly workspace: { projectFolder(cwd: unknown): string; resolveInside(path: unknown): string },
    private readonly emit: (job: MediaJob) => void,
    private readonly deps: { spawn?: Spawn; free?: () => Promise<number>; which?: (bin: string) => string | null; totalGb?: number; now?: () => number; secrets?: SecretStore; pollInterval?: number; taskTimeout?: number } & DashScopeDeps = {},
  ) {}

  private get totalGb() {
    return this.deps.totalGb ?? Math.round(totalmem() / 2 ** 30);
  }

  private which(bin: string) {
    return (this.deps.which ?? onPath)(bin);
  }

  private now() {
    return (this.deps.now ?? Date.now)();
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
      job: this.latest(),
      jobs: { ...this.jobs },
      cloud: await this.cloudStatus(),
    };
  }

  /**
   * Starts a job and returns it as it begins; its progress goes to `emit`, and `result(job.id)`
   * resolves when it ends. A video always goes to the cloud. Bad requests throw; a job that can't
   * run (short of memory, a key Model Studio refuses…) ends as `failed` with the reason in `error`.
   */
  async start(input: unknown): Promise<MediaJob> {
    const r = (input ?? {}) as Partial<MediaRequest>;
    if (r.kind === 'video' && r.engine === 'local') throw new Error('Videos are made in the cloud (Model Studio) only.');
    const engine: MediaEngine = r.kind === 'video' || r.engine === 'cloud' ? 'cloud' : 'local';
    if (engine === 'local') {
      if (working(this.jobs.local)) throw new Error('Another image is being made: wait for it or stop it.');
      return this.startLocal(r);
    }
    if (working(this.jobs.cloud) || this.cloudStarting) throw new Error('Model Studio is already making one: wait for it or stop it.');
    return this.startCloud(r);
  }

  /** What a cloud request should cost before it starts (USD, list price); throws when it can't be made as asked. */
  estimate(input: unknown): { model: string; usd: number } {
    return this.cloudPlan((input ?? {}) as Partial<MediaRequest>).cost;
  }

  /** The job once it has ended (done, failed or stopped), with its file in `output`. */
  result(id: string): Promise<MediaJob> {
    const ended = this.ended.get(id);
    if (ended) return Promise.resolve(ended);
    if (this.jobs.local?.id !== id && this.jobs.cloud?.id !== id) return Promise.reject(new Error('No such media job.'));
    return new Promise((resolve) => this.waiting.set(id, [...(this.waiting.get(id) ?? []), resolve]));
  }

  /**
   * Stops a job by its id or engine, or every job. A cloud job is only no longer waited for: Model
   * Studio has no way to cancel a task, so one already running is still made and billed.
   */
  stop(target?: unknown): MediaJob | null {
    const hits = (engine: MediaEngine) => target == null || target === engine || target === this.jobs[engine]?.id;
    let stopped: MediaJob | null = null;
    if (hits('cloud') && this.abort) {
      const abort = this.abort;
      this.abort = null;
      abort.abort();
      stopped = this.finishCloud({ state: 'stopped' });
    }
    if (hits('local') && this.child) {
      this.kill();
      stopped = this.finish({ state: 'stopped' });
    }
    return stopped ?? this.latest();
  }

  /** Saves the Model Studio key and workspace host in the keychain; null forgets both. */
  async setCloud(input: unknown): Promise<MediaStatus['cloud']> {
    const secrets = this.deps.secrets;
    if (!secrets) throw new Error('No keychain to keep the key in.');
    if (input == null) {
      await secrets.set(CLOUD_KEY, null);
      await secrets.set(CLOUD_HOST, null);
      return this.cloudStatus();
    }
    const c = input as { key?: unknown; host?: unknown };
    const key = typeof c.key === 'string' ? c.key.trim() : '';
    if (key && !isApiKey(key)) throw new Error('That doesn’t look like a Model Studio API key (it starts with sk-).');
    const host = c.host === undefined ? undefined : workspaceHost(c.host);
    if (key) await secrets.set(CLOUD_KEY, key);
    if (host !== undefined) await secrets.set(CLOUD_HOST, host);
    return this.cloudStatus();
  }

  /** The project's generated images and videos, newest first, with the prompt saved beside each. */
  async list(cwdInput: unknown): Promise<MediaItem[]> {
    const dir = join(this.workspace.projectFolder(cwdInput), MEDIA_DIR);
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    const items = await Promise.all(
      names
        .filter((n) => IMAGE.test(n) || VIDEO.test(n))
        .map(async (name) => {
          const path = join(dir, name);
          const [stat, raw] = await Promise.all([fs.stat(path), fs.readFile(`${path.slice(0, -extname(path).length)}.metadata.json`, 'utf8').catch(() => fs.readFile(`${path}.metadata.json`, 'utf8')).catch(() => null)]);
          let meta: { prompt?: unknown; model?: unknown; costUsd?: unknown; engine?: unknown } = {};
          try {
            meta = raw ? (JSON.parse(raw) as typeof meta) ?? {} : {};
          } catch {
            // a sidecar someone edited: the file still shows
          }
          const cloud = meta.engine === 'cloud';
          return {
            path,
            name,
            kind: VIDEO.test(name) ? ('video' as const) : ('image' as const),
            bytes: stat.size,
            modifiedAt: stat.mtimeMs,
            prompt: meta.prompt?.toString() ?? null,
            ...(cloud && typeof meta.model === 'string' ? { model: meta.model } : {}),
            ...(cloud && typeof meta.costUsd === 'number' ? { costUsd: meta.costUsd } : {}),
          };
        }),
    );
    return items.sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, 300);
  }

  dispose() {
    this.kill();
    this.abort?.abort();
    this.abort = null;
  }

  private async startLocal(r: Partial<MediaRequest>): Promise<MediaJob> {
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
    const now = this.now();
    const job: MediaJob = { id: `media-${now.toString(36)}`, cwd, engine: 'local', kind, prompt, size, state: 'checking', startedAt: now };
    this.update(job);
    const free = await (this.deps.free ?? freeMemory)();
    if (free < MIN_FREE_TO_START) return this.finish({ state: 'failed', error: `low-memory:${free}` });
    const dir = join(cwd, MEDIA_DIR);
    mkdirSync(dir, { recursive: true });
    const output = mediaPath(dir, now, prompt, '.png');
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
        const current = this.jobs.local;
        if (!p || !current || this.child !== child) continue;
        if (p.phase === 'downloading' && current.state !== 'downloading') this.update({ ...current, state: 'downloading' });
        if (p.phase === 'running') this.update({ ...current, state: 'running', step: p.step, steps: p.steps });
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
    child.on('error', (e) => this.child === child && this.finish({ state: 'failed', error: e.message }));
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      if (code === 0 && existsSync(output)) this.finish({ state: 'done', step: undefined });
      else if (signal) this.finish({ state: 'stopped' });
      else this.finish({ state: 'failed', error: tail.trim().split('\n').slice(-3).join('\n') || `mflux exited with ${code}` });
    });
    return this.jobs.local!;
  }

  /** A project image to send: inside the project, a PNG, JPEG or WebP Model Studio accepts. */
  private projectImage(path: unknown, missing: string): string {
    const file = this.workspace.resolveInside(path);
    if (!IMAGE.test(file) || !existsSync(file)) throw new Error(missing);
    if (statSync(file).size > MAX_UPLOAD) throw new Error('That image is over 10 MB: Model Studio won’t take it.');
    return file;
  }

  private cloudPlan(r: Partial<MediaRequest>): CloudPlan {
    const cwd = this.workspace.projectFolder(r.cwd);
    const kind: MediaKind = r.kind === 'edit' || r.kind === 'video' ? r.kind : 'image';
    const prompt = typeof r.prompt === 'string' ? r.prompt.trim().slice(0, 4000) : '';
    if (!prompt) throw new Error(kind === 'video' ? 'Describe the video first.' : 'Describe the image first.');
    const size = r.size && r.size in MEDIA_SIZES ? r.size : 'small';
    let image: string | undefined;
    if (kind === 'edit') image = this.projectImage(r.image, 'Choose the image to edit (PNG, JPEG or WebP in this project).');
    else if (kind === 'video' && r.image) image = this.projectImage(r.image, 'Choose the first frame (PNG, JPEG or WebP in this project).');
    const video = kind === 'video' ? videoOptions(r.video, !!image) : undefined;
    const cost = cloudCost({ kind, video, image: !!image });
    if (!cost) throw new Error('Model Studio can’t make that as asked.');
    const seed = typeof r.seed === 'number' && Number.isInteger(r.seed) && r.seed >= 0 && r.seed <= 2147483647 ? r.seed : undefined;
    return { cwd, kind, prompt, size, image, video, seed, cost };
  }

  private async startCloud(r: Partial<MediaRequest>): Promise<MediaJob> {
    const plan = this.cloudPlan(r);
    this.cloudStarting = true;
    let key: string | null;
    let host: string | null;
    try {
      key = (await this.deps.secrets?.get(CLOUD_KEY)) ?? null;
      host = (await this.deps.secrets?.get(CLOUD_HOST)) ?? null;
    } finally {
      this.cloudStarting = false;
    }
    if (!key) throw new Error('Add your Model Studio API key first.');
    const now = this.now();
    const job: MediaJob = {
      id: `media-cloud-${now.toString(36)}`,
      cwd: plan.cwd,
      engine: 'cloud',
      kind: plan.kind,
      prompt: plan.prompt,
      size: plan.size,
      state: 'checking',
      model: plan.cost.model,
      costUsd: plan.cost.usd,
      ...(plan.video ? { video: plan.video } : {}),
      startedAt: now,
    };
    this.update(job);
    const abort = new AbortController();
    this.abort = abort;
    void this.runCloud(job, plan, new DashScopeClient(key, host, this.deps), abort.signal).then(
      (output) => !abort.signal.aborted && this.finishCloud({ state: 'done', output }),
      (e: unknown) => !abort.signal.aborted && this.finishCloud({ state: 'failed', error: cloudError(e) }),
    );
    return job;
  }

  /** Asks Model Studio once (never again on failure: each ask is billed), waits, and saves what it made with its sidecar. */
  private async runCloud(job: MediaJob, plan: CloudPlan, client: DashScopeClient, signal: AbortSignal): Promise<string> {
    const firstImage = plan.image ? `data:${MIME[extname(plan.image).toLowerCase()] ?? 'image/png'};base64,${(await fs.readFile(plan.image)).toString('base64')}` : undefined;
    const meta: Record<string, unknown> = {
      prompt: plan.prompt,
      engine: 'cloud',
      provider: 'Alibaba Cloud Model Studio',
      model: plan.cost.model,
      kind: plan.kind,
      costUsd: plan.cost.usd,
      costNote: 'Estimated before starting, at list price; your Alibaba Cloud bill is what counts.',
      ...(plan.image ? { [plan.kind === 'video' ? 'firstFrame' : 'source']: relative(plan.cwd, plan.image) } : {}),
      ...(plan.seed != null ? { seed: plan.seed } : {}),
      createdAt: new Date(job.startedAt).toISOString(),
    };
    if (plan.kind === 'video') {
      const video = plan.video!;
      const taskId = await client.createVideoTask(videoTaskBody({ prompt: plan.prompt, video, firstFrame: firstImage, seed: plan.seed }), signal);
      this.patchCloud(job.id, { state: 'queued', taskId });
      const task = await client.waitForTask(taskId, {
        signal,
        interval: this.deps.pollInterval,
        timeout: this.deps.taskTimeout,
        onStatus: (t) => (t.status === 'PENDING' || t.status === 'RUNNING') && this.patchCloud(job.id, { state: t.status === 'RUNNING' ? 'running' : 'queued' }),
      });
      const bytes = await client.download(task.videoUrl!, signal);
      return this.save(plan, job.startedAt, '.mp4', bytes, signal, { ...meta, taskId, resolution: video.resolution, ratio: video.ratio, duration: video.duration, audio: video.audio !== false, usage: task.usage });
    }
    this.patchCloud(job.id, { state: 'running' });
    const [width, height] = MEDIA_SIZES[plan.size];
    const { image, usage } = await client.generateImage(imageBody({ prompt: plan.prompt, size: [width, height], image: firstImage, seed: plan.seed }), signal);
    const inline = decodeDataUri(image);
    const bytes = inline?.bytes ?? (await client.download(image, signal));
    return this.save(plan, job.startedAt, inline?.ext ?? '.png', bytes, signal, { ...meta, size: `${width}*${height}`, usage });
  }

  private async save(plan: CloudPlan, startedAt: number, ext: string, bytes: Buffer, signal: AbortSignal, meta: Record<string, unknown>): Promise<string> {
    if (signal.aborted) throw new Error('Stopped');
    const dir = join(plan.cwd, MEDIA_DIR);
    await fs.mkdir(dir, { recursive: true });
    const output = mediaPath(dir, startedAt, plan.prompt, ext);
    await fs.writeFile(`${output}.part`, bytes);
    await fs.rename(`${output}.part`, output);
    await fs.writeFile(`${output}.metadata.json`, `${JSON.stringify(meta, null, 2)}\n`);
    return output;
  }

  private async cloudStatus(): Promise<MediaStatus['cloud']> {
    return { configured: !!(await this.deps.secrets?.has(CLOUD_KEY)), host: (await this.deps.secrets?.get(CLOUD_HOST)) ?? null };
  }

  /** The latest job, a working one first. */
  private latest(): MediaJob | null {
    const all = [this.jobs.local, this.jobs.cloud].filter((j): j is MediaJob => !!j);
    return all.sort((a, b) => Number(working(b)) - Number(working(a)) || b.startedAt - a.startedAt)[0] ?? null;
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
    return this.update({ ...this.jobs.local!, ...patch, finishedAt: this.now() });
  }

  private finishCloud(patch: Partial<MediaJob>): MediaJob {
    this.abort = null;
    return this.update({ ...this.jobs.cloud!, ...patch, finishedAt: this.now() });
  }

  /** Progress of the cloud job still being waited for (a stopped one stays stopped). */
  private patchCloud(id: string, patch: Partial<MediaJob>) {
    const job = this.jobs.cloud;
    if (job?.id !== id || !working(job) || Object.entries(patch).every(([k, v]) => job[k as keyof MediaJob] === v)) return;
    this.update({ ...job, ...patch });
  }

  private update(job: MediaJob): MediaJob {
    this.jobs[job.engine ?? 'local'] = job;
    this.emit(job);
    if (!working(job)) {
      this.ended.set(job.id, job);
      if (this.ended.size > 50) this.ended.delete(this.ended.keys().next().value!);
      for (const resolve of this.waiting.get(job.id) ?? []) resolve(job);
      this.waiting.delete(job.id);
    }
    return job;
  }
}
