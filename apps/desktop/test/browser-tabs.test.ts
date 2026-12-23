import { describe, expect, it } from 'vitest';
import { acceptLanguages, activeAfterClose, browserUserAgent, cookiesToImport, keepsAsPopup, partitionFor, projectPartitions, readSignInChoices, SHARED_PARTITION, signInPlan, siteOf, sitesOf, tabAt, tabsText, mayUse, tabToReclaim, TAB_IDLE_MS } from '../src/main/browser-tabs';

describe('a browser per project', () => {
  it('keeps each project’s cookies apart, and the same project’s across launches', () => {
    const a = partitionFor('/Users/me/Komodo');
    const b = partitionFor('/Users/me/App Factory');
    expect(a).toMatch(/^persist:alchemist-browser-[0-9a-f]{16}$/);
    expect(a).not.toBe(b);
    expect(partitionFor('/Users/me/Komodo')).toBe(a);
  });

  it('outside any project, the browser the app always had', () => {
    expect(partitionFor('')).toBe(SHARED_PARTITION);
  });
});

describe('tabs', () => {
  const tabs = [
    { id: 't1', title: 'Docs', url: 'https://example.com/docs' },
    { id: 't2', title: '', url: 'https://example.com/' },
  ];

  it('reads them numbered from 1, the one on screen marked', () => {
    expect(tabsText(tabs, 't2')).toBe('[1] Docs — https://example.com/docs\n[2] (on screen) Untitled — https://example.com/');
    expect(tabsText([], null)).toMatch(/No tabs open/);
  });

  it('tells an agent which tab is its own and whose the others are', () => {
    const shared = [
      { id: 't1', title: 'Play Console', url: 'https://play.google.com/', owner: 'Tiendas' },
      { id: 't2', title: 'YouTube', url: 'https://youtube.com/', owner: 'ASO' },
      { id: 't3', title: 'Mine', url: 'https://example.com/', owner: null },
    ];
    expect(tabsText(shared, 't3', 't2')).toBe(
      "[1] (Tiendas's) Play Console — https://play.google.com/\n[2] (yours) YouTube — https://youtube.com/\n[3] (on screen) Mine — https://example.com/",
    );
  });

  it('finds a tab by its number, and says which numbers exist when it isn’t one', () => {
    expect(tabAt(tabs, 2)).toBe(tabs[1]);
    expect(() => tabAt(tabs, 3)).toThrow(/1 to 2/);
    expect(() => tabAt(tabs, 'x')).toThrow(/no tab x/);
  });

  it('brings the right neighbour to the front when the front tab closes', () => {
    expect(activeAfterClose(['a', 'b', 'c'], 'b', 'b')).toBe('c');
    expect(activeAfterClose(['a', 'b', 'c'], 'c', 'c')).toBe('b');
    expect(activeAfterClose(['a', 'b', 'c'], 'a', 'c')).toBe('a');
    expect(activeAfterClose(['a'], 'a', 'a')).toBeNull();
  });
});

