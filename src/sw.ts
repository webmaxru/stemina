/// <reference lib="webworker" />
/**
 * Stemina's service worker (Workbox 7, built by vite-plugin-pwa in
 * injectManifest mode; the list of files below is injected at build time).
 *
 * What it does, and what it deliberately does not:
 *
 * - Precaches the app shell, every built JS/CSS/font/icon file, the guide
 *   pages and the sample track, so the app and the guides open with no
 *   network after the first visit.
 * - Caches ONNX Runtime's WebAssembly (`/ort/<version>/`, 27 MB) the first
 *   time the engine loads it, not at install: a visitor who only reads a
 *   guide page should not pay for it. After the first separation the whole
 *   engine is on the device.
 * - Never touches the model weights. They come from Hugging Face (another
 *   origin, no route here) and offlibrary keeps them in OPFS. Putting 353 or
 *   701 MB into Cache Storage as well would store them twice.
 * - Keeps the page cross-origin isolated. Responses served from a cache are
 *   given the COOP/COEP headers the host sends, so SharedArrayBuffer and
 *   threaded WebAssembly work exactly as they do online.
 * - Never reloads a page on its own. A new version waits until the page asks
 *   for it (`SKIP_WAITING`), which the "new version" prompt does only when
 *   the user clicks it, and the prompt holds back while a separation runs.
 *
 * Rollback: build with VITE_SW=off and this file is replaced by one that
 * unregisters itself and deletes these caches (ROLLBACK.md).
 */
import { clientsClaim } from 'workbox-core';
import {
  addPlugins,
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import type { WorkboxPlugin } from 'workbox-core/types';
import { GUIDE_PATHS, withIsolationHeaders } from './pwa/swShared';

declare let self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: (string | { url: string; revision: string | null })[];
};

/** Same-origin responses served from a cache keep the page cross-origin isolated. */
const isolation: WorkboxPlugin = {
  cachedResponseWillBeUsed: async ({ cachedResponse }) =>
    cachedResponse ? withIsolationHeaders(cachedResponse) : cachedResponse,
};

addPlugins([isolation]);
precacheAndRoute(self.__WB_MANIFEST, {
  // Hashed files and static pages: a query string (?agentprose-inspect,
  // ?model-store=…) never changes the bytes.
  ignoreURLParametersMatching: [/.*/],
  directoryIndex: 'index.html',
  cleanURLs: false,
});
cleanupOutdatedCaches();

// "/faq" → "/faq/", as the host does, so a guide opened without the slash works offline too.
registerRoute(
  ({ request, url }) =>
    request.mode === 'navigate' &&
    url.origin === self.location.origin &&
    GUIDE_PATHS.some((path) => url.pathname === path.slice(0, -1)),
  ({ url }) => Promise.resolve(Response.redirect(`${url.pathname}/${url.search}`, 301)),
);

// Every other navigation inside the app is the single-page app (/, /about, #qa).
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), {
    denylist: [
      ...GUIDE_PATHS.map((path) => new RegExp(`^${path}`)),
      /^\/talk(\/|$)/,
      /^\/(ort|assets|vendor|samples)\//,
      /\.[a-z0-9]+$/i,
    ],
  }),
);

// ONNX Runtime's glue and WebAssembly: version-stamped, immutable, large.
registerRoute(
  ({ url }) => url.origin === self.location.origin && url.pathname.startsWith('/ort/'),
  new CacheFirst({
    cacheName: 'stemina-ort',
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }) as WorkboxPlugin,
      new ExpirationPlugin({ maxEntries: 4, purgeOnQuotaError: true }) as WorkboxPlugin,
      isolation,
    ],
  }),
);

self.addEventListener('message', (event) => {
  if ((event.data as { type?: string } | null)?.type === 'SKIP_WAITING') void self.skipWaiting();
});

// First install: take control of the open page at once, so the engine worker
// it starts is served by this worker (and its /ort/ files get cached).
clientsClaim();
