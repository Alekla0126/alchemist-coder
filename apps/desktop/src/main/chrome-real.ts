import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { focusScript, formatSnapshot, KEYS, locateScript, normalizeUrl, SNAPSHOT_SCRIPT, type Key, type PageSnapshot } from './browser-page';

/**
 * A real Google Chrome that agents drive over the DevTools protocol, for the sites that refuse the built-in
 * browser: Google won't let anyone sign in to a Google account from a browser embedded in an app, however
 * it presents itself. The app starts Chrome (or Brave, Edge, Chromium) with a profile of its own and remote
 * debugging on loopback; the user signs in there once, by hand, and every project's agents share it.
 */

export type ChromeReply = { text?: string; content?: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>; isError?: boolean };

const FIND = { type: 'string', description: 'Only what mentions these words, alternatives separated by | (e.g. "Publish|Send for review"): a few lines instead of the whole page. Numbers stay the same.' } as const;

export const CHROME_TOOLS = [
  {
    name: 'chrome_open',
    description:
      'Opens a web address in your tab of the real Google Chrome that Alchemist Coder starts, with a profile of its own: for Google sites (Play Console, AdMob, Search Console, Google Ads, Gmail) when the user wants the Google account signed in there rather than in the built-in browser. The user signs in there once, by hand; every project shares it. Then read the page with chrome_read, ideally with find.',
    inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'A web address, a domain, or words to search for' }, find: FIND }, required: ['url'] },
  },
  {
    name: 'chrome_read',
    description: 'Reads the page in your Chrome tab: its address, its visible text, and everything you can click or type into, each with a number to use with chrome_click and chrome_type.',
    inputSchema: { type: 'object', properties: { find: FIND } },
  },
  {
    name: 'chrome_click',
    description: 'Clicks the element with this number (from chrome_read) in your Chrome tab. Before publishing, sending for review, buying, paying, deleting something or sending a form with personal data, ask the user first.',
    inputSchema: { type: 'object', properties: { ref: { type: 'number' } }, required: ['ref'] },
  },
  {
    name: 'chrome_type',
    description: 'Types text into the field with this number (from chrome_read) in your Chrome tab, replacing what it had; with submit, presses Enter after. Never type passwords, codes or payment details: ask the user to do it.',
    inputSchema: { type: 'object', properties: { ref: { type: 'number' }, text: { type: 'string' }, submit: { type: 'boolean' } }, required: ['ref', 'text'] },
  },
  {
    name: 'chrome_press',
    description: `Presses a key in your Chrome tab: ${KEYS.join(', ')}.`,
    inputSchema: { type: 'object', properties: { key: { type: 'string', enum: [...KEYS] } }, required: ['key'] },
  },
  {
    name: 'chrome_scroll',
    description: 'Scrolls your Chrome tab up or down by about one screen.',
    inputSchema: { type: 'object', properties: { direction: { type: 'string', enum: ['up', 'down'] } }, required: ['direction'] },
  },
  { name: 'chrome_back', description: 'Goes back to the previous page in your Chrome tab.', inputSchema: { type: 'object', properties: {} } },
  { name: 'chrome_screenshot', description: 'A picture of your Chrome tab (for layouts, images and anything the text misses).', inputSchema: { type: 'object', properties: {} } },
  { name: 'chrome_close_tab', description: 'Closes your Chrome tab when you are done with it: each one is a page kept in memory.', inputSchema: { type: 'object', properties: {} } },
] as const;

export const SIGN_IN_NOTE =
  'Google is asking to sign in, or to confirm it is the user, in the Chrome window Alchemist Coder opened. Ask the user to do it there by hand: never type an email, password or code for them. Then read the page again with chrome_read.';

export const GOOGLE_HINT =
  'Google is asking to sign in, or to confirm it is the user, in this built-in browser. Ask the user to do it by hand in the browser pane: never type an email, password or code for them. Then read the page again.';

/** Google's own sign-in, account chooser and "verify it's you" pages. */
export function isGoogleAccounts(url: string): boolean {
  try {
    return new URL(url).hostname === 'accounts.google.com';
  } catch {
    return false;
  }
}

/** The page text an agent reads, plus what to do when the page is Google's sign-in. */
export function withSignInNote(snapshot: PageSnapshot, find: string, note: string): string {
  const text = formatSnapshot(snapshot, find);
  return isGoogleAccounts(snapshot.url) ? `${text}\n\n${note}` : text;
}