describe('signing in with Google', () => {
  it('says it is Electron, which Google lets sign in (posing as plain Chrome is what it turns away), without the app’s name', () => {
    const electron =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) AlchemistCoder/1.3.0 Chrome/152.0.7977.130 Electron/44.4.5 Safari/537.36';
    expect(browserUserAgent(electron)).toBe('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.130 Electron/44.4.5 Safari/537.36');
    expect(browserUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Alchemist Coder Personal/1.4.0 Chrome/152.0.0.0 Electron/44.4.5 Safari/537.36')).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Electron/44.4.5 Safari/537.36',
    );
  });

  it('keeps a page’s own Chrome user agent as it is', () => {
    const chrome = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
    expect(browserUserAgent(chrome)).toBe(chrome);
  });

  it('asks pages for the system’s languages, most preferred first', () => {
    expect(acceptLanguages(['es-MX', 'en-US'])).toBe('es-MX,es,en-US,en');
    expect(acceptLanguages(['es', 'es-419'])).toBe('es,es-419');
    expect(acceptLanguages([])).toBe('en-US,en');
  });

  it('keeps sign-in popups as windows, so they can hand the sign-in back; links still open tabs', () => {
    expect(keepsAsPopup('new-window', 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x')).toBe(true);
    expect(keepsAsPopup('new-window', 'about:blank')).toBe(true);
    expect(keepsAsPopup('new-window', '')).toBe(true);
    expect(keepsAsPopup('foreground-tab', 'https://example.com/')).toBe(false);
    expect(keepsAsPopup('background-tab', 'https://example.com/')).toBe(false);
    expect(keepsAsPopup('new-window', 'file:///etc/passwd')).toBe(false);
    expect(keepsAsPopup('new-window', 'javascript:alert(1)')).toBe(false);
  });
});

describe('bringing the sign-ins of the browser before 1.3.1', () => {
  const now = 1_800_000_000;
  const reddit = { name: 'reddit_session', value: 'r', domain: '.reddit.com', path: '/', secure: true, httpOnly: true, expirationDate: now + 1e6, sameSite: 'no_restriction' as const };
  const hostGaps = { name: '__Host-GAPS', value: 'g', domain: 'accounts.google.com', hostOnly: true, path: '/', secure: true, httpOnly: true, expirationDate: now + 1e6 };
  const sid = { name: 'SID', value: 'old', domain: '.google.com', path: '/', secure: false, expirationDate: now + 1e6 };

  it('brings what the project lacks, as cookies.set wants it', () => {
    const [r, g] = cookiesToImport([reddit, hostGaps], [], now);
    expect(r).toEqual({ url: 'https://reddit.com/', name: 'reddit_session', value: 'r', domain: '.reddit.com', path: '/', secure: true, httpOnly: true, expirationDate: now + 1e6, sameSite: 'no_restriction' });
    expect(g!.url).toBe('https://accounts.google.com/');
    expect(g).not.toHaveProperty('domain');
  });

  it('keeps the project’s own (newer) sign-in and leaves expired ones behind', () => {
    const newer = { ...sid, value: 'new' };
    const expired = { ...reddit, expirationDate: now - 1 };
    expect(cookiesToImport([sid, expired], [newer], now)).toEqual([]);
  });

  it('carries session cookies without an expiry', () => {
    const [s] = cookiesToImport([{ name: 's', value: 'v', domain: '.workana.com', path: '/', session: true }], [], now);
    expect(s).not.toHaveProperty('expirationDate');
    expect(s!.url).toBe('http://workana.com/');
  });
});

describe('offering the sign-ins of the browser before 1.3.1, project by project', () => {
  it('names the sites as people know them, the ones with most cookies first', () => {
    const cookies = [
      { domain: '.google.com' },
      { domain: 'accounts.google.com' },
      { domain: '.youtube.com' },
      { domain: '.reddit.com' },
      { domain: 'www.reddit.com' },
      { domain: '.google.com' },
      { url: 'https://github.com/' },
      { domain: '.mercadolibre.com.mx' },
    ];
    expect(sitesOf(cookies)).toEqual(['google.com', 'reddit.com', 'github.com', 'mercadolibre.com.mx', 'youtube.com']);
  });

  it('leaves ad and analytics hosts out of the names', () => {
    expect(sitesOf([{ domain: '.doubleclick.net' }, { domain: 'stats.g.doubleclick.net' }, { domain: '.workana.com' }])).toEqual(['workana.com']);
    expect(sitesOf([])).toEqual([]);
  });

  it('reads what was chosen, and nothing from a missing or broken file', () => {
    expect(readSignInChoices('{"brought":["persist:a"],"skipped":["persist:b",3]}')).toEqual({ brought: ['persist:a'], skipped: ['persist:b'], offered: {} });
    expect(readSignInChoices('{"offered":{"persist:a":["google.com",1]}}')).toEqual({ brought: [], skipped: [], offered: { 'persist:a': ['google.com'] } });
    expect(readSignInChoices(null)).toEqual({ brought: [], skipped: [], offered: {} });
    expect(readSignInChoices('not json')).toEqual({ brought: [], skipped: [], offered: {} });
    expect(readSignInChoices('["persist:a"]')).toEqual({ brought: [], skipped: [], offered: {} });
  });
});

describe("other projects' sign-ins", () => {
  const now = 1_000_000;
  const cookie = (domain: string, name: string, expires: number) => ({ domain, name, value: `${name}@${expires}`, path: '/', secure: true, expirationDate: expires });

  it('finds the project browsers kept on disk, not the shared one or anything else', () => {
    expect(projectPartitions(['alchemist-browser', 'alchemist-browser-0e4d5600868bd6dc', 'Other', 'alchemist-browser-xyz'])).toEqual(['persist:alchemist-browser-0e4d5600868bd6dc']);
    expect(siteOf('.accounts.google.com')).toBe('google.com');
    expect(siteOf('www.bbc.co.uk')).toBe('bbc.co.uk');
    expect(siteOf('stats.g.doubleclick.net')).toBeNull();
  });

  it('brings each site from one browser, the most recent sign-in, and only what this one lacks', () => {
    const a = { partition: 'persist:a', cookies: [cookie('.google.com', 'SID', now + 100), cookie('.google.com', 'HSID', now + 100), cookie('.apple.com', 'myacinfo', now + 500)] };
    const b = { partition: 'persist:b', cookies: [cookie('.google.com', 'SID', now + 900), cookie('.doubleclick.net', 'IDE', now + 900), cookie('.old.com', 'x', now - 1)] };
    const plan = signInPlan([a, b], [cookie('.apple.com', 'myacinfo', now + 50)], now);
    expect([...plan.keys()]).toEqual(['google.com']);
    // google.com comes whole from b (its sign-in lasts longer), never mixed with a's cookies
    expect(plan.get('google.com')!.partition).toBe('persist:b');
    expect(plan.get('google.com')!.cookies.map((c) => c.value)).toEqual([`SID@${now + 900}`]);
    expect(signInPlan([a], [], now).get('apple.com')!.partition).toBe('persist:a');
    expect(signInPlan([], [], now).size).toBe(0);
  });
});

describe('tabs of their own for every agent', () => {
  const now = 10 * TAB_IDLE_MS;
  const fresh = now - 1000;
  const old = now - TAB_IDLE_MS - 1;

  it('lets a run drive its own tabs and the user’s, but not another agent’s it’s still using', () => {
    expect(mayUse({ id: 't1', token: 'a', usedAt: fresh }, 'a', now)).toBe(true);
    expect(mayUse({ id: 't1', token: null, usedAt: 0 }, 'a', now)).toBe(true);
    expect(mayUse({ id: 't1', token: 'b', usedAt: fresh }, 'a', now)).toBe(false);
    // An agent that left its tab a while ago doesn't hold it any more.
    expect(mayUse({ id: 't1', token: 'b', usedAt: old }, 'a', now)).toBe(true);
  });

  it('makes room by closing the agent tab idle the longest, never the user’s or the one on screen', () => {
    const tabs = [
      { id: 'user', token: null, usedAt: 0 },
      { id: 'busy', token: 'a', usedAt: fresh },
      { id: 'shown', token: 'b', usedAt: old - 5000 },
      { id: 'idle', token: 'c', usedAt: old },
      { id: 'oldest', token: 'd', usedAt: old - 1000 },
    ];
    expect(tabToReclaim(tabs, 'shown', now)).toBe('oldest');
    expect(tabToReclaim(tabs.filter((t) => t.id !== 'oldest' && t.id !== 'idle'), 'shown', now)).toBeNull();
  });
});
