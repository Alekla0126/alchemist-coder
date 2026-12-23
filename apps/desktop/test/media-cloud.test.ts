import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MemorySecretStore } from '@alchemist-coder/core';
import type { MediaJob } from '../src/shared/api';
import { cloudCost } from '../src/shared/media-cloud';
import { cloudError, DashScopeClient, DashScopeError, imageBody, isApiKey, videoTaskBody, workspaceHost, type FetchLike } from '../src/main/dashscope';
import { CLOUD_HOST, CLOUD_KEY, MEDIA_DIR, MediaService, videoOptions } from '../src/main/media';

const KEY = 'sk-test0123456789abcdef';
const BASE = 'https://dashscope-intl.aliyuncs.com/api/v1';
const VIDEO_URL = 'https://dashscope-result-sg.oss-ap-southeast-1.aliyuncs.com/1d/video.mp4?Expires=1766500000&Signature=x';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: any;
}
type Reply = { status?: number; json?: unknown; bytes?: Buffer; error?: Error };

/** Model Studio as the test plays it: every request is recorded, none leaves the machine. */
function fakeApi(handler: (call: Call, calls: Call[]) => Reply) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call: Call = { url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const reply = handler(call, calls);
    if (reply.error) throw reply.error;
    const status = reply.status ?? 200;
    const bytes = reply.bytes ?? Buffer.alloc(0);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (reply.json !== undefined ? JSON.stringify(reply.json) : ''),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    };
  };
  return { fetch, calls, polls: () => calls.filter((c) => c.url.includes('/tasks/')).length };
}

/** A clock that only moves when the code sleeps. */
function clock(start = Date.UTC(2026, 11, 23, 10, 0, 0)) {
  const c = { t: start, slept: [] as number[] };
  return Object.assign(c, {
    now: () => c.t,
    sleep: async (ms: number) => {
      c.slept.push(ms);
      c.t += ms;
    },
  });
}

/** A video task that is queued, then running, then done (or what `last` says). */
function videoApi(last: Reply = { json: { output: { task_id: 't-1', task_status: 'SUCCEEDED', video_url: VIDEO_URL }, usage: { duration: 5, SR: 720 } } }) {
  return fakeApi((call, calls) => {
    if (call.url.endsWith('/video-synthesis')) return { json: { output: { task_id: 't-1', task_status: 'PENDING' }, request_id: 'r-1' } };
    if (call.url.endsWith('/tasks/t-1')) {
      const n = calls.filter((c) => c.url.endsWith('/tasks/t-1')).length;
      return n === 1 ? { json: { output: { task_id: 't-1', task_status: 'PENDING' } } } : n === 2 ? { json: { output: { task_id: 't-1', task_status: 'RUNNING' } } } : last;
    }
    if (call.url === VIDEO_URL) return { bytes: Buffer.from('mp4-bytes') };
    return { status: 404, json: { code: 'NotFound', message: call.url } };
  });
}

function project() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ac-media-cloud-')));
  writeFileSync(join(root, 'icon.png'), PNG);
  return root;
}

async function service(root: string, api: ReturnType<typeof fakeApi>, options: { key?: string | null; sleep?: (ms: number, signal?: AbortSignal) => Promise<void> } = {}) {
  const jobs: MediaJob[] = [];
  const secrets = new MemorySecretStore();
  if (options.key !== null) await secrets.set(CLOUD_KEY, options.key ?? KEY);
  const time = clock();
  const inside = (p: unknown) => {
    if (typeof p !== 'string' || !p.startsWith(root)) throw new Error('Path is outside of your projects');
    return p;
  };
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: undefined, kill: () => true });
  const media = new MediaService({ projectFolder: inside, resolveInside: inside }, (job) => jobs.push(job), {
    secrets,
    fetch: api.fetch,
    now: time.now,
    sleep: options.sleep ?? time.sleep,
    free: async () => 40,
    which: (bin) => (bin.startsWith('mflux') ? `/bin/${bin}` : null),
    spawn: () => child as never,
    totalGb: 16,
  });
  return { media, jobs, secrets, time };
}

const video = { resolution: '720P', ratio: '16:9', duration: 5 } as const;

