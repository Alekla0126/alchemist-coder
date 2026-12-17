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

async function fixture(stateFile, stepMs = 30) {
  const { server, stopRunner } = createOrganizationServer({ origin, stateFile, ownerToken, ideToken, organization, stepMs });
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
