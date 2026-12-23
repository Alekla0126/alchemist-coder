import { app } from 'electron';
import type { Worker } from 'node:worker_threads';

/** Startup marks and memory readings for measuring the app (AC_DEBUG only; silent otherwise). */
const on = !!process.env.AC_DEBUG;
const mb = (bytes: number) => Math.round(bytes / 1048576);

/** Milliseconds since this process started, with what just happened. */
export function mark(label: string): void {
  if (on) console.log(`[perf] ${label} at ${Math.round(performance.now())} ms`);
}

/** The main isolate's and the indexer's heaps, and every Electron process's memory, once. */
export async function memoryReport(label: string, worker: Worker | null): Promise<void> {
  if (!on) return;
  const m = process.memoryUsage();
  const w = worker ? await worker.getHeapStatistics().catch(() => null) : null;
  const procs = app.getAppMetrics().map((p) => `${p.type}:${p.pid}=${Math.round(p.memory.workingSetSize / 1024)}MB`);
  console.log(
    `[perf] memory ${label}: main rss=${mb(m.rss)} heapUsed=${mb(m.heapUsed)} heapTotal=${mb(m.heapTotal)} external=${mb(m.external)} arrayBuffers=${mb(m.arrayBuffers)}` +
      (w ? ` | indexer heapUsed=${mb(w.used_heap_size)} heapTotal=${mb(w.total_heap_size)} external=${mb(w.external_memory)}` : ' | indexer none') +
      ` | ${procs.join(' ')}`,
  );
}

/** Readings at a few points after the index is ready (AC_PERF_HIDE_AT: hides the window then, to measure in the background). */
export function watchMemory(worker: () => Worker | null, hide: () => void): void {
  if (!on) return;
  for (const s of [15, 45, 90, 150]) setTimeout(() => void memoryReport(`+${s}s after ready`, worker()), s * 1000).unref();
  const hideAt = Number(process.env.AC_PERF_HIDE_AT);
  if (hideAt > 0) setTimeout(hide, hideAt).unref();
}
