import { Workbox } from 'workbox-window';
import { create } from 'zustand';
import { useSession, type Phase } from '../state/sessionStore';
import { SW_MESSAGE } from './swShared';

/**
 * Registration, the update flow, and the two off switches.
 *
 * Update flow (the "refresh to update" pattern, with the waiting phase kept):
 * - A new version installs and waits. It never activates on its own while a
 *   tab runs the old one, so a lazily loaded file can never go missing under
 *   a running separation.
 * - `waiting` → the prompt ("A new version of Stemina is available. Reload").
 *   A click sends SKIP_WAITING to the waiting worker and reloads once, when
 *   it takes control (`controlling`).
 * - Update on reload: while a version is waiting, this tab tells the worker
 *   when it is about to reload or leave; if it is the only tab, the worker
 *   activates the new version for that navigation (src/sw.ts).
 * - Neither happens while a track is decoding, loading or separating.
 * - The browser checks for a new version on every navigation; a tab left
 *   open also checks when it comes back to the foreground and every hour.
 *
 * Off switches (ROLLBACK.md):
 * - Build: `VITE_SW=off` ships a self-unregistering worker and this file
 *   registers nothing; every browser that had the worker drops it on its next
 *   visit.
 * - One browser: `?sw=off` unregisters and deletes Stemina's caches for this
 *   browser and remembers it; `?sw=on` undoes it.
 */

export const SW_PARAM = 'sw';
export const SW_STORAGE_KEY = 'stemina:sw';
export const SW_URL = '/sw.js';
/** Cache names this app's worker creates (Workbox precache + runtime). */
const OWN_CACHE = /^(workbox-precache|stemina-)/;

interface PwaState {
  /** A new version is installed and waiting for the page's permission. */
  readonly updateReady: boolean;
  /** The service worker controls this page (it will open offline next time). */
  readonly offlineReady: boolean;
}

export const usePwa = create<PwaState>(() => ({ updateReady: false, offlineReady: false }));

/** Phases in which reloading would throw work away. */
export const BUSY_PHASES: readonly Phase[] = ['decoding', 'loading', 'running'];

export function separationBusy(phase: Phase = useSession.getState().phase): boolean {
  return BUSY_PHASES.includes(phase);
}

/** Check for a new version at most this often when the tab comes back to the foreground. */
export const UPDATE_CHECK_MIN_GAP_MS = 10 * 60 * 1000;
export const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

let workbox: Workbox | null = null;
let applying = false;
let reloading = false;
/** Another tab applied the update: this one is now controlled by the new worker. */
let takenOver = false;
let lastCheck = 0;

export function serviceWorkerWanted(
  search: string = location.search,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null = safeStorage(),
  buildFlag: string | undefined = import.meta.env.VITE_SW as string | undefined,
): boolean {
  if (buildFlag?.trim().toLowerCase() === 'off') return false;
  const param = new URLSearchParams(search).get(SW_PARAM);
  try {
    if (param === 'off') storage?.setItem(SW_STORAGE_KEY, 'off');
    else if (param === 'on') storage?.removeItem(SW_STORAGE_KEY);
  } catch {
    /* storage blocked: the parameter still decides for this page */
  }
  if (param === 'off') return false;
  if (param === 'on') return true;
  try {
    return storage?.getItem(SW_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** Unregister every worker of this origin and delete the caches it made. */
export async function removeServiceWorker(): Promise<void> {
  const registrations = (await navigator.serviceWorker?.getRegistrations?.()) ?? [];
  await Promise.all(registrations.map((r) => r.unregister()));
  if (typeof caches !== 'undefined') {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => OWN_CACHE.test(n)).map((n) => caches.delete(n)));
  }
}

export function startServiceWorker(): void {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  if (!serviceWorkerWanted()) {
    void removeServiceWorker();
    return;
  }
  const wb = new Workbox(SW_URL, { scope: '/' });
  workbox = wb;
  // Fires for a version found now and for one already waiting from an earlier
  // visit (`wasWaitingBeforeRegister`).
  wb.addEventListener('waiting', () => {
    usePwa.setState({ updateReady: true });
    armUpdateOnReload();
  });
  // Who controlled this page before the latest controller change. `isUpdate`
  // on the event cannot be used here: it only says whether a worker controlled
  // the page when it registered, so a tab opened on a first visit (no
  // controller yet) and left open until a new version ships would never
  // reload after the click.
  let previousController = navigator.serviceWorker.controller;
  wb.addEventListener('controlling', () => {
    const first = previousController === null;
    previousController = navigator.serviceWorker.controller;
    // Only after the user asked for the update, and only once.
    if (applying) {
      reloadOnce();
      return;
    }
    // The first install taking control never reloads. A later change came from
    // another tab's Reload: this tab keeps the version it loaded, and its own
    // Reload button now simply reloads.
    if (!first) takenOver = true;
  });
  wb.addEventListener('activated', (event) => {
    if (!event.isUpdate) usePwa.setState({ offlineReady: true });
  });
  void wb
    .register()
    .then(() => {
      if (navigator.serviceWorker.controller) usePwa.setState({ offlineReady: true });
      lastCheck = Date.now();
      // A tab left open for days still learns about new versions.
      setInterval(() => {
        if (document.visibilityState === 'visible') checkForUpdate();
      }, UPDATE_CHECK_INTERVAL_MS);
      document.addEventListener('visibilitychange', () => {
        if (
          document.visibilityState === 'visible' &&
          Date.now() - lastCheck >= UPDATE_CHECK_MIN_GAP_MS
        ) {
          checkForUpdate();
        }
      });
    })
    .catch(() => undefined);
}

/** Ask the browser to fetch /sw.js again (it is served no-cache). */
export function checkForUpdate(): void {
  if (!workbox || usePwa.getState().updateReady) return;
  lastCheck = Date.now();
  void workbox.update().catch(() => undefined);
}

/** Activate the waiting version and reload into it. Called from the prompt only. */
export function applyUpdate(): void {
  if (!workbox || applying || separationBusy()) return;
  if (takenOver) {
    reloadOnce();
    return;
  }
  applying = true;
  workbox.messageSkipWaiting();
}

function reloadOnce(): void {
  if (reloading) return;
  reloading = true;
  location.reload();
}

let armed = false;

/**
 * Update on reload, the page's half: just before this tab reloads or
 * navigates away, tell the worker controlling it. Sent from `beforeunload`,
 * which runs before the navigation's request is made; `pagehide` would be too
 * late. Not sent while a separation runs, so a reload then keeps the version
 * the separation started on.
 */
function armUpdateOnReload(): void {
  if (armed) return;
  armed = true;
  addEventListener('beforeunload', () => {
    if (separationBusy()) return;
    navigator.serviceWorker.controller?.postMessage({ type: SW_MESSAGE.clientUnloading });
  });
}

function safeStorage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}
