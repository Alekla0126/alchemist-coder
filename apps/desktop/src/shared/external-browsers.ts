/** Named browsers the user can launch by bundle ID on macOS. */
export const EXTERNAL_BROWSERS = {
  default: null,
  safari: { label: 'Safari', bundleId: 'com.apple.Safari' },
  chrome: { label: 'Chrome', bundleId: 'com.google.Chrome' },
  firefox: { label: 'Firefox', bundleId: 'org.mozilla.firefox' },
  edge: { label: 'Edge', bundleId: 'com.microsoft.edgemac' },
  brave: { label: 'Brave', bundleId: 'com.brave.Browser' },
} as const;

export type ExternalBrowserId = keyof typeof EXTERNAL_BROWSERS;

export function isExternalBrowser(value: unknown): value is ExternalBrowserId {
  return typeof value === 'string' && Object.hasOwn(EXTERNAL_BROWSERS, value);
}
