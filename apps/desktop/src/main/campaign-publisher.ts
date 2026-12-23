import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { BotConfig, BotTeam, MarketingCampaign, MarketingChannel, MarketingPiece } from '../shared/api';
import { duePieces, loadMarketing, saveMarketing } from './marketing';

const WHERE: Record<MarketingChannel, string> = {
  x: 'X (a single post)',
  thread: 'X, as a thread (posts separated by lines with ---)',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  tiktok: 'TikTok',
  email: 'the email newsletter',
  landing: 'the landing page',
  blog: 'the blog',
  appstore: 'the App Store listing',
  play: 'the Google Play listing',
  seo: 'the website (SEO page)',
};

/** A bot still at it; anything else (idle after its turn, done, failed, stopped) means the attempt is over. */
const ACTIVE = new Set(['starting', 'working', 'waiting']);

/** What the agent that publishes a piece is told: exactly this text and these files, then report back. */
export function publishBrief(campaign: MarketingCampaign, piece: MarketingPiece): string {
  const media = piece.media?.length ? `\n\nAttach these files from the project, in this order:\n${piece.media.map((m) => `- ${m}`).join('\n')}` : '';
  return [
    `Publish one piece of the campaign "${campaign.name}" now, on ${WHERE[piece.channel]}.`,
    `The owner approved it and scheduled it for ${piece.date} ${piece.time ?? '09:00'}; this is that moment. Publish it exactly as written: never change, shorten or add to the text, and publish nothing else.`,
    `Title (for you, not part of the post): ${piece.title || '(none)'}`,
    `Text:\n<<<\n${piece.body}\n>>>${media}`,
    "Use the tools you have for that network (its MCP tools, or the built-in browser, where the owner signed in). If something only the owner can do is missing (a sign-in, a code), don't work around it: stop and say what's missing.",
    `When it's out, call campaign_piece_published with piece "${piece.id}" and the post's address (url). If it couldn't go out, call it with error and the reason instead.`,
  ].join('\n\n');
}

/**
 * Campaigns that publish on their own: once a minute, scheduled pieces whose time has come are handed to
 * the campaign's publisher (an organization agent; none: the coordinator). When that assignment ends
 * without the piece marked published, it goes back to approved with the reason, for the owner.
 */
export class CampaignPublisher {
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Pieces being handed off right now, so a tick that comes meanwhile doesn't hand them off twice. */
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly deps: {
      /** Project folders to look in (only those with marketing/marketing.json are read). */
      projects: () => string[];
      configs: () => BotConfig[];
      startSolo: (request: { configId: string; cwd: string; task: string }) => Promise<BotTeam>;
      changed: (root: string) => void;
      now?: () => number;
    },
  ) {}

  start(everyMs = 60_000) {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), everyMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Hands off what's due; resolves to how many pieces went to an agent. */
  async tick(): Promise<number> {
    const now = (this.deps.now ?? Date.now)();
    let handed = 0;
    for (const root of new Set(this.deps.projects())) {
      if (!existsSync(join(root, 'marketing', 'marketing.json'))) continue;
      const data = loadMarketing(root);
      const due = duePieces(data, now).filter((p) => !this.inFlight.has(p.id));
      if (!due.length) continue;
      const configs = this.deps.configs();
      const patches = new Map<string, Partial<MarketingPiece>>();
      for (const piece of due) {
        this.inFlight.add(piece.id);
        const campaign = data.campaigns.find((c) => c.id === piece.campaign)!;
        const configId = configs.find((c) => c.id === campaign.publisher)?.id ?? configs.find((c) => c.kind === 'coordinator')?.id;
        try {
          if (!configId) throw new Error('No organization agent to publish it: add a coordinator in Organization.');
          const team = await this.deps.startSolo({ configId, cwd: root, task: publishBrief(campaign, piece) });
          patches.set(piece.id, { publishing: { teamId: team.id, at: now }, publishError: null, updatedAt: now });
          handed++;
        } catch (e) {
          patches.set(piece.id, { status: 'approved', publishError: e instanceof Error ? e.message : String(e), updatedAt: now });
        }
      }
      // Agents may have written meanwhile: the marks go on what's on disk now.
      const fresh = loadMarketing(root);
      for (const p of fresh.pieces) if (patches.has(p.id)) Object.assign(p, patches.get(p.id));
      saveMarketing(root, fresh);
      for (const id of patches.keys()) this.inFlight.delete(id);
      this.deps.changed(root);
    }
    return handed;
  }

  /** An assignment changed: if it was publishing a piece and ended without marking it, the owner gets it back. */
  onTeam(team: BotTeam) {
    if (team.bots.some((b) => ACTIVE.has(b.status))) return;
    if (!existsSync(join(team.cwd, 'marketing', 'marketing.json'))) return;
    const data = loadMarketing(team.cwd);
    const piece = data.pieces.find((p) => p.publishing?.teamId === team.id);
    if (!piece) return;
    const said = team.finished?.summary?.trim();
    Object.assign(piece, {
      status: 'approved',
      publishing: null,
      publishError: `The assignment ended without publishing it${said ? `: ${said.slice(0, 400)}` : '.'}`,
      updatedAt: (this.deps.now ?? Date.now)(),
    });
    saveMarketing(team.cwd, data);
    this.deps.changed(team.cwd);
  }
}
