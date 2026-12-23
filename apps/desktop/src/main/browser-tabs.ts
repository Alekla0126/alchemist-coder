import { createHash } from 'node:crypto';

/**
 * The built-in browser's tabs and projects, without Electron: each project has a browser of its own
 * (its own cookies and sign-ins, its own tabs), and agents and the pane speak of tabs by position.
 */

/** The browser outside any project keeps the cookies the app had before there was one per project. */
export const SHARED_PARTITION = 'persist:alchemist-browser';

/** Where a project's browser keeps its cookies and sign-ins (persists across launches). */
export function partitionFor(project: string): string {
  return project ? `persist:alchemist-browser-${createHash('sha1').update(project).digest('hex').slice(0, 16)}` : SHARED_PARTITION;
}

/**
 * The user agent the built-in browser sends: Chromium's own with its Electron token, without the app's
 * name. Google turns away a sign-in (to Google itself and "Continue with Google" alike) from a browser that
 * claims to be plain Chrome and isn't ("this browser or app may not be secure"); saying it's Electron, the
 * same sign-in goes on to Google's usual checks.
 */
export function browserUserAgent(electronUserAgent: string): string {
  return electronUserAgent.replace(/\s(?:AlchemistCoder|Alchemist[ -]?Coder(?: Personal)?)\/\S+/gi, '').replace(/\s{2,}/g, ' ').trim();
}

/** The Accept-Language a page sees: the system's languages, most preferred first (Chrome's own format). */
export function acceptLanguages(preferred: string[]): string {
  const out: string[] = [];
  for (const tag of preferred) {
    for (const t of [tag, tag.split('-')[0]!]) if (t && !out.includes(t)) out.push(t);
  }
  return out.join(',') || 'en-US,en';
}

/**
 * Whether a page's window.open is a popup to keep as a real window. Sign-in popups ("Continue with
 * Google") open with window features (disposition 'new-window') and hand the result back to the page
 * that opened them through window.opener, which a tab doesn't keep. Links with target=_blank and
 * window.open without features still become tabs.
 */
export function keepsAsPopup(disposition: string, url: string): boolean {
  return disposition === 'new-window' && (url === '' || /^(https?:|about:blank)/i.test(url));
}

/** A cookie as Electron reads it (the fields this file needs). */
export interface StoredCookie {
  name: string;
  value: string;
  domain?: string;
  hostOnly?: boolean;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  session?: boolean;
  expirationDate?: number;
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
}

/**
 * The sign-ins a project's browser can bring from the browser the app had before there was one per
 * project (1.3.1): the cookies it doesn't have yet, as `cookies.set` wants them. A cookie the project
 * already has (same site, name and path) is kept, since it's newer. Expired cookies stay behind.
 * Bringing them is the user's choice, project by project: they give that project's agents those sign-ins.
 */
export function cookiesToImport(from: StoredCookie[], existing: StoredCookie[], nowSeconds: number) {
  const key = (c: StoredCookie) => `${c.domain ?? ''}|${c.name}|${c.path ?? '/'}`;
  const have = new Set(existing.map(key));
  return from
    .filter((c) => c.domain && !have.has(key(c)) && (c.session || !c.expirationDate || c.expirationDate > nowSeconds))
    .map((c) => {
      const host = c.domain!.replace(/^\./, '');
      return {
        url: `${c.secure ? 'https' : 'http'}://${host}${c.path ?? '/'}`,
        name: c.name,
        value: c.value,
        // A host-only cookie (and every __Host- one) is set without a domain, or it would widen to subdomains.
        ...(c.hostOnly || c.name.startsWith('__Host-') ? {} : { domain: c.domain }),
        path: c.path ?? '/',
        secure: c.secure,
        httpOnly: c.httpOnly,
        ...(c.session || !c.expirationDate ? {} : { expirationDate: c.expirationDate }),
        sameSite: c.sameSite,
      };
    });
}

/** Ad and analytics hosts: their cookies travel too, but they aren't sign-ins to name. */
const NOT_A_SIGN_IN = /(^|\.)(doubleclick\.net|google-analytics\.com|googletagmanager\.com|googlesyndication\.com|googleadservices\.com|adservice\.google\.com|facebook\.net|criteo\.com|scorecardresearch\.com|hotjar\.com|clarity\.ms|bing\.com|quantserve\.com|taboola\.com|outbrain\.com|adnxs\.com|rubiconproject\.com|pubmatic\.com|casalemedia\.com)$/i;
/** Second-level labels under a country code that are part of the site's name (example.com.mx, bbc.co.uk). */
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gob', 'gov', 'ac', 'edu']);

/**
 * The sites these cookies sign you in to, as people know them ("google.com", "reddit.com"), the ones
 * with the most cookies first. Ad and analytics hosts are left out of the names, not of the cookies.
 */
/** The site a host belongs to, as people know it ("google.com", "bbc.co.uk"); null for ad and analytics hosts. */
export function siteOf(domainOrHost: string): string | null {
  const host = domainOrHost.replace(/^\./, '').toLowerCase();
  if (!host || NOT_A_SIGN_IN.test(host)) return null;
  const labels = host.split('.');
  const keep = labels.length > 2 && labels.at(-1)!.length === 2 && SECOND_LEVEL.has(labels.at(-2)!) ? 3 : 2;
  return labels.slice(-keep).join('.');
}

