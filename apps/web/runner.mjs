import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
// The repo this server's own files live in, however the Calidad check discovers "the repo": relative
// to this module (apps/web/runner.mjs), two levels up is the repository root.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

const calidadChecks = [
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

// Read-only: reports what HEAD and the working tree look like, never writes, commits or pushes.
const desarrolloChecks = [
  ['Estado del árbol de trabajo', async () => {
    const { stdout } = await execFileAsync('git', ['status', '--short'], { cwd: repoRoot, timeout: 10_000 });
    const changes = stdout.trim();
    return changes
      ? `El árbol de trabajo tiene cambios sin confirmar:\n${changes}`
      : 'El árbol de trabajo está limpio: no hay cambios sin confirmar.';
  }],
  ['HEAD actual', async () => {
    const { stdout } = await execFileAsync('git', ['log', '-1', '--oneline'], { cwd: repoRoot, timeout: 10_000 });
    return `HEAD apunta a: ${stdout.trim()}`;
  }],
];

// A first increment for Ventas: it does not have real sales figures yet, so it verifies something it
// can honestly claim — that the organization's own journal file is readable and well-formed.
const ventasChecks = [
  ['Estado de la organización', (stateFile) => {
    const parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
    if (parsed.version !== 1 || !Array.isArray(parsed.runs)) throw new Error('El archivo de estado de la organización no tiene el formato esperado.');
    return `El archivo de estado de la organización es legible y tiene un formato válido (${parsed.runs.length} ejecuciones registradas).`;
  }],
  ['Alcance de esta comprobación', () => 'Esta comprobación técnica no mide ventas reales ni tráfico de la tienda; confirma que la infraestructura que alimentará esos reportes funciona.'],
];

// Deliberately a placeholder, not a bug: no revenue/expense/profit figures are fabricated. Real
// numbers need a company-data connector (the MarketingEngine/Mando scripts) that isn't wired up yet.
const finanzasChecks = [
  ['Ingresos', () => 'Sin dato. Los ingresos reales requieren un conector de datos de la empresa (scripts de MarketingEngine/Mando) que todavía no está integrado en este servidor.'],
  ['Gastos', () => 'Sin dato. Los gastos reales requieren el mismo conector de datos de la empresa, todavía no integrado.'],
  ['Beneficio', () => 'Sin dato. El beneficio se calcula a partir de ingresos y gastos; ambos están pendientes de conectar.'],
];

const marketingPrompt = 'Eres un asesor de marketing de aplicaciones móviles. En 1 a 3 frases, da UNA recomendación de '
  + 'marketing concreta y accionable para "The Alchemist Code", el portafolio de apps móviles de un desarrollador '
  + 'independiente (incluye Soccer24, Komodo VPN, PeakPlay, Clutch, PDF Master, Instanotes, entre otras). No inventes '
  + 'cifras ni uses herramientas: responde directamente con tu recomendación.';

/**
 * Shells out to the `claude` CLI non-interactively, reusing the same harness module the desktop app
 * drives its Claude Code sessions through (packages/harness), instead of spawning it a new way here.
 * Imported dynamically so a deployment that doesn't ship that package (or the CLI) degrades to a
 * clear status instead of failing to load this whole module.
 */
async function defaultRunClaude(prompt, { cwd = repoRoot, model = process.env.ALCHEMIST_MARKETING_MODEL || 'sonnet', timeoutMs = 45_000 } = {}) {
  let claudeCodeHarness, detectBinary;
  try {
    ({ claudeCodeHarness } = await import('../../packages/harness/src/claude-code.ts'));
    ({ detectBinary } = await import('../../packages/harness/src/detect.ts'));
  } catch (error) {
    return { ok: false, reason: 'harness-unavailable', note: error.message };
  }
  const detection = await detectBinary('claude');
  if (!detection.installed) return { ok: false, reason: 'not-installed' };
  // No provider overrides: the CLI uses whatever Anthropic account it is already signed in with.
  const provider = {
    id: 'direct', label: 'Direct', edition: 'community', harnesses: ['claude-code'],
    capabilities: { toolSearch: false, webFetch: false, webSearch: false, subagents: false },
    models: async () => [], env: async () => ({}),
  };
  const handle = claudeCodeHarness().run({ cwd, prompt, provider, model, permissionMode: 'default' });
  return new Promise((settle) => {
    let text = '';
    let note = '';
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe();
      settle(result);
    };
    const timer = setTimeout(() => { handle.stop(); finish({ ok: false, reason: 'timeout' }); }, timeoutMs);
    const unsubscribe = handle.onEvent((event) => {
      if (event.type === 'text') text += event.text;
      else if (event.type === 'error') note = event.message;
      else if (event.type === 'stderr') note ||= event.text.trim().split('\n').at(-1) ?? '';
      else if (event.type === 'status' && event.status !== 'running') {
        finish(event.status === 'done'
          ? (text.trim() ? { ok: true, text: text.trim() } : { ok: false, reason: 'empty-response', note })
          : { ok: false, reason: event.status, note });
      }
    });
  });
}

const failureReasons = {
  'not-installed': 'el CLI de claude no está instalado o no se encontró en PATH',
  'harness-unavailable': 'el módulo que habla con el CLI de Claude no está disponible en este servidor',
  'empty-response': 'el CLI de claude no devolvió texto',
  timeout: 'se agotó el tiempo de espera de la respuesta',
  error: 'el CLI de claude devolvió un error',
  interrupted: 'la ejecución fue interrumpida',
};

