import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import type { HarnessAdapter, PermissionMode, ProviderAdapter } from '@alchemist-coder/core';
import { geminiAgent, grokAgent, type SpawnFn } from '../src/index.ts';

const provider: ProviderAdapter = {
  id: 'fake', label: 'Fake', edition: 'community', harnesses: [],
  capabilities: { toolSearch: false, webFetch: false, webSearch: false, subagents: false },
  models: async () => [],
  env: async () => ({}),
};

/** The command line an agent would start with (the fake process exits at once). */
function launchOf(make: (spawn: SpawnFn) => HarnessAdapter, model: string, permissionMode: PermissionMode): Promise<{ command: string; args: string[] }> {
  return new Promise((resolve) => {
    const spawn = ((command: string, args: string[]) => {
      resolve({ command, args });
      const child = new EventEmitter() as ChildProcess & EventEmitter;
      Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill: () => child.emit('exit', null) });
      setTimeout(() => child.emit('exit', 1), 5);
      return child;
    }) as unknown as SpawnFn;
    make(spawn).run({ cwd: process.cwd(), prompt: 'hi', provider, model, permissionMode });
  });
}

const installed = async (bin: string) => ({ installed: true, version: '1.0.0', path: bin });
const onlyNpx = async (bin: string) => ({ installed: bin === 'npx', version: '1.0.0', path: bin });

describe('grokAgent', () => {
  it('puts the model and auto-approve flags on `grok agent`, before `stdio`', async () => {
    const launch = await launchOf((spawn) => grokAgent({ spawn, detectBinary: installed }), 'grok-4.7', 'bypassPermissions');
    expect(launch).toEqual({ command: 'grok', args: ['agent', '-m', 'grok-4.7', '--always-approve', 'stdio'] });
  });

  it('keeps the CLI default model, and runs the pinned package through npx when grok is not on PATH', async () => {
    const launch = await launchOf((spawn) => grokAgent({ spawn, detectBinary: onlyNpx }), 'default', 'plan');
    expect(launch.command).toBe('npx');
    expect(launch.args).toEqual(['-y', expect.stringMatching(/^@xai-official\/grok@\d+\.\d+\.\d+$/), 'agent', 'stdio']);
  });
});

describe('geminiAgent', () => {
  it('passes the picked model with -m and leaves the default alone', async () => {
    expect(await launchOf((spawn) => geminiAgent({ spawn, detectBinary: installed }), 'gemini-3.8-flash', 'plan')).toEqual({ command: 'gemini', args: ['--acp', '-m', 'gemini-3.8-flash'] });
    expect(await launchOf((spawn) => geminiAgent({ spawn, detectBinary: installed }), 'default', 'plan')).toEqual({ command: 'gemini', args: ['--acp'] });
  });
});
