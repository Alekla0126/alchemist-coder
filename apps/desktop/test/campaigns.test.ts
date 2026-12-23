import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { BotTeam, MarketingData } from '../src/shared/api';
import { BotManager } from '../src/main/bots';
import { writeBridge } from '../src/main/bots-bridge';
import { CampaignPublisher, publishBrief } from '../src/main/campaign-publisher';
import { cleanMarketing, dueAt, duePieces, loadMarketing, mergeMarketing, saveMarketing } from '../src/main/marketing';

const dirs: string[] = [];
const project = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'ac-cmp-')));
  dirs.push(d);
  mkdirSync(join(d, 'marketing', 'media'), { recursive: true });
  writeFileSync(join(d, 'marketing', 'media', 'hero.png'), 'png');
  return d;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const campaign = (fields = {}) => ({ id: 'cmp-1', name: 'Mundial', goal: 'Downloads in Mexico', channels: ['x', 'tiktok'], start: '2026-12-20', end: '2027-01-10', autoPublish: true, publisher: null, createdAt: 1, updatedAt: 1, ...fields });
const piece = (fields = {}) => ({ id: 'p1', channel: 'x', title: 'Kickoff', brief: '', body: 'Ya llegó', status: 'scheduled', date: '2026-12-24', time: '10:30', language: 'es', createdAt: 1, updatedAt: 1, campaign: 'cmp-1', media: ['marketing/media/hero.png'], ...fields });

describe('campaigns in marketing.json', () => {
  it('keeps campaigns and what ties a piece to them, dropping what is out of bounds', () => {
    const data = cleanMarketing({
      campaigns: [campaign(), campaign({ id: 'cmp-1' }), { id: '../x', name: 'bad' }, campaign({ id: 'cmp-2', channels: ['x', 'fax'], start: 'soon', publisher: '../p' })],
      pieces: [
        piece({ media: ['marketing/media/hero.png', '../secrets.txt', 'marketing/../../etc/passwd', '/etc/hosts'], time: '25:00', publishedUrl: 'javascript:alert(1)' }),
        piece({ id: 'p2', campaign: 'cmp-404', publishing: { teamId: 't1', at: 5 }, by: 'Social' }),
      ],
    });
    expect(data.campaigns.map((c) => c.id)).toEqual(['cmp-1', 'cmp-2']);
    expect(data.campaigns[1]).toMatchObject({ channels: ['x'], start: null, publisher: null });
    expect(data.pieces[0]).toMatchObject({ campaign: 'cmp-1', media: ['marketing/media/hero.png'], time: null, publishedUrl: null });
    expect(data.pieces[1]).toMatchObject({ campaign: null, publishing: { teamId: 't1', at: 5 }, by: 'Social' });
  });

  it('knows which scheduled pieces of self-publishing campaigns are due', () => {
    const data = cleanMarketing({ campaigns: [campaign(), campaign({ id: 'cmp-2', autoPublish: false })], pieces: [piece(), piece({ id: 'p2', campaign: 'cmp-2' }), piece({ id: 'p3', status: 'approved' }), piece({ id: 'p4', publishing: { teamId: 't', at: 1 } }), piece({ id: 'p5', time: null })] });
    const at = dueAt(data.pieces[0]!)!;
    expect(new Date(at).getHours()).toBe(10);
    expect(duePieces(data, at - 1).map((p) => p.id)).toEqual(['p5']);
    expect(duePieces(data, at).map((p) => p.id)).toEqual(['p1', 'p5']);
  });

  it('merges the window’s save with what agents wrote meanwhile', () => {
    const disk = cleanMarketing({ campaigns: [campaign()], pieces: [piece({ updatedAt: 5 }), piece({ id: 'agent', status: 'draft', updatedAt: 9 }), piece({ id: 'gone', updatedAt: 1 })] });
    const incoming = cleanMarketing({ campaigns: [campaign({ name: 'Mundial 2026' })], pieces: [piece({ updatedAt: 3, title: 'stale' }), piece({ id: 'mine', updatedAt: 7 })] });
    const merged = mergeMarketing(disk, incoming, { pieces: ['gone'], campaigns: [] });
    expect(merged.pieces.map((p) => p.id).sort()).toEqual(['agent', 'mine', 'p1']);
    expect(merged.pieces.find((p) => p.id === 'p1')!.title).toBe('Kickoff');
    expect(merged.campaigns[0]!.name).toBe('Mundial 2026');
  });
});