function createMarketingChecks({ runClaude = defaultRunClaude } = {}) {
  return [
    ['Recomendación de marketing (IA)', async () => {
      const result = await runClaude(marketingPrompt);
      if (result.ok) return result.text;
      const reason = failureReasons[result.reason] ?? `estado inesperado "${result.reason}"`;
      const detail = result.note ? `${reason} (${result.note})` : reason;
      throw new Error(`No se pudo generar la recomendación de marketing: ${detail}.`);
    }],
  ];
}

const workflowDefs = [
  {
    id: 'check-console', title: 'Verificar la consola del servidor', team: 'Calidad',
    successResult: 'La consola y el registro persistente funcionan en este servidor.',
    buildChecks: () => calidadChecks,
  },
  {
    id: 'check-repo-status', title: 'Revisar el estado del repositorio', team: 'Desarrollo',
    successResult: 'Se revisó el estado del repositorio sin modificarlo.',
    buildChecks: () => desarrolloChecks,
  },
  {
    id: 'check-organization-state', title: 'Verificar la integridad del estado de la organización', team: 'Ventas',
    successResult: 'Se verificó la integridad técnica del estado de la organización; esta comprobación no mide ventas reales.',
    buildChecks: () => ventasChecks,
  },
  {
    id: 'check-financial-data', title: 'Revisar datos financieros', team: 'Finanzas',
    successResult: 'No hay datos financieros reales disponibles todavía (ver "Sin dato" en cada paso).',
    buildChecks: () => finanzasChecks,
  },
  {
    id: 'check-marketing-recommendation', title: 'Generar una recomendación de marketing', team: 'Marketing',
    successResult: 'Se generó una recomendación de marketing con el CLI de claude.',
    buildChecks: (deps) => createMarketingChecks(deps),
  },
];

/** Public metadata for every team's workflow (no executable checks): what server.mjs validates and exposes. */
export const workflows = Object.freeze(workflowDefs.map(({ id, title, team }) => Object.freeze({ id, title, team })));

export class OrganizationRunner {
  #state;
  #stateFile;
  #stepMs;
  #workflows;
  #active = new Map();

  constructor(stateFile, stepMs, deps = {}) {
    this.#stateFile = stateFile;
    this.#stepMs = stepMs;
    this.#workflows = workflowDefs.map((def) => ({ ...def, checks: def.buildChecks(deps) }));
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
      workflows: this.#workflows.map(({ id, title, team }) => ({ id, title, team })),
      runs: this.#state.runs.slice(0, 30).map(({ requestId: _requestId, ...run }) => run),
    };
  }

  start(workflowId, requestId) {
    const workflow = this.#workflows.find((item) => item.id === workflowId);
    if (!workflow) return undefined;
    const prior = this.#state.runs.find((run) => run.requestId === requestId && run.workflowId === workflowId);
    if (prior) return { id: prior.id, created: false };
    if (this.#active.has(workflowId)) return null;
    const run = {
      id: randomUUID(), requestId, workflowId, status: 'queued', title: workflow.title, team: workflow.team,
      createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
      steps: workflow.checks.map(([label]) => ({ label, status: 'pending', detail: null })), result: null,
    };
    this.#state.runs.unshift(run);
    try {
      this.#save();
    } catch (error) {
      this.#state.runs.shift();
      throw error;
    }
    const controller = new AbortController();
    const job = { run, controller, done: null };
    job.done = this.#execute(run, workflow, controller.signal);
    this.#active.set(workflowId, job);
    return { id: run.id, created: true };
  }

  async #execute(run, workflow, signal) {
    try {
      await delay(0, undefined, { signal });
      run.startedAt = new Date().toISOString();
      run.status = 'running';
      for (const [index, [, check]] of workflow.checks.entries()) {
        const step = run.steps[index];
        step.status = 'running';
        this.#save();
        await delay(this.#stepMs, undefined, { signal });
        step.detail = await check(this.#stateFile, run.id);
        step.status = 'passed';
        this.#save();
      }
      run.status = 'completed';
      run.result = workflow.successResult;
    } catch (error) {
      const cancelled = signal.aborted;
      run.status = cancelled ? 'cancelled' : 'failed';
      run.result = cancelled ? 'La comprobación fue cancelada.' : 'Una comprobación falló. Consulta el paso marcado.';
      const current = run.steps.find((step) => step.status === 'running');
      if (current) {
        current.status = cancelled ? 'cancelled' : 'failed';
        // The step's own detail carries a clear, human-readable reason (e.g. a missing CLI); the
        // server log keeps the full error for operators.
        if (!cancelled) current.detail = error.message;
      }
      if (!cancelled) console.error('Server check failed:', error.message);
    } finally {
      run.finishedAt = new Date().toISOString();
      this.#active.delete(run.workflowId);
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
    for (const job of this.#active.values()) {
      if (job.run.id !== id) continue;
      if (job.run.status !== 'cancelling') {
        job.run.status = 'cancelling';
        this.#save();
        job.controller.abort();
      }
      return true;
    }
    return false;
  }

  async close() {
    const jobs = [...this.#active.values()];
    for (const job of jobs) this.cancel(job.run.id);
    await Promise.all(jobs.map((job) => job.done));
  }
}
