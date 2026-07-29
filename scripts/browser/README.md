# Real-browser harness

Three files that drive the built app through real Chrome on a real GPU, using
the Chrome DevTools Protocol and **no dependencies** — Node 22 has a global
`WebSocket`, which is all the protocol needs.

This exists because the app's worst bug was invisible everywhere else. Session
creation hung for ever, with an idle worker, a healthy GPU, no CPU use and no
error, and it only reproduced in a production build served with cross-origin
isolation. The dev server was fine, the unit tests were fine, and every
standalone ONNX Runtime probe was fine. Three sessions of reasoning about it
produced three wrong answers. Twenty minutes of watching the real thing
produced the right one.

Use this whenever the question involves the **GPU, web workers or
cross-origin isolation**. jsdom models none of them.

## Running it

```sh
npm run build
node scripts/browser/serve.mjs dist 8100          # COOP/COEP + Range + SPA fallback
node scripts/browser/run-app.mjs                  # in another shell
```

Put an MP3 next to `run-app.mjs` as `excerpt20.mp3`, or point `FILE` at one.
A twenty-second excerpt is enough to exercise everything and takes ~2.5 minutes
on integrated graphics.

| variable      | default                  |                                                                                  |
| ------------- | ------------------------ | -------------------------------------------------------------------------------- |
| `FILE`        | `./excerpt20.mp3`        | audio to upload                                                                  |
| `ORIGIN`      | `http://localhost:$PORT` | set to the deployed URL to test production                                       |
| `PORT`        | `8100`                   |                                                                                  |
| `FRESH`       | unset                    | `1` wipes origin storage first, forcing a cold download                          |
| `HASH`        | `#debug`                 | `#` turns verbose ONNX Runtime logging off — it is slow                          |
| `PATIENCE_MS` | `1200000`                | how long to wait before giving up                                                |
| `PROFILE_DIR` | `./.browser-profile`     | persistent, so the 336 MB model downloads once                                   |
| `NO_COI`      | unset                    | on `serve.mjs`: drop the isolation headers, forcing single-threaded ONNX Runtime |

That last one is the cheapest way to test a thread-related theory: it changes
the thread count without rebuilding anything.

## What it records

Console, ONNX Runtime's verbose log, network **per worker target**, GPU adapter
details, and the DOM once a second. If nothing changes for 30 seconds it prints
a stall report: in-flight requests, per-worker `crossOriginIsolated` and
resource timing, and a live GPU acquisition test.

## Things that cost time to learn

- **Worker fetches never appear on the page session.** `Network.enable` has to
  be sent on each attached worker session. Until that was fixed the network
  picture looked complete and was missing every request that mattered.
- `Storage.clearDataForOrigin` fails unless the origin is already loaded, and
  it does not clear Chrome's HTTP disk cache for cross-origin responses — so a
  cleared OPFS can still be followed by a suspiciously fast "download".
- `DOM.enable` before `DOM.getDocument`.
- `innerText` reflects CSS `text-transform`, so text matching must be
  case-insensitive.
- Compare UI text with digits replaced by `#`; the elapsed clock ticks every
  second, so raw text always differs and a stall never looks like one.
- `#debug` persists in `localStorage`. Dropping the hash does not turn it off.
