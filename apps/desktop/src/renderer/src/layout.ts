import { create } from 'zustand';
import { isExternalBrowser, type ExternalBrowserId } from '@shared/external-browsers';

const KEY = 'alchemist.layout';

interface Layout {
  /** Sidebar (conversations, files) width in px. */
  side: number;
  /** Agent column in split mode. */
  splitSide: number;
  /** Terminal under the editor in split mode. */
  splitTerm: number;
  /** The conversation opened next to the board. */
  peek: number;
  sideHidden: boolean;
  /** Organization navigation has its own preference; folding conversations never hides it. */
  orgSideHidden: boolean;
  /** The office's departments column, folded away (its own button). */
  deptsHidden: boolean;
  /** The agent column of the split view, folded away. */
  splitSideHidden: boolean;
  /** The built-in browser's column, next to the conversation; 0 = half the room (until you drag it). */
  browser: number;
  browserOpen: boolean;
  externalBrowser: ExternalBrowserId;
}

export const LIMITS = { side: [200, 560, 300], splitSide: [300, 760, 380], splitTerm: [120, 900, 280], peek: [360, 1200, 620], browser: [320, 1600, 0] } as const;
export type Panel = keyof typeof LIMITS;

const clamp = (v: number, [min, max]: readonly [number, number, number]) => Math.round(Math.min(max, Math.max(min, v)));

function load(): Layout {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Layout>;
    return {
      side: clamp(Number(raw.side) || LIMITS.side[2], LIMITS.side),
      splitSide: clamp(Number(raw.splitSide) || LIMITS.splitSide[2], LIMITS.splitSide),
      splitTerm: clamp(Number(raw.splitTerm) || LIMITS.splitTerm[2], LIMITS.splitTerm),
      peek: clamp(Number(raw.peek) || LIMITS.peek[2], LIMITS.peek),
      sideHidden: raw.sideHidden === true,
      orgSideHidden: raw.orgSideHidden === true,
      deptsHidden: raw.deptsHidden === true,
      splitSideHidden: raw.splitSideHidden === true,
      // 620 was the old fixed default, saved without being dragged: it's "auto" now.
      browser: Number(raw.browser) && Number(raw.browser) !== 620 ? clamp(Number(raw.browser), LIMITS.browser) : 0,
      browserOpen: raw.browserOpen === true,
      externalBrowser: isExternalBrowser(raw.externalBrowser) ? raw.externalBrowser : 'default',
    };
  } catch {
    return { side: LIMITS.side[2], splitSide: LIMITS.splitSide[2], splitTerm: LIMITS.splitTerm[2], peek: LIMITS.peek[2], sideHidden: false, orgSideHidden: false, deptsHidden: false, splitSideHidden: false, browser: LIMITS.browser[2], browserOpen: false, externalBrowser: 'default' };
  }
}

/** Panel sizes, kept across launches; applied as CSS variables. */
export const useLayout = create<Layout>(load);

/** Below this width (about half a laptop screen) the sidebar floats over the page instead of taking a column. */
export const NARROW = 1000;

/** The middle always keeps room: saved widths give way on a small window. */
const RAIL = 56;
const MIN_CENTER = 420;

function apply(l: Layout) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return; // tests
  const width = window.innerWidth;
  const side = Math.max(LIMITS.side[0], Math.min(l.side, width - RAIL - MIN_CENTER));
  const splitSide = Math.max(LIMITS.splitSide[0], Math.min(l.splitSide, width - RAIL - (l.sideHidden ? 0 : side) - MIN_CENTER));
  const root = document.documentElement.style;
  root.setProperty('--side-w', `${side}px`);
  root.setProperty('--split-side-w', `${splitSide}px`);
  root.setProperty('--split-term-h', `${Math.min(l.splitTerm, window.innerHeight - 260)}px`);
  // The board keeps at least a column of room next to the conversation.
  root.setProperty('--peek-w', `${Math.max(LIMITS.peek[0], Math.min(l.peek, width - RAIL - 380))}px`);
  // The conversation keeps its room next to the browser. A floating sidebar (half a screen) takes none;
  // until you drag it, the browser takes half of what's left.
  const room = width - RAIL - (l.sideHidden || width < NARROW ? 0 : side);
  root.setProperty('--browser-w', `${Math.max(LIMITS.browser[0], Math.min(l.browser || Math.round(room / 2), room - MIN_CENTER))}px`);
}
apply(useLayout.getState());
if (typeof window !== 'undefined') window.addEventListener('resize', () => apply(useLayout.getState()));
useLayout.subscribe((l) => {
  apply(l);
  try {
    localStorage.setItem(KEY, JSON.stringify(l));
  } catch {
    // no storage (tests)
  }
});

export const setPanel = (panel: Panel, px: number) => useLayout.setState({ [panel]: clamp(px, LIMITS[panel]) } as Partial<Layout>);
export const resetPanel = (panel: Panel) => useLayout.setState({ [panel]: LIMITS[panel][2] } as Partial<Layout>);

const isNarrow = () => typeof window !== 'undefined' && window.innerWidth < NARROW;

/** Below this width, with the sidebar beside it, the office starts with its departments folded. */
export const MID = 1180;
const isMid = () => typeof window !== 'undefined' && window.innerWidth <= MID;

/** The window's size class (`mid`: at most MID wide), and whether the floating sidebar is open (it starts closed). */
export type OrgSection = 'agents' | 'tasks' | 'assignments';
export const useViewport = create<{ narrow: boolean; mid: boolean; drawer: boolean; orgSection: OrgSection | null }>(() => ({ narrow: isNarrow(), mid: isMid(), drawer: false, orgSection: null }));
if (typeof window !== 'undefined')
  window.addEventListener('resize', () => {
    const narrow = isNarrow();
    if (narrow !== useViewport.getState().narrow) useViewport.setState({ narrow, drawer: false });
    if (isMid() !== useViewport.getState().mid) useViewport.setState({ mid: isMid() });
  });

/** ⌘B and the title bar button: hide or show the sidebar column, or open and close the floating one (the office's too). */
export const toggleSidebar = (organization = false) => {
  useViewport.setState({ orgSection: null });
  if (useViewport.getState().narrow) useViewport.setState((v) => ({ drawer: !v.drawer, orgSection: null }));
  else if (organization) useLayout.setState((l) => ({ orgSideHidden: !l.orgSideHidden }));
  else useLayout.setState((l) => ({ sideHidden: !l.sideHidden }));
};
/** A named section stays reachable even with the full navigation folded or on a narrow window. */
export const openOrgNavigation = (section: OrgSection) => {
  useViewport.setState({ orgSection: section, ...(useViewport.getState().narrow ? { drawer: true } : {}) });
  useLayout.setState({ orgSideHidden: false });
  requestAnimationFrame(() => document.getElementById(`org-nav-${section}`)?.focus());
};
/** The office's departments column: its own button and the tab on the edge fold and unfold it. */
export const toggleDepts = () => useLayout.setState((l) => ({ deptsHidden: !l.deptsHidden }));
/** ⌘⌥B and the title bar button in split view: fold or unfold the agent column. */
export const toggleSplitSide = () => useLayout.setState((l) => ({ splitSideHidden: !l.splitSideHidden }));
export const closeDrawer = () => useViewport.getState().drawer && useViewport.setState({ drawer: false, orgSection: null });

/** The title bar button: show or hide the built-in browser next to the conversation. */
export const toggleBrowser = () => useLayout.setState((l) => ({ browserOpen: !l.browserOpen }));
export const openBrowser = () => !useLayout.getState().browserOpen && useLayout.setState({ browserOpen: true });
