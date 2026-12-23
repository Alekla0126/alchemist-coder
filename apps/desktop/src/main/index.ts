import { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, session, shell, type MessageBoxOptions } from 'electron';
import { existsSync, mkdirSync, watch, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { IndexReader } from '@alchemist-coder/indexer';
import { ExtensionRegistry } from '@alchemist-coder/core';
import { claudeAgent, claudeCodeHarness, codexAgent, codexHarness, detectBinary, geminiAgent, grokAgent, kimiAgent, npxOrHeadless } from '@alchemist-coder/harness';
import { lmStudioProvider, ollamaProvider } from '@alchemist-coder/providers-local';
import type { IndexProgress } from '@alchemist-coder/core';
import { Channels, isLocale, matchLocale, type AppInfo, type Locale, type Mode, type OpenTarget } from '../shared/api';
import { registerIpc } from './ipc';
import { SettingsStore } from './settings';
import { appAutopilot } from './autopilot';
import { mainWords } from './locales';
import { RunnerManager } from './runner';
import { BotManager } from './bots';
import { writeBridge } from './bots-bridge';
import { BrowserHost } from './browser';
import { writeBrowserBridge } from './browser-bridge';
import { ExtensionsHub } from './hub';
import { BackupService } from './backup';
import { ReviewManager } from './reviews';
import { UsageService, defaultHomes, kimiHome } from './usage';
import { CliVersions } from './cli-versions';
import { exportSession } from './export';
import { blockPreviewNetwork, lockPreviewFrames, PreviewServer, registerPreviewScheme } from './preview';
import { appMenu, editMenu } from './menus';
import { adoptLoginShellPath } from './shell-path';
import { TerminalManager } from './terminals';
import { BoardService } from './board';
import { AutomationHost } from './automation-host';
import { Workspace } from './workspace';
import { KeychainSecretStore } from './secrets';
import { Voice } from './voice';
import { checkoutLink, loadPersonalModule, loadProModule } from './extensions';
import { ProAccountFlow } from './pro-account';
import { OpenError, openPlace, openRequests, type OpenRequest } from './open-paths';
import { CliTaken, installCli } from './cli-install';
import { MediaService } from './media';
import { CampaignPublisher } from './campaign-publisher';
import workerPath from './indexer-worker?modulePath';
import { mark, watchMemory } from './perf';

registerPreviewScheme();

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const capturePath = arg('capture');
const profile = arg('profile');
if (profile) app.setPath('userData', resolve(profile));

let window: BrowserWindow | null = null;
let reader: IndexReader | null = null;
let progress: IndexProgress = { phase: 'scanning', done: 0, total: 0 };
let edition: 'community' | 'pro' = 'community';
/** Whether this copy bundles its owner's personal module (see extensions.ts). */
let personalBuild = false;
/** Whether this copy carries the Pro module (licensed or not), and where «Buy Pro» goes. */
let proBundled = false;
let proCheckout: string | null = null;
let proAccount: ProAccountFlow | null = null;
let proAccountAvailable = false;
/** This launch is the app's first on this computer. */
let firstRun = false;
let indexReady: () => void = () => {};
const indexOpened = new Promise<void>((resolve) => (indexReady = resolve));
/** Files and folders to open (`alchemist <path>`, Finder), kept until the window asks for them. */
const opening: OpenRequest[] = capturePath ? [] : openRequests(process.argv);
/** The window took what was waiting: what comes next is pushed to it. */
let openListening = false;
let openNow: () => void = () => {};

function appInfo(): AppInfo {
  const select = arg('select');
  const [sessionId, agentId] = select ? select.split(':') : [];
  // --run=<harness>,<provider>,<model>,<permissionMode> --prompt="…" [--run-cwd=/path]
  const [harnessId, providerId, model, permissionMode] = (arg('run') ?? '').split(',');
  return {
    version: app.getVersion(),
    edition,
    personal: personalBuild,
    firstRun,
    proModule: proBundled,
    proCheckout,
    proAccount: proAccountAvailable,
    platform: process.platform,
    systemLocale: app.getLocale(),
    home: app.getPath('home'),
    capture: capturePath
      ? {
          select: sessionId ? { sessionId, agentId: agentId || 'main' } : null,
          mode: (arg('mode') as Mode | undefined) ?? null,
          query: arg('query') ?? null,
          compose: process.argv.includes('--compose'),
          composeText: arg('compose-text') ?? null,
          theme: arg('theme') ?? null,
          project: arg('project') ?? null,
          openFile: arg('open-file') ?? null,
          preview: process.argv.includes('--preview'),
          sidebar: (['agents', 'files', 'git', 'extensions'] as const).find((x) => x === arg('sidebar')) ?? null,
          themeSearch: arg('theme-search') ?? null,
          terminalSplit: process.argv.includes('--terminal-split'),
          review: process.argv.includes('--review'),
          usage: process.argv.includes('--usage'),
          browser: arg('browser') ?? (process.argv.includes('--browser') ? '1' : null),
          browserDriver: arg('browser-driver') ?? null,
          drag: arg('drag') ?? null,
          activity: process.argv.includes('--activity'),
          officeCard: process.argv.includes('--office-card'),
          officeDemo: process.argv.includes('--office-demo'),
          scrollTo: arg('scroll-to') ?? null,
          runUntil: arg('run-until') === 'subagent' ? 'subagent' : null,
          orgGoal: arg('org-goal') ?? null,
          automation: arg('automation') ?? null,
          automationPrompt: arg('automation-prompt') ?? null,
          automationRun: process.argv.includes('--automation-run'),
          automationAnswer: process.argv.includes('--automation-answer'),
          orgApprove: process.argv.includes('--org-approve'),
          settings: (['general', 'agents', 'voice', 'automations', 'usage', 'backup', 'shortcuts', 'about'] as const).find((x) => x === arg('settings')) ?? null,
          botsView: ['team', 'config', 'member', 'agent', 'chart', 'live', 'map', 'office'].includes(arg('bots-view') ?? '') ? (arg('bots-view') as 'team' | 'config' | 'member' | 'agent' | 'chart' | 'live' | 'map' | 'office') : null,
          team: (() => {
            const [h, p, m] = (arg('team-agent') ?? '').split(',');
            const goal = arg('team');
            return goal && h && p && m && arg('team-cwd') ? { goal, harnessId: h, providerId: p, model: m, cwd: arg('team-cwd')!, approvePlan: process.argv.includes('--team-plan'), org: process.argv.includes('--team-org') } : null;
          })(),
          run:
            harnessId && providerId && model
              ? { harnessId, providerId, model, permissionMode: (permissionMode as never) || 'default', prompt: arg('prompt') ?? 'Say hello.', cwd: arg('run-cwd') ?? null }
              : null,
          locale: isLocale(arg('locale')) ? (arg('locale') as Locale) : null,
          newProject: process.argv.includes('--new-project'),
          drawer: process.argv.includes('--drawer'),
          welcome: process.argv.includes('--welcome'),
          boardNew: process.argv.includes('--board-new'),
          boardOpen: arg('board-open') ?? null,
          addAgent: process.argv.includes('--add-agent'),
          scope: (['project', 'all', 'recent'] as const).find((x) => x === arg('scope')) ?? null,
          mkTab: arg('mk-tab') ?? null,
          voice: arg('voice') === 'recording' || arg('voice') === 'transcribing' ? (arg('voice') as 'recording' | 'transcribing') : null,
          mkGenerate: (() => {
            const [h, p, m] = (arg('mk-generate') ?? '').split(',');
            return h && p && m ? { harnessId: h, providerId: p, model: m } : null;
          })(),
        }
      : null,
  };
}

/** Events for the window; dropped once it's closed (runs and ptys can outlive it while quitting). */
function send(channel: string, payload: unknown) {
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, payload);
}