/**
 * How Chrome starts: a profile of its own (Chrome only allows remote debugging on a non-default profile) and
 * a debugging port it picks itself on loopback, written to DevToolsActivePort. No automation switches: a
 * browser marked as automated is one Google won't sign in either.
 */
export function chromeArgs(profileDir: string): string[] {
  return [`--user-data-dir=${profileDir}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', 'about:blank'];
}

/** The port in Chrome's DevToolsActivePort file (its first line), or null. */
export function parseActivePort(text: string): number | null {
  const port = Number(text.split('\n')[0]?.trim());
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : null;
}

const MAC_APPS = ['Google Chrome', 'Brave Browser', 'Microsoft Edge', 'Chromium'];

/** Where a Chromium browser that Google lets you sign in to usually lives, best first. */
export function chromeCandidates(platform: NodeJS.Platform, home: string, env: Record<string, string | undefined>): string[] {
  if (platform === 'darwin') return MAC_APPS.flatMap((n) => [`/Applications/${n}.app/Contents/MacOS/${n}`, join(home, 'Applications', `${n}.app`, 'Contents', 'MacOS', n)]);
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter((r): r is string => !!r);
    return roots.flatMap((r) => [join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'), join(r, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe')]);
  }
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/brave-browser', '/usr/bin/microsoft-edge', '/snap/bin/chromium'];
}

export function findChrome(candidates: string[], exists: (path: string) => boolean = existsSync): string | null {
  return candidates.find((p) => exists(p)) ?? null;
}

const KEY_INFO: Record<Key, { key: string; code: string; keyCode: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
};

/** The Input.dispatchKeyEvent calls for one key press, as a keyboard sends them (a key with text types it). */
export function keyEvents(key: Key): Array<Record<string, unknown>> {
  const k = KEY_INFO[key];
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode };
  return [k.text ? { type: 'keyDown', ...base, text: k.text, unmodifiedText: k.text } : { type: 'rawKeyDown', ...base }, { type: 'keyUp', ...base }];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One DevTools connection to a tab: numbered calls, each answered or failed within its time. */
class Cdp {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  closed = false;

  private constructor(private readonly ws: WebSocket) {
    ws.onmessage = (e) => {
      let msg: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        msg = JSON.parse(String(e.data));
      } catch {
        return;
      }
      const p = msg.id ? this.pending.get(msg.id) : undefined;
      if (!p) return;
      this.pending.delete(msg.id!);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message ?? 'Chrome refused the command'));
      else p.resolve(msg.result ?? {});
    };
    ws.onclose = () => {
      this.closed = true;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('Chrome closed the tab'));
      }
      this.pending.clear();
    };
  }

  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('Chrome did not answer'));
      }, 10_000);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve(new Cdp(ws));
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('Could not reach Chrome'));
      };
    });
  }

  send<T>(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Chrome closed the tab'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Chrome took too long (${method})`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.closed = true;
    this.ws.close();
  }
}

interface Target {
  id: string;
  type: string;
  url: string;
  title: string;
  webSocketDebuggerUrl: string;
}

export class RealChrome {
  private base: string | null = null;
  /** Chrome's process, when this app started it (one left running by an earlier launch is reused, not owned). */
  private pid: number | null = null;
  /** Each run's tab (by the run's token). */
  private readonly tabs = new Map<string, string>();
  private readonly conns = new Map<string, Cdp>();
  /** Per tab, the isolated world our page scripts run in: a page's own scripts never see them. */
  private readonly worlds = new Map<string, number>();

  constructor(
    private readonly profileDir: string,
    private readonly binary: () => string | null = () => process.env.AC_CHROME_PATH || findChrome(chromeCandidates(process.platform, homedir(), process.env)),
  ) {}

  private async alive(base: string): Promise<boolean> {
    try {
      return (await fetch(`${base}/json/version`, { signal: AbortSignal.timeout(2000) })).ok;
    } catch {
      return false;
    }
  }

