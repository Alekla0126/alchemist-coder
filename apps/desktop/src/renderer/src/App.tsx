import { whileVisible } from './ui';
import { lazy, Suspense, useEffect, useRef } from 'react';
import { AgentPanel } from './components/AgentPanel';
import { ArenaList, ArenaView } from './components/Arena';
import { ResearchView } from './components/Research';
import { OrgNavigationRail, OrgSidebar, OrgView } from './components/Org';
import { MarketingView } from './components/Marketing';
import { HistoryView } from './components/HistoryView';
import { ProjectPicker } from './components/ProjectPicker';
import { NewProjectDialog } from './components/NewProject';
import { ProjectRail } from './components/ProjectRail';
import { AvatarPicker } from './components/AvatarPicker';
import { Welcome } from './components/Welcome';
import { shouldWelcome, useWelcome } from './welcome-state';
import { Sidebar } from './components/Sidebar';
// Monaco and xterm are large: load them only when a mode needs them.
const EditorArea = lazy(() => import('./components/EditorArea').then((m) => ({ default: m.EditorArea })));
const TerminalPanel = lazy(() => import('./components/TerminalPanel').then((m) => ({ default: m.TerminalPanel })));
import { StatusBar } from './components/StatusBar';
import { Overlays } from './components/Overlays';
import { Settings } from './components/Settings';
import { CommandPalette } from './components/CommandPalette';
import { TitleBar } from './components/TitleBar';
import { useStore } from './store';
import { PanelBoundary } from './components/PanelBoundary';
import { Resizer } from './components/Resizer';
import { closeDrawer, openBrowser, toggleBrowser, toggleSidebar, useLayout, useViewport } from './layout';
import { playDrag } from './capture-drag';
import { BrowserPane } from './components/BrowserPane';
import { useAvatarPicker } from './components/AvatarPicker';
import { WITH_SIDEBAR } from './components/TitleBar';
import { useT } from './store';
import { BoardView } from './components/Board';

