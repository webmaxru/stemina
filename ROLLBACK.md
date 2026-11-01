# Rolling back offlibrary and the service worker

This release changes two things that live in visitors' browsers, not only on
the server: where the model weights are stored (offlibrary instead of
Stemina's own downloader) and a service worker that keeps the app working
offline. Each has its own switch, and neither switch needs a revert.

**Prefer the switches to `git revert` for this release.** A revert deletes the
code that moves the model back to the old folder (`restoreToLegacy`), so a
visitor whose model was already migrated would download 353 MB again. The old
downloader (`modelCache.ts`) stays in the tree for one release for exactly
this reason; remove it, and the switches, in the release after.

## 1. Model storage: back to the old downloader

| Scope                | How                                                                                                                                                     | Effect                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Everyone             | Set the repository variable `VITE_MODEL_STORE=legacy` (Settings → Secrets and variables → Actions → Variables) and re-run the Deploy workflow on `main` | The engine uses `modelCache.ts` again.                |
| One browser          | Open `https://stemina.bpmtech.no/?model-store=legacy`                                                                                                   | Remembered in `localStorage` (`stemina:model-store`). |
| Undo for one browser | `?model-store=default` (follow the build) or `?model-store=offlibrary`                                                                                  |                                                       |

What happens to a model that was already migrated: on the next load, the
legacy store finds no file in `stemina/models/`, finds offlibrary's verified
copy in `offlibrary/stemina/models/`, and moves it back (`FileSystemHandle.move`,
a rename; no download, no second copy). Rolling forward again moves it the
other way, after a SHA-256 check. Both directions are covered by
`tests/e2e/store.spec.ts` ("rollback: the legacy store still finds a migrated
model, and back again") and `packages/separator/test/migration.test.ts`.

The diagnostics panel shows which store loaded the model (`modelStore`, and
where the choice came from: `build`, `query`, `localStorage`).

## 2. Service worker: off

| Scope                | How                                                         | Effect                                                                                                                                                                                                                                                                                     |
| -------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Everyone             | Set the repository variable `VITE_SW=off` and re-run Deploy | `/sw.js` becomes a worker that deletes Stemina's caches and unregisters itself. Every browser that had the real worker picks this up on its next visit (the browser re-checks `/sw.js`, served `no-cache`). It never reloads an open page, so a separation in progress is not interrupted. |
| One browser          | Open `https://stemina.bpmtech.no/?sw=off`                   | Unregisters, deletes the caches, and remembers it (`stemina:sw` in `localStorage`).                                                                                                                                                                                                        |
| Undo for one browser | `?sw=on`                                                    |                                                                                                                                                                                                                                                                                            |

The update flow (the "new version" prompt and update on reload) lives inside
the worker, so `VITE_SW=off` turns it off too. The off-switch worker is itself
a new version: it activates without waiting (it has nothing a page could
depend on), so no visitor needs to click Reload for it to take effect.

Turning the worker off loses offline opening only. The model is not in the
worker's caches (it is in OPFS), so nothing is downloaded again.

The deploy workflow must pass the two variables to the build. It does in this
release (`.github/workflows/deploy.yml`, Build step).

## 3. A real revert (after the switches)

If the code itself must go: first ship `VITE_SW=off` and leave it deployed for a
few days so returning visitors unregister the worker, and use
`VITE_MODEL_STORE=legacy` so migrated models move back. Then revert the PR. A
revert without step one leaves the old worker in browsers until they next
fetch `/sw.js` (it is a static file, so after the revert it would be answered
by the SPA fallback with HTML, which makes the update check fail and the old
worker keep serving the old app). The `/sw.js` exclusion in
`staticwebapp.config.json` is there so that never happens while the file exists.

## Checking a rollback in production

```js
// In the browser console on https://stemina.bpmtech.no/
(await navigator.serviceWorker.getRegistrations()).length; // 0 when the worker is off
await caches.keys(); // no workbox-precache-* / stemina-* when off
localStorage.getItem('stemina:model-store'); // 'legacy' when switched for this browser
crossOriginIsolated; // must stay true either way
```
