import { describe, expect, it } from 'vitest';
import { modelLabel } from '../src/renderer/src/format';

describe('modelLabel', () => {
  it('names Claude and GPT models the way people say them', () => {
    expect(modelLabel('claude-opus-4-1-20250805')).toBe('Opus 4.1');
    expect(modelLabel('claude-sonnet-4-5-20250929')).toBe('Sonnet 4.5');
    expect(modelLabel('claude-haiku-4-5')).toBe('Haiku 4.5');
    expect(modelLabel('claude-sonnet-5')).toBe('Sonnet 5');
    expect(modelLabel('claude-fable-5-1')).toBe('Fable 5.1');
    expect(modelLabel('claude-opus-4-6[1m]')).toBe('Opus 4.6 1M');
    expect(modelLabel('claude-3-5-sonnet-20241022')).toBe('Sonnet 3.5');
    expect(modelLabel('claude-3-opus-20240229')).toBe('Opus 3');
    expect(modelLabel('anthropic/claude-opus-5-5')).toBe('Opus 5.5');
    expect(modelLabel('gpt-5.1-codex')).toBe('GPT-5.1 Codex');
    expect(modelLabel('gpt-5-codex-mini')).toBe('GPT-5 Codex Mini');
    expect(modelLabel('qwen2.5-coder:7b')).toBe('qwen2.5-coder:7b');
  });

  it('names the December 2026 lineup of every provider', () => {
    expect(modelLabel('claude-fable-5-2')).toBe('Fable 5.2');
    expect(modelLabel('claude-opus-5-6[1m]')).toBe('Opus 5.6 1M');
    expect(modelLabel('claude-haiku-5-5')).toBe('Haiku 5.5');
    expect(modelLabel('claude-haiku-4-5-20251001')).toBe('Haiku 4.5');
    expect(modelLabel('gpt-6.3-astra')).toBe('GPT-6.3 Astra');
    expect(modelLabel('gpt-6-luna')).toBe('GPT-6 Luna');
    expect(modelLabel('gemini-4-carbon')).toBe('Gemini 4 Carbon');
    expect(modelLabel('gemini-3.5-flash-lite')).toBe('Gemini 3.5 Flash Lite');
    expect(modelLabel('models/gemini-3.1-pro-preview')).toBe('Gemini 3.1 Pro Preview');
    expect(modelLabel('gemini-helium')).toBe('Gemini Helium');
    expect(modelLabel('grok-4.7')).toBe('Grok 4.7');
    expect(modelLabel('kimi-k3.1-pro-highspeed')).toBe('Kimi K3.1 Pro Highspeed');
    expect(modelLabel('kimi-code/k3.1-pro')).toBe('K3.1 Pro');
    expect(modelLabel('kimi-code/kimi-for-coding')).toBe('Kimi for Coding');
    expect(modelLabel('k3.2-flash')).toBe('K3.2 Flash');
  });
});

describe('contextWindowFor', () => {
  it('prefers what the CLI recorded, then what the model is known for', async () => {
    const { contextWindowFor } = await import('../src/renderer/src/format');
    expect(contextWindowFor('gpt-5-codex', 400_000)).toBe(400_000);
    expect(contextWindowFor('claude-opus-4-6[1m]')).toBe(1_000_000);
    expect(contextWindowFor('claude-sonnet-4-5')).toBe(200_000);
    expect(contextWindowFor('qwen2.5-coder:7b')).toBeNull();
  });
});

