import { app, type WebContents } from 'electron';
import { writeHeapSnapshot } from 'node:v8';
import type { Worker } from 'node:worker_threads';

/** Startup marks and memory readings for measuring the app (AC_DEBUG only; silent otherwise). */
const on = !!process.env.AC_DEBUG;
const mb = (bytes: number) => Math.round(bytes / 1048576);

/** Milliseconds since this process started, with what just happened. */
export function mark(label: string): void {
  if (on) console.log(`[perf] ${label} at ${Math.round(performance.now())} ms`);
}

/** The main isolate's, the indexer's and the window's heaps, and every Electron process's memory, once. */
export async function memoryReport(label: string, worker: Worker | null, page: WebContents | null): Promise<void> {
  if (!on) return;
  const m = process.memoryUsage();
  const w = worker ? await worker.getHeapStatistics().catch(() => null) : null;
  const r = page && !page.isDestroyed() ? ((await page.executeJavaScript('({ used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize, nodes: document.getElementsByTagName("*").length, mode: document.querySelector(".body")?.className })').catch(() => null)) as { used: number; total: number; nodes: number; mode: string } | null) : null;
  const procs = app.getAppMetrics().map((p) => `${p.type}:${p.pid}=${Math.round(p.memory.workingSetSize / 1024)}MB`);
  console.log(
    `[perf] memory ${label}: main rss=${mb(m.rss)} heapUsed=${mb(m.heapUsed)} heapTotal=${mb(m.heapTotal)} external=${mb(m.external)} arrayBuffers=${mb(m.arrayBuffers)}` +
      (w ? ` | indexer heapUsed=${mb(w.used_heap_size)} heapTotal=${mb(w.total_heap_size)} external=${mb(w.external_memory)}` : ' | indexer none') +
      (r ? ` | window heapUsed=${mb(r.used)} heapTotal=${mb(r.total)} nodes=${r.nodes} ${r.mode}` : '') +
      ` | ${procs.join(' ')}`,
  );
}

/**
 * Readings at a few points after the index is ready. AC_PERF_HIDE_AT (ms after that) hides the window,
 * to measure in the background; AC_PERF_SNAPSHOT (a folder) saves the main heap there a minute in.
 */
export function watchMemory(worker: () => Worker | null, page: () => WebContents | null, hide: () => void): void {
  if (!on) return;
  for (const s of [15, 45, 90, 150, 200]) setTimeout(() => void memoryReport(`+${s}s after ready`, worker(), page()), s * 1000).unref();
  const hideAt = Number(process.env.AC_PERF_HIDE_AT);
  if (hideAt > 0) setTimeout(hide, hideAt).unref();
  const dir = process.env.AC_PERF_SNAPSHOT;
  if (dir) setTimeout(() => console.log(`[perf] heap snapshot ${writeHeapSnapshot(`${dir}/main-${Date.now()}.heapsnapshot`)}`), 60_000).unref();
}
