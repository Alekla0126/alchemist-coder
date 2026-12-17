import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const workflow = Object.freeze({ id: 'check-console', title: 'Verificar la consola del servidor', team: 'Calidad' });

const checks = [
  ['Entorno de ejecución', () => `Node ${process.versions.node} en ${process.platform}/${process.arch}.`],
  ['Archivos de la consola', () => {
    const html = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
    const script = readFileSync(new URL('./public/organization.js', import.meta.url), 'utf8');
    if (!html.includes('/organization.js') || !script.includes('/api/organization')) throw new Error('Console assets do not match');
    return 'La página referencia el cliente y el cliente consulta el estado de Organización.';
  }],
  ['Registro persistente', (stateFile, id) => {
    const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
    if (!saved.runs.some((run) => run.id === id)) throw new Error('Run is missing from the journal');
    return 'La ejecución está registrada en el almacenamiento del servidor.';
  }],
];

export class OrganizationRunner {
  #state;
  #stateFile;
  #stepMs;
  #active;

  constructor(stateFile, stepMs) {
    this.#stateFile = stateFile;
    this.#stepMs = stepMs;
    mkdirSync(dirname(stateFile), { recursive: true, mode: 0o700 });
    try {
      this.#state = JSON.parse(readFileSync(stateFile, 'utf8'));
      if (this.#state.version !== 1 || !Array.isArray(this.#state.runs)) throw new Error('Unsupported organization state');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.#state = { version: 1, runs: [] };
    }
    for (const run of this.#state.runs) {
      if (!['queued', 'running', 'cancelling'].includes(run.status)) continue;
      run.status = 'interrupted';
      run.finishedAt = new Date().toISOString();
      run.result = 'El servidor se reinició. Puedes iniciar una nueva comprobación.';
    }
    this.#save();
  }

  #save() {
    const temporary = `${this.#stateFile}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(this.#state, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.#stateFile);
  }

  snapshot(name) {
    return {
      organization: name,
      workflow,
      runs: this.#state.runs.slice(0, 30).map(({ requestId: _requestId, ...run }) => run),
    };
  }

  start(requestId) {
    const prior = this.#state.runs.find((run) => run.requestId === requestId);
    if (prior) return { id: prior.id, created: false };
    if (this.#active) return null;
    const run = {
      id: randomUUID(), requestId, status: 'queued', title: workflow.title, team: workflow.team,
      createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
      steps: checks.map(([label]) => ({ label, status: 'pending', detail: null })), result: null,
    };
    this.#state.runs.unshift(run);
    try {
      this.#save();
    } catch (error) {
      this.#state.runs.shift();
      throw error;
    }
    const controller = new AbortController();
    this.#active = { run, controller, done: this.#execute(run, controller.signal) };
    return { id: run.id, created: true };
  }

  async #execute(run, signal) {
    try {
      await delay(0, undefined, { signal });
      run.startedAt = new Date().toISOString();
      run.status = 'running';
      for (const [index, [, check]] of checks.entries()) {
        const step = run.steps[index];
        step.status = 'running';
        this.#save();
        await delay(this.#stepMs, undefined, { signal });
        step.detail = check(this.#stateFile, run.id);
        step.status = 'passed';
        this.#save();
      }
      run.status = 'completed';
      run.result = 'La consola y el registro persistente funcionan en este servidor.';
    } catch (error) {
      const cancelled = signal.aborted;
      run.status = cancelled ? 'cancelled' : 'failed';
      run.result = cancelled ? 'La comprobación fue cancelada.' : 'Una comprobación falló. Consulta el paso marcado.';
      const current = run.steps.find((step) => step.status === 'running');
      if (current) current.status = cancelled ? 'cancelled' : 'failed';
      if (!cancelled) console.error('Server check failed:', error.message);
    } finally {
      run.finishedAt = new Date().toISOString();
      this.#active = undefined;
      try {
        this.#save();
      } catch (error) {
        console.error('Could not persist the final run status:', error.message);
        run.status = 'failed';
        run.result = 'El servidor no pudo guardar el resultado.';
      }
    }
  }

  cancel(id) {
    const job = this.#active;
    if (!job || job.run.id !== id) return false;
    if (job.run.status !== 'cancelling') {
      job.run.status = 'cancelling';
      this.#save();
      job.controller.abort();
    }
    return true;
  }

  async close() {
    const job = this.#active;
    if (job) {
      this.cancel(job.run.id);
      await job.done;
    }
  }
}
