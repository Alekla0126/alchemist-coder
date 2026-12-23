import { describe, expect, it } from 'vitest';
import { defaultSettings, sanitize } from '../src/main/settings';

describe('settings', () => {
  it('opens Research where the Arena was left open, and Agents for a mode it does not know', () => {
    expect(sanitize({ mode: 'arena' }, defaultSettings()).mode).toBe('research');
    expect(sanitize({ mode: 'research' }, defaultSettings()).mode).toBe('research');
    expect(sanitize({ mode: 'nowhere' }, defaultSettings()).mode).toBe('agents');
  });
});
