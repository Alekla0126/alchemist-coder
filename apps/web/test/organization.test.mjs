import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createOrganizationServer } from '../server.mjs';

const origin = 'http://127.0.0.1:8787';
const ownerToken = 'test-console-key-not-for-deployment';
const ideToken = 'test-read-only-key-not-for-deployment';
const organization = 'Alchemist Coder QA';
const ide = { Authorization: `Bearer ${ideToken}` };

async function fixture(stateFile, stepMs = 30, runClaude) {
  const { server, stopRunner } = createOrganizationServer({ origin, stateFile, ownerToken, ideToken, organization, stepMs, runClaude });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  return {
    request: (route, options) => fetch(`http://127.0.0.1:${server.address().port}${route}`, options),
    async close() {
      await stopRunner();
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}

function post(request, path, body, headers = {}) {
  return request(path, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
}

async function operator(request) {
  const login = await post(request, '/api/session', { token: ownerToken });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  return { Cookie: cookie.split(';', 1)[0] };
}

async function findRun(request, runId, status) {
  for (let time = 0; time < 3000; time += 20) {
    const snapshot = await (await request('/api/organization', { headers: ide })).json();
    const run = snapshot.runs.find(({ id }) => id === runId);
    if (run?.status === status) return run;
    await delay(20);
  }
  assert.fail(`Run ${runId} did not reach ${status}`);
}

test('web operator starts a durable run and IDE can read its receipt', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'alchemist-organization-'));
  const stateFile = join(dir, 'organization.json');
  let service = await fixture(stateFile, 125);
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
  const { request } = service;
  const body = { workflowId: 'check-console', requestId: randomUUID() };

  assert.equal((await request('/api/organization')).status, 401);
  assert.equal((await post(request, '/api/runs', body, ide)).status, 401);
  assert.equal((await post(request, '/api/session', { token: ideToken })).status, 401);
  const browser = await operator(request);
  assert.equal((await post(request, '/api/runs', body, { ...browser, Origin: 'https://unrelated.example' })).status, 403);
  assert.equal((await post(request, '/api/runs', { ...body, workflowId: 'unknown' }, browser)).status, 400);
  const started = await post(request, '/api/runs', body, browser);
  assert.equal(started.status, 201);
  const { id } = await started.json();
  const duplicate = await post(request, '/api/runs', body, browser);
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), { id });
  assert.equal((await post(request, '/api/runs', { ...body, requestId: randomUUID() }, browser)).status, 409);
  const run = await findRun(request, id, 'completed');
  assert.deepEqual(run.steps.map(({ status }) => status), ['passed', 'passed', 'passed']);
  assert.equal(Object.hasOwn(run, 'requestId'), false);
  assert.match(run.result, /registro persistente/);
  assert.equal((await (await request('/api/organization', { headers: browser })).json()).organization, organization);
  await service.close();
  service = await fixture(stateFile);
  assert.deepEqual(await findRun(service.request, id, 'completed'), run);
});

test('the journal marks a lost run interrupted and records cancellations', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'alchemist-interruption-'));
  const stateFile = join(dir, 'organization.json');
  const priorId = randomUUID();
  await writeFile(stateFile, JSON.stringify({ version: 1, runs: [{ id: priorId, status: 'running' }] }));
  const service = await fixture(stateFile, 125);
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
  const { request } = service;
  const browser = await operator(request);

  assert.match((await findRun(request, priorId, 'interrupted')).result, /reinició/);
  const response = await post(request, '/api/runs', { workflowId: 'check-console', requestId: randomUUID() }, browser);
  assert.equal(response.status, 201);
  const { id } = await response.json();
  await findRun(request, id, 'running');
  assert.equal((await post(request, `/api/runs/${id}/cancel`, {}, ide)).status, 401);
  assert.equal((await post(request, `/api/runs/${id}/cancel`, {}, browser)).status, 202);
  const cancelled = await findRun(request, id, 'cancelled');
  const saved = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal(saved.runs[0].status, cancelled.status);
  assert.equal(saved.runs[1].status, 'interrupted');
});

test('the organization lists every department as its own workflow', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'alchemist-teams-'));
  const stateFile = join(dir, 'organization.json');
  const service = await fixture(stateFile);
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
  const snapshot = await (await service.request('/api/organization', { headers: ide })).json();
  assert.deepEqual(snapshot.workflows.map(({ team }) => team), ['Calidad', 'Desarrollo', 'Ventas', 'Finanzas', 'Marketing']);
  assert.deepEqual(snapshot.workflows.map(({ id }) => id), [
    'check-console', 'check-repo-status', 'check-organization-state', 'check-financial-data', 'check-marketing-recommendation',
  ]);
  for (const item of snapshot.workflows) assert.ok(typeof item.title === 'string' && item.title.length > 0);
  assert.deepEqual(snapshot.runs, []);
});

