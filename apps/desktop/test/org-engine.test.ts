import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { BotConfig, RunnerCatalog } from '../src/shared/api';
import { BotManager } from '../src/main/bots';
import { writeBridge } from '../src/main/bots-bridge';
import { orgEngineOf, orgEngines } from '../src/renderer/src/org-engine';

const dir = mkdtempSync(join(tmpdir(), 'org-engine-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const runner = { start: () => ({ runId: 'r' }), send: () => {}, stop: () => {}, observe: () => () => {} };
const manager = () =>
  new BotManager({ configs: join(dir, `c-${Math.random()}.json`), teams: join(dir, `t-${Math.random()}.json`) }, runner as never, { command: process.execPath, script: writeBridge(dir) }, (cwd) => String(cwd), () => {});

const claude = { harnessId: 'claude-code', providerId: 'claude-login', model: 'opus' };
const harness = (id: string, label: string, installed = true) => ({ id, label, installed, version: null, cliVersion: null, signedIn: null, account: null, cliPath: null, install: null });
const provider = (id: string, harnesses: string[], models: string[], available = true) => ({ id, label: id, edition: 'community' as const, harnesses, available, detail: null, models: models.map((m) => ({ id: m, label: m })), credential: null });

const catalog: RunnerCatalog = {
  harnesses: [harness('claude-code', 'Claude Code'), harness('kimi', 'Kimi Code'), harness('gemini', 'Gemini CLI', false)],
  providers: [provider('ollama', ['claude-code', 'codex'], ['qwen3']), provider('claude-login', ['claude-code'], ['default', 'opus', 'sonnet', 'haiku']), provider('kimi-login', ['kimi'], ['default'])],
} as never;

describe('the organization on one agent CLI', () => {
  it('offers each installed CLI with a provider that runs it, preferring Claude’s own models to a local server', () => {
    expect(orgEngines(catalog, [])).toEqual([
      { harnessId: 'claude-code', label: 'Claude Code', providerId: 'claude-login', models: { opus: 'opus', sonnet: 'sonnet', haiku: 'haiku', default: 'default' } },
      { harnessId: 'kimi', label: 'Kimi Code', providerId: 'kimi-login', models: { default: 'default' } },
    ]);
    // The provider the organization already uses for a CLI comes first.
    expect(orgEngines(catalog, [{ agent: { harnessId: 'claude-code', providerId: 'ollama', model: 'qwen3' } } as BotConfig])[0]!.providerId).toBe('ollama');
  });

  it('moves every agent to Kimi and back, each getting its own model again', () => {
    const bots = manager();
    bots.ensureOrg(claude, { coordinator: { name: 'Coordinator', role: 'Plan' }, analyst: { name: 'Analyst', role: 'Measure', model: 'haiku' } });
    const kimi = orgEngines(catalog, bots.listConfigs()).find((e) => e.harnessId === 'kimi')!;
    const onKimi = bots.setOrgEngine(kimi);
    expect(onKimi.map((c) => c.agent)).toEqual([
      { harnessId: 'kimi', providerId: 'kimi-login', model: 'default' },
      { harnessId: 'kimi', providerId: 'kimi-login', model: 'default' },
    ]);
    expect(orgEngineOf(onKimi)).toBe('kimi');
    // Edited from a form that doesn't carry them, it still remembers its Claude model.
    const analyst = onKimi.find((c) => c.name === 'Analyst')!;
    const { engines: _engines, ...form } = analyst;
    bots.saveConfig({ ...form, role: 'Measure weekly' });
    const back = bots.setOrgEngine(orgEngines(catalog, bots.listConfigs()).find((e) => e.harnessId === 'claude-code')!);
    expect(back.map((c) => [c.name, c.agent.model])).toEqual([
      ['Coordinator', 'opus'],
      ['Analyst', 'haiku'],
    ]);
    expect(back.every((c) => c.engines?.kimi?.model === 'default')).toBe(true);
  });

  it('gives an agent new to the CLI the model of its tier', () => {
    const bots = manager();
    bots.ensureOrg({ harnessId: 'kimi', providerId: 'kimi-login', model: 'default' }, { coordinator: { name: 'Coordinator', role: 'Plan' }, coder: { name: 'Programmer', role: 'Code' } });
    const moved = bots.setOrgEngine({ harnessId: 'claude-code', providerId: 'claude-login', models: { opus: 'opus', sonnet: 'sonnet', default: 'default' } });
    expect(moved.map((c) => c.agent.model)).toEqual(['opus', 'sonnet']);
    expect(orgEngineOf([...moved, { agent: { harnessId: 'codex' } } as BotConfig])).toBeNull();
    expect(() => bots.setOrgEngine({ harnessId: 'kimi', providerId: 'kimi-login', models: {} })).toThrow();
  });
});
