import { CLOUD_DEFAULT_HOST, CLOUD_IMAGE_MODEL, type MediaVideoOptions } from '../shared/media-cloud';

/**
 * A small client for Alibaba Cloud Model Studio's DashScope API: Wan videos (an asynchronous task,
 * polled until it ends) and Qwen-Image images (one synchronous call). Every create call is billed,
 * so none is ever retried here; polling and downloading the result are free and are.
 */

/** Something `fetch`-shaped, so tests can play the API without the network. */
export type FetchLike = (
  url: string,
  init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> }>;

export interface DashScopeDeps {
  fetch?: FetchLike;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export type TaskStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED' | 'UNKNOWN';
export interface DashScopeTask {
  taskId: string;
  status: TaskStatus;
  videoUrl?: string;
  code?: string;
  message?: string;
  usage?: Record<string, unknown>;
}

/** An error from Model Studio: its HTTP status (0 when none came back) and its code. */
export class DashScopeError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

/** Polling as Model Studio recommends. */
export const POLL_INTERVAL_MS = 15_000;
/** Videos take 1 to 12 minutes, longer when Model Studio is busy; a task stays queryable for 24 h. */
export const TASK_TIMEOUT_MS = 40 * 60_000;
/** Images come back in one call; with prompt rewriting and thinking that can take a while. */
const IMAGE_TIMEOUT_MS = 5 * 60_000;
const MAX_DOWNLOAD = 1024 ** 3;

/** Model Studio's keys: `sk-` and the rest, no spaces. */
export function isApiKey(value: unknown): value is string {
  return typeof value === 'string' && /^sk-[\x21-\x7e]{8,200}$/.test(value);
}

/**
 * A workspace's API host as pasted from the console (a URL, a host, or just the workspace ID, taken
 * as Singapore's); null for the DashScope domain. Only Alibaba Cloud hosts: the key goes nowhere else.
 */
export function workspaceHost(input: unknown): string | null {
  const text = typeof input === 'string' ? input.trim().toLowerCase() : '';
  if (!text) return null;
  const host = text.replace(/^https?:\/\//, '').split(/[/?#]/)[0]!;
  if (/^[a-z0-9][a-z0-9-]{1,62}$/.test(host)) return `${host}.ap-southeast-1.maas.aliyuncs.com`;
  if (/^([a-z0-9-]+\.)+aliyuncs\.com$/.test(host)) return host;
  throw new Error('That isn’t a Model Studio API host (it ends in .aliyuncs.com).');
}

/** The body that asks for a video: Wan 3.0 from text or a first frame, or Wan 2.6 Flash from a first frame. */
export function videoTaskBody(request: { prompt: string; video: MediaVideoOptions; firstFrame?: string; seed?: number }) {
  const { video, firstFrame, seed } = request;
  const common = { resolution: video.resolution, duration: video.duration, audio: video.audio !== false, prompt_extend: true, watermark: false, ...(seed != null ? { seed } : {}) };
  if (video.model === 'wan2.6-i2v-flash') {
    if (!firstFrame) throw new Error('Wan 2.6 Flash makes video from a first frame: choose an image.');
    return { model: video.model, input: { prompt: request.prompt, img_url: firstFrame }, parameters: common };
  }
  return {
    model: 'wan3.0-video',
    input: { prompt: request.prompt, ...(firstFrame ? { media: [{ type: 'first_frame', url: firstFrame }] } : {}) },
    parameters: { ...common, ratio: video.ratio },
  };
}

/** The body that asks for an image (or, given one, an edit of it), returned inline rather than as a link. */
export function imageBody(request: { prompt: string; size: readonly [number, number]; image?: string; seed?: number }) {
  return {
    model: CLOUD_IMAGE_MODEL,
    input: { messages: [{ role: 'user', content: [...(request.image ? [{ image: request.image }] : []), { text: request.prompt }] }] },
    parameters: { size: `${request.size[0]}*${request.size[1]}`, n: 1, prompt_extend: true, watermark: false, response_format: 'b64_json', ...(request.seed != null ? { seed: request.seed } : {}) },
  };
}

/** What a failure means for the person: a short code the window explains, or Model Studio's own words. */
export function cloudError(error: unknown): string {
  if (error instanceof DashScopeError) {
    if (error.status === 401 || error.code === 'InvalidApiKey') return 'cloud-key';
    if (error.code === 'AllocationQuota.FreeTierOnly') return 'cloud-free-tier';
    if (error.code === 'Timeout') return 'cloud-timeout';
    return `${error.code}: ${error.message}`.slice(0, 500);
  }
  return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}

const aborted = () => Object.assign(new Error('Stopped'), { name: 'AbortError' });

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted());
    const timer = setTimeout(() => (signal?.removeEventListener('abort', stop), resolve()), ms);
    const stop = () => (clearTimeout(timer), reject(aborted()));
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** Aborts when the caller does, or after `ms`. */
function deadlineSignal(ms: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export class DashScopeClient {
  readonly base: string;

  /** The key lives only in this object (from the keychain) and in the Authorization header to Model Studio. */
  constructor(
    private readonly key: string,
    host: string | null,
    private readonly deps: DashScopeDeps = {},
  ) {
    this.base = `https://${host || CLOUD_DEFAULT_HOST}/api/v1`;
  }

  private get fetch(): FetchLike {
    return this.deps.fetch ?? (globalThis.fetch as unknown as FetchLike);
  }

  private async call(method: 'GET' | 'POST', path: string, body: unknown, options: { async?: boolean; signal?: AbortSignal } = {}): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.key}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.async) headers['X-DashScope-Async'] = 'enable';
    const response = await this.fetch(`${this.base}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: options.signal });
    const text = await response.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      // a proxy's HTML page: the status says enough
    }
    if (!response.ok) {
      const code = typeof json.code === 'string' && json.code ? json.code : `HTTP ${response.status}`;
      const message = typeof json.message === 'string' && json.message ? json.message : text.slice(0, 200) || `Model Studio answered ${response.status}`;
      throw new DashScopeError(message, response.status, code, typeof json.request_id === 'string' ? json.request_id : undefined);
    }
    return json;
  }

  /** Starts a video and returns its task id (billed once it succeeds). */
  async createVideoTask(body: ReturnType<typeof videoTaskBody>, signal?: AbortSignal): Promise<string> {
    const json = await this.call('POST', '/services/aigc/video-generation/video-synthesis', body, { async: true, signal });
    const taskId = (json.output as { task_id?: unknown } | undefined)?.task_id;
    if (typeof taskId !== 'string' || !taskId) throw new DashScopeError('Model Studio didn’t return a task.', 200, 'NoTask');
    return taskId;
  }

  async task(taskId: string, signal?: AbortSignal): Promise<DashScopeTask> {
    const json = await this.call('GET', `/tasks/${encodeURIComponent(taskId)}`, undefined, { signal });
    const output = (json.output ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    const status = str(output.task_status) as TaskStatus | undefined;
    return {
      taskId,
      status: status && ['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELED', 'UNKNOWN'].includes(status) ? status : 'UNKNOWN',
      videoUrl: str(output.video_url),
      code: str(output.code),
      message: str(output.message),
      usage: json.usage && typeof json.usage === 'object' ? (json.usage as Record<string, unknown>) : undefined,
    };
  }

  /**
   * Polls a task until it succeeds; throws when it fails, is canceled or unknown, or takes longer than
   * `timeout`. A query that doesn't get through (network, 5xx, throttling) is tried again next time.
   */
  async waitForTask(taskId: string, options: { signal?: AbortSignal; interval?: number; timeout?: number; onStatus?: (task: DashScopeTask) => void } = {}): Promise<DashScopeTask> {
    const now = this.deps.now ?? Date.now;
    const sleep = this.deps.sleep ?? defaultSleep;
    const interval = options.interval ?? POLL_INTERVAL_MS;
    const deadline = now() + (options.timeout ?? TASK_TIMEOUT_MS);
    for (;;) {
      await sleep(Math.max(0, Math.min(interval, deadline - now())), options.signal);
      if (options.signal?.aborted) throw aborted();
      let task: DashScopeTask | null = null;
      try {
        task = await this.task(taskId, options.signal);
      } catch (e) {
        if (options.signal?.aborted) throw aborted();
        const passing = !(e instanceof DashScopeError) || e.status >= 500 || e.status === 429;
        if (!passing) throw e;
      }
      if (task) {
        options.onStatus?.(task);
        if (task.status === 'SUCCEEDED') {
          if (!task.videoUrl) throw new DashScopeError('The task succeeded without a video.', 200, 'NoVideo');
          return task;
        }
        if (task.status === 'FAILED' || task.status === 'CANCELED' || task.status === 'UNKNOWN') throw new DashScopeError(task.message ?? task.status, 200, task.code ?? task.status);
      }
      if (now() >= deadline) throw new DashScopeError(`Task ${taskId} didn’t finish in time.`, 0, 'Timeout');
    }
  }

  /** One image (billed): a data URI, or a link valid for 24 h when Model Studio doesn't inline it. */
  async generateImage(body: ReturnType<typeof imageBody>, signal?: AbortSignal): Promise<{ image: string; usage?: Record<string, unknown> }> {
    const json = await this.call('POST', '/services/aigc/multimodal-generation/generation', body, { signal: deadlineSignal(IMAGE_TIMEOUT_MS, signal) });
    const choices = (json.output as { choices?: Array<{ message?: { content?: Array<{ image?: unknown }> } }> } | undefined)?.choices;
    const image = choices?.[0]?.message?.content?.find((c) => typeof c.image === 'string')?.image;
    if (typeof image !== 'string' || !image) throw new DashScopeError('Model Studio returned no image.', 200, 'NoImage');
    return { image, usage: json.usage && typeof json.usage === 'object' ? (json.usage as Record<string, unknown>) : undefined };
  }

  /**
   * Downloads a result (its link lasts 24 h). The link is signed on its own: the key is never sent
   * with it. Free, so a failed download is tried twice more.
   */
  async download(url: string, signal?: AbortSignal): Promise<Buffer> {
    if (!/^https:\/\//i.test(url)) throw new Error('Model Studio returned a link that isn’t HTTPS.');
    const sleep = this.deps.sleep ?? defaultSleep;
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await sleep(2000 * attempt, signal);
      try {
        const response = await this.fetch(url, { method: 'GET', headers: {}, signal });
        if (!response.ok) throw new Error(`The download answered ${response.status}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!bytes.length || bytes.length > MAX_DOWNLOAD) throw new Error('The download came back empty or too big.');
        return bytes;
      } catch (e) {
        if (signal?.aborted) throw aborted();
        last = e;
      }
    }
    throw last instanceof Error ? last : new Error(String(last));
  }
}
