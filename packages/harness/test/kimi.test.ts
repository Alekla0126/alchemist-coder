import { describe, expect, it } from 'vitest';
import { kimiAgent } from '../src/index.ts';

describe('kimiAgent', () => {
  it('detects the installed native CLI and reports its version', async () => {
    const agent = kimiAgent({
      bin: 'kimi-test',
      detectBinary: async (bin) => ({ installed: bin === 'kimi-test', version: '2.0.0', path: bin }),
    });
    expect(agent.id).toBe('kimi');
    expect(agent.label).toBe('Kimi Code');
    expect(await agent.detect()).toEqual({ installed: true, version: '2.0.0', path: 'kimi-test' });
  });

  it('does not fall back to an API adapter when the CLI is missing', async () => {
    const agent = kimiAgent({ detectBinary: async () => ({ installed: false, version: null, path: null }) });
    expect(await agent.detect()).toEqual({ installed: false, version: null, path: null });
  });
});