test('Desarrollo reports the real, read-only repository status', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'alchemist-dev-'));
  const stateFile = join(dir, 'organization.json');
  const service = await fixture(stateFile, 10);
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
  const { request } = service;
  const browser = await operator(request);
  const started = await post(request, '/api/runs', { workflowId: 'check-repo-status', requestId: randomUUID() }, browser);
  assert.equal(started.status, 201);
  const { id } = await started.json();
  const run = await findRun(request, id, 'completed');
  assert.equal(run.team, 'Desarrollo');
  assert.match(run.steps[0].detail, /árbol de trabajo/);
  assert.match(run.steps[1].detail, /^HEAD apunta a: /);
});

test('Ventas checks the organization state file honestly, without inventing sales figures', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'alchemist-ventas-'));
  const stateFile = join(dir, 'organization.json');
  const service = await fixture(stateFile, 10);
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
  const { request } = service;
  const browser = await operator(request);
  const started = await post(request, '/api/runs', { workflowId: 'check-organization-state', requestId: randomUUID() }, browser);
  const { id } = await started.json();
  const run = await findRun(request, id, 'completed');
  assert.equal(run.team, 'Ventas');
  assert.match(run.steps[0].detail, /legible y tiene un formato válido/);
  assert.match(run.steps[1].detail, /no mide ventas reales/);
});

test('Finanzas reports "Sin dato" for revenue, expenses and profit instead of fabricating numbers', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'alchemist-finanzas-'));
  const stateFile = join(dir, 'organization.json');
  const service = await fixture(stateFile, 10);
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
  const { request } = service;
  const browser = await operator(request);
  const started = await post(request, '/api/runs', { workflowId: 'check-financial-data', requestId: randomUUID() }, browser);
  const { id } = await started.json();
  const run = await findRun(request, id, 'completed');
  assert.equal(run.team, 'Finanzas');
  assert.equal(run.steps.length, 3);
  for (const step of run.steps) {
    assert.match(step.detail, /^Sin dato\./);
    assert.doesNotMatch(step.detail, /\d/);
  }
});

test('Marketing asks the claude CLI for a recommendation through a mocked call, never the real CLI', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'alchemist-marketing-'));
  const stateFile = join(dir, 'organization.json');
  const calls = [];
  const runClaude = async (prompt) => {
    calls.push(prompt);
    return { ok: true, text: 'Lanza una promoción cruzada entre Soccer24 y Clutch durante los playoffs.' };
  };
  const service = await fixture(stateFile, 10, runClaude);
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
  const { request } = service;
  const browser = await operator(request);
  const started = await post(request, '/api/runs', { workflowId: 'check-marketing-recommendation', requestId: randomUUID() }, browser);
  const { id } = await started.json();
  const run = await findRun(request, id, 'completed');
  assert.equal(calls.length, 1);
  assert.match(calls[0], /The Alchemist Code/);
  assert.equal(run.steps[0].detail, 'Lanza una promoción cruzada entre Soccer24 y Clutch durante los playoffs.');
  assert.match(run.result, /recomendación de marketing/);
});

test('Marketing reports a clear status and keeps the server up when the claude CLI is unavailable', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'alchemist-marketing-missing-'));
  const stateFile = join(dir, 'organization.json');
  const runClaude = async () => ({ ok: false, reason: 'not-installed' });
  const service = await fixture(stateFile, 10, runClaude);
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
  const { request } = service;
  const browser = await operator(request);
  const started = await post(request, '/api/runs', { workflowId: 'check-marketing-recommendation', requestId: randomUUID() }, browser);
  const { id } = await started.json();
  const run = await findRun(request, id, 'failed');
  assert.match(run.result, /falló/);
  assert.match(run.steps[0].detail, /CLI de claude no está instalado/);
  // The server itself must not have crashed: it still answers the next request.
  assert.equal((await request('/api/organization', { headers: ide })).status, 200);
});

test('each team runs independently: starting one does not block another', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'alchemist-concurrency-'));
  const stateFile = join(dir, 'organization.json');
  const service = await fixture(stateFile, 200);
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
  const { request } = service;
  const browser = await operator(request);
  const first = await post(request, '/api/runs', { workflowId: 'check-console', requestId: randomUUID() }, browser);
  assert.equal(first.status, 201);
  const second = await post(request, '/api/runs', { workflowId: 'check-repo-status', requestId: randomUUID() }, browser);
  assert.equal(second.status, 201);
  const duringFirst = await post(request, '/api/runs', { workflowId: 'check-console', requestId: randomUUID() }, browser);
  assert.equal(duringFirst.status, 409);
  const { id: firstId } = await first.json();
  const { id: secondId } = await second.json();
  await findRun(request, firstId, 'completed');
  await findRun(request, secondId, 'completed');
});