let indexerWorker: Worker | null = null;
/** The built-in browser, for captures (its page is a view of its own, not in the window's picture). */
let browserHost: BrowserHost | null = null;
/** Runs once the index is open: automations need to know your projects before they start. */
let onIndexOpen: (() => void) | null = null;

/** Kimi CLI's folder: a session written or its sign-in renewed means it's working. */
function watchKimi(onWrote: (source: string) => void) {
  const root = kimiHome();
  if (!existsSync(root)) return;
  try {
    watch(root, { recursive: true }, (_event, file) => {
      if (file && /^(credentials|sessions)[\\/]/.test(file.toString())) onWrote('kimi');
    }).on('error', () => {});
  } catch {
    // no file watching here: Kimi's numbers come on the regular recount
  }
}

/** `onWrote`: a CLI wrote to its conversation files (usage counts change with them). */
function startIndexer(dbPath: string, backupRoot: string | null, onWrote: (source: string) => void) {
  // A small young generation: reading a big transcript otherwise grows the worker's heap by ~100 MB,
  // which macOS keeps counting against the app long after; indexing takes the same time.
  const worker = new Worker(workerPath, { workerData: { dbPath, backupRoot }, resourceLimits: { maxYoungGenerationSizeMb: 8 } });
  indexerWorker = worker;
  worker.on('message', (m: { type: string; progress?: IndexProgress; ids?: string[]; source?: string; message?: string }) => {
    if (m.type === 'db-ready') {
      mark('index open');
      reader = new IndexReader(dbPath);
      indexReady();
      onIndexOpen?.();
      onIndexOpen = null;
    }
    else if (m.type === 'progress' && m.progress) {
      progress = m.progress;
      send(Channels.progress, progress);
    } else if (m.type === 'ready') {
      mark('index ready');
      watchMemory(() => indexerWorker, () => window?.webContents ?? null, () => window?.hide());
      progress = { ...progress, phase: 'ready' };
      send(Channels.progress, progress);
    } else if (m.type === 'changed' && m.ids) {
      send(Channels.changed, m.ids);
      if (m.source) onWrote(m.source);
    }
    else if (m.type === 'error') console.error('[indexer]', m.message);
  });
  worker.on('error', (e) => console.error('[indexer worker]', e));
}