describe('cloud media prices', () => {
  it('estimates model × resolution × seconds before anything starts', () => {
    expect(cloudCost({ kind: 'video', video: { ...video } })).toEqual({ model: 'wan3.0-video', usd: 0.5 });
    expect(cloudCost({ kind: 'video', video: { ...video, resolution: '1080P', duration: 10 } })).toEqual({ model: 'wan3.0-video', usd: 2 });
    expect(cloudCost({ kind: 'video', video: { ...video, resolution: '480P', duration: 15, audio: false } })).toEqual({ model: 'wan3.0-video', usd: 0.75 });
    expect(cloudCost({ kind: 'video', image: true, video: { ...video, model: 'wan2.6-i2v-flash' } })).toEqual({ model: 'wan2.6-i2v-flash', usd: 0.25 });
    expect(cloudCost({ kind: 'video', image: true, video: { ...video, model: 'wan2.6-i2v-flash', audio: false } })).toEqual({ model: 'wan2.6-i2v-flash', usd: 0.125 });
    expect(cloudCost({ kind: 'image' })).toEqual({ model: 'qwen-image-3.0', usd: 0.03 });
    expect(cloudCost({ kind: 'edit' })).toEqual({ model: 'qwen-image-3.0', usd: 0.033 });
  });

  it('has no price for what a model can’t make', () => {
    expect(cloudCost({ kind: 'video', image: true, video: { ...video, model: 'wan2.6-i2v-flash', resolution: '480P' } })).toBeNull();
    expect(cloudCost({ kind: 'video', video: { ...video, model: 'wan2.6-i2v-flash' } })).toBeNull();
    expect(cloudCost({ kind: 'video', video: { ...video, duration: 31 } })).toBeNull();
    expect(() => videoOptions({ ...video, model: 'wan2.6-i2v-flash', duration: 20 }, true)).toThrow(/2 to 15 seconds/);
    expect(() => videoOptions({ ...video, model: 'wan2.6-i2v-flash' }, false)).toThrow(/first frame/);
    expect(videoOptions({}, true)).toEqual({ model: 'wan3.0-video', resolution: '720P', ratio: 'adaptive', duration: 5, audio: true });
  });
});

