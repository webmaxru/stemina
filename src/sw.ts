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
 * - Update on reload: when the only open tab reloads or navigates while a new
 *   version is waiting, that navigation activates it (see `updateOnReload`).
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
import {
  GUIDE_PATHS,
  SW_MESSAGE,
  reloadIntoNewVersion,
  shouldApplyOnNavigation,
  withIsolationHeaders,
} from './pwa/swShared';

declare let self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: (string | { url: string; revision: string | null })[];
};

/** Same-origin responses served from a cache keep the page cross-origin isolated. */
const isolation: WorkboxPlugin = {
  cachedResponseWillBeUsed: async ({ cachedResponse }) =>
    cachedResponse ? withIsolationHeaders(cachedResponse) : cachedResponse,
};

/** Tabs that said they are about to reload or leave (client id → when). */
const unloading = new Map<string, number>();
const unloadingNoted = new Set<() => void>();
/**
 * Waiting workers this worker asked to activate, and how many refreshes it
 * has answered for each. Bounded, so a worker that never activates can never
 * cause a reload loop.
 */
const handedOver = new WeakMap<ServiceWorker, number>();
const MAX_REFRESHES = 5;

/** Resolves when a tab's "unloading" note arrives, or after `ms`. */
function noteFrom(clientId: string, ms: number): Promise<void> {
  if (unloading.has(clientId)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      unloadingNoted.delete(done);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, ms);
    unloadingNoted.add(done);
  });
}

/**
 * Update on reload. Navigations are answered from the precache (the app shell
 * and the guide pages), so this plugin sees every page load. When a new
 * version is waiting and the only open tab is the one reloading, it activates
 * the new version and answers with an empty `Refresh: 0` page; the browser
 * loads the page again, and this time the new worker answers. Anything else
 * (two tabs open, a new tab next to an old one, a separation running) gets the
 * normal page from this version. The page that gets `Refresh: 0` never runs
 * the old app, so no tab is ever left on the old version under the new worker.
 */
const updateOnReload: WorkboxPlugin = {
  cachedResponseWillBeUsed: async ({ cachedResponse, event }) => {
    const request = (event as FetchEvent | undefined)?.request;
    const waiting = self.registration.waiting;
    if (!request || !cachedResponse || !waiting) return cachedResponse;
    if (request.mode !== 'navigate' || request.method !== 'GET') return cachedResponse;
    const refreshes = handedOver.get(waiting);
    if (refreshes !== undefined) {
      // Already handed over: the browser activates the new worker as soon as
      // this one has no request in flight, so this is the refresh arriving a
      // moment early. Answer it the same way, a bounded number of times.
      if (refreshes >= MAX_REFRESHES) return cachedResponse;
      handedOver.set(waiting, refreshes + 1);
      return reloadIntoNewVersion();
    }
    let windows = await self.clients.matchAll({ type: 'window' });
    const [only] = windows;
    if (windows.length === 1 && only && !unloading.has(only.id)) {
      // The tab's note is sent from `beforeunload`, just before this request;
      // give it a moment to land rather than guessing.
      await noteFrom(only.id, 300);
      windows = await self.clients.matchAll({ type: 'window' });
    }
    const apply = shouldApplyOnNavigation({
      mode: request.mode,
      method: request.method,
      hasWaiting: true,
      windowClientIds: windows.map((c) => c.id),
      unloading,
      now: Date.now(),
    });
    if (!apply) return cachedResponse;
    // Do not wait for the activation here: the browser activates the new
    // worker only once this one has no request in flight, and this request is
    // one. Answer, and the refresh that follows goes to the new worker.
    handedOver.set(waiting, 1);
    waiting.postMessage({ type: SW_MESSAGE.skipWaiting });
    return reloadIntoNewVersion();
  },
};

addPlugins([isolation, updateOnReload]);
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
  const type = (event.data as { type?: string } | null)?.type;
  if (type === SW_MESSAGE.skipWaiting) {
    void self.skipWaiting();
  } else if (type === SW_MESSAGE.clientUnloading && event.source instanceof Client) {
    const now = Date.now();
    for (const [id, at] of unloading) if (now - at > 60_000) unloading.delete(id);
    unloading.set(event.source.id, now);
    for (const wake of [...unloadingNoted]) wake();
  }
});

// First install: take control of the open page at once, so the engine worker
// it starts is served by this worker (and its /ort/ files get cached).
clientsClaim();