async function capture() {
  if (!window || !capturePath) return;
  await new Promise((r) => setTimeout(r, 900));
  if (window.isDestroyed()) return;
  // The browser's page only paints in a window on screen: show it, invisible and without focus.
  if (await browserHost?.snapshot().then((p) => !!p, () => true)) {
    window.setOpacity(0);
    window.setIgnoreMouseEvents(true);
    window.showInactive();
    await new Promise((r) => setTimeout(r, 1200));
  }
  const image = await window.webContents.capturePage();
  mkdirSync(dirname(resolve(capturePath)), { recursive: true });
  writeFileSync(resolve(capturePath), image.toPNG());
  // The browser pane's page beside it, with where it goes: <name>-browser.png and .json.
  const page = await browserHost?.snapshot().catch((e) => (console.error('[capture] browser page:', e instanceof Error ? e.message : e), null));
  if (page) {
    writeFileSync(resolve(capturePath).replace(/\.png$/i, '') + '-browser.png', page.image.toPNG());
    writeFileSync(resolve(capturePath).replace(/\.png$/i, '') + '-browser.json', JSON.stringify(page.bounds));
  }
  console.log(`captured ${resolve(capturePath)}`);
  app.quit();
}

const MIN_WIDTH = 560;

function createWindow(onClosed: () => void) {
  // --size=WxH (screenshots): the window at a given size, e.g. half a laptop screen.
  const [w, h] = (arg('size') ?? '').split('x').map(Number);
  const win = new BrowserWindow({
    width: w && w >= MIN_WIDTH ? w : 1440,
    height: h && h >= 480 ? h : 900,
    // Narrow enough to share the screen side by side with another window.
    minWidth: MIN_WIDTH,
    minHeight: 480,
    show: !capturePath,
    backgroundColor: '#0f1115',
    title: 'Alchemist Coder',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 13 },
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window = win;
  openListening = false;
  win.webContents.on('did-start-loading', () => (openListening = false));
  win.on('closed', () => {
    if (window === win) window = null;
    onClosed();
  });
  lockPreviewFrames(win.webContents, (url) => send(Channels.previewBlocked, url.slice(0, 300)));
  editMenu(win.webContents);
  // Links open in the user's browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (capturePath || process.env.AC_DEBUG) {
    win.webContents.on('console-message', (event) => {
      const e = event as unknown as { level?: string | number; message?: string };
      if (e.message) console.log(`[renderer:${e.level ?? 'log'}] ${e.message}`);
    });
    win.webContents.on('render-process-gone', (_e, details) => console.error('[renderer gone]', details.reason));
  }
  win.webContents.once('did-finish-load', () => mark('window loaded'));
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
}