const runner = { start: () => ({ runId: 'r' }), send: () => {}, stop: () => {}, observe: () => () => {} };

describe('organization agents and campaigns', () => {
  it('lists campaigns, files a piece with its media, and marks one published or sends it back', async () => {
    const root = project();
    saveMarketing(root, { campaigns: [campaign()], pieces: [piece()] });
    const changed: string[] = [];
    const bots = new BotManager({ configs: join(root, 'c.json'), teams: join(root, 't.json') }, runner as never, { command: process.execPath, script: writeBridge(root) }, (cwd) => String(cwd), () => {});
    bots.onMarketing((r) => changed.push(r));
    const team = bots.startTeam({ goal: 'Make the World Cup posts', cwd: root, coordinator: { name: 'Lead', role: 'Plan', agent: { harnessId: 'claude-code', providerId: 'x', model: 'sonnet' }, permissionMode: 'acceptEdits' } });
    const lead = { teamId: team.id, botId: 'b1' };
    expect(await bots.callTool(lead, 'campaign_list', {})).toContain('Mundial (id cmp-1)');
    await expect(bots.callTool(lead, 'campaign_add_piece', { campaign: 'cmp-1', channel: 'tiktok', title: 'Clip', body: 'Mira', media: ['marketing/media/nope.mp4'] })).rejects.toThrow(/marketing\//);
    await expect(bots.callTool(lead, 'campaign_add_piece', { campaign: 'cmp-1', channel: 'tiktok', title: 'Clip', body: 'Mira', media: ['../../etc/passwd'] })).rejects.toThrow();
    const filed = await bots.callTool(lead, 'campaign_add_piece', { campaign: 'cmp-1', channel: 'tiktok', title: 'Clip', body: 'Mira', media: [join(root, 'marketing/media/hero.png')] });
    const added = loadMarketing(root).pieces.find((p) => p.title === 'Clip')!;
    expect(filed).toContain(added.id);
    expect(added).toMatchObject({ status: 'draft', campaign: 'cmp-1', media: ['marketing/media/hero.png'], by: 'Lead' });
    await bots.callTool(lead, 'campaign_piece_published', { piece: 'p1', url: 'https://x.com/acme/status/1' });
    expect(loadMarketing(root).pieces.find((p) => p.id === 'p1')).toMatchObject({ status: 'published', publishedUrl: 'https://x.com/acme/status/1' });
    await bots.callTool(lead, 'campaign_piece_published', { piece: added.id, error: 'TikTok asked for a code' });
    expect(loadMarketing(root).pieces.find((p) => p.id === added.id)).toMatchObject({ status: 'approved', publishError: 'TikTok asked for a code' });
    expect(changed.length).toBe(3);
  });

  it('makes a department’s images with the free local engine and hands back the file', async () => {
    const root = project();
    saveMarketing(root, { campaigns: [campaign()], pieces: [] });
    const bots = new BotManager({ configs: join(root, 'c.json'), teams: join(root, 't.json') }, runner as never, { command: process.execPath, script: writeBridge(root) }, (cwd) => String(cwd), () => {});
    const asked: unknown[] = [];
    bots.setMedia({
      start: async (r) => (asked.push(r), { id: 'media-1', state: 'running' } as never),
      result: async () => ({ id: 'media-1', state: 'done', output: join(root, 'marketing/media/ball.png') }) as never,
    });
    const team = bots.startTeam({ goal: 'Posts', cwd: root, coordinator: { name: 'Lead', role: 'Plan', agent: { harnessId: 'claude-code', providerId: 'x', model: 'sonnet' }, permissionMode: 'acceptEdits' } });
    const lead = { teamId: team.id, botId: 'b1' };
    expect(await bots.callTool(lead, 'media_generate', { prompt: 'A golden ball', size: 'portrait', image: 'marketing/media/hero.png' })).toContain('media-1');
    expect(asked[0]).toMatchObject({ engine: 'local', kind: 'edit', size: 'portrait', image: join(root, 'marketing/media/hero.png') });
    expect(await bots.callTool(lead, 'media_result', { job: 'media-1' })).toBe('Done: marketing/media/ball.png');
    await expect(bots.callTool(lead, 'media_generate', { prompt: 'x', image: '/etc/hosts' })).rejects.toThrow(/marketing/);
  });

  it('offers the campaign tools only where the project has campaigns (each tool costs tokens on every turn)', () => {
    const root = project();
    const bots = new BotManager({ configs: join(root, 'c.json'), teams: join(root, 't.json') }, runner as never, { command: process.execPath, script: writeBridge(root) }, (cwd) => String(cwd), () => {});
    const team = bots.startTeam({ goal: 'Fix a bug', cwd: root, coordinator: { name: 'Lead', role: 'Plan', agent: { harnessId: 'claude-code', providerId: 'x', model: 'sonnet' }, permissionMode: 'acceptEdits' } });
    const names = () => (bots as unknown as { toolsFor: (c: object) => Array<{ name: string }> }).toolsFor({ teamId: team.id, botId: 'b1' }).map((t) => t.name);
    expect(names()).not.toContain('campaign_add_piece');
    saveMarketing(root, { campaigns: [campaign()], pieces: [] });
    expect(names()).toContain('campaign_add_piece');
  });
});

describe('publishing on schedule', () => {
  const team = (id: string, cwd: string, status: string, summary?: string) => ({ id, cwd, goal: '', createdAt: 0, updatedAt: 0, bots: [{ status }], ...(summary ? { finished: { summary, at: 1 } } : {}) }) as unknown as BotTeam;

  it('hands a due piece to the campaign’s publisher once, and gets it back if the assignment ends without publishing', async () => {
    const root = project();
    saveMarketing(root, { campaigns: [campaign({ publisher: 'cfg-social' })], pieces: [piece(), piece({ id: 'later', date: '2099-01-01' })] } as unknown as MarketingData);
    const asked: Array<{ configId: string; task: string }> = [];
    const changed: string[] = [];
    const publisher = new CampaignPublisher({
      projects: () => [root, root, '/nowhere'],
      configs: () => [{ id: 'cfg-coord', kind: 'coordinator' }, { id: 'cfg-social', kind: 'member' }] as never,
      startSolo: async (r) => (asked.push(r), team('team-1', root, 'starting')),
      changed: (r) => changed.push(r),
      now: () => new Date(2026, 11, 24, 11).getTime(),
    });
    expect(await publisher.tick()).toBe(1);
    expect(await publisher.tick()).toBe(0);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.configId).toBe('cfg-social');
    expect(asked[0]!.task).toContain('Ya llegó');
    expect(asked[0]!.task).toContain('marketing/media/hero.png');
    expect(asked[0]!.task).toContain('campaign_piece_published with piece "p1"');
    expect(loadMarketing(root).pieces[0]).toMatchObject({ publishing: { teamId: 'team-1' } });
    publisher.onTeam(team('team-1', root, 'working'));
    expect(loadMarketing(root).pieces[0]!.status).toBe('scheduled');
    publisher.onTeam(team('team-1', root, 'idle', 'X asked me to sign in.'));
    expect(loadMarketing(root).pieces[0]).toMatchObject({ status: 'approved', publishing: null, publishError: 'The assignment ended without publishing it: X asked me to sign in.' });
    expect(changed).toEqual([root, root]);
  });

  it('falls back to the coordinator, and says why when there is no one to publish', async () => {
    const root = project();
    saveMarketing(root, { campaigns: [campaign()], pieces: [piece()] } as unknown as MarketingData);
    const none = new CampaignPublisher({ projects: () => [root], configs: () => [], startSolo: async () => team('t', root, 'starting'), changed: () => {}, now: () => Date.now() + 10 * 86_400_000 });
    await none.tick();
    expect(loadMarketing(root).pieces[0]).toMatchObject({ status: 'approved', publishError: expect.stringContaining('coordinator') });
    expect(publishBrief(campaign() as never, piece({ channel: 'thread' }) as never)).toContain('thread');
  });
});