export function sitesOf(cookies: Array<{ domain?: string; url?: string }>): string[] {
  const count = new Map<string, number>();
  for (const c of cookies) {
    const site = siteOf(c.domain ?? c.url?.replace(/^https?:\/\//, '').split('/')[0] ?? '');
    if (site) count.set(site, (count.get(site) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([site]) => site);
}

/** The project browsers kept on disk: Electron stores `persist:x` in Partitions/x. The shared one is left out. */
export function projectPartitions(dirs: string[]): string[] {
  return dirs.filter((d) => /^alchemist-browser-[0-9a-f]{16}$/.test(d)).map((d) => `persist:${d}`);
}

export type SignInPlan = Map<string, { partition: string; cookies: ReturnType<typeof cookiesToImport> }>;

/**
 * What other browsers of the app can give this one, site by site: the sites they're signed in to whose
 * cookies this one lacks, each from a single browser (the one whose cookies for it last the longest, so the
 * most recent sign-in), never mixing two sign-ins of one site. The most used sites come first.
 */
export function signInPlan(sources: Array<{ partition: string; cookies: StoredCookie[] }>, existing: StoredCookie[], nowSeconds: number): SignInPlan {
  const best = new Map<string, { partition: string; score: number; count: number; cookies: StoredCookie[] }>();
  for (const src of sources) {
    const bySite = new Map<string, StoredCookie[]>();
    for (const c of src.cookies) {
      const site = c.domain ? siteOf(c.domain) : null;
      if (!site) continue;
      if (!bySite.has(site)) bySite.set(site, []);
      bySite.get(site)!.push(c);
    }
    for (const [site, list] of bySite) {
      if (!cookiesToImport(list, existing, nowSeconds).length) continue;
      const score = Math.max(...list.map((c) => c.expirationDate ?? nowSeconds));
      const prev = best.get(site);
      if (!prev || score > prev.score) best.set(site, { partition: src.partition, score, count: list.length, cookies: list });
    }
  }
  const order = [...best].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]));
  return new Map(order.map(([site, b]) => [site, { partition: b.partition, cookies: cookiesToImport(b.cookies, existing, nowSeconds) }]));
}

/**
 * What the user chose for each project's browser: about the sign-ins of the browser before 1.3.1 (brought,
 * skipped), and which sites from other projects it was already offered (so only new ones are offered again).
 */
export interface SignInChoices {
  brought: string[];
  skipped: string[];
  offered: Record<string, string[]>;
}

/** Reads the choices file: an object, or nothing yet (any other shape counts as nothing chosen). */
export function readSignInChoices(raw: string | null): SignInChoices {
  try {
    const v = raw ? JSON.parse(raw) : null;
    const list = (x: unknown) => (Array.isArray(x) ? x.filter((p): p is string => typeof p === 'string') : []);
    const offered: Record<string, string[]> = {};
    if (v?.offered && typeof v.offered === 'object' && !Array.isArray(v.offered)) {
      for (const [k, sites] of Object.entries(v.offered as Record<string, unknown>)) offered[k] = list(sites);
    }
    return { brought: list(v?.brought), skipped: list(v?.skipped), offered };
  } catch {
    return { brought: [], skipped: [], offered: {} };
  }
}

export interface TabSummary {
  id: string;
  title: string;
  url: string;
  /** The agent whose tab it is, or null/undefined for the user's. */
  owner?: string | null;
}

/**
 * The tabs as an agent reads them: numbered from 1, the one it works in marked "yours", the others with
 * whose they are, and the one the pane shows marked "on screen".
 */
export function tabsText(tabs: TabSummary[], active: string | null, mine: string | null = null): string {
  if (!tabs.length) return 'No tabs open: open a page with browser_open.';
  return tabs
    .map((t, i) => {
      const tags = [t.id === mine ? 'yours' : t.owner ? `${t.owner}'s` : null, t.id === active ? 'on screen' : null].filter(Boolean);
      return `[${i + 1}]${tags.length ? ` (${tags.join(', ')})` : ''} ${t.title || 'Untitled'} — ${t.url || 'about:blank'}`;
    })
    .join('\n');
}

/** How long a tab stays an agent's after its last use: then another agent may take it, or it may be closed to make room. */
export const TAB_IDLE_MS = 10 * 60_000;
/** Tabs one agent can have at once: each is a page in memory, and an agent rarely needs more. */
export const AGENT_MAX_TABS = 4;

/** A tab as these rules see it: whose run it is (null: the user's) and when an agent last used it. */
export interface TabUse {
  id: string;
  token: string | null;
  usedAt: number;
}

/** Whether a run may drive or close a tab: its own, the user's, or one whose agent left it a while ago. */
export function mayUse(tab: TabUse, token: string, now: number): boolean {
  return !tab.token || tab.token === token || now - tab.usedAt > TAB_IDLE_MS;
}

/**
 * The tab to close to make room for a new one when the browser is full: the one idle the longest, among
 * agents' tabs no agent used for a while and that isn't on screen. Null when every tab is in use.
 */
export function tabToReclaim(tabs: TabUse[], onScreen: string | null, now: number): string | null {
  const idle = tabs.filter((t) => t.token && t.id !== onScreen && now - t.usedAt > TAB_IDLE_MS).sort((a, b) => a.usedAt - b.usedAt);
  return idle[0]?.id ?? null;
}

/** The tab a number (1-based, from browser_tabs) names, or an error an agent can act on. */
export function tabAt<T>(tabs: T[], n: unknown): T {
  const i = Number(n);
  if (!Number.isInteger(i) || i < 1 || i > tabs.length) throw new Error(`There is no tab ${String(n)}: browser_tabs lists them (1 to ${tabs.length}).`);
  return tabs[i - 1]!;
}

/** Which tab comes to the front when one closes: the one that was in front, else its right neighbour, else its left. */
export function activeAfterClose(ids: string[], active: string | null, closed: string): string | null {
  if (active !== closed) return active;
  const i = ids.indexOf(closed);
  const rest = ids.filter((id) => id !== closed);
  return rest[Math.min(i, rest.length - 1)] ?? null;
}