describe('matchModel', () => {
  it('finds the provider model a conversation used', async () => {
    const { matchModel } = await import('../src/renderer/src/format');
    const personal = [{ id: 'default' }, { id: 'opus' }, { id: 'sonnet' }, { id: 'haiku' }];
    expect(matchModel(personal, 'claude-opus-4-8')).toBe('opus');
    expect(matchModel(personal, 'claude-3-5-haiku-20241022')).toBe('haiku');
    expect(matchModel([{ id: 'claude-sonnet-4-5' }, { id: 'claude-opus-4-1' }], 'claude-opus-4-8')).toBe('claude-opus-4-1');
    expect(matchModel([{ id: 'claude-sonnet-4-5' }], 'claude-sonnet-4-5')).toBe('claude-sonnet-4-5');
    expect(matchModel(personal, 'gpt-5-codex')).toBeUndefined();
    expect(matchModel(personal, undefined)).toBeUndefined();
  });

  it('matches the current lineup, and Kimi Code ids with or without their prefix', async () => {
    const { matchModel } = await import('../src/renderer/src/format');
    const login = [{ id: 'default' }, { id: 'fable' }, { id: 'opus' }, { id: 'sonnet' }, { id: 'haiku' }];
    expect(matchModel(login, 'claude-opus-5-6[1m]')).toBe('opus');
    expect(matchModel(login, 'claude-haiku-5-5')).toBe('haiku');
    const api = [{ id: 'claude-fable-5-2' }, { id: 'claude-opus-5-6' }, { id: 'claude-sonnet-5-6' }, { id: 'claude-haiku-5-5' }, { id: 'claude-opus-5-5' }];
    expect(matchModel(api, 'opus')).toBe('claude-opus-5-6');
    expect(matchModel(api, 'claude-opus-5-5')).toBe('claude-opus-5-5');
    const kimi = [{ id: 'default' }, { id: 'kimi-code/k3.1-pro' }, { id: 'kimi-code/k3.1-pro-highspeed' }];
    expect(matchModel(kimi, 'k3.1-pro-highspeed')).toBe('kimi-code/k3.1-pro-highspeed');
    expect(matchModel(kimi, 'kimi-code/k3.1-pro')).toBe('kimi-code/k3.1-pro');
  });
});

describe('text on accent buttons', () => {
  it('is dark on light accents and white on dark ones', async () => {
    const { onColor } = await import('../src/renderer/src/theme');
    expect(onColor('#d97a4a', '#f0b27a')).toBe('#1a0d05');
    expect(onColor('#0969da')).toBe('#ffffff');
    expect(onColor('not a color')).toBe('#1a0d05');
  });
});

describe('long-context sessions', () => {
  it('assumes the 1M window when a Claude conversation used more than 200K', async () => {
    const { contextWindowFor } = await import('../src/renderer/src/format');
    expect(contextWindowFor('claude-opus-4-8', null, 336_000)).toBe(1_000_000);
    expect(contextWindowFor('gpt-5-codex', null, 300_000)).toBeNull();
    expect(contextWindowFor('claude-opus-4-8', null, 120_000)).toBe(200_000);
  });
});

describe('model aliases', () => {
  it('reads CLI aliases like names', async () => {
    const { modelLabel } = await import('../src/renderer/src/format');
    expect(modelLabel('haiku')).toBe('Haiku');
    expect(modelLabel('opus')).toBe('Opus');
    expect(modelLabel('fable')).toBe('Fable');
    expect(modelLabel('opus[1m]')).toBe('Opus 1M');
    expect(modelLabel('opusplan')).toBe('Opus Plan');
    expect(modelLabel('best')).toBe('Best');
    expect(modelLabel('default')).toBe('default');
  });
});

describe('singular forms', () => {
  it('uses "<key>.one" when n is 1', async () => {
    const { translate } = await import('../src/renderer/src/i18n');
    expect(translate('es', 'bots.count', { n: 1 })).toBe('1 agente');
    expect(translate('es', 'bots.count', { n: 3 })).toBe('3 agentes');
    expect(translate('es', 'attention.needYou', { n: 1 })).toBe('1 te necesita');
    expect(translate('en', 'agent.editedN', { n: 1 })).toBe('1 file edited');
  });
});

describe('freshness (the mark beside each conversation in Recent)', () => {
  it('goes from just now to older, by how long ago the last activity was', async () => {
    const { freshness } = await import('../src/renderer/src/format');
    const now = Date.UTC(2026, 9, 11, 12, 0);
    const ago = (ms: number) => freshness(now - ms, now);
    const MIN = 60_000;
    expect([ago(0), ago(14 * MIN), ago(16 * MIN), ago(59 * MIN), ago(61 * MIN), ago(23 * 60 * MIN)]).toEqual(['now', 'now', 'hour', 'hour', 'today', 'today']);
    expect([ago(25 * 60 * MIN), ago(6 * 24 * 60 * MIN), ago(8 * 24 * 60 * MIN)]).toEqual(['week', 'week', 'older']);
    expect(freshness(null, now)).toBe('older');
  });

  it('relative times follow the clock they are given', async () => {
    const { relativeTime } = await import('../src/renderer/src/format');
    const ts = Date.UTC(2026, 9, 11, 12, 0);
    expect(relativeTime(ts, 'es', ts + 5 * 60_000)).toBe('hace 5 min');
    expect(relativeTime(ts, 'en', ts + 2 * 3_600_000)).toBe('2 hr. ago');
  });
});
