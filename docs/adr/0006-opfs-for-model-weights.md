# ADR-006 — Model weights live in OPFS, not Cache Storage

**Status:** Accepted
**Date:** 2026-07

## Context

The fp16 export of `bs-roformer-sw-6stem` is **336 MiB**. It is fetched once
from `huggingface.co` and then has to stay on the device, because re-fetching
it on every visit would make the app unusable on any connection that is not
free and fast.

Three browser stores can hold that much:

- **Cache Storage** — the store the Service Worker API is built around, and
  what Transformers.js uses (`caches.open('transformers-cache')`).
- **IndexedDB** — general-purpose, but blobs of this size are awkward and
  implementations vary in how they back them.
- **OPFS** — the Origin Private File System: real files, with real file
  handles, private to the origin.

Cache Storage is the obvious first choice. It is the best-known of the three,
it is what the nearest comparable library uses, and storing an HTTP response is
exactly what it is for. It was not chosen, and the reason is narrow enough to
be worth writing down.

## Investigation

### The download is the hard part, not the storage

On a domestic connection, 336 MiB is minutes. A drop at 90 % decides whether
someone uses the app or closes the tab. So the requirement is not "store a
large file" — every candidate does that — it is **resume from the byte the
transfer stopped at**.

### Cache Storage cannot express a partial file

`Cache` stores whole `Response` objects, keyed by request. The API surface is
`match`, `put`, `add`, `delete`. There is no way to append to a stored
response, no offset, no partial commit. A `put()` of a stream that fails
mid-flight stores nothing at all.

This is not an oversight; it is what the store is _for_. A cached response is
supposed to be a faithful copy of a complete HTTP response, and half of one is
not that.

The observable consequence is visible in the nearest comparison: Transformers.js
caches into Cache Storage and, when a model download is interrupted, **starts
again from zero**.

### OPFS can

OPFS hands out `FileSystemSyncAccessHandle`, which writes at an offset:

```ts
sync.write(chunk, { at: this.cursor }); // cache/opfs.ts
```

That single capability is the whole argument. It lets the download stream
straight to disk as it arrives, and it lets the next attempt continue rather
than restart.

### What resume actually requires

Byte-offset writing is necessary but not sufficient. Resuming onto a stale
prefix would produce a file that is the right length and quietly wrong — the
worst possible failure, because it surfaces as an inference error hours later.
So `modelCache.ts`:

- reads `fileSize()` to learn how many bytes are really present;
- sends `Range: bytes=<n>-` with **`If-Range: <validator>`**, where the
  validator is the stored ETag, or `Last-Modified` when the origin offers
  nothing better;
- **refuses to resume at all without a validator**, because a bare `Range`
  would be honoured against whatever the file is now, splicing a stale prefix
  onto a fresh suffix — which passes the length check and surfaces much later
  as an opaque graph-parse failure;
- treats a `200` (rather than `206`) as the origin saying the file changed, and
  discards the prefix instead of stitching to it;
- records the URL, ETag, `Last-Modified` and total length in a sidecar
  `*.meta.json`, and refuses to resume a prefix fetched from a different URL;
- treats a file _larger_ than expected as corrupt, not as complete.

Hugging Face's CDN sends `Accept-Ranges: bytes` and an ETag, so all of this
works against the real origin (see ADR-004).

### Things that are commonly assumed to differ, and do not

- **Quota.** Both stores draw on the same origin bucket reported by
  `navigator.storage.estimate()`. Neither has a private allowance.
- **Eviction.** Both are evictable under storage pressure unless the origin is
  persisted. `opfs.ts` calls `navigator.storage.persist()`, which covers all
  of them equally.
- **Progress reporting.** Achievable either way — `response.body.tee()` lets
  one branch be counted while the other is stored. Cache Storage is more
  awkward here, not incapable.
- **Cross-origin storage.** Because the fetch is a normal CORS request, the
  response is not opaque, so neither the unreadable-body problem nor Chrome's
  quota padding for opaque responses applies.

### The chunked workaround, and why it is worse

Resume _can_ be emulated on Cache Storage by storing `/model/chunk/0…N` as
separate entries and resuming at chunk granularity. It works. It also means N
entries to keep consistent, boundary bookkeeping, coarse rather than byte-exact
resume, and reassembly into one contiguous buffer at the end anyway — which is
the thing a file already is.

## Decision

**Store model weights in OPFS**, under `models/`, one file per variant plus a
`*.meta.json` sidecar holding the URL, total length, ETag and `Last-Modified`.

**Write with `createSyncAccessHandle` where available**, falling back to
`createWritable({ keepExistingData })` otherwise. The sync handle is worker-only
and holds an exclusive lock; the fallback matters because the same writer also
serves user-triggered file writes that can happen on the main thread, and
because another tab may already hold the lock.

**Do not use Cache Storage for the weights.** It is the right store for the
application shell if a service worker is ever added; it is the wrong store for
a file that must survive a half-finished download.

## Consequences

**Interrupted downloads resume byte-exactly**, and the UI can say so — the
progress panel distinguishes a resumed transfer from a fresh one.

**The cache's honesty depends on `If-Range`.** If that check is ever dropped as
"an optimisation", the failure mode is a silently corrupt model. It is load
bearing.

**Downloading must happen in a worker to get the fast path.** Sync access
handles do not exist on the main thread. This is already true — the engine
worker owns the download — but it constrains where that code may move.

**We diverge from Transformers.js here**, which matters only for people
arriving with that mental model. ADR-001 already explains why the framework
itself was not used; this is a second, smaller instance of the same theme.

**Two stores could still coexist.** If a service worker is added for offline
use of the shell, it will use Cache Storage for HTML, JS and CSS. That is not a
contradiction of this decision — it is the split each store is designed for.

**One optimisation is deliberately foregone.** ONNX Runtime accepts a URL as
well as a byte array, so weights could be handed to it as a URL served by a
service worker out of Cache Storage, avoiding a 336 MiB buffer in the JS heap.
That would cost the progress bar, the resume, and the ability to report which
store answered. At this size, none of those are worth trading.