// A second copy only hands its arguments (an `alchemist` path, a Pro sign-in link) to the first one and quits.
const primary = app.requestSingleInstanceLock() || !!capturePath;
if (!primary) app.quit();
const acceptProCallback = (url: string) => {
  if (!proAccount || !url.startsWith('alchemistcoder:')) return;
  void proAccount.accept(url).then((result) => {
    if (result) {
      send(Channels.proAccountResult, result);
      if (window?.isMinimized()) window.restore();
      window?.focus();
    }
  });
};
app.on('open-url', (event, url) => { event.preventDefault(); acceptProCallback(url); });
app.on('second-instance', (_event, argv) => {
  for (const url of argv) acceptProCallback(url);
  opening.push(...openRequests(argv));
  if (opening.length) openNow();
  if (window?.isMinimized()) window.restore();
  window?.focus();
});
app.on('open-file', (event, path) => {
  event.preventDefault();
  if (capturePath) return;
  opening.push({ path });
  openNow();
});

void app.whenReady().then(async () => {
  if (!primary) return;
  mark('app ready');
  const userData = app.getPath('userData');
  mkdirSync(userData, { recursive: true });
  // No settings yet: this app's first launch on this computer (the welcome shows).
  firstRun = !existsSync(join(userData, 'settings.json'));
  const settings = new SettingsStore(join(userData, 'settings.json'));
  void adoptLoginShellPath();
  const secrets = new KeychainSecretStore(join(userData, 'secrets.json'));
  const pro = loadProModule(process.resourcesPath);
  proBundled = !!pro;
  proCheckout = checkoutLink(pro);
  proAccount = new ProAccountFlow(pro, userData);
  proAccountAvailable = !!(pro?.accountUrl?.() && pro.deviceId && pro.activate);
  if (app.isPackaged && proAccountAvailable) app.setAsDefaultProtocolClient('alchemistcoder');
  edition = pro && (await pro.isPro({ userData, secrets }).catch(() => false)) ? 'pro' : 'community';
  const own = loadPersonalModule(process.resourcesPath);
  personalBuild = !!own;
  // Its owner's starting organizations (a broken module seeds none).
  const starterGroups = (folders: string[]) => {
    try {
      return own?.orgGroups?.(folders) ?? [];
    } catch {
      return [];
    }
  };
  const registry = new ExtensionRegistry(edition, secrets);
  // Agents speak ACP (permissions, plans, diffs, modes). Without Node's npx, Claude Code and Codex
  // fall back to their headless stream-json mode.
  const hasNpx = (await detectBinary('npx')).installed;
  registry.registerHarness(npxOrHeadless(claudeAgent(), claudeCodeHarness(), hasNpx));
  registry.registerHarness(npxOrHeadless(codexAgent(), codexHarness(), hasNpx));
  registry.registerHarness(geminiAgent());
  registry.registerHarness(grokAgent());
  registry.registerHarness(kimiAgent());
  registry.registerProvider(ollamaProvider());
  registry.registerProvider(lmStudioProvider());
  const personal = own?.providers?.() ?? [];
  for (const p of personal) registry.registerProvider(p);
  if (pro) await registry.load(pro.extension).catch((e) => console.error('[pro] activation failed', e));
  const workspace = new Workspace(() => reader?.listProjects().map((p) => p.cwd) ?? []);
  // The language you see the app in (a capture's --locale too).
  const lang = (): Locale => (capturePath && isLocale(arg('locale')) ? (arg('locale') as Locale) : null) ?? settings.get().locale ?? matchLocale(app.getLocale());
  // Autopilot: while it's on, agents never wait for you (Settings, the title bar or the app menu).
  const autopilotOn = () => settings.get().autopilot;
  const pilotFor = (on: () => boolean) => appAutopilot(on, () => mainWords(lang()).autopilot);
  const autopilot = pilotFor(autopilotOn);
  const runner = new RunnerManager(registry, (message) => send(Channels.runnerEvent, message), new Set(personal.map((p) => p.id)), (cwd) => workspace.isProjectFolder(cwd), autopilot);
  const hub = new ExtensionsHub((p) => workspace.resolveInside(p));
  const backup = new BackupService(settings, (dir) => indexerWorker?.postMessage({ type: 'backup-root', path: dir }), (status) => send(Channels.backupChanged, status));
  const preview = new PreviewServer((p) => workspace.resolveInside(p));
  preview.start();
  blockPreviewNetwork(session.defaultSession);
  const reviews = new ReviewManager(join(userData, 'reviews.json'), join(userData, 'reviews'), (cwd) => workspace.isProjectFolder(cwd));
  runner.observe((m) => reviews.onRunEvent(m));
  // Claude's real percentages only come from a personal module; the app itself never asks for them.
  const claudeLimits = own?.claudeLimits?.bind(own);
  const usage = new UsageService(
    defaultHomes(),
    claudeLimits ? async () => claudeLimits((await detectBinary('claude')).version ?? '2.1.0') : undefined,
    join(userData, 'claude-usage.json'),
    () => !!window && !window.isDestroyed() && window.isVisible() && !window.isMinimized(),
    new CliVersions(join(userData, 'cli-latest.json')),
    join(userData, 'kimi-usage.json'),
  );
  // Kimi CLI isn't in the index: its sessions and sign-in renewals say when it's working.
  watchKimi((source) => usage.touch(source));
  // Pushed to the window whenever the numbers change; the first read of a week of transcripts takes a
  // few seconds, so it starts before anyone asks.
  usage.subscribe((value) => send(Channels.usageChanged, value));
  app.on('browser-window-focus', () => usage.wake());
  setTimeout(() => void usage.get().catch(() => {}), 20_000);
  // The CLIs' versions on their own (the newest out is asked for at most once a day).
  setTimeout(() => void usage.refreshVersions(), 8_000);
  // Bot teams: bots reach the app's tools through a small MCP bridge run by Electron itself (as Node).
  const bots = new BotManager(
    { configs: join(userData, 'bot-configs.json'), teams: join(userData, 'bot-teams.json'), org: join(userData, 'org.json') },
    runner,
    { command: process.execPath, script: writeBridge(userData) },
    (cwd) => workspace.projectFolder(cwd),
    (team) => send(Channels.botTeamChanged, team),
    autopilotOn,
    // The organization's runs also follow the coordinator's own switch.
    pilotFor,
  );
  await bots.start();
  // Campaigns that publish on their own: due pieces go to the organization, and the window hears of it.
  const publisher = new CampaignPublisher({
    projects: () => reader?.listProjects().map((p) => p.cwd) ?? [],
    configs: () => bots.listConfigs(),
    startSolo: (request) => bots.startSolo(request),
    changed: (root) => send(Channels.marketingChanged, root),
  });
  bots.watch((team) => publisher.onTeam(team));
  bots.onMarketing((root) => send(Channels.marketingChanged, root));
  // The built-in browser: one page view over its pane, and tools any agent run can drive it with.
  const browser = new BrowserHost(() => window, { command: process.execPath, script: writeBrowserBridge(userData) }, (state) => send(Channels.browserChanged, state));
  await browser.start();
  browserHost = browser;
  // The organization's bots drive the same browser, each in tabs of its own.
  bots.setBrowser({ tools: (label, project) => browser.mcpServer(label, project), bind: (server, runId) => browser.bindRun(server, runId), release: (server) => browser.release(server) });
  const board = new BoardService(userData, (data) => send(Channels.boardChanged, data));
  // Automations run with the window closed too: a notification brings it back on the automation.
  const automations = new AutomationHost(userData, {
    bots,
    runner,
    board,
    secrets,
    send,
    channel: Channels.automationChanged,
    lang,
    // Automations are the organization's work: its switch counts too.
    autopilot: () => bots.decidesAlone(),
    show: (automationId) => {
      if (!window || window.isDestroyed()) opened();
      window?.show();
      window?.focus();
      setTimeout(() => send(Channels.appCommand, automationId ? `automation:${automationId}` : 'mode:bots'), window?.webContents.isLoading() ? 1500 : 0);
    },
  });
  const terminals = new TerminalManager((channel, payload) => send(channel === 'data' ? Channels.terminalData : Channels.terminalExit, payload));
  const media = new MediaService(workspace, (job) => send(Channels.mediaChanged, job), { secrets });
  bots.setMedia(media);
  app.on('before-quit', () => {
    backup.stop();
    bots.flush();
    bots.stopAll();
    automations.stop();
    runner.stopAll();
    terminals.killAll();
    media.dispose();
    publisher.stop();
    browser.stop();
  });
  // On Autopilot an agent at work keeps the Mac from sleeping (the screen still may), so the day's work goes on.
  let awake: number | null = null;
  const stayAwake = () => {
    const want = bots.decidesAlone() && runner.working();
    if (want && awake == null) awake = powerSaveBlocker.start('prevent-app-suspension');
    if (!want && awake != null) {
      powerSaveBlocker.stop(awake);
      awake = null;
    }
  };
  runner.observe((m) => m.event.type === 'status' && stayAwake());
  const autopilotChanged = () => {
    buildMenu();
    stayAwake();
    if (!bots.decidesAlone()) return;
    // What was already waiting for you is decided now, the same way.
    runner.decideWaiting();
    bots.decideWaiting();
    automations.decideWaiting();
  };
  // The coordinator's own switch (its section in the Organization) works the same way.
  bots.onAutopilotChanged(autopilotChanged);
  const setAutopilot = (on: boolean) => {
    settings.update({ autopilot: on });
    send(Channels.appCommand, on ? 'autopilot:on' : 'autopilot:off');
    autopilotChanged();
  };
  const onSettingsChanged = (patch: Record<string, unknown>) => {
    if ('autopilot' in patch) autopilotChanged();
    else if ('locale' in patch) buildMenu();
  };
  registerIpc({ info: appInfo, bots, starterGroups, settings, onSettingsChanged, reader: () => reader, progress: () => progress, onRendered: () => void capture(), runner, preview, hub, backup, reviews, usage, exportSession: (id, format) => (reader ? exportSession(window, reader, id, format) : Promise.reject(new Error('The index is still loading'))), workspace, terminals, media, voice: new Voice(secrets, userData), dataDir: userData, board, automations, browser, proActivate: pro?.activate ? (code) => pro.activate!({ userData }, code) : undefined, proAccountStart: async () => {
    const url = proAccount?.start();
    if (!url) return false;
    await shell.openExternal(url);
    return true;
  } });
  startIndexer(join(userData, 'index.db'), backup.root(), (source) => usage.touch(source));
  const installCommand = async () => {
    const L = mainWords(lang()).cli;
    const script = app.isPackaged ? join(process.resourcesPath, 'bin', 'alchemist') : join(app.getAppPath(), 'resources', 'bin', 'alchemist');
    const show = (options: MessageBoxOptions) => (window && !window.isDestroyed() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
    try {
      const done = await installCli(script, { home: app.getPath('home'), path: process.env.PATH ?? '', platform: process.platform });
      await show({ type: 'info', message: L.installed(done.link), detail: done.onPath ? L.use : `${L.addToPath(dirname(done.link))}\n\n${L.use}` });
    } catch (e) {
      await show({ type: 'warning', message: e instanceof CliTaken ? L.taken(e.link) : L.failed, detail: e instanceof CliTaken ? undefined : e instanceof Error ? e.message : String(e) });
    }
  };
  backup.start();
  const menuLocale = () => settings.get().locale ?? matchLocale(app.getLocale());
  const buildMenu = () =>
    appMenu((command) => send(Channels.appCommand, command), {
      debug: !!process.env.AC_DEBUG || !app.isPackaged,
      name: 'Alchemist Coder',
      siteUrl: 'https://coder.alekla.com',
      issuesUrl: 'https://github.com/Alekla0126/alchemist-coder/issues',
      repoUrl: 'https://github.com/Alekla0126/alchemist-coder',
      openExternal: (url) => void shell.openExternal(url),
      locale: menuLocale(),
      autopilot: { on: autopilotOn(), toggle: () => setAutopilot(!autopilotOn()) },
      installCli: process.platform === 'win32' ? undefined : () => void installCommand(),
    });
  buildMenu();
  // Terminals belong to the window that shows them (macOS keeps the app running without one).
  const opened = () => createWindow(() => terminals.killAll());
  opened();
  const placeOpens = async (requests: OpenRequest[]): Promise<OpenTarget[]> => {
    await indexOpened;
    const L = mainWords(lang()).cli;
    const projects = reader!.listProjects().map((p) => p.cwd);
    return requests.map((request) => {
      try {
        const place = openPlace(request, projects);
        return { projectId: reader!.addProject(place.cwd, basename(place.cwd) || place.cwd), ...place };
      } catch (e) {
        return { error: e instanceof OpenError ? (e.reason === 'missing' ? L.missing(e.path) : L.outside(e.path)) : e instanceof Error ? e.message : String(e) };
      }
    });
  };
  ipcMain.handle(Channels.takeOpenPaths, () => {
    openListening = true;
    return placeOpens(opening.splice(0));
  });
  openNow = () => {
    // No window (macOS keeps running without one): the new one takes them when it starts.
    if (!window || window.isDestroyed()) return opened();
    window.show();
    window.focus();
    if (!openListening) return;
    const batch = opening.splice(0);
    if (batch.length) void placeOpens(batch).then((targets) => send(Channels.openPaths, targets));
  };
  if (reader) (void automations.start(), publisher.start());
  else onIndexOpen = () => (void automations.start(), publisher.start());
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) opened();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || capturePath) app.quit();
});
