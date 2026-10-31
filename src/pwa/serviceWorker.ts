import { Workbox } from 'workbox-window';
import { create } from 'zustand';

/**
 * Registration, the update prompt's state, and the two off switches.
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

let workbox: Workbox | null = null;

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
  workbox = new Workbox(SW_URL, { scope: '/' });
  workbox.addEventListener('waiting', () => usePwa.setState({ updateReady: true }));
  workbox.addEventListener('controlling', (event) => {
    // Only after the user asked for the update; the first install never reloads.
    if (event.isUpdate && applying) location.reload();
  });
  workbox.addEventListener('activated', (event) => {
    if (!event.isUpdate) usePwa.setState({ offlineReady: true });
  });
  void workbox
    .register()
    .then((registration) => {
      if (navigator.serviceWorker.controller) usePwa.setState({ offlineReady: true });
      // A tab left open for days still learns about new versions.
      setInterval(() => void registration?.update().catch(() => undefined), 60 * 60 * 1000);
    })
    .catch(() => undefined);
}

let applying = false;

/** Activate the waiting version and reload into it. Called from the prompt only. */
export function applyUpdate(): void {
  if (!workbox) return;
  applying = true;
  workbox.messageSkipWaiting();
}

function safeStorage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}
