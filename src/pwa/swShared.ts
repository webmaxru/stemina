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
