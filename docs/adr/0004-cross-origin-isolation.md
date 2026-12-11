# ADR-004 — Cross-origin isolation, and the model fetch that survives it

**Status:** Accepted
**Date:** 2026-02

## Context

Multi-threaded WebAssembly needs `SharedArrayBuffer`, which browsers only expose
to cross-origin-isolated documents. Isolation requires two response headers:

```
Cross-Origin-Opener-Policy:   same-origin
Cross-Origin-Embedder-Policy: require-corp
```

On the WebAssembly fallback path this is the difference between using one core
and using eight — which, for a model of this size, is the difference between
"slow" and "unusable".

The apparent problem: `require-corp` normally blocks cross-origin subresources
that do not opt in with `Cross-Origin-Resource-Policy`. Stemina's whole design
depends on fetching a 336 MB model from `huggingface.co`. If isolation broke
that fetch, we would have to choose between threads and the model.

## Investigation

The concern turns out not to apply, and this was confirmed two ways.

**By specification.** The Fetch standard's cross-origin-resource-policy check
runs for `no-cors` requests. A request made in `cors` mode — the default for
`fetch()` — that passes the normal CORS check is not subject to it. A CORS
success is already a stronger statement of consent than CORP provides.

**By inspection.** A `HEAD` against the model file on Hugging Face's CDN
returns:

```
Access-Control-Allow-Origin: *
Accept-Ranges: bytes
```

with no `Cross-Origin-Resource-Policy` header at all. The `Accept-Ranges` line
is a bonus: it is what makes resumable downloads possible.

## Decision

**Serve the application cross-origin isolated**, with `COOP: same-origin` and
`COEP: require-corp` set as global headers in `staticwebapp.config.json`.

**Fetch the model with a plain `fetch()`** in default CORS mode. No proxy, no
`no-cors`, no workaround.

**Self-host the ONNX Runtime WebAssembly binaries** at `/ort/`, copied out of
`node_modules` at build time. Same-origin assets are immune to COEP by
construction, cannot skew from the JavaScript that loads them, and mean the
bytes that execute are the bytes that were reviewed.

**Never hard-fail on missing isolation.** `crossOriginIsolated` is treated as a
capability, not a prerequisite. Without it, the WebAssembly execution provider
runs single-threaded and the readiness panel says so, in those words.

## Consequences

**This is why the app is hosted on Azure Static Web Apps.** GitHub Pages cannot
set custom response headers at all, so it cannot produce a cross-origin-isolated
document, so it cannot run multi-threaded WebAssembly. That single limitation
decided the hosting platform.

**Third-party embeds become harder.** Any future cross-origin image, font or
script must send `Cross-Origin-Resource-Policy: cross-origin` or be served from
our own origin. Stemina has no third-party embeds today. Product analytics use
a bundled, same-origin SDK that posts events to a proxy
([ADR-0011](0011-product-analytics-with-posthog.md)), so they add no
cross-origin script.

**Safari needs watching.** `COEP: credentialless` — the usual escape hatch — is
not supported there. The documented fallback is the one already built: degrade
to single-threaded WebAssembly and be explicit about it in the readiness panel.

**Development matches production.** The Vite dev and preview servers set the
same two headers, so isolation-dependent behaviour is exercised locally rather
than discovered after deployment.