describe('DashScope client', () => {
  it('takes only Model Studio keys and Alibaba Cloud hosts', () => {
    expect(isApiKey(KEY)).toBe(true);
    expect(isApiKey('sk-short')).toBe(false);
    expect(isApiKey('sk-has a space in it')).toBe(false);
    expect(isApiKey('pk-0123456789abcdef')).toBe(false);
    expect(workspaceHost('')).toBeNull();
    expect(workspaceHost('ws-abc123')).toBe('ws-abc123.ap-southeast-1.maas.aliyuncs.com');
    expect(workspaceHost(' https://WS-abc.ap-southeast-1.maas.aliyuncs.com/api/v1 ')).toBe('ws-abc.ap-southeast-1.maas.aliyuncs.com');
    expect(() => workspaceHost('https://evil.example.com')).toThrow(/aliyuncs/);
    expect(() => workspaceHost('ws.aliyuncs.com.evil.com')).toThrow(/aliyuncs/);
    expect(new DashScopeClient(KEY, null).base).toBe(BASE);
    expect(new DashScopeClient(KEY, 'ws-1.ap-southeast-1.maas.aliyuncs.com').base).toBe('https://ws-1.ap-southeast-1.maas.aliyuncs.com/api/v1');
  });

  it('asks for videos and images in the shapes Model Studio documents', () => {
    expect(videoTaskBody({ prompt: 'a ball', video: { ...video }, seed: 42 })).toEqual({
      model: 'wan3.0-video',
      input: { prompt: 'a ball' },
      parameters: { resolution: '720P', ratio: '16:9', duration: 5, audio: true, prompt_extend: true, watermark: false, seed: 42 },
    });
    expect(videoTaskBody({ prompt: 'zoom in', video: { ...video, ratio: 'adaptive', audio: false }, firstFrame: 'data:image/png;base64,AAA' }).input).toEqual({
      prompt: 'zoom in',
      media: [{ type: 'first_frame', url: 'data:image/png;base64,AAA' }],
    });
    expect(videoTaskBody({ prompt: 'zoom in', video: { ...video, model: 'wan2.6-i2v-flash', audio: false }, firstFrame: 'data:image/png;base64,AAA' })).toEqual({
      model: 'wan2.6-i2v-flash',
      input: { prompt: 'zoom in', img_url: 'data:image/png;base64,AAA' },
      parameters: { resolution: '720P', duration: 5, audio: false, prompt_extend: true, watermark: false },
    });
    expect(imageBody({ prompt: 'an icon', size: [1024, 1024] })).toEqual({
      model: 'qwen-image-3.0',
      input: { messages: [{ role: 'user', content: [{ text: 'an icon' }] }] },
      parameters: { size: '1024*1024', n: 1, prompt_extend: true, watermark: false, response_format: 'b64_json' },
    });
    expect(imageBody({ prompt: 'gold', size: [768, 1344], image: 'data:image/png;base64,AAA', seed: 7 }).input.messages[0]!.content).toEqual([{ image: 'data:image/png;base64,AAA' }, { text: 'gold' }]);
  });

  it('creates a task asynchronously, polls it every 15 s and downloads the result without the key', async () => {
    const api = videoApi();
    const time = clock();
    const client = new DashScopeClient(KEY, null, { fetch: api.fetch, now: time.now, sleep: time.sleep });
    const id = await client.createVideoTask(videoTaskBody({ prompt: 'a ball', video: { ...video } }));
    expect(id).toBe('t-1');
    expect(api.calls[0]).toMatchObject({ url: `${BASE}/services/aigc/video-generation/video-synthesis`, method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', 'X-DashScope-Async': 'enable' } });
    const seen: string[] = [];
    const task = await client.waitForTask(id, { onStatus: (t) => seen.push(t.status) });
    expect(seen).toEqual(['PENDING', 'RUNNING', 'SUCCEEDED']);
    expect(task).toMatchObject({ status: 'SUCCEEDED', videoUrl: VIDEO_URL, usage: { duration: 5, SR: 720 } });
    expect(time.slept).toEqual([15_000, 15_000, 15_000]);
    expect(api.calls[1]).toMatchObject({ url: `${BASE}/tasks/t-1`, method: 'GET', headers: { Authorization: `Bearer ${KEY}` } });
    expect(api.calls[1]!.headers['X-DashScope-Async']).toBeUndefined();
    expect((await client.download(VIDEO_URL)).toString()).toBe('mp4-bytes');
    expect(api.calls.at(-1)!.headers).toEqual({});
  });

  it('keeps polling through a network blip or a 5xx, but not past the deadline', async () => {
    let n = 0;
    const flaky = fakeApi(() => (++n === 1 ? { error: new TypeError('fetch failed') } : n === 2 ? { status: 503, json: { code: 'ServiceUnavailable', message: 'busy' } } : { json: { output: { task_id: 't', task_status: 'SUCCEEDED', video_url: VIDEO_URL } } }));
    const time = clock();
    await expect(new DashScopeClient(KEY, null, { fetch: flaky.fetch, now: time.now, sleep: time.sleep }).waitForTask('t')).resolves.toMatchObject({ status: 'SUCCEEDED' });
    const stuck = fakeApi(() => ({ json: { output: { task_id: 't', task_status: 'RUNNING' } } }));
    const slow = clock();
    const error = await new DashScopeClient(KEY, null, { fetch: stuck.fetch, now: slow.now, sleep: slow.sleep }).waitForTask('t', { timeout: 20 * 60_000 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DashScopeError);
    expect(cloudError(error)).toBe('cloud-timeout');
    expect(stuck.polls()).toBe(80);
  });

  it('turns Model Studio’s errors into what the window explains', async () => {
    const client = (reply: Reply) => new DashScopeClient(KEY, null, { fetch: fakeApi(() => reply).fetch, sleep: async () => {} });
    const body = imageBody({ prompt: 'x', size: [768, 768] });
    expect(cloudError(await client({ status: 401, json: { code: 'InvalidApiKey', message: 'Invalid API-key provided.', request_id: 'r' } }).generateImage(body).catch((e: unknown) => e))).toBe('cloud-key');
    expect(cloudError(await client({ status: 403, json: { code: 'AllocationQuota.FreeTierOnly', message: 'The free tier of the model has been exhausted.' } }).generateImage(body).catch((e: unknown) => e))).toBe('cloud-free-tier');
    expect(cloudError(await client({ status: 400, json: { code: 'InvalidParameter', message: 'size is invalid' } }).generateImage(body).catch((e: unknown) => e))).toBe('InvalidParameter: size is invalid');
    expect(cloudError(await client({ status: 502 }).generateImage(body).catch((e: unknown) => e))).toBe('HTTP 502: Model Studio answered 502');
    const failed = await client({ json: { output: { task_id: 't', task_status: 'FAILED', code: 'DataInspectionFailed', message: 'Input data may contain inappropriate content.' } } })
      .waitForTask('t')
      .catch((e: unknown) => e);
    expect(cloudError(failed)).toBe('DataInspectionFailed: Input data may contain inappropriate content.');
  });
});

describe('cloud media jobs', () => {
  it('makes a video: create → poll → download, into marketing/media with its sidecar, beside a local image', async () => {
    const root = project();
    const api = videoApi();
    const { media, jobs } = await service(root, api);
    const local = await media.start({ cwd: root, kind: 'image', prompt: 'local icon', size: 'small' });
    expect(local.state).toBe('running');
    const job = await media.start({ cwd: root, kind: 'video', prompt: 'Promo: a golden ball spins!', size: 'small', image: join(root, 'icon.png'), video: { ...video, duration: 10, ratio: 'adaptive' }, seed: 3 });
    expect(job).toMatchObject({ engine: 'cloud', kind: 'video', state: 'checking', model: 'wan3.0-video', costUsd: 1 });
    await expect(media.start({ cwd: root, kind: 'video', prompt: 'another', size: 'small' })).rejects.toThrow(/already making/);
    const done = await media.result(job.id);
    expect(done).toMatchObject({ state: 'done', taskId: 't-1' });
    expect(jobs.filter((j) => j.engine === 'cloud').map((j) => j.state)).toEqual(['checking', 'queued', 'running', 'done']);
    const creates = api.calls.filter((c) => c.method === 'POST');
    expect(creates).toHaveLength(1);
    expect(creates[0]!.body.input.media[0]).toEqual({ type: 'first_frame', url: `data:image/png;base64,${PNG.toString('base64')}` });
    expect(creates[0]!.body.parameters).toMatchObject({ duration: 10, ratio: 'adaptive', seed: 3 });
    expect(done.output).toBe(join(root, MEDIA_DIR, '2026-12-23-10-00-00-promo-a-golden-ball-spins.mp4'));
    expect(readFileSync(done.output!, 'utf8')).toBe('mp4-bytes');
    const meta = JSON.parse(readFileSync(`${done.output}.metadata.json`, 'utf8'));
    expect(meta).toMatchObject({ prompt: 'Promo: a golden ball spins!', engine: 'cloud', model: 'wan3.0-video', kind: 'video', costUsd: 1, taskId: 't-1', resolution: '720P', ratio: 'adaptive', duration: 10, audio: true, firstFrame: 'icon.png', seed: 3, usage: { duration: 5, SR: 720 } });
    expect(JSON.stringify(meta)).not.toContain(KEY);
    expect(readdirSync(join(root, MEDIA_DIR)).filter((n) => n.endsWith('.part'))).toEqual([]);
    expect(await media.list(root)).toMatchObject([{ kind: 'video', prompt: 'Promo: a golden ball spins!', model: 'wan3.0-video', costUsd: 1 }]);
    expect((await media.status()).jobs.local).toMatchObject({ state: 'running', engine: 'local' });
  });

  it('makes and edits images in one call each, saving what came back inline', async () => {
    const root = project();
    const api = fakeApi((call) => (call.url.endsWith('/multimodal-generation/generation') ? { json: { output: { choices: [{ message: { role: 'assistant', content: [{ image: `data:image/png;base64,${PNG.toString('base64')}` }] } }] }, usage: { output_width: 768, output_height: 1344 } } } : { status: 404 }));
    const { media } = await service(root, api);
    const job = await media.start({ cwd: root, engine: 'cloud', kind: 'edit', prompt: 'make it gold', size: 'portrait', image: join(root, 'icon.png') });
    const done = await media.result(job.id);
    expect(done).toMatchObject({ state: 'done', model: 'qwen-image-3.0', costUsd: 0.033 });
    expect(readFileSync(done.output!)).toEqual(PNG);
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]!.headers['X-DashScope-Async']).toBeUndefined();
    expect(api.calls[0]!.body.parameters.size).toBe('768*1344');
    expect(JSON.parse(readFileSync(`${done.output}.metadata.json`, 'utf8'))).toMatchObject({ engine: 'cloud', kind: 'edit', source: 'icon.png', size: '768*1344' });
  });

  it('fails without retrying a paid call: a refused key, a used-up free quota, a failed task, a timeout', async () => {
    for (const [reply, error] of [
      [{ status: 401, json: { code: 'InvalidApiKey', message: 'Invalid API-key provided.' } }, 'cloud-key'],
      [{ status: 403, json: { code: 'AllocationQuota.FreeTierOnly', message: 'Free tier exhausted.' } }, 'cloud-free-tier'],
    ] as const) {
      const root = project();
      const api = fakeApi(() => reply);
      const { media } = await service(root, api);
      const job = await media.start({ cwd: root, kind: 'video', prompt: 'a ball', size: 'small', video });
      expect(await media.result(job.id)).toMatchObject({ state: 'failed', error });
      expect(api.calls).toHaveLength(1);
    }
    const root = project();
    const failing = videoApi({ json: { output: { task_id: 't-1', task_status: 'FAILED', code: 'InvalidParameter', message: 'The two modes are mutually exclusive.' } } });
    const one = await service(root, failing);
    const job = await one.media.start({ cwd: root, kind: 'video', prompt: 'a ball', size: 'small', video });
    expect(await one.media.result(job.id)).toMatchObject({ state: 'failed', error: 'InvalidParameter: The two modes are mutually exclusive.', taskId: 't-1' });
    expect(failing.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    const stuck = videoApi({ json: { output: { task_id: 't-1', task_status: 'RUNNING' } } });
    const two = await service(root, stuck);
    const slow = await two.media.start({ cwd: root, kind: 'video', prompt: 'a ball', size: 'small', video });
    expect(await two.media.result(slow.id)).toMatchObject({ state: 'failed', error: 'cloud-timeout', taskId: 't-1' });
    expect(stuck.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(existsSync(join(root, MEDIA_DIR))).toBe(false);
  });

  it('stopping stops the waiting (Model Studio can’t cancel) and nothing is saved', async () => {
    const root = project();
    const api = videoApi();
    // Sleeps until stopped.
    const sleep = (_ms: number, signal?: AbortSignal) => new Promise<void>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    const { media, jobs } = await service(root, api, { sleep });
    const job = await media.start({ cwd: root, kind: 'video', prompt: 'a ball', size: 'small', video });
    for (let i = 0; i < 20 && jobs.at(-1)!.state !== 'queued'; i++) await new Promise((r) => setImmediate(r));
    expect(jobs.at(-1)).toMatchObject({ state: 'queued', taskId: 't-1' });
    expect(media.stop(job.id)).toMatchObject({ state: 'stopped', taskId: 't-1' });
    expect(await media.result(job.id)).toMatchObject({ state: 'stopped' });
    await new Promise((r) => setImmediate(r));
    expect(jobs.at(-1)!.state).toBe('stopped');
    expect(api.polls()).toBe(0);
    expect(existsSync(join(root, MEDIA_DIR))).toBe(false);
  });

  it('needs a key, keeps it and the host in the keychain, and never makes video locally', async () => {
    const root = project();
    const api = fakeApi(() => ({ status: 500 }));
    const { media, secrets } = await service(root, api, { key: null });
    await expect(media.start({ cwd: root, kind: 'video', prompt: 'a ball', size: 'small', video })).rejects.toThrow(/API key/);
    await expect(media.start({ cwd: root, engine: 'local', kind: 'video', prompt: 'a ball', size: 'small', video })).rejects.toThrow(/cloud/);
    await expect(media.start({ cwd: root, kind: 'video', prompt: 'a ball', size: 'small', video: { ...video, model: 'wan2.6-i2v-flash' } })).rejects.toThrow(/first frame/);
    expect(media.estimate({ cwd: root, kind: 'video', prompt: 'a ball', size: 'small', video: { ...video, resolution: '1080P', duration: 15 } })).toEqual({ model: 'wan3.0-video', usd: 3 });
    expect((await media.status()).cloud).toEqual({ configured: false, host: null });
    await expect(media.setCloud({ key: 'not-a-key' })).rejects.toThrow(/sk-/);
    await expect(media.setCloud({ key: KEY, host: 'example.com' })).rejects.toThrow(/aliyuncs/);
    expect(await secrets.has(CLOUD_KEY)).toBe(false);
    expect(await media.setCloud({ key: ` ${KEY} `, host: 'ws-abc' })).toEqual({ configured: true, host: 'ws-abc.ap-southeast-1.maas.aliyuncs.com' });
    expect(await secrets.get(CLOUD_KEY)).toBe(KEY);
    expect(await media.setCloud({ host: '' })).toEqual({ configured: true, host: null });
    expect(await secrets.get(CLOUD_HOST)).toBeNull();
    expect(await media.setCloud(null)).toEqual({ configured: false, host: null });
    expect(api.calls).toEqual([]);
  });
});
