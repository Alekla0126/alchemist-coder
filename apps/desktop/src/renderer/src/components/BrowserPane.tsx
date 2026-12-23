import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BROWSER_MAX_TABS, type BrowserState } from '@shared/api';
import { EXTERNAL_BROWSERS, isExternalBrowser, type ExternalBrowserId } from '@shared/external-browsers';
import { useLayout } from '../layout';
import { sessionTitle, useStore, useT } from '../store';
import { Icon } from './Icon';
import { openMenu } from '../ui';

const api = () => window.alchemist;

/** example.com, for a tab with no title yet. */
function hostOf(url: string): string {
  try {
    return url && url !== 'about:blank' ? new URL(url).hostname.replace(/^www\./, '') : '';
  } catch {
    return '';
  }
}

/** Anything modal on screen: a dialog, a sheet, the palette. */
const MODAL = '[aria-modal="true"], .dialog-backdrop, .settings-backdrop, .palette-backdrop';

/**
 * Whether a modal is open anywhere in the window. The page draws above the whole app, so any
 * dialog (to rename, confirm, add an agent, review a commit…) would open under it otherwise.
 */
function useModalOpen(): boolean {
  const [open, setOpen] = useState(() => !!document.querySelector(MODAL));
  useEffect(() => {
    let frame = 0;
    // Checked at most once a frame, however much the conversation changes meanwhile.
    const observer = new MutationObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setOpen(!!document.querySelector(MODAL));
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return open;
}

/**
 * The browser pane. The page itself is a native view the main process lays exactly over this
 * pane's body: it doesn't move or open windows when an agent drives it, and it goes away when the
 * pane closes (or something has to show over it: `covered`). You see everything an agent does,
 * and can take the browser over (its tools then wait) and hand it back.
 */
export function BrowserPane({ covered: coveredBy = false, onClose }: { covered?: boolean; onClose: () => void }) {
  const t = useT();
  const [state, setState] = useState<BrowserState | null>(null);
  const [address, setAddress] = useState('');
  const [editing, setEditing] = useState(false);
  const isMac = useStore((s) => s.info?.platform) === 'darwin';
  const locale = useStore((s) => s.locale);
  const preferredBrowser = useLayout((l) => l.externalBrowser);
  const body = useRef<HTMLDivElement>(null);
  const covered = useModalOpen() || coveredBy;

  useEffect(() => {
    void api().browserState().then(setState);
    return api().onBrowserState(setState);
  }, []);
  useEffect(() => {
    if (!editing) setAddress(state?.url && state.url !== 'about:blank' ? state.url : '');
  }, [state?.url, editing]);

  // Where the page view goes: this pane's body, wherever layout puts it.
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    if (covered) {
      api().browserBounds(null);
      return;
    }
    let frame = 0;
    const send = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        api().browserBounds({ x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) });
      });
    };
    send();
    const observer = new ResizeObserver(send);
    observer.observe(el);
    window.addEventListener('resize', send);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', send);
      api().browserBounds(null);
    };
  }, [covered]);

  const go = (e: React.FormEvent) => {
    e.preventDefault();
    setEditing(false);
    if (address.trim()) void api().browserOpen(address);
  };
  const empty = !state?.url || state.url === 'about:blank';
  const driving = state?.driver != null;
  const agent = state?.driver || t('browser.anAgent');
  // The conversation whose agent is at it, to name it and go there.
  const conversationId = useStore((s) => {
    const run = state?.driverRunId ? s.runs[state.driverRunId] : undefined;
    return run?.sessionId ?? (run?.target.startsWith('s:') ? run.target.slice(2) : null);
  });
  const conversationTitle = useStore((s) => (conversationId ? (sessionTitle(s, conversationId) ?? t('attention.aConversation')) : ''));

  const tabs = state?.tabs ?? [];
  const tabName = (tab: { title: string; url: string }) => tab.title || hostOf(tab.url) || t('browser.newTab');
  const [notice, setNotice] = useState<string | null>(null);
  const openExternal = async (target: 'page' | 'chatgpt', browser: ExternalBrowserId = preferredBrowser) => {
    setNotice(null);
    try {
      await api().browserOpenExternal(target, isMac ? browser : 'default');
    } catch {
      setNotice(t('browser.openExternalFailed'));
    }
  };
  // The page in another browser (the one picked last is checked, and ChatGPT opens in it), from one menu.
  const openElsewhere = async () => {
    const browsers = (isMac ? Object.keys(EXTERNAL_BROWSERS) : ['default']) as ExternalBrowserId[];
    const picked = await openMenu([
      ...browsers.map((id) => ({ id, label: t('browser.openIn', { browser: EXTERNAL_BROWSERS[id]?.label ?? t('browser.externalDefault') }), enabled: !!state?.canOpenExternal, checked: isMac && id === preferredBrowser })),
      { type: 'separator' as const },
      { id: 'chatgpt', label: t('browser.openChatGpt') },
    ]);
    if (picked === 'chatgpt') return openExternal('chatgpt');
    if (!isExternalBrowser(picked)) return;
    if (isMac) useLayout.setState({ externalBrowser: picked });
    await openExternal('page', picked);
  };
  // Bring the sign-ins of a browser you use: macOS asks first; then the pane offers its sites one by one.
  const importFrom = async (id: string, name: string) => {
    setNotice(null);
    const r = await api().browserImport(id);
    if ('error' in r) setNotice(r.error);
    else if (!r.sites) setNotice(t('browser.importNone', { browser: name }));
  };
  const chooseImport = async () => {
    const list = state?.importable ?? [];
    if (!list.length) return;
    if (list.length === 1) return void importFrom(list[0]!.id, list[0]!.name);
    const id = await api().showMenu(list.map((b) => ({ id: b.id, label: t('browser.importFrom', { browser: b.name }) })));
    const chosen = list.find((b) => b.id === id);
    if (chosen) void importFrom(chosen.id, chosen.name);
  };

  return (
    <section className="browser-pane" aria-label={t('browser.title')}>
      {/* This project's tabs: its own browser, apart from other projects' tabs and sign-ins. */}
      <div className="browser-tabs" role="tablist" aria-label={t('browser.tabs')}>
        {tabs.map((tab) => (
          <div key={tab.id} className={`browser-tab ${tab.active ? 'on' : ''}`} role="presentation">
            <button
              role="tab"
              aria-selected={tab.active}
              className="bt-name"
              title={tab.owner ? `${t('browser.tabOf', { agent: tab.owner })} · ${tab.url || tabName(tab)}` : tab.url || tabName(tab)}
              onClick={() => void api().browserSwitchTab(tab.id)}
            >
              {tab.loading && <span className="spin" aria-hidden />}
              {tab.owner && <span className="bt-owner">{tab.owner}</span>}
              <span className="bt-label">{tabName(tab)}</span>
            </button>
            <button className="bt-close" onClick={() => void api().browserCloseTab(tab.id)} title={t('browser.closeTab')} aria-label={`${t('browser.closeTab')}: ${tabName(tab)}`}>
              <Icon name="close" size={11} />
            </button>
          </div>
        ))}
        <button className="icon-btn bt-new" disabled={!!state?.tabsFull} onClick={() => void api().browserNewTab()} title={state?.tabsFull ? t('browser.tabsFull', { n: BROWSER_MAX_TABS }) : t('browser.newTab')} aria-label={t('browser.newTab')}>
          <Icon name="plus" size={14} />
        </button>
        {(state?.importable?.length ?? 0) > 0 && !!state?.project && (
          <button className="icon-btn bt-import" onClick={() => void chooseImport()} title={t('browser.importTitle')} aria-label={t('browser.importTitle')}>
            <Icon name="user" size={14} />
          </button>
        )}
      </div>
      <form className="browser-bar" onSubmit={go}>
        <button type="button" className="icon-btn" disabled={!state?.canGoBack} onClick={() => void api().browserBack()} title={t('browser.back')} aria-label={t('browser.back')}>
          <Icon name="chevronLeft" size={15} />
        </button>
        <button type="button" className="icon-btn" disabled={!state?.canGoForward} onClick={() => void api().browserForward()} title={t('browser.forward')} aria-label={t('browser.forward')}>
          <Icon name="chevronRight" size={15} />
        </button>
        {state?.loading ? (
          <button type="button" className="icon-btn" onClick={() => void api().browserStop()} title={t('browser.stop')} aria-label={t('browser.stop')}>
            <Icon name="stop" size={12} />
          </button>
        ) : (
          <button type="button" className="icon-btn" disabled={empty} onClick={() => void api().browserReload()} title={t('browser.reload')} aria-label={t('browser.reload')}>
            <Icon name="refresh" size={14} />
          </button>
        )}
        <input
          className="browser-address"
          value={address}
          placeholder={t('browser.placeholder')}
          aria-label={t('browser.address')}
          spellCheck={false}
          onFocus={(e) => {
            setEditing(true);
            e.target.select();
          }}
          onBlur={() => setEditing(false)}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && (e.currentTarget.blur(), setAddress(state?.url ?? ''))}
        />
        <button type="button" className="icon-btn" aria-haspopup="menu" onClick={() => void openElsewhere()} title={t('browser.openElsewhere')} aria-label={t('browser.openElsewhere')}>
          <Icon name="open" size={14} />
        </button>
        <button type="button" className="icon-btn" onClick={onClose} title={t('browser.close')} aria-label={t('browser.close')}>
          <Icon name="close" size={14} />
        </button>
      </form>
      {/* Always there, so the page never moves: the page's title, or who has the browser. */}
      {(!empty || driving || state?.userControl) && (
        <div className={`browser-status ${state?.userControl ? 'yours' : driving ? 'driving' : ''}`} role="status" title={state?.userControl ? t('browser.yours') : driving ? t('browser.driving', { agent }) : state?.title}>
          {state?.userControl ? (
            <span className="bs-text">{t('browser.yours')}</span>
          ) : driving ? (
            <span className="bs-text">
              <span className="live-dot" aria-hidden /> <b>{agent}</b>
              {conversationId && (
                <>
                  {' · '}
                  <button className="bs-link" onClick={() => void useStore.getState().select(conversationId, 'main')} title={t('browser.goToConversation', { name: conversationTitle })}>
                    {conversationTitle}
                  </button>
                </>
              )}
            </span>
          ) : (
            <span className="bs-text bs-title">{state?.title}</span>
          )}
          {(driving || state?.userControl) && (
            <button className="bs-btn" onClick={() => void api().browserUserControl(!state?.userControl)}>
              {state?.userControl ? t('browser.handBack') : t('browser.takeOver')}
            </button>
          )}
        </div>
      )}
      {/* Sign-ins from other projects' browsers (or the one before 1.3.1): this project's agents get them only if you say so. */}
      {state?.signInsFrom && state.signInsFrom.length > 0 && <SignInsOffer sites={state.signInsFrom} earlier={state.signInsEarlier} browser={state.signInsBrowser} />}
      {notice && (
        <div className="browser-signins" role="status">
          <span className="bsi-text">{notice}</span>
          <span className="bsi-actions">
            <button className="quiet" onClick={() => setNotice(null)}>
              {t('browser.importOk')}
            </button>
          </span>
        </div>
      )}
      <div className="browser-body" ref={body}>
        {empty && (
          <div className="browser-empty">
            <Icon name="globe" size={28} />
            <p>{t('browser.empty')}</p>
            <div className="browser-empty-actions">
              <button className="btn-ghost" onClick={() => void api().browserOpen('https://www.google.com/')}>
                <Icon name="search" size={14} />
                {t('browser.google')}
              </button>
              <button className="btn-ghost" onClick={() => void api().browserOpen(`https://accounts.google.com/ServiceLogin?hl=${encodeURIComponent(locale)}&continue=https%3A%2F%2Fwww.google.com%2F`)}>
                <Icon name="user" size={14} />
                {t('browser.googleSignIn')}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * The offer to bring sign-ins this project's browser doesn't have: from other projects, one site at a
 * time (a click on its name) or all, so only the accounts you pick reach this project's agents; from
 * the browser before 1.3.1, all of them at once, as before.
 */
export function SignInsOffer({ sites, earlier, browser = null }: { sites: string[]; earlier: boolean; browser?: string | null }) {
  const t = useT();
  const listed = sites.length > 4 ? `${sites.slice(0, 4).join(', ')} +${sites.length - 4}` : sites.join(', ');
  return (
    <div className="browser-signins" role="note">
      <span className="bsi-text">{earlier ? t('browser.signIns', { sites: listed }) : browser ? t('browser.signInsBrowser', { browser }) : t('browser.signInsOther')}</span>
      {!earlier && (
        <span className="bsi-sites">
          {sites.slice(0, 8).map((site) => (
            <button key={site} className="bsi-site" title={t('browser.signInsOne', { site })} onClick={() => void api().browserSignIns(true, site)}>
              {site}
            </button>
          ))}
          {sites.length > 8 && <span className="bsi-more">+{sites.length - 8}</span>}
        </span>
      )}
      <span className="bsi-actions">
        <button onClick={() => void api().browserSignIns(true)}>{earlier ? t('browser.signInsBring') : t('browser.signInsAll')}</button>
        <button className="quiet" onClick={() => void api().browserSignIns(false)}>
          {t('browser.signInsSkip')}
        </button>
      </span>
    </div>
  );
}
