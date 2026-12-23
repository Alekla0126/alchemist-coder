import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEYS, type PageSnapshot } from '../src/main/browser-page';
import {
  CHROME_TOOLS,
  chromeArgs,
  chromeCandidates,
  findChrome,
  GOOGLE_HINT,
  isGoogleAccounts,
  keyEvents,
  parseActivePort,
  RealChrome,
  SIGN_IN_NOTE,
  withSignInNote,
} from '../src/main/chrome-real';

describe('chromeArgs', () => {
  it('starts Chrome on its own profile with a debugging port it picks, and nothing that marks it automated', () => {
    const args = chromeArgs('/tmp/profile');
    expect(args).toContain('--user-data-dir=/tmp/profile');
    expect(args).toContain('--remote-debugging-port=0');
    expect(args.some((a) => /automation|headless|webdriver/i.test(a))).toBe(false);
  });
});

describe('parseActivePort', () => {
  it('reads the port on the first line', () => {
    expect(parseActivePort('9222\n/devtools/browser/abc\n')).toBe(9222);
  });
  it('refuses what is not a port', () => {
    expect(parseActivePort('')).toBeNull();
    expect(parseActivePort('abc')).toBeNull();
    expect(parseActivePort('70000')).toBeNull();
    expect(parseActivePort('0')).toBeNull();
  });
});

describe('chromeCandidates and findChrome', () => {
  it.skipIf(process.platform === 'win32')('looks for Google Chrome first on macOS, then other Chromium browsers', () => {
    const list = chromeCandidates('darwin', '/Users/me', {});
    expect(list[0]).toBe('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    expect(list).toContain('/Users/me/Applications/Brave Browser.app/Contents/MacOS/Brave Browser');
  });
  it('uses the program folders on Windows', () => {
    const list = chromeCandidates('win32', 'C:/Users/me', { ProgramFiles: 'C:/PF' });
    expect(list).toContain(join('C:/PF', 'Google', 'Chrome', 'Application', 'chrome.exe'));
  });
  it('knows the usual Linux paths', () => {
    expect(chromeCandidates('linux', '/home/me', {})).toContain('/usr/bin/google-chrome');
  });
  it('takes the first one installed, or none', () => {
    expect(findChrome(['/a', '/b', '/c'], (p) => p !== '/a')).toBe('/b');
    expect(findChrome(['/a'], () => false)).toBeNull();
  });
});

describe('keyEvents', () => {
  it('types Enter and Space as text, like a keyboard', () => {
    expect(keyEvents('Enter')).toEqual([
      { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' },
      { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 },
    ]);
    expect(keyEvents('Space')[0]).toMatchObject({ type: 'keyDown', key: ' ', text: ' ' });
  });
  it('presses keys without text as raw keys', () => {
    expect(keyEvents('Escape')[0]).toMatchObject({ type: 'rawKeyDown', key: 'Escape', windowsVirtualKeyCode: 27 });
  });
  it('covers every key an agent can press', () => {
    for (const key of KEYS) {
      const events = keyEvents(key);
      expect(events).toHaveLength(2);
      expect(typeof events[0]!.windowsVirtualKeyCode).toBe('number');
    }
  });
});

describe('Google sign-in pages', () => {
  const snap = (url: string): PageSnapshot => ({ url, title: 'Sign in', text: 'Email or phone', elements: [] });
  it('knows accounts.google.com', () => {
    expect(isGoogleAccounts('https://accounts.google.com/v3/signin/identifier?continue=x')).toBe(true);
    expect(isGoogleAccounts('https://play.google.com/console')).toBe(false);
    expect(isGoogleAccounts('not a url')).toBe(false);
  });
  it('adds what to do only on them', () => {
    expect(withSignInNote(snap('https://accounts.google.com/ServiceLogin'), '', GOOGLE_HINT)).toContain(GOOGLE_HINT);
    expect(withSignInNote(snap('https://accounts.google.com/ServiceLogin'), '', SIGN_IN_NOTE)).toContain('never type an email, password or code');
    expect(withSignInNote(snap('https://example.com/'), '', GOOGLE_HINT)).not.toContain(GOOGLE_HINT);
  });
});

describe('CHROME_TOOLS', () => {
  it('are named chrome_ and once each', () => {
    const names = CHROME_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.every((n) => n.startsWith('chrome_'))).toBe(true);
  });
});

/** A real Chrome on a page served here: set AC_CHROME_E2E=1 on a computer with Chrome installed. */
describe.skipIf(!process.env.AC_CHROME_E2E)('RealChrome against a real Chrome', () => {
  let server: Server;
  let base = '';
  let profile = '';
  let chrome: RealChrome;
  const token = 'run-1';
  const PAGES: Record<string, string> = {
    '/': '<title>Home</title><input placeholder="Search"><button onclick="document.title = \'clicked:\' + document.querySelector(\'input\').value">Go</button><a href="/two">Next</a>',
    '/two': '<title>Two</title><p>Second page</p>',
  };
  const refOf = (text: string, name: string) => Number(new RegExp(`\\[(\\d+)\\][^\\n]*"${name}"`).exec(text)?.[1]);

  beforeAll(async () => {
    server = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(PAGES[req.url ?? '/'] ?? '<title>404</title>');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    profile = mkdtempSync(join(tmpdir(), 'ac-chrome-'));
    chrome = new RealChrome(profile);
  });

  afterAll(async () => {
    chrome?.stop();
    server?.close();
    await new Promise((r) => setTimeout(r, 1500));
    rmSync(profile, { recursive: true, force: true });
  });

  it('opens, reads, types, clicks, navigates, goes back, presses, pictures and closes', async () => {
    const opened = (await chrome.call(token, 'chrome_open', { url: `${base}/` })).text!;
    expect(opened).toContain('Title: Home');
    const input = refOf(opened, 'Search');
    const go = refOf(opened, 'Go');
    const next = refOf(opened, 'Next');
    expect([input, go, next].every((n) => n > 0)).toBe(true);

    expect((await chrome.call(token, 'chrome_type', { ref: input, text: 'hola' })).text).toContain('Typed into');
    await chrome.call(token, 'chrome_click', { ref: go });
    expect((await chrome.call(token, 'chrome_read', {})).text).toContain('Title: clicked:hola');

    expect((await chrome.call(token, 'chrome_click', { ref: next })).text).toContain('/two');
    expect((await chrome.call(token, 'chrome_read', { find: 'Second' })).text).toContain('Second page');

    expect((await chrome.call(token, 'chrome_back', {})).text).toContain(`${base}/`);
    expect((await chrome.call(token, 'chrome_press', { key: 'Tab' })).text).toBe('Pressed Tab.');
    expect((await chrome.call(token, 'chrome_scroll', { direction: 'down' })).text).toBe('Scrolled down.');

    const shot = await chrome.call(token, 'chrome_screenshot', {});
    expect(shot.content?.[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    expect((shot.content?.[0] as { data: string }).data.length).toBeGreaterThan(100);

    expect((await chrome.call(token, 'chrome_close_tab', {})).text).toBe('Closed your Chrome tab.');
    expect((await chrome.call(token, 'chrome_read', {})).text).toContain('You have no Chrome tab');
  }, 90_000);

  it('reuses the Chrome already running on its profile', async () => {
    const again = new RealChrome(profile);
    expect((await again.call('run-2', 'chrome_open', { url: `${base}/two` })).text).toContain('Second page');
    await again.call('run-2', 'chrome_close_tab', {});
    again.stop();
  }, 60_000);
});
