# Every track is a sample pack

**Building a six-stem source separator that runs entirely in a browser tab.**

I am a fan of three things: electronic music, DJing with samples, and Web AI.
This is what happened when the third solved a problem I had with the first two.

The sample you want is almost always locked inside a finished record. A bassline
buried under a vocal. Four bars of piano that were never released on their own.
A kick that sits exactly right, welded to a hi-hat that does not. For years the
answer was an EQ, a filter, and a lot of hope.

Then source separation models got good, ONNX runtimes got fast, and WebGPU
turned a laptop into a machine that could actually run them. So I built
[Stemina](https://stemina.bpmtech.no): drop in a track, get six stems, cut out
the four bars you actually wanted. No server, no account, no upload. A couple of
years ago this needed a data centre. It now needs a browser tab.

This article is the build story — the decisions, the two bugs that cost the most,
and the three times I was certain of something until I measured it. Everything
here is checkable against the repository; where I quote a number, it came from a
run, not from an estimate.

---

## Contents

1. [What it actually does](#what-it-actually-does)
2. [The model, and the one constant you cannot change](#the-model-and-the-one-constant-you-cannot-change)
3. [Why the obvious library could not host it](#why-the-obvious-library-could-not-host-it)
4. [Writing the DSP, and proving it against PyTorch](#writing-the-dsp-and-proving-it-against-pytorch)
5. [Cross-origin isolation: what it gives you, what it quietly breaks](#cross-origin-isolation-what-it-gives-you-what-it-quietly-breaks)
6. [The bug that never threw](#the-bug-that-never-threw)
7. [Three things I was sure of](#three-things-i-was-sure-of)
8. [Making a four-minute wait honest](#making-a-four-minute-wait-honest)
9. [Wave two: cutting the sample out](#wave-two-cutting-the-sample-out)
10. [Testing something that only exists in a browser](#testing-something-that-only-exists-in-a-browser)
11. [What I would tell you before you start](#what-i-would-tell-you-before-you-start)

---

## What it actually does

You open an audio file. It never leaves the tab.

1. The file is decoded and resampled to 44.1 kHz stereo in a worker.
2. A 336 MB transformer is fetched once from Hugging Face and cached in the
   Origin Private File System. An interrupted download resumes where it stopped.
3. The track is cut into four-second segments. Each becomes a complex
   spectrogram, is masked by the model on the GPU, and is turned back into audio.
   Neighbouring segments are cross-faded.
4. Six stems come out — bass, drums, other, vocals, guitar, piano — which you can
   solo, mute, scrub, and export as WAV, FLAC, MP3, Opus, or one ZIP.
5. On a second bench you zoom into a stem, drag out a region, and cut it into its
   own file, with tapered edges snapped to zero crossings.

The whole thing is a folder of static files. There is no backend to run, and
therefore no backend to pay for, secure, or explain in a privacy policy.

---

## The model, and the one constant you cannot change

The model is [`elicwhite/bs-roformer-sw-6stem-onnx`](https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx),
an ONNX export of a BS-RoFormer checkpoint. BS-RoFormer is a band-split
transformer: it slices the spectrogram into frequency bands, runs attention
across time _and_ across bands, and emits a mask per stem. Two weight variants
exist — fp16 at 352,778,874 bytes and fp32 at 701,010,313 — sharing one graph.
fp16 is the default, because the audible difference is below the threshold of
hearing on most material and the download is half the size.

The export takes pre-computed STFT coefficients and returns post-masking
coefficients. It does not contain the transform. That single fact decides most of
the architecture: **the forward and inverse transforms are my problem**, in
JavaScript, and they have to match `torch.stft` exactly.

The graph's calling convention lives in one file, [`contract.ts`](../packages/separator/src/contract.ts),
because the DSP, the scheduler, and the UI all need to agree on it:

|        |                                                                      |
| ------ | -------------------------------------------------------------------- |
| input  | `spec_real`, `spec_imag`, each `[1, 2, 1025, 345]` float32           |
| output | `out_spec_real`, `out_spec_imag`, each `[1, 6, 2, 1025, 345]`        |
| audio  | 44.1 kHz, stereo                                                     |
| STFT   | nFft 2048, hop 512, periodic Hann, `center=true`, `normalized=false` |
| chunk  | **176,400 samples — exactly 4.0 seconds**                            |

That last line is the trap. ONNX reports the time dimension as dynamic, and
feeding a different length does not error. It produces confident, plausible,
completely wrong audio. BS-RoFormer caches its rotary positional embeddings by
sequence length, and the trace baked one in. So chunk size is not a tunable and
never can be; it is a contract value, sitting next to a comment explaining why,
so nobody — including me, six weeks later — tries to make it configurable to save
memory.

The second thing worth knowing: **the graph always emits all six stems.**
Letting someone deselect stems saves inverse transforms, memory, and encoding
time. It saves exactly zero GPU time. The interface says so, rather than offering
a checkbox that implies a speed-up that will not arrive.

---

## Why the obvious library could not host it

The brief started with a fair question: can this run on
[Transformers.js](https://github.com/huggingface/transformers.js)? It wraps ONNX
Runtime Web, resolves and caches Hugging Face models, has a WebGPU device
option, and gives you `pipeline()`. And if it could not host the model as-is,
could audio-to-audio separation be _contributed_ to it as a new task?

I read v3.8.1's source rather than its documentation, because this is the kind of
question where the two diverge. Five findings, each verified in the tree:

**1. Custom tasks cannot be registered.** `SUPPORTED_TASKS` in `src/pipelines.js`
is a module-local `Object.freeze({...})`. It is never exported, and there is no
registration hook. `pipeline()` throws `Unsupported pipeline` for anything not in
it. The PR that would add custom-pipeline registration is open and unmerged.

**2. There is no `audio-to-audio` task.** It is absent from the registry, and the
v4 README's task table lists it as explicitly unsupported.

**3. The model cannot be loaded as published.** `src/configs.js` fetches
`config.json` as a hard requirement; a bare ONNX export has none. Weight paths
are _constructed_ — `${subfolder}/${model_file_name}${dtypeSuffix}.onnx` — rather
than taken literally, and this repository's layout does not match that shape.
There is no public API for handing the library pre-fetched bytes: `env.customCache`
takes a Cache-like object, nothing takes a `Uint8Array`, and `ort.InferenceSession`
is never exposed.

**4. The spectrogram discards phase. This one is fatal.** `spectrogram()` in
`src/utils/audio.js` documents `power: null` as producing a complex spectrogram.
The implementation writes `re ** 2 + im ** 2` into the output in every branch.
Magnitude only. My model consumes real and imaginary parts as separate tensors
and returns masked complex spectra that have to be inverted back to audio.
Phase-sensitive separation cannot survive a transform that throws phase away.

**5. There is no inverse STFT.** No iSTFT, no Griffin–Lim, no reconstruction
utility of any kind. The library has never needed to turn a spectrogram back into
audio, so it cannot.

Finding 4 is the whole answer. The other four are recoverable with enough
patience; that one is a wall. **Transformers.js supplies none of the three things
this problem needs** — the task type, a phase-preserving forward transform, and an
inverse — while adding a model-resolution layer my model does not fit. It would
have been a wrapper to fight, not a foundation to stand on.

So the engine runs on `onnxruntime-web` directly. But **the ergonomics survive**,
deliberately:

```ts
const separator = await pipeline('audio-to-audio', undefined, {
  device: 'auto',
  dtype: 'fp16',
  progress_callback: (load) => console.log(load.message),
});

const { stems } = await separator.separate(audio, { overlap: 0.25 });
```

That snake_case `progress_callback` in an otherwise camelCase codebase is not an
oversight. It is a deliberate echo of the API this could one day be. The engine
ships as `@stemina/separator`, a framework-agnostic package with no React
dependency, and if Hugging Face ever ships a real `audio-to-audio` task with
complex spectrogram support, migrating means reimplementing one file. The
reasoning is written up as [ADR-0001](adr/0001-no-transformers-js.md), and what
an upstream contribution would actually require is [ADR-0002](adr/0002-upstream-audio-to-audio.md).

---

## Writing the DSP, and proving it against PyTorch

If you have to write the transforms yourself, the interesting question is how you
know they are right.

Round-tripping is not proof. A forward and inverse transform that are wrong in
exactly opposite ways will round-trip beautifully and still hand the model
garbage. What you need is an external reference.

The model's author published one: `reference.npz`, a PyTorch capture of a single
four-second chunk at every stage — `input_audio`, `spec_real`/`spec_imag`,
`out_spec_real`/`out_spec_imag`, `ref_audio`. Two links in that chain need no GPU
at all, and both are now tests:

- `input_audio` → my forward STFT → `spec_*`. **Correlation > 0.999999.** This is
  the test that proves the reflect padding for `center=true`, the window
  placement, and the scaling all match `torch.stft`, rather than merely agreeing
  with my own inverse.
- `out_spec_*` → my inverse STFT → `ref_audio`. For the `other` stem:
  **correlation 1.0000000, SDR 71 dB.**

And then the trap that cost an afternoon. `input_audio` is **Gaussian noise at
−40 dBFS**, not music. The model decides — entirely reasonably — that noise is not
a bass, a drum, a voice, a guitar, or a piano, routes essentially all of it into
`other` at −45 dBFS, and emits digital silence at **−120 to −136 dBFS** for the
other five. Correlating against those five compares float32 round-off with
float32 round-off and returns numbers like 0.06, which look like catastrophic
failure and mean nothing at all.

So the test gates correlation and SDR on the reference stem carrying more than
−80 dBFS of energy, and applies an absolute bound — one 16-bit LSB, 1/32768 — to
every stem including the silent ones. If you ever find yourself debugging a
correlation failure on a separation stem, **check the level first.**

One more, for anyone writing a `.npy` reader: NumPy pads its header to a multiple
of 16, so the data almost never starts on a 4-byte boundary of the parent buffer.
A zero-copy `Float32Array` view throws. Slice instead.

The middle link — `spec_*` → the graph → `out_spec_*` — needs the weights and a GPU,
and remains the one part of the chain I verify by ear.

### The parts that only break at boundaries

Three of the five findings from a design review were in code that is correct when
it runs once and wrong when it runs repeatedly. None of them fails a typecheck.
None fails a single-buffer test.

- **Resampling** reset its read phase for every decoded buffer, putting a step
  into the signal at every boundary and losing a fraction of a sample of length
  each time. It now carries the global position and the previous buffer's last
  sample. The test asserts the property that actually matters: _the output must
  not depend on how the input was divided up._ (A ramp test here needs a
  **relative** tolerance — float32 carries about seven digits, so differencing
  neighbouring values of a large ramp measures quantisation, not the resampler.)
- **ZIP export** buffered every entry in memory: about **7.6 GB** for thirty
  minutes of six stems as WAV. `createZip` now takes an `AsyncIterable<ZipEntry>`
  and flushes to `Blob`s every 8 MB, so each stem is encoded only when the
  archive is ready for it.
- **OPFS session directories** leaked one per run, because nothing disposed the
  previous sink.

---

## Cross-origin isolation: what it gives you, what it quietly breaks

Multi-threaded WebAssembly needs `SharedArrayBuffer`, which browsers only hand to
cross-origin-isolated documents. Isolation costs two response headers:

```http
Cross-Origin-Opener-Policy:   same-origin
Cross-Origin-Embedder-Policy: require-corp
```

On the WebAssembly fallback path, that is the difference between one core and
eight — for a model this size, the difference between "slow" and "unusable".

**What I expected to break, and didn't.** `require-corp` normally blocks
cross-origin subresources that do not opt in with `Cross-Origin-Resource-Policy`.
The entire design depends on fetching 336 MB from `huggingface.co`. If isolation
broke that, I would have had to choose between threads and the model.

It does not, and this is worth knowing precisely because it looks like it should.
The Fetch standard's CORP check runs for **`no-cors`** requests. A request in
`cors` mode — the default for `fetch()` — that passes the normal CORS check is not
subject to it, because a CORS success is already a stronger statement of consent
than CORP provides. Hugging Face's CDN sends `Access-Control-Allow-Origin: *` and
no CORP header at all, plus `Accept-Ranges: bytes`, which is what makes resumable
downloads possible. Plain `fetch()`. No proxy, no workaround.

**What did break: Google Fonts.** Stylesheet and font requests from the CDN are
`no-cors`, and `require-corp` blocks them dead. Fonts are now self-hosted through
`@fontsource/*` npm packages, imported in `main.tsx` with a comment explaining
why, because this is exactly the kind of thing a future tidy-up "simplifies" back
into a `<link>` tag.

**And it decided the host.** GitHub Pages cannot set custom response headers at
all, so it cannot produce a cross-origin-isolated document, so it cannot run
multi-threaded WebAssembly. That one limitation is why this is on Azure Static
Web Apps.

Isolation is not treated as a prerequisite. Without it, WebAssembly runs
single-threaded and the readiness panel says so, in those words.

### The 200 that proves nothing

Static Web Apps answers **any** path not listed in `navigationFallback.exclude`
with `index.html` and a 200.

A missing exclusion does not 404. It serves an HTML page to whoever asked for
`robots.txt`, at a plausible length, and looks completely fine in a browser.
Before the `/ort/*` exclusion existed, a `HEAD` of the runtime glue returned 200
while serving an 817-byte HTML document — which the runtime would then have tried
to execute.

**Check the content type or the length. Never the status alone.** There is now a
build guard that asserts every discovery file exists in `dist/` and is excluded,
and a separate script that fetches each one from a deployed origin and checks the
_bytes_ — PNG signatures, the ICO header, the social card's actual pixel
dimensions, valid JSON in the manifest.

---

## The bug that never threw

This one cost the most, so it gets the most space.

The report: _"Preparing the model for your GPU", with a sweeping progress bar,
for ever._ Nothing moved. Cancel did not work either. Reported twice.

`InferenceSession.create()` returned a promise that **never settled**. Not slowly
— never. Idle worker, healthy GPU, no CPU load, no error, no timeout, nothing in
the console.

Here is the cause. ONNX Runtime's Emscripten build starts its WebAssembly thread
pool like this:

```js
new Worker(new URL(import.meta.url), { type: 'module' });
```

`import.meta.url` is meant to be ORT's own glue module. But the default import
condition of `onnxruntime-web` resolves to `dist/ort.bundle.min.mjs` — the
_bundler_ build, which has the Emscripten glue **embedded** — and Rollup then
inlined that into `dist/assets/engine.worker-*.js`.

So `import.meta.url` became **my worker**. Every pthread re-executed the
application worker instead of the runtime. None of them ever reported ready.
Session creation waited on all of them, for ever.

The giveaway, once I could finally see it, was seven identical fetches of the
worker's own script.

### Why it hid for so long

It needs `numThreads > 1`, which needs `SharedArrayBuffer`, which needs
cross-origin isolation. So it reproduces **only in a production build served with
COOP/COEP**:

| where                          | outcome            | why                                                         |
| ------------------------------ | ------------------ | ----------------------------------------------------------- |
| dev server                     | fine               | Vite does not bundle; `import.meta.url` still points at ORT |
| unit tests                     | fine               | no browser, no threads                                      |
| isolated ORT probe page        | fine               | nothing bundled ORT                                         |
| **production build, isolated** | **hangs for ever** | bundled glue + more than one thread                         |

Cross-origin isolation gave me threads. The threads found a packaging bug that
had been sitting there the whole time, invisible.

Dropping COOP/COEP forces one thread, and the session then creates in about
twelve seconds. That is how causation was finally established — a `NO_COI=1`
switch in the local test server that drops the isolation headers, so I could test
thread-related theories without rebuilding.

### The fix, and the guard

```ts
// vite.config.ts
resolve: {
  conditions: ['onnxruntime-web-use-extern-wasm', 'module', 'browser', ...],
}
```

That resolves to `ort.min.mjs`, which `await import()`s its glue from
`env.wasm.wasmPaths` — so pthreads spawn from ORT's own file, as intended. A small
Vite plugin copies exactly two files out of `node_modules` into
`dist/ort/<version>/`: `ort-wasm-simd-threaded.jsep.mjs` (4 KB) and its `.wasm`
(26.8 MB). One glue/binary pair serves both the WebGPU and the plain WebAssembly
execution providers.

**Every source file still reads correctly when this bug is present.** Only a check
on the _built output_ can catch it. So `scripts/check-isolation.mjs` fails the
build if a `.wasm` lands in `dist/assets`, or if the string
`new URL(import.meta.url)` appears in any `dist/assets/*worker*.js`. It has been
negative-tested: plant that string in a worker file and it exits 1. It runs in
`npm run verify`, not only in CI.

There is a note in the contributor guide asking future me not to "simplify" the
asset copying away, because a previous session did exactly that — citing 93 MB of
unused runtime variants and the risk of wrapper/binary version skew, both true of
copying the whole directory and neither true of copying two version-stamped files.
That removal is what introduced this hang.

### A hang has two shapes

The worker emits a heartbeat every second. What it means depends on which failure
you have, and this is the fastest triage available:

- **Heartbeat stops** → the worker's event loop is blocked inside a synchronous
  call. Note that a `setInterval` _inside_ the worker cannot fire either, so
  elapsed time has to be measured on the main thread.
- **Heartbeat continues, nothing else happens** → the worker is awaiting something
  that will never arrive. This was the pthread deadlock. The event loop is
  perfectly free, which is exactly why it looks so calm.

Either way, a `cancel` message may go unread — which is why cancelling used to
hang as badly as loading did. An `AbortSignal` cannot be structured-cloned, so a
signal held on the main thread cannot reach the code doing the work; `signal` was
declared in the options type and then silently dropped, meaning cancel did nothing
at all during a 700 MB download. The fix is a `cancel` message in the worker
protocol, and a `worker.terminate()` on the abort path, because terminate is the
only thing that stops a worker in the first state.

---

## Three things I was sure of

### 1. Graph optimisation should be left on

ONNX Runtime defaults `graphOptimizationLevel` to `'all'`, and that is obviously
right: let the runtime fuse operators and constant-fold. I had even written a note
blaming the hang above on having it set to `'disabled'`.

The note was wrong. Measured on the reporting machine — Intel Iris Xe, gen-12lp,
Chrome 150, ORT 1.27.0, fp16:

| level          | `create()`       | one 4 s segment |
| -------------- | ---------------- | --------------- |
| `all`          | 8109–8560 ms     | ~20000 ms       |
| `extended`     | 4561 ms          | —               |
| `basic`        | 5510 ms          | —               |
| **`disabled`** | **2628–3031 ms** | **~17600 ms**   |

Disabling optimisation is three times faster to start and about 12% faster per
segment. In hindsight it is obvious: **the graph was exported for this provider.**
There is nothing left for the optimiser to fuse, so its rewrites cost time both up
front and on every run, and buy nothing.

Threads, meanwhile, help creation a great deal (about 12 s at seven threads
against about 76 s at one) and inference almost not at all (394 s against 411 s
end-to-end), because all 6,627 nodes are placed on the WebGPU execution provider.

### 2. A warm-up run would move the shader compilation somewhere visible

WebGPU defers shader compilation to first dispatch, so a warm-up run on silence
should pull that cost forward into a phase where the interface can explain it.
Sound reasoning. On the real device it cost **about 115 seconds of pure waiting**
before the first segment and bought back nothing measurable.

`warmUp()` still exists, because it does force the execution-provider fallback to
fire early, which is useful when debugging exactly that. It is now behind
`options.warmup === true`.

### 3. The clicks were my crossfade

This is the one I would most like to have back.

Solo a bass stem and you may hear faint ticks, in time with the drums. I was
certain: my segment stitching. A four-second chunk boundary every four seconds,
ticks that sound periodic — of course it is the seam. I went at the crossfade for
a long time.

Then I measured it. I detected the forty most prominent clicks in a bass stem and
asked what else was happening at those instants:

| stem  | clicks landing on a top-1% drum onset | expected by chance |
| ----- | ------------------------------------- | ------------------ |
| bass  | 10 / 40                               | 0.4                |
| piano | 21 / 40                               | 0.4                |

Twenty-five and fifty-three times the chance rate. And the mixture itself shows no
onset there at all — a kick inside a dense mix is unremarkable — so the click is not
something the file already had.

**A tick is a drum hit the model filed under the wrong instrument.** The model
heard a transient, split it, and gave a share of it to an instrument that was not
playing it. Nothing downstream can take that back out, because by the time it
reaches me it is not an artefact sitting on top of the signal. It _is_ the signal.

Which explains where it sits: ninety-five per cent of a click's energy is **below
500 Hz**. It is a kick drum, occupying exactly the range the bass is there for.
There is no band you can remove that contains the tick and not the instrument.

I built and measured every plausible repair anyway, against real separations of
the same track. The numbers are A-weighted click prominence — how far a click
stands above its own surroundings, to the ear:

| change                                   | effect on clicks       | verdict                               |
| ---------------------------------------- | ---------------------- | ------------------------------------- |
| Low-pass at 3 kHz, where a bass is empty | −1.2 dB                | the tick is below 500 Hz              |
| Low-pass at 1 kHz                        | −3.2 dB                | dulls the instrument to buy 3 dB      |
| Segment overlap 25% → 50%                | 0 dB at p99            | ~1 dB off the hiss, nothing off ticks |
| Crossfade shape (raised cosine vs Tukey) | ≤ 0.10 dB              | already within 0.03 dB of optimal     |
| Mask sharpening (α-Wiener, α = 2)        | −5.7 dB, but 11 dB SDR | musical noise; far worse overall      |

My crossfade — the thing I was sure was the problem — was **within 0.10 dB of the
best shape available**. The entire theoretical headroom from all stitching
improvements combined is 0.48 dB, and the crossfade already achieved 0.45 dB of
it. Raising the overlap makes the model look at each moment twice; it reaches the
same conclusion twice, because it is a judgement, not a random error.

So Stemina ships **no de-clicker**, and that is a decision rather than an
omission. Every stage after the model is reconstruction; every coefficient is
fixed; none depends on the content. What the graph emits is what you download, to
within −120 dBFS at the exact geometry the app ships.

The honest advice is in [Ticks and hiss](audio-artifacts.md) instead: play the
stems together and the drums stem covers the click exactly, because it is a
drum. Start from the best source you have. And where a single click is ruining a
take, cut it out on the slice bench — which is the surgical version, and the only
one that knows which click you meant.

---

## Making a four-minute wait honest

Separation takes minutes. The model start alone takes ten to forty seconds the
first time on a device, and cannot report progress while it happens, because it
is one synchronous handoff of a 336 MB graph.

An indeterminate spinner for four minutes is indistinguishable from a crash. What
the interface shows instead:

- **How long the current step has been running**, and how long since the engine
  last said anything. Those are two different numbers and the difference is the
  diagnosis.
- **A tape of every step, timed** — including the _silences_. Any gap of 1.5
  seconds or more is drawn as a dashed "no reply" rule, and the still-open gap at
  the bottom ticks live. A console cannot show you that. The gap is the whole
  story, and it needs to be a shape rather than a missing line.
- **Copy log**, which puts the whole record on the clipboard with browser and
  device details attached. There is no server to send it to, so that clipboard is
  the bug report.
- After ninety seconds, a plain statement that this is longer than expected, and a
  **Switch to WebAssembly** button. After three minutes it switches by itself,
  because a backend that has gone quiet is not going to answer. `createSession()`
  enforces a 180-second deadline on `create()` for the same reason: a backend that
  stopped answering should be indistinguishable, to the caller, from one that
  failed.

One WebGPU note worth passing on: **read `ort.env.webgpu.device`, never set it.**
The setter accepts a `GPUDevice`, but a device you request yourself carries
default limits — a 128 MB `maxStorageBufferBindingSize` — and may lack `shader-f16`,
which silently cripples the runtime. The getter returns a promise for the device
once a session exists, which is enough to attach `uncapturederror` and
`device.lost`. A lost device throws **nothing**; queued work simply never
completes, which from outside is indistinguishable from a slow compile.

Before creating a WebGPU session, the app sets
`ort.env.webgpu.powerPreference` to `high-performance`. This asks the browser
for its preferred performance adapter; it does not select a specific device.
Chrome and Edge on Windows may still expose an integrated GPU. The Windows
workarounds and verification steps are in the
[troubleshooting guide](troubleshooting.md).

---

## Wave two: cutting the sample out

Separating a track is only half the point. The sample you wanted was four bars.

The slice bench is a second screen on the same session: zoom into one stem, drag
out a region, cut. Two decisions carry it.

**A cut is a region, never audio.** A sample in the bin is
`{ stemIndex, region, fadeMs }` — about a hundred bytes. Audio is materialised on
demand and thrown away after encoding. Twenty ten-second stereo cuts held as
`Float32Array` would be 70 MB kept alive for nothing, and discarded on reload
anyway.

That only works because the sink grew a `readRange(stem, channel, start, end)`.
`read()` returns a whole channel — 53 MB for a five-minute stem — so every zoom and
every cut would otherwise have paged the entire track. Both sink implementations
must return **a fresh array the caller owns**, because the slice reader fades in
place and handing back a `subarray` view would taper the stored stem.

**Edges are tapered and snapped.** Cutting mid-waveform leaves a step, and a step
is a click — a real one this time, one I did cause. Both ends get a raised-cosine
taper, `0.5 − 0.5·cos(π·t)`, rather than linear: its slope is zero at both ends, so
it removes the discontinuity in the derivative as well as in the signal. Linear is
still faintly audible on bass. Boundaries then snap to the nearest zero crossing
on `pointerup` — only on release, because a boundary that jumps while you are
dragging it is impossible to aim.

A test-fixture detail that cost a debug cycle: `Math.sin(Math.PI)` is
`1.2246e-16`, not zero. A sine's "zeros" still carry a sign, so the crossing lands
one sample later than the arithmetic suggests. The test uses a sawtooth that
crosses zero exactly.

---

## Testing something that only exists in a browser

The hardest bug in this project lived in the interaction between a bundler, a
worker, a thread pool, and a response header. No unit test can see any of those.

So there is a browser harness, and it has **no dependencies at all**. Node 22 has
a global `WebSocket`, so the Chrome DevTools Protocol needs nothing installed.
Launch Chrome with `--remote-debugging-port` and a _persistent_ `--user-data-dir`,
read the `webSocketDebuggerUrl` from `/json/version`, and drive it with
`Runtime.evaluate`, `DOM.*`, and `Network.*`. That is the whole thing — three small
files.

Things that cost time to discover:

- **Worker fetches never appear on the page session.** `Network.enable` has to be
  sent on each attached worker session. Until that was done, the network picture
  looked complete and was missing every request that mattered — including the seven
  identical worker fetches that gave the deadlock away.
- `Storage.clearDataForOrigin` does not purge Chrome's HTTP disk cache for
  cross-origin responses, so clearing OPFS and reloading still yields a suspiciously
  fast "download".
- Compare interface text with digits replaced by `#` when detecting a stall. The
  elapsed clock ticks every second, so raw text always differs and nothing ever
  looks stuck.
- `innerText` reflects CSS `text-transform`. The studio's uppercase styling changes
  the text a matcher sees.

The same harness answers the phone question. `Emulation.setDeviceMetricsOverride`
plus touch emulation plus a user-agent override, at five real device metrics,
walking every element for one that overflows its viewport.

That found a genuine defect that a screenshot hides: a sample-bin row measuring
420 px inside a 375 px screen, where the container clipped rather than scrolled,
so the Save and delete buttons were **unreachable** rather than merely off-screen.
`document.scrollWidth` reported the page as perfectly fine. **A layout audit has to
walk elements; the document-level measurement lies whenever an ancestor has
`overflow: hidden`.**

And one emulation trap worth the whole exercise: `Emulation.setUserAgentOverride`
must carry `userAgentMetadata`, or `navigator.userAgentData.mobile` stays `false`,
the app correctly concludes it is not looking at a phone, the phone-only interface
never renders, and your emulation silently tests nothing.

**Does it run on a phone?** The interface does, from 375 px up. The separation is
another matter, and the app now says so rather than showing a handheld the same
unqualified "Ready to run" a workstation gets. A flagship will likely start;
finishing a full track is doubtful. The slowest machine profiled takes 17.6
seconds per four-second segment, and that laptop is roughly the _ceiling_ of a
phone GPU, with less memory bandwidth and no fan. A four-minute track is sixty
segments. On iOS, 336 MB sits against a roughly 1 GB origin quota with seven-day
eviction. It is cautioned, never blocked — the engine cannot know a given phone
will fail, and refusing one that would have worked is the worse error.

---

## What I would tell you before you start

**Read the library's source, not its documentation.** The `power: null` option
that discards phase is documented as doing the opposite. One afternoon in
`src/utils/audio.js` saved weeks of building on a foundation that could not hold.

**A production build is a different program.** Every source file in this
repository read correctly while the worst bug in it was live. Bundling changed
what `import.meta.url` meant. If your app depends on module identity, worker
boot, or file layout, the only meaningful test runs against `dist/`.

**Guard the things that fail silently.** Config keys no compiler reads. Response
headers. A host that answers 200 for files that do not exist. Every one of those
degrades without an error, and the only defence is an assertion on the built
output, in the same command you already run.

**Measure before you believe yourself.** I was wrong three times here, and each
time I was wrong _confidently_ and _for good reasons_. Graph optimisation should
help. A warm-up should move a cost. Periodic ticks should be a periodic seam. All
three are sound reasoning, and all three were reversed by an afternoon with a
stopwatch and a script.

**And separate the artefact from the judgement.** The clicks were the most useful
thing I learned. A drum hit filed under "bass" is not noise added to a clean
signal; it is the model's honest opinion, at 46-millisecond resolution, that some
of that transient belonged there. That distinction decides whether you write a
de-clicker or write a paragraph explaining why you did not. I wrote the paragraph.

---

A couple of years ago, all of this would have required a data centre. Now it takes
a laptop and a browser tab, and the audio never leaves the room. That gap — not
any one model — is the story of Web AI.

**[stemina.bpmtech.no](https://stemina.bpmtech.no)**

---

### Further reading in this repository

- [ADR-0001](adr/0001-no-transformers-js.md) — why not Transformers.js
- [ADR-0002](adr/0002-upstream-audio-to-audio.md) — what an upstream `audio-to-audio` task would need
- [ADR-0003](adr/0003-original-implementation.md) — the originality boundary against the reference implementation
- [ADR-0004](adr/0004-cross-origin-isolation.md) — cross-origin isolation, and what it costs
- [ADR-0005](adr/0005-no-analytics.md) — the original no-analytics decision, since superseded by [opt-in usage counts](adr/0009-opt-in-usage-counts.md) and then by [consent where the law requires it](adr/0010-legal-basis-for-usage-counts.md)
- [ADR-0006](adr/0006-opfs-for-model-weights.md) — why the model lives in OPFS rather than Cache Storage
- [`.github/copilot-instructions.md`](../.github/copilot-instructions.md) — every gotcha that cost time