export function App() {
  const init = useStore((s) => s.init);
  const ready = useStore((s) => s.ready);
  const info = useStore((s) => s.info);
  const mode = useStore((s) => s.settings.mode);
  const pickerOpen = useStore((s) => s.pickerOpen);
  const newProjectOpen = useStore((s) => s.newProjectOpen);
  const indexReady = useStore((s) => s.progress.phase === 'ready');
  const captureReady = useStore((s) => s.captureReady);
  const locale = useStore((s) => s.locale);
  const anyRunning = useStore((s) => s.projects.some((p) => p.runningAgents > 0));
  const refreshProjects = useStore((s) => s.refreshProjects);
  const activeId = useStore((s) => s.settings.activeProjectId);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const paletteOpen = useStore((s) => s.paletteOpen);
  const t = useT();
  const sideHiddenPref = useLayout((l) => mode === 'bots' ? l.orgSideHidden : l.sideHidden);
  const splitSideHidden = useLayout((l) => l.splitSideHidden);
  const browserOpen = useLayout((l) => l.browserOpen);
  const welcomeOpen = useWelcome((w) => w.open);
  const avatarOpen = useAvatarPicker((a) => !!a.member);
  const narrow = useViewport((v) => v.narrow);
  const drawer = useViewport((v) => v.drawer);
  // A narrow window has no sidebar column: the sidebar floats over the page while it's open.
  const orgConfiguration = useStore((s) => s.settings.mode === 'bots' && s.orgPage === 'settings' && !s.activeTeamId && !s.activeMemberId && !s.activeAutomationId);
  const sideHidden = narrow || sideHiddenPref;
  // The organization's office: the sidebar stays beside it, with its departments as a column of its own.
  const orgOffice = useStore((s) => s.orgPage === 'work' && s.orgOffice && !s.activeTeamId && !s.activeMemberId && !s.activeAutomationId);
  const onOffice = mode === 'bots' && orgOffice;
  const selectionKey = useStore((s) => s.settings.mode === 'bots' ? `${s.orgPage}|${s.activeTeamId}|${s.activeBotId}|${s.activeMemberId}|${s.activeAutomationId}|${s.officeTeamId}|${!!s.botConfigDialog}|${s.automationDialog}` : `${s.selection?.sessionId ?? ''}|${s.composeProjectId ?? ''}`);

  useEffect(() => {
    void init();
  }, [init]);

  // The browser pane shows the browser of the project you're on: each has its own tabs and sign-ins.
  const activeCwd = useStore((s) => s.projects.find((p) => p.id === s.settings.activeProjectId)?.cwd ?? '');
  useEffect(() => window.alchemist.browserProject(activeCwd), [activeCwd]);

  // --browser[=<address>] (captures): the pane open, on that page (in the --project's browser, once
  // it's the one you're on); a run with it says when to shoot.
  const captureBrowsed = useRef(false);
  useEffect(() => {
    const target = info?.capture?.browser;
    if (!target || captureBrowsed.current || (info.capture?.project && !activeCwd)) return;
    captureBrowsed.current = true;
    openBrowser();
    if (target === '1') return;
    // "a|b|c": a in the first tab, the others in tabs of their own.
    const [first, ...more] = target.split('|');
    void window.alchemist
      .browserOpen(first!)
      .then(async () => {
        for (const url of more) await window.alchemist.browserNewTab(url);
      })
      .then(() => {
        if (!info.capture?.compose) setTimeout(() => useStore.setState({ captureReady: true }), 800);
      });
  }, [info, activeCwd]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // A new computer (or --welcome in screenshots): the welcome, once.
  const welcomeChecked = useRef(false);
  useEffect(() => {
    if (!ready || welcomeChecked.current) return;
    welcomeChecked.current = true;
    const show = info?.capture ? info.capture.welcome : shouldWelcome(!!info?.firstRun);
    if (show) useWelcome.setState({ open: true });
  }, [ready, info]);

  // --drawer (screenshots): the floating sidebar, open.
  useEffect(() => {
    if (!info?.capture?.drawer || !ready) return;
    const id = setTimeout(() => useViewport.setState({ drawer: true }), 1500);
    return () => clearTimeout(id);
  }, [info, ready]);

  // The floating sidebar takes the focus while open; Escape puts it away and gives the focus back.
  useEffect(() => {
    if (!narrow || !drawer) return;
    const back = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => {
      const section = useViewport.getState().orgSection;
      (section ? document.getElementById(`org-nav-${section}`) : document.querySelector<HTMLElement>('.body.narrow > aside.side button, .body.narrow > aside.side input'))?.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeDrawer();
      } else if (e.key === 'Tab') {
        const side = document.querySelector('.body.narrow > aside.side');
        const stops = [...(side?.querySelectorAll<HTMLElement>('button:not(:disabled), input, select, textarea, [tabindex="0"]') ?? [])].filter((el) => el.offsetParent !== null);
        const next = e.shiftKey ? stops.at(-1) : stops[0];
        if (!side?.contains(document.activeElement) || document.activeElement === (e.shiftKey ? stops[0] : stops.at(-1))) {
          e.preventDefault();
          next?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKey);
      (back?.isConnected && back.offsetParent !== null ? back : document.querySelector<HTMLElement>('.side-toggle'))?.focus();
    };
  }, [narrow, drawer]);

  // Picking a conversation (or another mode) in the floating sidebar puts it away.
  useEffect(() => {
    closeDrawer();
  }, [selectionKey, mode, settingsOpen, paletteOpen, pickerOpen, newProjectOpen, avatarOpen]);

  // "Running" ages out after a quiet period, so poll while something runs.
  useEffect(() => {
    if (!anyRunning) return;
    return whileVisible(() => void refreshProjects(), 15_000);
  }, [anyRunning, refreshProjects]);

  // --drag: once the rail and the lists are there, play the drag, then capture.
  useEffect(() => {
    const spec = info?.capture?.drag;
    if (!spec || !ready || !indexReady) return;
    const timer = setTimeout(() => void playDrag(spec).finally(() => useStore.setState({ captureReady: true })), 1500);
    return () => clearTimeout(timer);
  }, [info, ready, indexReady]);

  useEffect(() => {
    if (!info?.capture || !ready || !indexReady) return;
    if ((info.capture.select || info.capture.compose || info.capture.project || info.capture.openFile || info.capture.settings || info.capture.arena || info.capture.themeSearch || info.capture.usage || info.capture.team || info.capture.orgGoal || info.capture.automationRun || info.capture.automationPrompt || info.capture.mode === 'marketing' || info.capture.mode === 'board' || info.capture.botsView === 'live' || info.capture.botsView === 'office' || (info.capture.browser && info.capture.browser !== '1') || info.capture.drag) && !captureReady) return;
    window.alchemist.rendered();
  }, [info, ready, indexReady, captureReady]);

  return (
    <div className={`app platform-${info?.platform ?? 'darwin'} ${mode === 'agents' && browserOpen ? `with-page ${sideHidden ? 'side-off' : ''}` : ''}`}>
      <TitleBar />
      <div className={`body mode-${mode} ${narrow ? 'narrow' : sideHidden ? 'side-hidden' : ''} ${narrow && drawer ? 'drawer-open' : ''} ${onOffice ? 'org-office' : ''} ${orgConfiguration ? 'org-configuration' : ''}`}>
        <ProjectRail />
        {narrow && drawer && <div className="drawer-scrim" onClick={closeDrawer} aria-hidden />}
        {/* A folded sidebar leaves a thin edge: click it to bring the sidebar back. */}
        {mode !== 'bots' && !narrow && sideHiddenPref && WITH_SIDEBAR.has(mode) && <button className="side-edge" onClick={() => toggleSidebar()} title={t('layout.showSidebar')} aria-label={t('layout.showSidebar')} />}
        {mode === 'history' ? (
          <HistoryView />
        ) : mode === 'board' ? (
          <main className="center center-board">
            <PanelBoundary label="Board">
              <BoardView />
            </PanelBoundary>
          </main>
        ) : mode === 'marketing' ? (
          <main className="center center-marketing">
            <PanelBoundary label="Marketing">
              <MarketingView />
            </PanelBoundary>
          </main>
        ) : mode === 'bots' ? (
          <>
            <OrgNavigationRail />
            <OrgSidebar />
            <main className="center center-bots">
              <PanelBoundary label="Organization">
                <OrgView />
              </PanelBoundary>
            </main>
          </>
        ) : mode === 'arena' && !info?.capture?.arena ? (
          <main className="center center-research">
            <PanelBoundary label="Research">
              <ResearchView key={activeCwd} covered={pickerOpen || newProjectOpen || settingsOpen || paletteOpen || welcomeOpen || avatarOpen || (narrow && drawer)} />
            </PanelBoundary>
          </main>
        ) : mode === 'arena' ? (
          <>
            <ArenaList />
            {!sideHidden && <Resizer panel="side" edge="left" />}
            <main className="center center-arena">
              <PanelBoundary label="Arena">
                <ArenaView />
              </PanelBoundary>
            </main>
          </>
        ) : (
          <>
            <Sidebar />
            {!sideHidden && <Resizer panel="side" edge="left" />}
            <main className={`center center-${mode}`}>
              <Suspense fallback={<div className="panel-empty"><span className="spin" /></div>}>
              {mode === 'agents' &&
                (browserOpen ? (
                  <div className="with-browser">
                    <div className="with-browser-main">
                      <AgentPanel />
                    </div>
                    <Resizer panel="browser" edge="right" />
                    <div className="browser-col">
                      <PanelBoundary label="Browser">
                        {/* The page is a native view on top of the window: it steps aside for anything that has to show over it. */}
                        <BrowserPane covered={pickerOpen || newProjectOpen || settingsOpen || paletteOpen || welcomeOpen || avatarOpen || (narrow && drawer)} onClose={toggleBrowser} />
                      </PanelBoundary>
                    </div>
                  </div>
                ) : (
                  <AgentPanel />
                ))}
              {mode === 'code' && activeId != null && (
                <PanelBoundary label="Editor">
                  <EditorArea projectId={activeId} />
                </PanelBoundary>
              )}
              {mode === 'terminal' && activeId != null && (
                <PanelBoundary label="Terminal">
                  <TerminalPanel projectId={activeId} />
                </PanelBoundary>
              )}
              {mode === 'split' && activeId != null && (
                <div className={`split ${splitSideHidden ? 'side-off' : ''}`}>
                  <div className="split-main">
                    <PanelBoundary label="Editor">
                      <EditorArea projectId={activeId} />
                    </PanelBoundary>
                    <Resizer panel="splitTerm" edge="bottom" />
                    <PanelBoundary label="Terminal">
                      <TerminalPanel projectId={activeId} />
                    </PanelBoundary>
                  </div>
                  {!splitSideHidden && (
                    <>
                      <Resizer panel="splitSide" edge="right" />
                      <div className="split-side">
                        <AgentPanel />
                      </div>
                    </>
                  )}
                </div>
              )}
              </Suspense>
            </main>
          </>
        )}
      </div>
      <StatusBar />
      {pickerOpen && <ProjectPicker />}
      {newProjectOpen && <NewProjectDialog />}
      {settingsOpen && <Settings />}
      {paletteOpen && <CommandPalette />}
      <AvatarPicker />
      <Welcome />
      <Overlays />
    </div>
  );
}
