# ADR-0008: Model weights through offlibrary, and a Workbox service worker

- **Status:** Accepted
- **Date:** 2026-10-31
- **Amends:** ADR-0006 (OPFS for model weights): still OPFS, now managed by offlibrary

## Context

Stemina downloaded its 353 MB (fp16) or 701 MB (fp32) model with its own code
(`modelCache.ts`, plus the model half of `opfs.ts`): a resumable streamed
download into OPFS, checked by length only. Four things were missing:

- No integrity check. A truncated-then-padded or corrupted file of the right
  length would be handed to ONNX Runtime.
- `navigator.storage.persist()` was never called, so the model was evictable.
- Two tabs could download the same file at once.
- No way to see or delete what was stored.

And the app did not open offline: no service worker, `index.html` served
`no-cache`. The FAQ's "works offline after the first run" was true only for a
tab that was already open.

offlibrary (same author, MIT) does the first four already: Range/If-Range
resume into OPFS from a worker, streaming SHA-256 against an SRI string, Web
Locks across tabs, quota fallback to memory, and a per-item record with
size/progress/delete.

## Decision

1. The engine worker loads weights through offlibrary (`cache/offlibraryStore.ts`).
   Each variant is pinned to a Hugging Face commit and carries the SHA-256 that
   Hugging Face publishes for it (`registry.ts`).
2. Models already in the old folder are adopted, not downloaded: hashed where
   they lie, then moved with `FileSystemHandle.move()` (a rename). This needs
   `collection.adopt()`, added in offlibrary 0.2.2 (on npm since 2026-11-01;
   the branch carried a vendored tarball until the release).
3. The old downloader stays for one release behind a switch
   (`VITE_MODEL_STORE=legacy`, `?model-store=legacy`), and can move a migrated
   model back, so a rollback costs no download (ROLLBACK.md).
4. A Workbox 7 service worker (vite-plugin-pwa, injectManifest) precaches the
   shell, the guide pages, fonts, icons and the sample (about 1.2 MB gzip),
   caches ONNX Runtime's WebAssembly on first use, keeps COOP/COEP on cached
   responses, and never stores the model. Updates wait for the user and never
   interrupt a separation. `VITE_SW=off` / `?sw=off` remove it.
5. Updates (added after the first release): a new version installs and waits.
   The page shows "A new version of Stemina is available. Reload" (the
   refresh-to-update-version pattern: workbox-window `waiting`,
   `messageSkipWaiting()`, one reload on `controlling`). Reloading the only
   open tab applies a waiting version too ("update on reload"): the tab tells
   the worker it is unloading, and the worker answers that navigation with an
   empty `Refresh: 0` page after `skipWaiting()`, so the refresh is served by
   the new version. Two tabs, or a new tab next to an old one, never do this.
   No `skipWaiting()` on install: Stemina loads chunks, the engine worker and
   ONNX Runtime lazily, and an old page must never find them gone mid-run.

## Consequences

- The privacy promise (ADR-0005) is unchanged: the worker only requests files
  from this origin, and the only cross-origin request is still the model.
- First visit transfers about 1.2 MB more (the precache), in the background
  after the page has loaded. Repeat visits and reloads transfer 0 bytes.
- `offlibrary` adds about 18 KB gzip, split into the engine worker and a
  chunk the configure screen loads on demand; the first page load grows
  about 4.6 KB gzip (workbox-window and the status UI).
- One more moving part in browsers. The switches and ROLLBACK.md exist so that
  turning it off is a variable, not a revert.
