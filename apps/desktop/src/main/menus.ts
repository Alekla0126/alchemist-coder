import { BrowserWindow, Menu, type MenuItemConstructorOptions, type WebContents } from 'electron';
import type { Locale } from '../shared/api';
import { menuTemplate } from './menu-template';
import { mainWords } from './locales';

/** Shows a native context menu for the window that asked; resolves to the chosen id or null. */
export function showMenu(sender: WebContents, items: unknown): Promise<string | null> {
  return new Promise((resolve) => {
    let chosen: string | null = null;
    const template = menuTemplate(items, (id) => (chosen = id));
    const window = BrowserWindow.fromWebContents(sender);
    if (!template.length || !window) return resolve(null);
    // The click handler runs before the close callback, so `chosen` is set by then.
    Menu.buildFromTemplate(template).popup({ window, callback: () => resolve(chosen) });
  });
}

/** Right-click on text or a field: the usual edit menu, with spelling suggestions. */
export function editMenu(contents: WebContents) {
  contents.on('context-menu', (_event, params) => {
    const template: MenuItemConstructorOptions[] = [];
    for (const word of params.dictionarySuggestions.slice(0, 5)) template.push({ label: word, click: () => contents.replaceMisspelling(word) });
    if (params.misspelledWord) template.push({ label: 'Add to Dictionary', click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord) }, { type: 'separator' });
    if (params.isEditable) template.push({ role: 'cut', enabled: params.editFlags.canCut }, { role: 'copy', enabled: params.editFlags.canCopy }, { role: 'paste', enabled: params.editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll' });
    else if (params.selectionText.trim()) template.push({ role: 'copy' }, { role: 'selectAll' });
    if (template.length) Menu.buildFromTemplate(template).popup({ window: BrowserWindow.fromWebContents(contents) ?? undefined });
  });
}



/** The menu bar. Commands the renderer handles are sent as `app:command` with an id. Call again when the language changes. */
export function appMenu(
  send: (command: string) => void,
  options: { debug: boolean; name: string; issuesUrl: string; siteUrl: string; repoUrl: string; openExternal: (url: string) => void; locale?: Locale; autopilot?: { on: boolean; toggle: () => void }; installCli?: () => void },
) {
  const cmd = (id: string) => () => send(id);
  const L = mainWords(options.locale ?? 'en').menu;
  const mac = process.platform === 'darwin';
  // Agents decide on their own while it's checked; next to Settings, where it's found.
  const autopilot: MenuItemConstructorOptions[] = options.autopilot ? [{ label: L.autopilot, type: 'checkbox', checked: options.autopilot.on, click: options.autopilot.toggle }] : [];
  const installCli: MenuItemConstructorOptions[] = options.installCli ? [{ label: L.installCli, click: options.installCli }] : [];
  const template: MenuItemConstructorOptions[] = [
    ...(mac
      ? [
          {
            label: options.name,
            submenu: [{ role: 'about' }, { type: 'separator' }, { label: L.settings, accelerator: 'CmdOrCtrl+,', click: cmd('settings') }, ...autopilot, { type: 'separator' }, ...installCli, { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }],
          } as MenuItemConstructorOptions,
        ]
      : []),
    {
      label: L.file,
      submenu: [
        { label: L.newConversation, accelerator: 'CmdOrCtrl+N', click: cmd('new-conversation') },
        { label: L.newProject, accelerator: 'CmdOrCtrl+Shift+N', click: cmd('new-project') },
        { label: L.newTerminal, accelerator: 'CmdOrCtrl+T', click: cmd('new-terminal') },
        { type: 'separator' },
        { label: L.openProject, accelerator: 'CmdOrCtrl+O', click: cmd('open-project') },
        { label: L.openFolder, click: cmd('open-folder') },
        ...(mac ? [] : installCli),
        { type: 'separator' },
        { label: L.closeTab, accelerator: 'CmdOrCtrl+W', click: cmd('close-tab') },
        ...(mac ? [] : [{ type: 'separator' as const }, { label: L.settings, accelerator: 'CmdOrCtrl+,', click: cmd('settings') }, ...autopilot, { role: 'quit' as const }]),
      ],
    },
    { role: 'editMenu' },
    {
      label: L.view,
      submenu: [
        { label: L.agents, accelerator: 'CmdOrCtrl+1', click: cmd('mode:agents') },
        { label: L.research, accelerator: 'CmdOrCtrl+2', click: cmd('mode:research') },
        { label: L.code, accelerator: 'CmdOrCtrl+3', click: cmd('mode:code') },
        { label: L.split, accelerator: 'CmdOrCtrl+4', click: cmd('mode:split') },
        { label: L.terminal, accelerator: 'CmdOrCtrl+5', click: cmd('mode:terminal') },
        { label: L.history, accelerator: 'CmdOrCtrl+6', click: cmd('mode:history') },
        { label: L.bots, accelerator: 'CmdOrCtrl+7', click: cmd('mode:bots') },
        { label: L.marketing, accelerator: 'CmdOrCtrl+8', click: cmd('mode:marketing') },
        { label: L.board, accelerator: 'CmdOrCtrl+9', click: cmd('mode:board') },
        { label: L.media, click: cmd('mode:media') },
        { type: 'separator' },
        { label: L.sidebar, accelerator: 'CmdOrCtrl+B', click: cmd('toggle-sidebar') },
        { label: L.agentPanel, accelerator: 'CmdOrCtrl+Alt+B', click: cmd('toggle-agent-panel') },
        { label: L.palette, accelerator: 'CmdOrCtrl+K', click: cmd('palette') },
        { label: L.search, accelerator: 'CmdOrCtrl+Shift+F', click: cmd('mode:history') },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(options.debug ? [{ type: 'separator' as const }, { role: 'reload' as const }, { role: 'toggleDevTools' as const }] : []),
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: L.welcome, click: () => send('welcome') },
        { type: 'separator' },
        { label: L.website, click: () => options.openExternal(options.siteUrl) },
        { label: L.issue, click: () => options.openExternal(options.issuesUrl) },
        { label: L.star, click: () => options.openExternal(options.repoUrl) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
