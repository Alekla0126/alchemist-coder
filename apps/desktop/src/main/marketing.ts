import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { MarketingBrand, MarketingCampaign, MarketingChannel, MarketingData, MarketingDraft, MarketingPiece, MarketingStatus } from '../shared/api';
import { brandMarkdown } from '../shared/marketing';

export { brandMarkdown };

/**
 * Marketing mode keeps everything in the project's own marketing/ folder, so it travels with the
 * project and any agent can read it: marketing.json (brand and pieces), BRAND.md (the brand as
 * text, rewritten on every save) and drafts/ (what the marketing team writes).
 */

export const CHANNELS: MarketingChannel[] = ['x', 'thread', 'instagram', 'linkedin', 'tiktok', 'email', 'landing', 'blog', 'appstore', 'play', 'seo'];
const STATUSES: MarketingStatus[] = ['idea', 'draft', 'approved', 'scheduled', 'published'];
const BRAND_KEYS: Array<keyof MarketingBrand> = ['product', 'pitch', 'audience', 'tone', 'say', 'avoid', 'claims', 'links', 'languages'];
const MAX_PIECES = 2000;
const MAX_CAMPAIGNS = 200;
/** A piece's media: files of the project's marketing folder, never a path out of it. */
const MEDIA_PATH = /^marketing\/(?!.*(?:^|\/)\.\.(?:\/|$))[^\0]{1,400}$/;

export const emptyBrand = (): MarketingBrand => ({ product: '', pitch: '', audience: '', tone: '', say: '', avoid: '', claims: '', links: '', languages: '' });
export const emptyMarketing = (): MarketingData => ({ version: 1, brand: emptyBrand(), pieces: [], campaigns: [] });

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Date.now());
const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const publishingOf = (v: unknown): MarketingPiece['publishing'] => {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  return o && typeof o.teamId === 'string' && /^[\w-]{1,80}$/.test(o.teamId) && typeof o.at === 'number' ? { teamId: o.teamId, at: o.at } : null;
};

/** When a piece goes out: its date at its time (09:00 without one), on this computer's clock. */
export function dueAt(piece: Pick<MarketingPiece, 'date' | 'time'>): number | null {
  if (!piece.date) return null;
  const [y, m, d] = piece.date.split('-').map(Number);
  const [hh, mm] = (piece.time ?? '09:00').split(':').map(Number);
  return new Date(y!, m! - 1, d!, hh!, mm!).getTime();
}

/** Scheduled pieces of campaigns that publish on their own, whose time has come and that nobody is publishing yet. */
export function duePieces(data: MarketingData, now: number): MarketingPiece[] {
  const auto = new Set(data.campaigns.filter((c) => c.autoPublish).map((c) => c.id));
  return data.pieces.filter((p) => p.status === 'scheduled' && !!p.campaign && auto.has(p.campaign) && !p.publishing && (dueAt(p) ?? Infinity) <= now);
}

/** Whatever was stored or sent, as valid marketing data: unknown fields dropped, sizes capped. */
export function cleanMarketing(raw: unknown): MarketingData {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const b = o.brand && typeof o.brand === 'object' ? (o.brand as Record<string, unknown>) : {};
  const brand = emptyBrand();
  for (const k of BRAND_KEYS) brand[k] = str(b[k], 4000);
  const campaigns: MarketingCampaign[] = [];
  for (const c of Array.isArray(o.campaigns) ? o.campaigns.slice(0, MAX_CAMPAIGNS) : []) {
    if (!c || typeof c !== 'object') continue;
    const x = c as Record<string, unknown>;
    const id = str(x.id, 64);
    if (!/^[\w-]{1,64}$/.test(id) || campaigns.some((k) => k.id === id)) continue;
    campaigns.push({
      id,
      name: str(x.name, 200) || 'Campaign',
      goal: str(x.goal, 8000),
      channels: Array.isArray(x.channels) ? CHANNELS.filter((ch) => (x.channels as unknown[]).includes(ch)) : [],
      start: day(x.start),
      end: day(x.end),
      autoPublish: x.autoPublish === true,
      publisher: typeof x.publisher === 'string' && /^[\w-]{1,64}$/.test(x.publisher) ? x.publisher : null,
      createdAt: num(x.createdAt),
      updatedAt: num(x.updatedAt),
    });
  }
  const pieces: MarketingPiece[] = [];
  for (const p of Array.isArray(o.pieces) ? o.pieces.slice(0, MAX_PIECES) : []) {
    if (!p || typeof p !== 'object') continue;
    const x = p as Record<string, unknown>;
    const id = str(x.id, 64);
    if (!/^[\w-]{1,64}$/.test(id)) continue;
    const date = str(x.date, 10);
    pieces.push({
      id,
      channel: CHANNELS.includes(x.channel as MarketingChannel) ? (x.channel as MarketingChannel) : 'x',
      title: str(x.title, 300),
      brief: str(x.brief, 4000),
      body: str(x.body, 60_000),
      status: STATUSES.includes(x.status as MarketingStatus) ? (x.status as MarketingStatus) : 'idea',
      date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
      language: str(x.language, 12),
      createdAt: num(x.createdAt),
      updatedAt: num(x.updatedAt),
      source: typeof x.source === 'string' ? str(x.source, 300) : null,
      campaign: typeof x.campaign === 'string' && campaigns.some((c) => c.id === x.campaign) ? x.campaign : null,
      media: Array.isArray(x.media) ? [...new Set(x.media.filter((m): m is string => typeof m === 'string' && MEDIA_PATH.test(m)))].slice(0, 20) : [],
      time: typeof x.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(x.time) ? x.time : null,
      publishedUrl: typeof x.publishedUrl === 'string' && /^https?:\/\//.test(x.publishedUrl) ? x.publishedUrl.slice(0, 1000) : null,
      publishing: publishingOf(x.publishing),
      publishError: typeof x.publishError === 'string' && x.publishError ? x.publishError.slice(0, 500) : null,
      by: typeof x.by === 'string' && x.by ? x.by.slice(0, 80) : null,
    });
  }
  return { version: 1, brand, pieces, campaigns };
}

