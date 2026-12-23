import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MediaJob } from '../src/shared/api';
import { MediaService, MEDIA_DIR, installCommand, mfluxArgs, progressOf } from '../src/main/media';

function project() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ac-media-')));
  writeFileSync(join(root, 'icon.png'), 'png');
  return root;
}

/** A child process the test plays: it writes what mflux would and exits when told. */
function fakeChild() {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: undefined as number | undefined, kill: () => true });
  return child;
}

function service(root: string, free: number[] = [40]) {
  const jobs: MediaJob[] = [];
  const spawned: Array<{ command: string; args: string[] }> = [];
  const child = fakeChild();
  const inside = (p: unknown) => {
    if (typeof p !== 'string' || !p.startsWith(root)) throw new Error('Path is outside of your projects');
    return p;
  };
  const media = new MediaService({ projectFolder: inside, resolveInside: inside }, (job) => jobs.push(job), {
    spawn: (command, args) => (spawned.push({ command, args }), child as never),
    free: async () => free.shift() ?? 40,
    which: (bin) => (bin.startsWith('mflux') || bin === 'uv' ? `/bin/${bin}` : null),
    totalGb: 16,
    now: () => Date.UTC(2026, 11, 23, 10, 0, 0),
  });
  return { media, jobs, spawned, child };
}

describe('local media generation', () => {
  it('runs Qwen-Image through mflux at 3 bits with low RAM on a 16 GB Mac, and Qwen-Image-Edit 2511 on a project image', () => {
    expect(mfluxArgs({ cwd: '/p', kind: 'image', prompt: 'a soccer ball icon', size: 'square' }, '/p/out.png', 16)).toEqual(['--prompt', 'a soccer ball icon', '--width', '1024', '--height', '1024', '-q', '3', '--low-ram', '--metadata', '--output', '/p/out.png']);
    expect(mfluxArgs({ cwd: '/p', kind: 'edit', prompt: 'make it gold', size: 'small', image: '/p/icon.png', seed: 7 }, '/p/o.png', 64)).toEqual(['--model', 'qwen-image-edit-2511', '--image-paths', '/p/icon.png', '--prompt', 'make it gold', '--width', '768', '--height', '768', '-q', '8', '--seed', '7', '--metadata', '--output', '/p/o.png']);
    expect(installCommand((b) => b === 'pipx')).toBe('pipx install mflux');
  });

  it('reads denoising steps and the first download from mflux output', () => {
    expect(progressOf(' 40%|████      | 12/30 [01:10<01:45,  5.83s/it]')).toEqual({ phase: 'running', step: 12, steps: 30 });
    expect(progressOf('Fetching 14 files:  21%|██▏       | 3/14 [00:10<00:40]')).toEqual({ phase: 'downloading' });
    expect(progressOf('model.safetensors: 45%|███▌ | 1.2G/2.6G [00:31<00:35, 39.1MB/s]')).toEqual({ phase: 'downloading' });
    expect(progressOf('Loading weights...')).toBeNull();
  });

  it("doesn't start while the Mac is short of memory", async () => {
    const root = project();
    const { media, spawned } = service(root, [9]);
    const job = await media.start({ cwd: root, kind: 'image', prompt: 'promo banner', size: 'small' });
    expect(job).toMatchObject({ state: 'failed', error: 'low-memory:9' });
    expect(spawned).toEqual([]);
  });

  it('makes one image at a time into marketing/media, with its progress, and lists it', async () => {
    const root = project();
    const { media, jobs, spawned, child } = service(root);
    const job = await media.start({ cwd: root, kind: 'image', prompt: 'Promo banner, neon!', size: 'portrait' });
    expect(job.state).toBe('running');
    expect(job.output).toBe(join(root, MEDIA_DIR, '2026-12-23-10-00-00-promo-banner-neon.png'));
    expect(spawned[0]!.command).toBe('/bin/mflux-generate-qwen');
    await expect(media.start({ cwd: root, kind: 'image', prompt: 'another', size: 'small' })).rejects.toThrow(/Another image/);
    child.stderr.emit('data', Buffer.from('Fetching 3 files: 33%|███ | 1/3 [00:01<00:02]\r'));
    child.stderr.emit('data', Buffer.from(' 50%|█████ | 10/20 [00:50<00:50, 5.0s/it]\r'));
    expect(jobs.at(-1)).toMatchObject({ state: 'running', step: 10, steps: 20 });
    expect(jobs.some((j) => j.state === 'downloading')).toBe(true);
    writeFileSync(job.output!, 'png');
    writeFileSync(join(root, MEDIA_DIR, '2026-12-23-10-00-00-promo-banner-neon.png.metadata.json'), JSON.stringify({ prompt: 'Promo banner, neon!' }));
    child.emit('exit', 0, null);
    expect(jobs.at(-1)).toMatchObject({ state: 'done' });
    expect(await media.list(root)).toMatchObject([{ name: '2026-12-23-10-00-00-promo-banner-neon.png', kind: 'image', prompt: 'Promo banner, neon!' }]);
  });

  it('edits only images inside the project, and stopping ends the job', async () => {
    const root = project();
    mkdirSync(join(root, MEDIA_DIR), { recursive: true });
    const { media, spawned, jobs } = service(root);
    await expect(media.start({ cwd: root, kind: 'edit', prompt: 'gold', size: 'small', image: '/etc/hosts' })).rejects.toThrow(/outside/);
    await media.start({ cwd: root, kind: 'edit', prompt: 'gold', size: 'small', image: join(root, 'icon.png') });
    expect(spawned[0]!.command).toBe('/bin/mflux-generate-qwen-edit');
    expect(media.stop()).toMatchObject({ state: 'stopped' });
    expect(jobs.at(-1)!.state).toBe('stopped');
  });

  it('says how to install mflux, and offers video only with memory for Wan', async () => {
    const root = project();
    const none = new MediaService({ projectFolder: () => root, resolveInside: () => root }, () => {}, { which: (b) => (b === 'uv' ? '/bin/uv' : null), free: async () => 30, totalGb: 16 });
    expect(await none.status()).toMatchObject({ engine: null, install: 'uv tool install --upgrade mflux', totalGb: 16, freePercent: 30, minFree: 15, video: false, job: null });
  });
});
