/**
 * Pieces shared by the service worker and its tests. No DOM, no Workbox.
 */

/** The guide pages, rendered to static HTML at build time (src/content/pages.ts). */
export const GUIDE_PATHS: readonly string[] = [
  '/how-to-separate-vocals/',
  '/stem-splitter-online-free/',
  '/faq/',
];

/** The headers `staticwebapp.config.json` sends on every response. */
export const ISOLATION_HEADERS: Readonly<Record<string, string>> = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

/**
 * A cached response with the cross-origin isolation headers present.
 *
 * Precached responses normally carry them already, because they were stored
 * from the host's own responses. This makes it independent of that: a
 * response stored by an older worker, or by a host that lost the header,
 * still opens the page isolated. Opaque and redirected responses are left
 * alone (their headers cannot be read or rewritten).
 */
export function withIsolationHeaders(response: Response): Response {
  if (response.type === 'opaque' || response.type === 'opaqueredirect' || response.redirected) {
    return response;
  }
  const missing = Object.entries(ISOLATION_HEADERS).filter(
    ([name, value]) => response.headers.get(name) !== value,
  );
  if (missing.length === 0) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of missing) headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Messages between the page and the service worker. */
export const SW_MESSAGE = {
  /** Page → waiting worker: activate now (the "Reload" button). */
  skipWaiting: 'SKIP_WAITING',
  /** Page → active worker: this tab is about to reload or navigate away. */
  clientUnloading: 'CLIENT_UNLOADING',
} as const;

/** How long a tab's "I am unloading" note stays valid for the navigation that follows it. */
export const UNLOADING_TTL_MS = 10_000;

export interface ReloadDecision {
  readonly mode: RequestMode;
  readonly method: string;
  /** A new version is installed and waiting. */
  readonly hasWaiting: boolean;
  /** Ids of the window clients this worker controls right now. */
  readonly windowClientIds: readonly string[];
  /** When each tab last said it was unloading (client id → ms). */
  readonly unloading: ReadonlyMap<string, number>;
  readonly now: number;
}

/**
 * Update on reload: should this navigation activate the waiting version?
 *
 * The browser itself only swaps workers once every tab of the app is closed;
 * a reload does not count, because the reload's own request is made while the
 * old page still exists and so is answered by the old worker. This applies the
 * waiting version when that is safe:
 *
 * - it is a GET navigation and a new version is waiting;
 * - no tab other than the one navigating would be left on the old version:
 *   either no window is open, or exactly one is and it is the tab that just
 *   said it is unloading. A new tab opened next to an existing one does not
 *   qualify (the existing tab never said it is leaving), so a tab that loaded
 *   the old version is never handed to the new worker underneath it.
 *
 * The page only says it is unloading when no separation is running, so a
 * reload in the middle of one never pulls a new version in.
 */
export function shouldApplyOnNavigation(d: ReloadDecision): boolean {
  if (d.mode !== 'navigate' || d.method !== 'GET' || !d.hasWaiting) return false;
  if (d.windowClientIds.length === 0) return true;
  if (d.windowClientIds.length > 1) return false;
  const [only = ''] = d.windowClientIds;
  const said = d.unloading.get(only);
  return said !== undefined && d.now - said >= 0 && d.now - said <= UNLOADING_TTL_MS;
}

/**
 * The answer that makes the browser load the page again, this time from the
 * newly activated worker. Empty, never cached, and isolated like every other
 * page of the app.
 */
export function reloadIntoNewVersion(): Response {
  return new Response('', {
    status: 200,
    headers: {
      Refresh: '0',
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      ...ISOLATION_HEADERS,
    },
  });
}
