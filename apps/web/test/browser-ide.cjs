const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium, _electron } = require('playwright');

const root = resolve(__dirname, '../../..');
const output = resolve(process.env.ALCHEMIST_EVIDENCE_PATH ?? 'output/playwright');
const origin = 'http://127.0.0.1:8787';
const image = process.env.ALCHEMIST_TEST_IMAGE ?? 'alchemist-coder-web:test';
const ownerToken = randomBytes(32).toString('hex');
const ideToken = randomBytes(32).toString('hex');
const organization = 'Alchemist Coder QA';
const passed = '[data-step="passed"]';

function startRuntime() {
  return execFileSync('docker', [
    'run', '--detach', '--rm', '--init', '-p', '127.0.0.1:8787:8787',
    '-e', 'ALCHEMIST_WEB_TOKEN', '-e', 'ALCHEMIST_IDE_TOKEN', '-e', 'ALCHEMIST_ORG_NAME',
    '-e', 'ALCHEMIST_STEP_MS=5000', image,
  ], {
    encoding: 'utf8',
    env: { ...process.env, ALCHEMIST_WEB_TOKEN: ownerToken, ALCHEMIST_IDE_TOKEN: ideToken, ALCHEMIST_ORG_NAME: organization },
  }).trim();
}

async function healthy() {
  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(1000) }).catch(() => undefined);
    if (response?.ok) return;
    await delay(100);
  }
  assert.fail('The container did not pass its health check');
}

async function desktop(profile) {
  const { createRequire } = require('node:module');
  const requireDesktop = createRequire(join(root, 'apps/desktop/package.json'));
  return _electron.launch({
    executablePath: requireDesktop('electron'),
    // The hosted Linux fixture has no Chromium user-namespace sandbox.
    args: ['--no-sandbox', join(root, 'apps/desktop'), `--profile=${profile}`],
    cwd: root,
    env: { ...process.env, ALCHEMIST_ORG_URL: origin, ALCHEMIST_ORG_TOKEN: ideToken },
    timeout: 30000,
  });
}

async function openServerOrganization(page) {
  await page.getByTitle(/^(Organización|Organization) \(/).click({ timeout: 15000 });
  await page.getByTestId('organization-server').click({ timeout: 15000 });
  await page.getByRole('heading', { name: organization }).waitFor({ timeout: 10000 });
}

async function verify() {
  await mkdir(output, { recursive: true });
  const profile = await mkdtemp(join(tmpdir(), 'alchemist-ide-'));
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ locale: 'es' }));
  let container, browser, app, web, ide;
  try {
    container = startRuntime();
    await healthy();
    browser = await chromium.launch();
    web = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    await web.goto(origin);
    await web.getByLabel('Clave de la consola').fill(ownerToken);
    await web.getByRole('button', { name: 'Entrar', exact: true }).click();
    await web.getByRole('heading', { name: 'Organización', exact: true }).waitFor();

    app = await desktop(profile);
    ide = await app.firstWindow();
    await openServerOrganization(ide);
    await web.getByRole('button', { name: 'Iniciar comprobación' }).click();
    const running = web.locator('[data-run-status="running"]');
    await running.waitFor();
    const id = await running.getAttribute('data-run-id');
    assert.match(id, /^[\da-f-]{36}$/);
    const ideReceipt = `[data-testid="remote-run"][data-run-id="${id}"]`;
    await ide.locator(`${ideReceipt}[data-run-status="running"]`).waitFor({ timeout: 8000 });

    const processBefore = app.process();
    const exited = once(processBefore, 'exit', { signal: AbortSignal.timeout(10000) });
    await Promise.all([app.close(), exited]);
    app = undefined;
    ide = undefined;
    assert.ok(processBefore.exitCode !== null || processBefore.signalCode !== null, 'The first Electron process must have exited');
    const ideClosedAt = new Date().toISOString();
    await running.waitFor({ timeout: 4000 });
    const progressAtClose = await web.locator(passed).count();
    await web.screenshot({ path: join(output, '01-web-ide-closed.png') });
    await web.locator(`[data-run-id="${id}"][data-run-status="completed"]`).waitFor({ timeout: 24000 });
    assert.equal(await web.locator(passed).count(), 3);
    assert.ok(progressAtClose < 3, 'At least one step finished after the IDE closed');
    await web.screenshot({ path: join(output, '02-web-completed.png') });

    const api = await fetch(`${origin}/api/organization`, { headers: { Authorization: `Bearer ${ideToken}` } });
    assert.equal(api.status, 200);
    const run = (await api.json()).runs.find((item) => item.id === id);
    assert.equal(run.status, 'completed');
    assert.ok(run.startedAt < ideClosedAt && ideClosedAt < run.finishedAt);
    assert.equal(await web.locator('.result').textContent(), run.result);

    app = await desktop(profile);
    ide = await app.firstWindow();
    await openServerOrganization(ide);
    const receipt = ide.locator(`${ideReceipt}[data-run-status="completed"]`);
    await receipt.waitFor({ timeout: 10000 });
    assert.equal(await receipt.getByTestId('remote-run-result').textContent(), run.result);
    for (const step of run.steps) {
      assert.equal(step.status, 'passed');
      await receipt.getByText(step.detail, { exact: true }).waitFor();
    }
    await ide.screenshot({ path: join(output, '03-ide-reopened.png') });
    const evidence = { runtime: 'Linux container', run, ideClosedAt, progressAtClose, webCompleted: true, reopenedIdeMatched: true };
    await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
    console.log(JSON.stringify(evidence, null, 2));
  } catch (error) {
    await web?.screenshot({ path: join(output, 'failure-web.png'), timeout: 3000 }).catch(() => {});
    await ide?.screenshot({ path: join(output, 'failure-ide.png'), timeout: 3000 }).catch(() => {});
    if (container) console.error(execFileSync('docker', ['logs', container], { encoding: 'utf8' }));
    throw error;
  } finally {
    await app?.close().catch(() => {});
    await browser?.close().catch(() => {});
    if (container) execFileSync('docker', ['rm', '--force', container], { stdio: 'ignore' });
    await rm(profile, { recursive: true, force: true });
  }
}

verify().catch((error) => { console.error(error); process.exitCode = 1; });