  private activePort(): number | null {
    const file = join(this.profileDir, 'DevToolsActivePort');
    try {
      return parseActivePort(readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  }

  /** Chrome's local DevTools address: the one already running on this profile, or a new Chrome. */
  private async endpoint(): Promise<string> {
    if (this.base && (await this.alive(this.base))) return this.base;
    this.base = null;
    const running = this.activePort();
    if (running && (await this.alive(`http://127.0.0.1:${running}`))) return (this.base = `http://127.0.0.1:${running}`);
    const bin = this.binary();
    if (!bin) throw new Error('Google Chrome is not installed on this computer: the chrome_ tools need it (or Brave, Edge or Chromium). Ask the user to install it.');
    mkdirSync(this.profileDir, { recursive: true });
    rmSync(join(this.profileDir, 'DevToolsActivePort'), { force: true });
    const child = spawn(bin, chromeArgs(this.profileDir), { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    this.pid = child.pid ?? null;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      await sleep(250);
      const port = this.activePort();
      if (port && (await this.alive(`http://127.0.0.1:${port}`))) return (this.base = `http://127.0.0.1:${port}`);
    }
    throw new Error("Chrome didn't start. If a Chrome window with Alchemist Coder's Google profile is stuck, ask the user to close it, then try again.");
  }

  private async targets(): Promise<Target[]> {
    const res = await fetch(`${await this.endpoint()}/json/list`, { signal: AbortSignal.timeout(5000) });
    return ((await res.json()) as Target[]).filter((t) => t.type === 'page');
  }

  /** The run's tab, if it's still open; with create, a new one when it isn't. */
  private async tabFor(token: string, create: boolean): Promise<Target | null> {
    const id = this.tabs.get(token);
    const found = id ? (await this.targets()).find((t) => t.id === id) : undefined;
    if (found) return found;
    if (id) this.forget(token, id);
    if (!create) return null;
    const res = await fetch(`${await this.endpoint()}/json/new?about:blank`, { method: 'PUT', signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`Chrome could not open a tab (${res.status})`);
    const tab = (await res.json()) as Target;
    this.tabs.set(token, tab.id);
    return tab;
  }

  private forget(token: string, id: string) {
    this.tabs.delete(token);
    this.conns.get(id)?.close();
    this.conns.delete(id);
    this.worlds.delete(id);
  }

  private async conn(tab: Target): Promise<Cdp> {
    const known = this.conns.get(tab.id);
    if (known && !known.closed) return known;
    const c = await Cdp.connect(tab.webSocketDebuggerUrl);
    this.conns.set(tab.id, c);
    this.worlds.delete(tab.id);
    return c;
  }

  /** Brings the tab to the front of its window: input and pictures need a page that's rendering. */
  private async activate(id: string) {
    await fetch(`${await this.endpoint()}/json/activate/${id}`, { signal: AbortSignal.timeout(5000) }).catch(() => {});
  }

  /** Runs one of browser-page.ts's scripts in the tab's isolated world (made again after a navigation). */
  private async run<T>(tab: Target, c: Cdp, expression: string): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      let world = this.worlds.get(tab.id);
      if (world === undefined) {
        const tree = await c.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
        world = (await c.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: tree.frameTree.frame.id, worldName: 'alchemist-coder' })).executionContextId;
        this.worlds.set(tab.id, world);
      }
      try {
        const r = await c.send<{ result: { value?: T }; exceptionDetails?: { text?: string } }>('Runtime.evaluate', { expression, contextId: world, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error(`The page stopped the script: ${r.exceptionDetails.text ?? 'error'}`);
        return r.result.value as T;
      } catch (error) {
        // The page navigated: its world went with it.
        if (attempt === 0 && error instanceof Error && /context/i.test(error.message)) {
          this.worlds.delete(tab.id);
          continue;
        }
        throw error;
      }
    }
    throw new Error('The page kept changing: read it again.');
  }

  /** Until the page has loaded, for at most 15 s. */
  private async settle(c: Cdp) {
    await sleep(300);
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const r = await c.send<{ result: { value?: string } }>('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }).catch(() => null);
      if (r?.result.value === 'complete') return;
      await sleep(250);
    }
  }

  private async read(tab: Target, c: Cdp, find: string): Promise<string> {
    return withSignInNote(await this.run<PageSnapshot>(tab, c, SNAPSHOT_SCRIPT), find, SIGN_IN_NOTE);
  }

  private async press(c: Cdp, key: Key) {
    for (const event of keyEvents(key)) await c.send('Input.dispatchKeyEvent', event);
  }

  async call(token: string, name: string, args: Record<string, unknown>): Promise<ChromeReply> {
    const find = typeof args.find === 'string' ? args.find : '';
    if (name === 'chrome_open') {
      const url = normalizeUrl(String(args.url ?? ''));
      if (!url) throw new Error('That is not a web address');
      const tab = (await this.tabFor(token, true))!;
      const c = await this.conn(tab);
      await this.activate(tab.id);
      const nav = await c.send<{ errorText?: string }>('Page.navigate', { url });
      if (nav.errorText) throw new Error(`Chrome could not open ${url}: ${nav.errorText}`);
      this.worlds.delete(tab.id);
      await this.settle(c);
      return { text: await this.read(tab, c, find) };
    }
    const tab = await this.tabFor(token, false);
    if (!tab) return { text: 'You have no Chrome tab: open a page with chrome_open first.' };
    const c = await this.conn(tab);
    switch (name) {
      case 'chrome_read':
        return { text: await this.read(tab, c, find) };
      case 'chrome_click': {
        const ref = Number(args.ref);
        if (!Number.isInteger(ref) || ref < 1) throw new Error('Give the number of an element from chrome_read.');
        await this.activate(tab.id);
        const at = await this.run<{ x: number; y: number } | null>(tab, c, locateScript(ref));
        if (!at) throw new Error(`There is no [${ref}] on the page any more: read it again.`);
        await sleep(120);
        // Real mouse events, as a person's: consoles that ignore scripted clicks still get them.
        await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
        await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 });
        await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });
        await this.settle(c);
        const url = await c.send<{ result: { value?: string } }>('Runtime.evaluate', { expression: 'location.href', returnByValue: true });
        return { text: `Clicked [${ref}]. Now at ${url.result.value ?? ''}. Read the page again before the next step.` };
      }
      case 'chrome_type': {
        const ref = Number(args.ref);
        await this.activate(tab.id);
        if (!(await this.run<boolean>(tab, c, focusScript(ref, true)))) throw new Error(`There is no [${ref}] on the page any more: read it again.`);
        await c.send('Input.insertText', { text: String(args.text ?? '') });
        if (args.submit === true) {
          await this.press(c, 'Enter');
          await this.settle(c);
        }
        return { text: `Typed into [${ref}]${args.submit === true ? ' and pressed Enter' : ''}.` };
      }
      case 'chrome_press': {
        const key = String(args.key ?? '') as Key;
        if (!KEYS.includes(key)) throw new Error(`Unknown key: ${key}`);
        await this.activate(tab.id);
        await this.press(c, key);
        await sleep(400);
        return { text: `Pressed ${key}.` };
      }
      case 'chrome_scroll': {
        const down = args.direction !== 'up';
        await this.run(tab, c, `window.scrollBy(0, ${down ? '' : '-'}Math.round(window.innerHeight * 0.85))`);
        await sleep(400);
        return { text: `Scrolled ${down ? 'down' : 'up'}.` };
      }
      case 'chrome_back': {
        const h = await c.send<{ currentIndex: number; entries: Array<{ id: number; url: string }> }>('Page.getNavigationHistory');
        const prev = h.entries[h.currentIndex - 1];
        if (prev) {
          await c.send('Page.navigateToHistoryEntry', { entryId: prev.id });
          this.worlds.delete(tab.id);
          await this.settle(c);
        }
        return { text: `Back at ${prev?.url ?? h.entries[h.currentIndex]?.url ?? 'the start'}.` };
      }
      case 'chrome_screenshot': {
        await this.activate(tab.id);
        const m = await c.send<{ cssVisualViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number } }>('Page.getLayoutMetrics');
        const v = m.cssVisualViewport;
        const clip = { x: v.pageX, y: v.pageY, width: v.clientWidth, height: v.clientHeight, scale: Math.min(1, 1280 / Math.max(1, v.clientWidth)) };
        const shot = await c.send<{ data: string }>('Page.captureScreenshot', { format: 'png', clip });
        const page = await c.send<{ result: { value?: string } }>('Runtime.evaluate', { expression: 'location.href + " — " + document.title', returnByValue: true });
        return { content: [{ type: 'image', data: shot.data, mimeType: 'image/png' }, { type: 'text', text: page.result.value ?? '' }] };
      }
      case 'chrome_close_tab':
        await this.closeTab(token);
        return { text: 'Closed your Chrome tab.' };
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  private async closeTab(token: string) {
    const id = this.tabs.get(token);
    if (!id) return;
    this.forget(token, id);
    if (this.base) await fetch(`${this.base}/json/close/${id}`, { signal: AbortSignal.timeout(5000) }).catch(() => {});
  }

  /** A run ended: its tab closes (the sign-ins stay in the profile). */
  release(token: string): void {
    void this.closeTab(token);
  }

  /** The app is quitting: Chrome closes too if the app started it (its profile keeps the sign-ins). */
  stop(): void {
    for (const c of this.conns.values()) c.close();
    this.conns.clear();
    this.tabs.clear();
    this.worlds.clear();
    if (this.pid) {
      try {
        process.kill(this.pid, 'SIGTERM');
      } catch {
        // already gone
      }
    }
    this.pid = null;
    this.base = null;
  }
}