/** Writes through a temporary file, so a crash never leaves half a file. */
function writeAtomic(path: string, text: string) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/** `root` is the project folder, already checked by the caller (Workspace.projectFolder). */
export function loadMarketing(root: string): MarketingData {
  const file = join(root, 'marketing', 'marketing.json');
  if (!existsSync(file)) return emptyMarketing();
  try {
    return cleanMarketing(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return emptyMarketing();
  }
}

export function saveMarketing(root: string, data: unknown): MarketingData {
  const clean = cleanMarketing(data);
  const dir = join(root, 'marketing');
  // Never follow a symlink out of the project.
  if (existsSync(dir) && lstatSync(dir).isSymbolicLink()) throw new Error('marketing/ is a link; refusing to write through it');
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, 'marketing.json'), `${JSON.stringify(clean, null, 2)}\n`);
  writeAtomic(join(dir, 'BRAND.md'), brandMarkdown(clean.brand));
  return clean;
}

/** What the window deleted since it last saved, so the merge below doesn't bring it back. */
export interface MarketingRemoved {
  pieces: string[];
  campaigns: string[];
}

/**
 * The window's copy merged with what's on disk: agents and the publisher write pieces too, so a piece
 * only on disk stays unless the window deleted it, and of two copies of a piece the newer one wins.
 */
export function mergeMarketing(disk: MarketingData, incoming: MarketingData, removed: MarketingRemoved): MarketingData {
  const gonePieces = new Set(removed.pieces);
  const goneCampaigns = new Set(removed.campaigns);
  const diskPieces = new Map(disk.pieces.map((p) => [p.id, p]));
  const pieces = incoming.pieces.map((p) => {
    const there = diskPieces.get(p.id);
    return there && there.updatedAt > p.updatedAt ? there : p;
  });
  const seen = new Set(pieces.map((p) => p.id));
  const onlyOnDisk = disk.pieces.filter((p) => !seen.has(p.id) && !gonePieces.has(p.id));
  const kept = new Set(incoming.campaigns.map((c) => c.id));
  const campaigns = [...incoming.campaigns, ...disk.campaigns.filter((c) => !kept.has(c.id) && !goneCampaigns.has(c.id))];
  return { ...incoming, pieces: [...onlyOnDisk, ...pieces], campaigns };
}

/** marketing/drafts/*.md, with an optional front matter (channel: x, title: …). */
export function readDrafts(root: string): MarketingDraft[] {
  const dir = join(root, 'marketing', 'drafts');
  if (!existsSync(dir) || lstatSync(dir).isSymbolicLink()) return [];
  const out: MarketingDraft[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.md')).sort().slice(0, 300)) {
    const path = join(dir, name);
    const st = lstatSync(path);
    if (!st.isFile() || st.size > 200_000) continue;
    const text = readFileSync(path, 'utf8');
    const fm = /^---\n([\s\S]*?)\n---\n?/.exec(text);
    const meta: Record<string, string> = {};
    for (const line of fm?.[1]?.split('\n') ?? []) {
      const m = /^(\w+):\s*(.*)$/.exec(line.trim());
      if (m) meta[m[1]!.toLowerCase()] = m[2]!.replace(/^["']|["']$/g, '');
    }
    const body = (fm ? text.slice(fm[0].length) : text).trim();
    const channel = CHANNELS.includes(meta.channel as MarketingChannel) ? (meta.channel as MarketingChannel) : null;
    out.push({ file: `marketing/drafts/${name}`, title: meta.title || basename(name, '.md').replace(/[-_]+/g, ' '), channel, body });
  }
  return out;
}
