- ALWAYS update this instructions file if you found any gotchas, solutions, needed clarifications while running development session - to make sure next time you will not waste time on the same issues
- After every operation send email report on what was done to salnikov@gmail.com
- Host on Azure using free tiers of either Azure Static Webapps or Azure Container Apps
- In case of internet connection failure, try again in 5 minutes
- If possible, use JavaScript based frameworks and libraries both for frontend and backend

---

# Stemina — project notes

Purely client-side browser app. An MP3 goes in, six separated stems come out,
and nothing is uploaded. React 19 + Vite 7 + TypeScript strict, ONNX Runtime
Web on WebGPU with a WASM fallback, deployed to Azure Static Web Apps.

## Commands that work

```
npm run dev          # vite, with the isolation headers the app needs
npm run build        # typecheck + vite build
npm run typecheck    # both tsconfig projects, --noEmit
npx eslint .         # lint (there is no npm script alias)
npx vitest run       # 67 tests: DSP, scheduler, and app render smoke tests
node scripts/check-isolation.mjs   # post-build assertion, runs in CI
```

### Themes

- Theme preference is stored as `stemina-theme` with `system` as the default.
- `index.html` applies the stored/system theme before React mounts to avoid a
  flash; `ThemeController` keeps the document and browser chrome synchronized.
- The jsdom smoke suite imports stores before its `matchMedia` stub is
  installed, so system-theme detection must guard for an unavailable API.
- Theme contrast needs separate foreground tokens for primary and danger hover
  states. Reusing `--ink` or `--bone` across light and dark surfaces can pass
  visually in the dark theme while failing WCAG in the light theme.
- Beat guides are drawn on both Mix and Slice screens. Keep them on the shared
  `--beat-line` token; a hardcoded light rgba color disappears on light
  surfaces.

### Export formats

- Browser WebCodecs implementations do not provide reliable MP3 or FLAC
  encoders. The app intentionally offers only WAV exports rather than showing
  buttons that fail in normal browsers.
- An Ableton `.als` file is gzip-compressed XML, not a ZIP archive. A portable
  Ableton download is a ZIP containing the project folder, the `.als` set, and
  its WAV files under `Samples/Imported/`; the set references those files with
  project-relative paths.
- **Do not synthesize a minimal `.als` from a handful of observed tags.** Live
  12.2.7 crashed while opening the first hand-built set even though its XML was
  well-formed. The format carries a large graph of required track, sequencer,
  mixer, main-track and pointee state that is not described by Ableton's public
  export documentation. `abletonProject.ts` now starts from the complete
  Live-authored 12.0.25 fixture in `abletonLive12Template.xml`, clones its audio
  track and arrangement clip, and allocates fresh global pointee ids. Keep the
  template, its Live 12 version header, and the `MainTrack` vocabulary together.
- **Clone, never synthesize.** Three successive Live 12 rejections came from the
  same mistake: deleting or inventing parts of the Live-authored fixture.
  `abletonProject.ts` follows the approach of `webmaxru/stems2als` (the Python
  reference CLI) — keep everything the template provides and rewrite only
  values. Concretely, and each of these was a separate "corrupt set" dialog:
  - **Every cloned `*Target` needs a fresh global ID.** The specialised targets
    (`VolumeModulationTarget`, `TransientEnvelopeModulationTarget`, …) share the
    pointee namespace with `AutomationTarget`, `ModulationTarget` and `Pointee`,
    and a repeat is reported as “non-unique Pointee IDs”. Other `Id=`
    attributes (`ClipSlot`, `WarpMarker`, `Scene`, …) legitimately repeat — do
    not “fix” those.
  - **Keep the template's `ReturnTrack`s.** A track carries one
    `TrackSendHolder` per return track; dropping the returns gives “Track has
    more send knobs than set has return tracks”. Insert the stem tracks _before_
    the returns inside `<Tracks>` rather than replacing the collection.
  - **Keep the full `ClipSlotList`.** Live wants one clip slot per scene on
    every track, in both the main and the freeze sequencer. The template's slots
    are already empty, so they can be cloned verbatim.
  - **Clone the template's own `AudioClip`.** A hand-written clip that invents
    elements Live's schema does not know (`SamplesToAutoWarp`, `SourceHint`,
    `IsInKey`, `ScaleInformation`) is rejected. Clear `SourceContext`, set
    `RelativePathType` to `1` for a project-relative sample, and write the loop
    region in **seconds** while `CurrentStart`/`CurrentEnd` stay in **beats**
    (the clip is unwarped).
- Vocals lead the Ableton arrangement; the remaining stems keep the engine's
  fixed order. `arrangementOrder()` in `abletonProject.ts` owns that.
- The Ableton export detects BPM from the decoded source immediately before
  building the set and writes that tempo into the Live Set. It also appends the
  original decoded stereo track as the final arrangement track, marked
  `original`/`muted`; this track must be encoded after the stems and must not
  be sorted ahead of them.

## Gotchas found the hard way

### Footer attribution links

- Validate footer destinations with a normal `GET`, not only `HEAD`: Hugging Face
  may reject `HEAD` for a page that is otherwise reachable. The original
  `jarredou/BS-ROFO-SW-Fixed` page currently returns an authentication response,
  so the footer points to the public checkpoint configuration mirror instead.

### The about page

- The app's `/about` page is a pathname route served by Static Web Apps' SPA
  fallback. The rail's About control must navigate to `/about`; the old
  `#about` scroll target no longer exists after the detailed information moved
  out of the landing-page footer.
- The model notice must distinguish MIT-licensed code from the pretrained
  weights. The Hugging Face card explicitly says the weights were rehosted
  without a stated licence, so the About page must not call the complete model
  MIT-licensed or imply that hosting grants redistribution rights.

### The model

- **The 176,400-sample trace length is rigid.** BS-RoFormer caches rotary
  embeddings by sequence length. Feeding a different `T` does not error — it
  silently produces wrong audio. Chunk size is not a tunable.
- **The graph always emits all six stems.** Letting someone deselect stems
  saves iSTFT, memory and encode time; it saves _no_ GPU time. The UI says so
  rather than implying a speed-up that will not happen.
- Stem order is fixed by the export: `bass, drums, other, vocals, guitar,
piano`. Display order is a separate concern — `src/ui/stems.ts` owns it, leads
  with vocals, and exposes `orderForDisplay()`. Reorder **presentation only**:
  `StemResult.index` is positional within the sink, and `SliceStage` ties
  `raw.lanes[index]` to the array position, so the engine array must not be
  resorted in place.
- Inputs are `spec_real`/`spec_imag` `[1, 2, 1025, 345]` float32; outputs are
  `[1, 6, 2, 1025, 345]`. 44.1 kHz stereo, nFft 2048, hop 512, hann,
  `center=true`, `normalized=false`.
- **The signal path is `decode → resample → STFT → graph → iSTFT →
raised-cosine crossfade → sink → encode`, and nothing in it repairs the
  audio.** Every stage after the graph is reconstruction, with fixed
  coefficients and no dependence on content: no de-clicker, no de-noiser, no
  filtering, no normalisation, no dither. That is a decision, not an omission —
  a de-clicker was built to passing tests and then deleted; see "Clicks in
  exported stems" below before adding one. The chain round-trips to −120 dBFS
  at the production geometry (`test/geometry.test.ts`).

### Transformers.js cannot host this model (ADR-0001)

Verified against v3.8.1 source, not guessed:

- `SUPPORTED_TASKS` is a module-local frozen object, so a custom task cannot be
  registered from outside; the PR that would allow it is unmerged.
- There is no `audio-to-audio` task and no iSTFT anywhere in the library.
- **`spectrogram()` discards phase** — it writes `re**2 + im**2` into its output
  even when `power: null`. That alone makes phase-sensitive separation
  impossible. This is the blocker; everything else is secondary.
- `config.json` is fetched as a hard requirement and weight paths are
  constructed, so a bare `.onnx` repo cannot be loaded.

Use `onnxruntime-web` directly. The engine exposes a Transformers.js-shaped
facade (`pipeline('audio-to-audio', …)`, `progress_callback`) so the ergonomics
survive even though the library does not.

### Cross-origin isolation (ADR-0004)

- `COOP: same-origin` + `COEP: require-corp` are required for SharedArrayBuffer,
  which is what gives ORT more than one WASM thread.
- `require-corp` does **not** block the Hugging Face weight download. The CORP
  check applies only to `no-cors` requests; the HF CDN sends
  `Access-Control-Allow-Origin: *` and supports range requests.
- **`require-corp` _does_ block Google Fonts.** Stylesheet and font requests
  from the CDN are `no-cors` and fail. Fonts are self-hosted through
  `@fontsource/*` npm packages, imported in `main.tsx`. Do not "simplify" this
  back to a `<link>` tag.
- The headers must exist in three places or local and production diverge:
  `vite.config.ts` `server.headers`, the same for `preview`, and
  `public/staticwebapp.config.json` `globalHeaders`. `scripts/check-isolation.mjs`
  asserts the third one after every build.
- This is why the app is on Azure Static Web Apps and not GitHub Pages: Pages
  cannot set response headers.
- **A 200 from Static Web Apps proves nothing on its own.** Any path not in
  `navigationFallback.exclude` is answered with `index.html` — status 200,
  `Content-Type: text/html`. Before the `/ort/*` exclusion was added, a HEAD of
  `/ort/1.27.0/…jsep.mjs` returned 200 while serving an 817-byte HTML document,
  which the runtime would then try to execute. Check the **content type or
  length**, never the status alone.

### ONNX Runtime Web packaging

- The bare `onnxruntime-web` import resolves to `dist/ort.bundle.min.mjs`, the
  _bundler_ build, which inlines its own Emscripten glue. **Never use it here.**
  Inlining that glue into a worker makes Emscripten spawn pthreads from _our_
  worker and deadlocks session creation — see "The real cause" below for the
  full account. `vite.config.ts` sets
  `resolve.conditions: ['onnxruntime-web-use-extern-wasm', …]` to get
  `ort.min.mjs`, which loads the glue as a separate file.
- **`env.wasm.wasmPaths` must stay set**, to `${BASE_URL}ort/${version}/`. An
  earlier version removed it, arguing that self-hosting shipped 93 MB of unused
  variants and risked wrapper/binary version skew. Both are true of copying the
  whole directory and neither is true of the `ortRuntimeAssets()` plugin, which
  copies exactly two files into a version-stamped path.
- Only one glue/binary pair is needed: `ort-wasm-simd-threaded.jsep.{mjs,wasm}`
  serves both the WebGPU and the plain WASM execution providers.
- `ortEnv.ts` exports `verifyOrtAssets()`, which HEADs the glue before the
  weights are fetched. A missing runtime is then a clear message at second one
  rather than an opaque "no available backend" three minutes in.
- `optimizeDeps.exclude: ['onnxruntime-web']` is load-bearing: esbuild
  pre-bundling mangles the dynamic wasm and worker URL resolution.
- Dev needs the same files: the plugin also serves `/ort/<version>/*` as
  middleware, since `node_modules` is not on the served root.

### TypeScript

- **`tsc -b` with project references fails as `TS6310`** when the base config
  sets `noEmit: true` and a referenced project sets `composite: true`. The fix
  is not to fight it: drop `composite`/`references` entirely, add a `paths`
  mapping for `@stemina/separator`, and run `tsc -p … --noEmit` per project.
- `exactOptionalPropertyTypes` forbids `{ headers: undefined }` in a
  `RequestInit`. Build the object conditionally.
- TS 5.7+ makes typed arrays generic over their buffer. `AudioBuffer.copyToChannel`
  demands `Float32Array<ArrayBuffer>` and rejects a plain `Float32Array` (which
  widens to `ArrayBufferLike`). `buffer.getChannelData(n).set(data)` does the
  same job with no cast.
- lib.dom is missing `createSyncAccessHandle` and async directory iteration;
  ambient declarations live in `packages/separator/src/filesystem.d.ts`.
- `@webgpu/types` is a separate install. `noUncheckedIndexedAccess` is
  deliberately off — the DSP code indexes hot loops constantly.

### React

- `react-hooks/refs` rejects writing a ref during render. The pattern for
  feeding a `requestAnimationFrame` loop without re-rendering is a `useEffect`
  with **no dependency array**, which runs after every commit.

### Testing a browser-only app

- **There is browser automation** — the previous note here said otherwise and
  was wrong. See "Driving real Chrome" below. Use it for anything involving the
  GPU, workers or cross-origin isolation, none of which jsdom can model.
- For everything else the fast substitute is `jsdom` through the existing
  Vitest runner: stub `ResizeObserver`, `matchMedia` and
  `HTMLCanvasElement.prototype.getContext`, then mount `<App/>` with
  `react-dom/client` and drive `useSession.setState` to reach each phase.
  This found a real copy bug that typechecking could not.
- Use the async form of `act` — the capability probe resolves in a microtask
  and the sync form leaves warnings and a half-rendered tree.

### Driving real Chrome, with no dependencies

**The harness lives in `scripts/browser/`** — `cdp.mjs`, `serve.mjs`,
`run-app.mjs`, and a README covering the traps. Node 22 has a global
`WebSocket`, so the Chrome DevTools Protocol needs nothing installed. Launch
Chrome with `--remote-debugging-port` and a **persistent** `--user-data-dir`
(the 336 MB model is then downloaded once and cached in OPFS between runs),
read the `webSocketDebuggerUrl` from `/json/version`, and drive it with
`Runtime.evaluate` / `DOM.*` / `Network.*`. That is the whole thing.

```sh
npm run build
node scripts/browser/serve.mjs dist 8100
node scripts/browser/run-app.mjs            # ORIGIN=… to test the live site
```

Things that cost time to discover:

- **`cdp.mjs` used to hardcode the Windows Chrome path**, so every harness
  script — `run-app.mjs`, `mobile-audit.mjs`, `check-origin.mjs` — died on
  macOS with an `ENOENT` naming `C:\Program Files\…`. It now probes a candidate
  list and honours `CHROME=`. Add a platform rather than reintroducing a
  constant.
- **Worker fetches never appear on the page session.** `Network.enable` must be
  sent on each attached worker session (`Target.attachToTarget`,
  `flatten: true`). Until that was done the network picture looked complete and
  was missing every request that mattered — including the seven identical
  fetches of the worker's own script that gave the deadlock away.
- `Storage.clearDataForOrigin` fails unless the origin is already loaded, and
  it does **not** purge Chrome's HTTP disk cache for cross-origin responses. So
  clearing OPFS and reloading still yields a fast "download" from `huggingface.co`.
  That is what "it skipped the download" reports mean.
- `DOM.enable` is required before `DOM.getDocument`.
- **OPFS directory iteration order is not creation order.** Session ids are
  `run-<Date.now().toString(36)>`, so sort by `(length, localeCompare)` to find
  the newest. Taking the first entry made a 12-minute GPU run extract the
  _previous_ run's stems, and the numbers looked entirely plausible.
  `.test/extract.mjs` is fixed; `run-capture.mjs` still has the bug.
- Re-attaching to the persistent `--user-data-dir` profile and reading OPFS is
  far cheaper than re-running, so a botched extraction costs nothing. The path
  is `stemina/sessions/<id>/` — there is a `ROOT = 'stemina'` prefix in
  `packages/separator/src/cache/opfs.ts`.
- React ignores a direct `el.value = …` on a range input. Use the native setter
  from `HTMLInputElement.prototype` and dispatch a bubbling `input` event.
- `runSeparation` executes on the **main thread** (`pipeline.ts` creates the
  workers), so a `globalThis` tap in the scheduler's `consume()` can capture
  per-segment estimates and POST them to the lab server. Revert it afterwards.
- The app's `#debug` flag persists in `localStorage`; omitting the hash does not
  turn it off.
- Compare UI text with digits replaced by `#` when detecting a stall — the
  elapsed clock ticks every second, so raw text always differs.
- `innerText` reflects CSS `text-transform`, so the studio's uppercase styling
  changes the text a matcher sees. Match case-insensitively.
- Serve the built app with COOP/COEP + `Range` + SPA fallback from a small
  local server. A `NO_COI=1` switch that drops the isolation headers is the
  cheapest way to force single-threaded ORT and test thread-related theories
  without rebuilding.
- **`serve.mjs` needs a MIME type for every extension it will ever serve.** It
  had none for `.css`, and Chrome refuses a stylesheet whose type is not
  `text/css` in standards mode — **with nothing in the console**. The page
  renders completely unstyled and looks like a CSS authoring failure. This
  applied to `serve.mjs dist` too, so it was a latent bug in the harness, not a
  quirk of the thing being served. Fixed; check the map before adding an asset
  kind.
- **`Runtime.evaluate` with `userGesture: true` grants user activation**, which
  is how you start an `AudioContext` in a headless run. `element.click()` from
  an ordinary evaluate does not resume a suspended context.
- **That is not enough to open a `target="_blank"` link.** Even with
  `userGesture: true`, a scripted `a.click()` opened no tab in headless Chrome
  155, so a "does the guide link open a new tab" check fails on a correct page.
  Dispatch a trusted click with `Input.dispatchMouseEvent`
  (`mousePressed` + `mouseReleased` at the element's centre), then look for the
  new page in `Target.getTargets`.
- `run-app.mjs` must accept **"Process queue"** as well as "Separate": with the
  batch queue the configure button changes label once a track is queued, and the
  harness used to stop with "no Separate button". `EXIT=1` makes it close
  Chrome and exit when the studio appears instead of waiting forever.
- `run-app.mjs` defaults `FILE` to the bundled 15 s sample in
  `public/samples/`. The old default, `./excerpt20.mp3`, does not exist in a
  fresh worktree; Chrome then queued a **0-byte** file and the app reported
  "could not read excerpt20.mp3", which looks like a decode regression. The
  harness now exits 1 up front for a missing or empty `FILE`.
- Headless `--screenshot=` needs an **absolute path with forward slashes**; a
  relative Windows path silently writes nothing. The "N bytes written to file"
  confirmation goes to **stderr**.
- The Playwright Chromium on this machine is at
  `%LOCALAPPDATA%\ms-playwright\chromium-1194\chrome-win\chrome.exe` — glob for
  `chromium-*/chrome-win*/chrome.exe` rather than hardcoding, the build number
  and the `chrome-win` / `chrome-win64` folder name both vary by install.

### Auditing the layout at phone sizes

`scripts/browser/mobile-audit.mjs` renders the app at five real device metrics
and reports horizontal overflow, sub-44 px touch targets and oversized pinned
elements. `PATHS=` takes a comma-separated list, so the studio can be reached
through `dev-preview.html` — the live site only ever shows the landing page
without a GPU and a 336 MB download.

- **`Emulation.setUserAgentOverride` must carry `userAgentMetadata`.** Without
  it Chrome keeps the desktop client hints, `navigator.userAgentData.mobile`
  stays `false`, and the capability probe correctly concludes this is not a
  phone — so the phone-only UI never renders and the emulation tests nothing.
  DevTools' own device mode sets this; raw CDP does not.
- **An element can overflow without the document scrolling.** The sample bin's
  rows ran 45 px past a 375 px screen while `.rows` clipped them, so Save and
  delete were _unreachable_ rather than off-screen. `scrollWidth > clientWidth`
  alone would have reported the page as fine. Walk the elements.
- **The audit measures border boxes, so a `::after` hit-area expansion is
  invisible to it.** The solo/mute keys will keep being reported at 26×26 even
  though a thumb now has 44 px. Don't "fix" them by growing the button; the
  lane head has no room at 8.5 rem.
- A full-page `Page.captureScreenshot` renders `position: sticky` elements at
  their current scroll offset, so the transport appears to sit on top of the
  lanes. That is an artefact. The `pinned` measurement in the audit is the real
  answer, because it reads `getBoundingClientRect` against the live viewport.
- `--headless=new` reports a desktop GPU regardless of the emulated device.
  Nothing about speed, thermals or memory can be learned this way.

### What the capability probe cannot tell you

Every probe in `capability.ts` except one asks whether a _feature_ is present.
A phone answers yes to all of them and still may not finish: iOS 26 and Chrome
on Android both ship WebGPU, and separation is a twenty-minute sustained GPU
load that throttles, gets backgrounded, or hits a per-tab memory ceiling.

`probePlatform()` is therefore the one judgement in the file, and its output
feeds `handheldAdvisory()` — the single source of the phone caution, used by
both `summary` and `DropStage`. Two things to keep:

- **iPadOS sends a desktop Safari user agent.** The only tell is
  `maxTouchPoints > 1` on a `Macintosh`. A Mac with a touchscreen does not
  exist.
- **`userAgentData.mobile` must win over the coarse-pointer heuristic**, or
  every touchscreen laptop gets a phone warning. `capability.test.ts` pins
  both directions.

A handheld is cautioned, never blocked. The engine cannot know that a given
phone will fail, and refusing one that would have worked is the worse error.

### Environment

- Plan mode blocks `npm` and `curl.exe`.
- `registry.npmjs.org` is unreachable via `Invoke-RestMethod`, but the `npm` CLI
  itself works.
- Background sub-agents returned empty output twice. Do the work directly.
- There is no email tool. The report for `salnikov@gmail.com` is written to the
  session folder instead.
- **PowerShell `$env:VAR = ''` deletes the variable** rather than setting it
  empty, so an intended override silently keeps its default.
- **`... | Select-Object -First N` terminates the pipeline and kills the
  process feeding it.** It truncated a 400-second verification run at 10.9 s.
  Write to a file with `Out-File`, then read the file.
- `[IO.File]::ReadAllText` ignores PowerShell's `cd`; pass absolute paths.
- `stop_powershell` kills node but not the Chrome it launched. Clean up with
  `Stop-Process -Id`.
- PowerShell has no heredoc: write a `.mjs` file instead of inlining a script,
  and use `git commit -F <file>` for anything longer than a line.

### Bugs that only show up across chunk boundaries

Three of the five findings from the design review were in code that is correct
when it runs once and wrong when it runs repeatedly. Worth checking for
directly, because none of them fail a typecheck and none of them fail a
single-buffer test:

- **Resampling** used to reset its read phase for every decoded buffer, putting
  a step into the signal at every boundary and losing a fraction of a sample of
  length each time. `src/audio/resample.ts` now carries the global position and
  the previous buffer's last sample. `tests/unit/resample.test.ts` asserts the
  property that matters: the output must not depend on how the input was
  divided up. Note that a ramp test needs a _relative_ tolerance — float32
  carries ~7 digits, and differencing neighbouring values of a large ramp
  measures quantisation rather than the resampler.
- **ZIP export** buffered every entry in memory: ~7.6 GB for 30 minutes of six
  stems as WAV. `createZip` now takes an `AsyncIterable<ZipEntry>` and flushes
  to `Blob`s every 8 MB, so each stem is encoded only when the archive is ready
  for it. `onProgress` reports entries written, not a fraction.
- **OPFS session directories** leaked, one per run, because `createSink` mints
  `run-<timestamp>` and nothing disposed the previous sink. `sessionStore`
  disposes it in both `selectFile` and `start`.

### Cancelling work that lives in a worker

An `AbortSignal` cannot be structured-cloned, so a signal held on the main
thread cannot reach the code doing the work. `PipelineOptions.signal` was
declared and then silently dropped, which meant cancel did nothing at all
during a 700 MB download.

The fix is a `cancel` message in the engine protocol: the worker holds an
`AbortController` for the in-flight `init` and aborts it on request. This works
because `serveWorker` does not serialise handlers — each `onmessage` runs
independently, so `cancel` is processed while `init` is still awaiting. Shader
compilation cannot be interrupted, so the signal is also checked once more
immediately before `createSession`.

The download layer already honoured a signal and already kept the partial file
via `OpfsWriter.abandon()`, which is exactly what the next resume reads.

### Resuming a ranged download safely

`Range: bytes=<n>-` against a mutable URL such as HF's `resolve/main` can splice
a stale prefix onto a fresh suffix. Resume now requires a stored validator
(`If-Range` with the ETag or Last-Modified) and restarts from zero without one.

### Bundle size

`dist/` was 124 MB before anyone looked. The cause was copying every ONNX
Runtime variant into the output; see the packaging note above. It is 31 MB now,
of which 27 MB is the one runtime binary that is actually loaded.

### The reference fixture is noise, and that changes how you read it

`reference.npz` (49 MB, `npm run fixtures`, gitignored) is the model author's
PyTorch capture of one 4-second chunk at every stage: `input_audio`,
`spec_real`/`spec_imag`, `out_spec_real`/`out_spec_imag`, `ref_audio`. Two links
in that chain need no GPU and are checked in `packages/separator/test/parity.test.ts`:

- `input_audio` → our forward STFT → `spec_*`. **Correlation > 0.999999.** This
  is the test that proves our `center=true` reflect padding, window placement
  and scaling actually match `torch.stft`, rather than merely round-tripping
  with our own inverse.
- `out_spec_*` → our iSTFT → `ref_audio`. **`other`: correlation 1.0000000,
  SDR 71 dB.**

The trap: `input_audio` is Gaussian noise at -40 dBFS, not music. The model
decides — reasonably — that noise is not a bass, a drum, a voice, a guitar or a
piano, and routes essentially all of it into `other` at -45 dBFS while emitting
digital silence at **-120 to -136 dBFS** for the other five stems. Correlating
against those five compares float32 round-off with float32 round-off and
returns numbers like 0.06, which look like catastrophic failure and mean
nothing. The test therefore gates correlation and SDR on the reference stem
having more than -80 dBFS of energy, and applies an absolute bound — one 16-bit
LSB, `1/32768` — to every stem including the silent ones. Do not "fix" a
correlation failure on a silent stem; check the level first.

The `.npy` reader is `packages/separator/src/qa/npz.ts`. Numpy writes the
header padded to a multiple of 16, so the data almost never starts on a 4-byte
boundary of the parent buffer — a zero-copy `Float32Array` view throws, and the
reader slices instead.

The middle link, `spec_*` → graph → `out_spec_*`, still needs the weights and
is the one piece of the chain that remains unverified.

### Session restore lives in three places, and OPFS has no timestamps

Finished separations are already on disk — `OpfsStemSink` streams them there
while they are being made — so restoring one is bookkeeping, not re-computation.
Three pieces have to agree:

- `sink/opfsStemSink.ts` writes `manifest.json` and `<stem>-peaks.f32` in
  `finish()`, **after** every stem file is closed. The manifest's presence is
  the definition of "finished": a directory without one is an interrupted run
  and must never be offered for restore, because its audio is truncated.
- `sink/archive.ts` is the only module that reads them back.
- `state/sessionStore.ts` decides when a sink is safe to delete.

Traps, all of which cost time here:

- **`OpfsStemSink.dispose()` deletes the directory.** The store used to call it
  unconditionally when a new file was picked, which would have deleted the
  result the archive exists to keep. `discardIfUnfinished()` now checks
  `phase !== 'complete'` first. An interrupted run still goes immediately.
- **Peak envelopes are `Float32Array`s and are not JSON.** They go into a
  separate binary file per stem, `min` then `max` concatenated. Reading those
  two halves back the wrong way round yields a plausible-looking waveform that
  is silently inverted — `archive.test.ts` asserts `min[i] <= max[i]` on real
  sine content specifically to catch it, and that assertion has been verified
  to fail when the halves are swapped.
- **OPFS exposes no modification time**, so an in-flight run in a second tab
  and the debris of a crashed one are indistinguishable. `begin()` therefore
  writes `started.json` with a timestamp, and `pruneSavedSessions()` only
  deletes an unfinished directory once that timestamp is over six hours old.
  Finished projects are not capped; they remain available until explicitly
  deleted or the browser's origin storage quota requires space.
  Without this, opening a second tab deletes the first tab's output mid-write.
- **The sink is now used for every run, not just long ones.** The old
  five-minute `MEMORY_SINK_SAMPLE_LIMIT` meant most songs never persisted,
  which made restore feel random. `createSink()` picks OPFS whenever it is
  available; memory is only the fallback.
- `StemResult.index` is positional within the sink's stem array, not within
  `contract.stems`. Restore must preserve `manifest.stems` order or `read()`
  will return the wrong stem.

Faking OPFS in tests is worth it — `archive.test.ts` does — but note that
`FileSystemWritableFileStream.write` accepts **strings** as well as buffers, and
`writeJson` relies on that. A fake that only handles `Uint8Array` writes an
empty file and every restore silently returns `null`.

### Batch queue orchestration

- `src/state/queueStore.ts` owns ordering and calls the existing
  `sessionStore` actions; do not duplicate decode or separation state per queue
  item. Only the active track is decoded, and completed results remain in OPFS.
- A completed result must not be opened while another queue item is prepared.
  `restoreSession()` replaces the session's decoded audio, so allowing that
  race can process the old result under the new queue item's name.
- Queue stop uses a generation token as well as `sessionStore.cancel()`. The
  token prevents the async processing loop from advancing after the active
  worker has acknowledged cancellation.
- **A result that spilled to memory is not saved.** When storage fills mid-run
  the sink keeps the stems in this tab only (`sink.persisted === false`). The
  queue marks the item `unsaved`, sets `heldId` and stops advancing, because
  preparing the next track would replace the only copy. "Continue queue"
  resumes deliberately; Open is hidden for an item with no `savedSessionId`.

### Storage filling up: writable streams lose everything

- `createWritable()` stages into a swap file. A quota rejection **errors the
  stream and discards the swap**, so every byte written before the failure is
  gone — "recovering the prefix" from a stream reads an empty or zero-filled
  file. Only `FileSystemSyncAccessHandle` writes are in the file when the call
  returns, and sync handles exist only in **dedicated workers**.
- So main-thread stem writers come from `sink/writerPool.ts`, which hosts them
  in `workers/opfsWriter.worker.ts`. It falls back to an in-place writer where
  no `Worker` exists (vitest node) or the worker will not start.
- `ByteWriter.durablePosition` is the number of bytes that survive a failure:
  equal to `position` for a sync handle, 0 for an uncommitted stream. Recovery
  must read up to `durablePosition`, never `position`; a stream is committed by
  `abandon()` only if `close()` succeeds. The model cache keeps a memory mirror
  in stream mode and, if the prefix cannot be read back, discards the file and
  says so — never "will resume".
- `serveWorker` errors carry only name/message/retryable, so a write failure
  comes back as **data** (`WriterState.error`) and is rebuilt as
  `OpfsWriteError` with its `written` count.
- `resolveFile(segments, name)` roots every path under `/stemina/`.
- `.test/writer-e2e.mjs` drives the pool in real headless Chrome via the Vite
  dev server (dynamic `import('/packages/…ts')` from `Runtime.evaluate`) and
  checks it is worker-hosted and durable before `close()`.

### Testing gotchas from the spill work

- `describe.skip` still **runs the describe body**, so `parity.test.ts` throws
  at collection when `.fixtures/reference.npz` is missing. Run
  `npm run fixtures` once per fresh worktree (CI fetches it itself).
- A fresh worktree has no `node_modules`; run `npm ci` first.
- Files written by the agent's `create` tool are CRLF like the rest of the
  tree; node patch scripts must normalise `\r\n` before matching.
- `resample.test.ts` "however the input is chunked" can hit its 5 s timeout
  under a fully parallel run on a busy machine; it passes alone.

### When Verify and Deploy fail before checkout

Read the check-run annotations before debugging the build. In December 2026
GitHub blocked the runners over billing; no build step ran. After the owner
made the repository public, rerunning both workflows on the same SHA passed.
Compare the asset names from the Deploy build log with the live HTML on both
hostnames: a 200 alone cannot distinguish the new release from the old one.

Use the workflows' Node 22 for local verification. On Node 26, the support
prompt tests saw an undefined `localStorage`; they passed unchanged on Node 22.
Without a version manager, `npm exec --yes --package=node@22 -c '<cmd>'` runs a
command under Node 22 (`--call` is rejected by current npm). Inside it, call
Vitest as `node node_modules/vitest/vitest.mjs run …`; a nested `npx` fails.

`Azure/static-web-apps-deploy@v1` accepts **`skip_app_build`** but there is no
`skip_api_build`; passing one is silently ignored and annotates every run. The
way to say "there is no backend" is `api_location: ''`. The action does not fail
on unknown inputs, so a typo here is invisible unless you read the annotations.

### Discovery files, and the 200 that means nothing

`robots.txt`, `sitemap.xml`, `llms.txt`, `site.webmanifest` and every icon live
in `public/`. Each one **must** have its extension in
`navigationFallback.exclude`, or Static Web Apps answers it with `index.html`
and a 200 — the same trap that once served an 817-byte HTML document as an ORT
module. `check-isolation.mjs` now asserts all eleven exist in `dist/` **and**
that their glob is excluded, and `scripts/check-discovery.mjs` fetches them from
a live origin and checks the bytes: PNG and ICO signatures, the card's real
`IHDR` dimensions, JSON that parses, an absolute `Sitemap:` line. Both were
negative-tested. Add a new discovery file and you must touch three places —
`public/`, the `exclude` list, and `DISCOVERY_FILES` in the guard.

`scripts/browser/serve.mjs` carries the same `mimeTypes` table as the SWA
config, so a local `check:discovery` means what the deployed one will. Keep them
in step or the local run passes on `application/octet-stream`.

### Generating the brand assets

`npm run brand` writes the favicon `.ico`, the Apple touch icon, the PWA icons
and the 1200×630 social card by rasterising SVG through the Chromium Playwright
has already cached. `… brand icons` and `… brand og` narrow it, because each
render is a browser launch and the full set takes about four minutes.

- The rasters are **committed**. CI has no image libraries and does not need
  one; the generator exists so the next change is a command, not archaeology.
- Output must stay deterministic — the waveforms come from a seeded LCG, so a
  re-run produces identical bytes and no git churn. Do not reach for
  `Math.random()`.
- Two bugs to not reintroduce: the mark's horizontal inset is **derived** from
  the widest bar, because passing it drew the mark 19 px left of centre inside
  the maskable icon's safe zone; and `radius` is a **fraction** of the tile, not
  user units, because a value above half the viewBox silently turns the tile
  into a circle.
- The 16 px favicon uses a **four**-bar ladder. Six 2.5-unit bars in 16 pixels
  is three device pixels each including the gap, which reads as grey mud.
- `--screenshot=` needs an **absolute** path, and the invocation only works
  reliably from Node's `execFileSync`; the same flags typed at PowerShell wrote
  no file and exited 0.

### Metadata for a page that does not exist until JS runs

There is one page and no router, so everything static goes in `index.html`:
canonical, robots, Open Graph, Twitter, a `WebApplication` + `Person` JSON-LD
graph, and a `<noscript>` block that actually describes the app. Google renders
JavaScript and will see the app's own `<h1>` ("Take the record apart") — the
searchable terms live in the title, description, JSON-LD `featureList` and the
noscript prose instead, which is why the headline was left alone.

Do **not** add a repo link. The existing `sameAs` points at
the owner's GitHub profile only, and that was checked for a 200 before it was
written down.

### The custom domain, and why Cloudflare must stay grey

The site answers on **`stemina.bpmtech.no`** as well as the generated
`yellow-bush-0458c3e03.7.azurestaticapps.net`. The app is `stemina` in
`rg-stemina` (West Europe, Free). `bpmtech.no` is on Cloudflare DNS
(`gina`/`stan.ns.cloudflare.com`), and there are no Cloudflare credentials in
this environment — the DNS half is the owner's to do by hand.

`node scripts/add-domain.mjs [hostname]` does the Azure half: it waits for the
CNAME, registers, waits for the certificate, then checks the live origin. Run
it after the record exists. The certificate is a DigiCert/GeoTrust one issued
and **renewed automatically** by Azure, which is what makes the proxy note
below permanent rather than a setup step.

- **The CNAME must exist before the domain is registered.** `az staticwebapp
hostname set` with `cname-delegation` validates immediately and fails with
  `(BadRequest) CNAME Record is invalid` if it cannot resolve the name. There is
  no "pending" state to park in, so the ordering is DNS first, always.
- **Cloudflare's proxy must be off — DNS only, grey cloud.** A proxied record
  answers with Cloudflare's own A records and hides the CNAME, so Azure has
  nothing to validate against. Leave it grey **permanently**, not just during
  setup: the managed certificate renews on its own and re-validates the domain
  each time, so turning the proxy on later breaks the site months afterwards,
  which is a miserable thing to debug.
- **`dns-txt-token` is not the way round this for a subdomain.** It registers
  without DNS and hands back a token, which looks like the fix — but the TXT
  record it wants sits at the same name as the CNAME, and a name with a CNAME
  cannot carry other records. Cloudflare refuses the second one. TXT validation
  exists for apex domains, where traffic uses A/ALIAS and there is no conflict.
- **Do not ask `1.1.1.1` whether a Cloudflare-hosted name has a CNAME.**
  Cloudflare's own resolver answers `ENOTFOUND` to a CNAME-type query for a name
  in a Cloudflare-hosted zone, while 8.8.8.8, 9.9.9.9 and the system resolver
  all return the record. Node does not fail over on NXDOMAIN either — it is a
  valid answer, not an error — so a second entry in `setServers` does not rescue
  it. The first version of `add-domain.mjs` asked 1.1.1.1, saw nothing, fell
  through to the address lookup, found the A record at the end of the CNAME
  chain and told the operator to **delete a record that was already correct**.
  It now asks three resolvers separately and believes any CNAME any of them
  returns. `Resolve-DnsName <name> -Type CNAME -Server 1.1.1.1` reproduces it,
  and a plain `Resolve-DnsName <name>` against the same server shows the whole
  chain — the quirk is specific to the CNAME-typed query.
- `az staticwebapp hostname delete` warns of a **15-minute propagation delay**;
  re-registering the same name sooner can fail.
- The app hardcodes no origin — nothing in `src/`, `packages/` or `public/`
  mentions `azurestaticapps.net` — so a new hostname needs no code change.
  Keep it that way.
- After it goes live, check **COOP/COEP on the new origin**. They come from
  `staticwebapp.config.json` so they should follow automatically, but losing
  them costs every visitor several times the run time with no error anywhere.
  Check the ORT binary by **content type and length**, never status: the SPA
  fallback answers unknown paths with `index.html` and a 200.
- GitHub-hosted deployment jobs can remain queued without assigning a runner
  for many minutes and may eventually be cancelled. If Verify is green but
  Deploy is still queued, use the Azure Static Web Apps deployment token with
  `npx @azure/static-web-apps-cli deploy dist --deployment-token <token>`,
  then verify both the generated hostname and the custom domain.

## Wave 2 — the slice bench

The Slice bench lives beside the Mix bench inside `Studio.tsx`; both are the
same screen, switched by local state. Everything below cost time at least once.

### Samples are regions, never audio

A cut in the bin is `{ stemIndex, region, fadeMs }` — about a hundred bytes.
Audio is materialised on demand, in `sliceStore.materialise()`, and thrown away
after encoding. Twenty ten-second stereo cuts held as `Float32Array` would be
70 MB kept alive for nothing, and discarded on reload anyway.

This only works because `StemSink` gained **`readRange(stemIndex, channel,
start, end)`**. `read()` returns a whole channel — 53 MB for a five-minute stem —
so every zoom and every cut would have paged the entire track. Both sinks must
return a **fresh array the caller owns**: `readSlice` fades in place, so handing
back a `subarray` view would taper the stored stem. `MemoryStemSink` uses
`.slice()` deliberately, and a test guards it.

`OpfsStemSink.readRange` must truncate `file.size` to a whole number of samples
before slicing — `new Float32Array(buffer)` throws when `byteLength % 4 !== 0`.

### Canvas backing store: never read the height back from layout

`SliceLane` sizes its backing store from the `height` **prop**, not from
`getBoundingClientRect().height`. Arming a lane changes it from 40 px to 148 px,
and reading it back in the effect can catch the box mid-reflow: the CSS height
updates but `canvas.height` keeps the old value, so the waveform is drawn into a
stale buffer and squashed. Symptom is subtle — the lane looks like it belongs to
the wrong stem. Width is still measured, because width never changes on arm.

### Envelope vs raw samples

Lanes draw from `stem.peaks` (min/max per `PEAK_BUCKET_SAMPLES = 512`) while
`span / width >= 512`, and from real samples below that, or the envelope draws a
visible staircase. Both paths take min/max **across both channels**, matching
what the engine stored, so the shape does not change character at the crossover.
The raw fetch is debounced 70 ms and guarded by a `cancelled` flag plus a
view-identity check, because a read that lands after the view moved would paint
the wrong window.

### Zero-crossing snap

Crossings are attributed to the **later** of the two samples, and the search
runs outward from the target so the result is the nearest crossing rather than
the first in some direction. Snapping happens on `pointerup` only — a boundary
that jumps while you are dragging it is impossible to aim. Typed and nudged
edges are never snapped; `setEdge` skips it on purpose.

**Test fixture gotcha that cost a debug cycle:** `Math.sin(Math.PI)` is
`1.2246e-16`, not zero, so a sine's "zeros" still carry a sign and the crossing
lands one sample later than the arithmetic suggests. `edit.test.ts` uses a
sawtooth that crosses zero exactly every 50 samples instead.

### Fades

Raised cosine, `0.5 − 0.5·cos(π·t)`, not linear: its slope is zero at both ends,
so it removes the discontinuity in the derivative as well as in the signal.
Linear is still faintly audible on bass. If `fadeIn + fadeOut > length` both are
scaled down proportionally rather than refusing the cut.

### Two global key handlers is one too many

`Studio` binds Space/arrows/Home; `SliceStage` binds Space/Escape/Enter. Both
would fire on Space. Studio's effect is gated on `view === 'mix'`, and switching
benches pauses the mix transport so two things never play at once.

`react-hooks/set-state-in-effect` (eslint 9 + `eslint-plugin-react-hooks` 7)
rejects a synchronous `setState` in an effect body. Move it into the scheduled
callback — `SliceStage`'s debounce does exactly that.

### samples.json sits beside manifest.json

Not inside it: `readManifest` rejects anything without `version === 1`, so
adding a field would invalidate every existing session. `readSampleBin` **drops**
samples whose range falls outside the track rather than repairing them —
silently exporting the wrong audio is worse than losing a cut. Writes are
debounced 400 ms so renaming does not write per keystroke.

`syncTo(stems)` is called from a mount effect and `SliceStage` unmounts on every
bench switch, so it must be idempotent. It is guarded on `attachedTo === stems`
identity; only a genuinely different separation clears the bin.

### Looking at the studio without a GPU

`dev-preview.html` + `src/devPreview.tsx` seed the session store with synthetic
stems and render the real `App`, so both benches can be inspected without the
700 MB model or a GPU. Vite's default build input is `index.html` alone, so the
harness is dev-only and never reaches `dist` — verified.

Screenshots need no extra dependency. Playwright's browser cache usually already
holds a Chromium:

```powershell
$chrome = "$env:LOCALAPPDATA\ms-playwright\chromium-1234\chrome-win64\chrome.exe"
& $chrome --headless=new --disable-gpu --hide-scrollbars --window-size=1440,1320 `
  --virtual-time-budget=12000 --screenshot=out.png `
  "http://localhost:5199/dev-preview.html?view=slice&sel=1&cut=4"
```

`--dump-dom` on the same URL is how the stale-canvas bug above was found: the
harness writes results into `document.title`, and the query string drives states
a screenshot cannot otherwise reach (`drag=1` dispatches real `PointerEvent`s at
the overlay, which is the one path jsdom cannot exercise — it has no
`setPointerCapture`).

---

## Why a load can appear to hang, and what was done about it

Reported symptom: "Preparing the model for your GPU" with a sweeping bar, for
ever. Nothing in the UI moved and cancel did not work either. It was reported
twice. The first diagnosis was wrong, and the notes below now record what was
actually measured on the reporter's machine (Chrome 150, Intel Iris Xe gen-12lp,
ORT 1.27.0, fp16).

### The real cause: ONNX Runtime was inlined into our worker

`InferenceSession.create()` returned a promise that **never settled**. Not
slowly — never. Idle worker, healthy GPU, no CPU, no error, no timeout.

ORT's Emscripten build starts its WebAssembly thread pool with:

```js
new Worker(new URL(import.meta.url), { type: 'module' });
```

`import.meta.url` is meant to be ORT's own glue module. But the default import
condition of `onnxruntime-web` resolves to **`ort.bundle.min.mjs`**, which has
the glue _embedded_, and Rollup then inlined that into
`dist/assets/engine.worker-*.js`. So `import.meta.url` became **our worker**.
Every pthread re-executed the application worker instead of the runtime, none
ever reported ready, and creation waited on all of them for ever.

The fix, in `vite.config.ts`:

```ts
resolve: { conditions: ['onnxruntime-web-use-extern-wasm', 'module', 'browser', ...] }
```

`ort.min.mjs` `await import()`s the glue from `env.wasm.wasmPaths` instead, so
pthreads spawn from ORT's own file. A small Vite plugin copies exactly two
files — `ort-wasm-simd-threaded.jsep.mjs` (4 KB) and its `.wasm` (26.8 MB) —
from `node_modules` into `dist/ort/<version>/`, and `ortEnv.ts` points
`wasmPaths` there. Only that one glue variant is ever referenced; it serves
both the WASM and the JSEP/WebGPU providers.

**Why it hid for so long:** it needs `numThreads > 1`, which needs
`SharedArrayBuffer`, which needs cross-origin isolation — so it reproduces only
in a **production build served with COOP/COEP**. Dev server: fine. Unit tests:
fine. An isolated ORT probe page: fine, because nothing bundled ORT. Dropping
COOP/COEP (`NO_COI=1` in the lab server) forces one thread and the session
creates in ~12 s, which is how causation was finally established.

**`scripts/check-isolation.mjs` is the regression guard**, and it is now part of
`npm run verify`, not just CI. It fails the build if a `.wasm` lands in
`dist/assets` or if `new URL(import.meta.url)` appears in any
`dist/assets/*worker*.js`. It has been negative-tested — plant that string in a
worker file and it exits 1. Every _source_ file still reads correctly when this
bug is present, so only a check on built output can catch it.

Do not "simplify" the ORT asset copying away. A previous session removed
self-hosted `wasmPaths` in favour of the bundled build — citing 93 MB of unused
variants and version skew — and that is what introduced this hang. Both
objections are answered by copying two version-stamped files at build time.

### `graphOptimizationLevel` is `'disabled'`, and that was measured

The earlier note here claimed `'disabled'` caused the hang and that ORT's
default `'all'` was the fix. **That was wrong**, and benchmarking on the real
device reversed it:

| level          | `create()`       | one 4 s segment |
| -------------- | ---------------- | --------------- |
| `all`          | 8109–8560 ms     | ~20000 ms       |
| `extended`     | 4561 ms          | —               |
| `basic`        | 5510 ms          | —               |
| **`disabled`** | **2628–3031 ms** | **~17600 ms**   |

The graph was exported for this provider, so ORT's optimiser has nothing left
to fuse and its rewrites cost time both up front and per run. Threads help
creation (~12 s at 7 threads vs ~76 s at 1) but not inference (394 s vs 411 s
end-to-end), because all 6627 nodes are placed on `JsExecutionProvider`.

### A hang has two shapes, and the heartbeat tells them apart

The worker emits a 1 s heartbeat. What it means depends on which failure you
have, and this is the fastest triage available:

- **Heartbeat stops** → the worker's event loop is blocked inside a synchronous
  call. A `setInterval` _inside_ the worker cannot fire, so elapsed time must be
  measured on the main thread; `pipeline.ts` runs `setInterval(publish, 500)`
  around the init request and recomputes `elapsedMs` / `stageElapsedMs` /
  `sinceUpdateMs` from `performance.now()`. `lastWorkerSignalAt` moves only when
  the worker actually speaks.
- **Heartbeat continues, nothing else happens** → the worker is `await`ing
  something that will never arrive. This was the pthread deadlock. The event
  loop is perfectly free, which is precisely why it looks so calm.

Either way a `cancel` `postMessage` may go unread, which is why cancelling used
to hang as badly as loading. The init request is raced against an abort
rejection and the catch path calls `worker.terminate()` — the only thing that
stops a worker in the first state.

`createSession()` also enforces a **180 s deadline** on
`InferenceSession.create()` (`withDeadline`). A backend that has stopped
answering is now indistinguishable, to the caller, from one that failed: it
falls back to WASM instead of waiting. `packages/separator/test/session.test.ts`
pins that behaviour with a `create` that never settles.

### Read `ort.env.webgpu.device`; never set it

The setter accepts a `GPUDevice`, but a device you request yourself carries
**default limits** (128 MB `maxStorageBufferBindingSize`) and may lack
`shader-f16`, which silently cripples the runtime. The getter returns
`Promise<GPUDevice>` once a session exists, which is enough to attach
`uncapturederror` and `device.lost`. A lost device throws **nothing** — queued
work simply never completes, which from outside is indistinguishable from a
slow compile, so it is worth watching for.

`describeAdapter()` calls `requestAdapter()` before a WebGPU attempt purely to
log vendor / architecture / `shaderF16` / limits. It does not consume a device.
Before creating a WebGPU session, set `ort.env.webgpu.powerPreference` to
`high-performance` so ONNX Runtime requests the browser's preferred
performance adapter. This is only a hint: Chrome and Edge on Windows may still
expose the integrated GPU. Never set `ort.env.webgpu.device`; use the Windows
hybrid-GPU workarounds in `docs/troubleshooting.md` when needed.

### The warm-up run is off by default, because it was measured

It was introduced on the theory that WebGPU defers shader compilation to the
first dispatch, so a warm-up would move that cost somewhere visible. On the
real device it simply costs **~115 s of pure waiting** before the first segment
and buys back nothing measurable. `warmUp()` still exists and still forces
`wrapSession`'s first-run EP fallback to fire early, so it is kept behind
`options.warmup === true` — opt in when debugging a fallback, not by default.

### Diagnostics

`packages/separator/src/diagnostics.ts` is the shared vocabulary. `data` is
restricted to `string | number | boolean | null` because entries cross
`postMessage` — a nested object is an invitation to try to send a `GPUAdapter`.
`DiagnosticLog` keeps the **first 40** entries (device, model, settings — what
every bug report needs) and slides a window over the rest.

`src/features/diagnostics/DiagnosticsPanel.tsx` draws the log as a tape. Its
one non-obvious feature: it draws the **silences**. Any gap ≥ 1.5 s becomes a
dashed "no reply" rule, and the still-open gap at the foot ticks in `--live`.
That gap is the diagnosis; a console cannot show it.

Verbose runtime logging is off by default (`logSeverityLevel: 3`,
`ort.env.logLevel = 'error'`) because it costs speed. Turn it on with the
checkbox or by appending **`#debug`** to the URL — the only instruction that
can be given over a chat window without a settings tour. It persists in
`localStorage`. Changing it tears the pipeline down, because neither ORT's log
level nor a session's severity can be altered live.

### CSS modules hash class names, so level → class must be a lookup

`styles[level]` cannot be checked and `.debug` collided with the checkbox's own
`.debug`. Level classes are `levelDebug` / `levelInfo` / `levelWarn` /
`levelError`, reached through an explicit `Record<DiagnosticLevel, string>`.

### Clicks in exported stems are drum hits filed under the wrong instrument

Reported as "clicks" in downloaded stems. The finding took two passes. The
first established the artefact's _shape_; the second established its _cause_,
and overturned the mitigation the first had recommended. Both are below,
because the wrong answer is the one a future session is most likely to
re-derive.

#### What it is

Four measurements, in this order, because each rules out a cheaper explanation
than the next:

1. **No step discontinuities.** Not one, anywhere. Beware the first detector
   you reach for: comparing each sample-to-sample jump against the signal's
   **RMS** is meaningless for a bass stem — consecutive samples of a 60 Hz tone
   barely differ, so the threshold becomes "a step of half full scale" and
   finds nothing. Comparing against the local median of the **differences**
   swings the other way and flags half a million non-events, because the median
   collapses in quiet blocks. Both were wrong. Dump the raw samples and look.
2. **No periodicity at any of our constants.** Phase histograms against the
   132300-sample segment step, the 176400 chunk, the 512 hop and the 2048
   window are all flat. The bass stem's burst train autocorrelates at 7.38 s —
   four bars at 130 BPM. The events are musical.
3. **The bursts are not shared between stems** (HF-envelope correlation
   r = −0.005), so they are not a common processing stage.
4. **The mean burst envelope, aligned on 57 peaks, is symmetric**: −6 dB width
   2.2 ms, −20 dB width 27.6 ms spanning −10.9 to +16.7 ms, with energy 25 dB
   above the file's floor a full 20 ms **before** the peak. Nothing causal has
   energy before its own onset. That is a windowed transform, and the ±23 ms
   spread is the half-width of the model's 2048-sample (46.4 ms) Hann window.

And then the one that names it. Take the forty most prominent clicks in a stem
(A-weighted loudness envelope, 512/128, peak above the local median) and ask
what else is happening at those instants — `.test/attribution.mjs`:

| stem  | clicks on a top-1 % drum onset | chance | clicks on a top-1 % onset in the mixture |
| ----- | ------------------------------ | ------ | ---------------------------------------- |
| bass  | 10 / 40                        | 0.4    | 1 / 40                                   |
| piano | 21 / 40                        | 0.4    | 1 / 40                                   |

25× and 53× chance. **A click is a drum transient the model assigned to the
wrong stem** — real audio from the mixture, put in the wrong place. The mixture
column is the control: a kick inside a dense mix produces no unusual onset, so
the click is not something the source already had.

#### Why nothing downstream can remove it

**95 % of a bass click's excess energy is below 500 Hz** (`.test/verify-highcut.mjs`,
octave-band tick-minus-background). It is a kick drum, sitting in exactly the
range the bass stem exists for. Measured in A-weighted click prominence, which
is the number that decides audibility:

| intervention                              | Δ click prominence | note                                   |
| ----------------------------------------- | ------------------ | -------------------------------------- |
| low-pass 6 kHz                            | −0.70 dB           |                                        |
| low-pass 3 kHz (the "obviously safe" one) | −1.17 dB           |                                        |
| low-pass 1 kHz                            | −3.15 dB           | and −0.11 dB of the whole stem         |
| overlap 0.25 → 0.50                       | ~0 dB at p99       | ~1 dB off HF _hiss_, nothing off ticks |
| crossfade shape (raised cosine ↔ Tukey)   | ≤ 0.10 dB          | already 0.03 dB from the ceiling       |
| α-Wiener mask sharpening, α = 2           | −5.7 dB            | but 11.1 dB SDR — musical noise        |

**The overlap result is the one to be careful with.** `max` and `p99.9` of
click prominence appear to improve by 12–25 dB at overlap 0.5, and that is
noise: `p99` over 6,500–12,700 frames is unchanged on all five stems, and the
piano moves the _wrong_ way (+6.4 dB at max). This is the second time an
extreme order statistic produced a spurious headline in this project. **Quote
p99 or band energy; never p99.9 or max.**

Averaging cannot help because there is nothing left to average away: two
segments separating the same audio on different frame grids produce 3–8 kHz
output correlated at **r = 0.79**, so the ceiling for any weighting is
`10·log10((1+r)/2)` = 0.48 dB and the shipped raised cosine already achieves
0.45 dB. The model does not make a random error that a second look would catch.
It makes the same judgement twice, because it is a judgement.

A **flat** weighting is invalid regardless of the numbers: at each step
boundary the _identity_ of the contributing segments changes, so `w(0) =
w(chunk) = 0` is a continuity requirement, not a taste. Between those zeros the
shape is free — and worth ≤ 0.10 dB.

#### The low-pass recommendation was wrong, and was removed

An earlier session measured that a bass stem's band above 3 kHz holds a
millionth of its energy while carrying ticks 54 dB above that band's own floor,
and concluded that low-passing there "takes the ticks with it". The first half
is true. The conclusion is false: that band holds a millionth of the _tick_
too. It was never checked against the tick, only against the stem.

A full detector was built on that premise — a calibrated two-statistic rule
(band energy ≤ −45 dB **and** ≥ 90 % of it inside the loudest 1 % of frames,
which correctly cut bass and guitar while refusing drums, vocals and piano)
plus a Blackman windowed-sinc FIR via FFT overlap-add. It worked exactly as
designed and bought 1.2 dB. **It was deleted rather than shipped**, because a
tool that appears to address clicks and does not is worse than no tool. Do not
rebuild it. If you want the code it is in this file's history.

The practical advice that survives: the click is a drum transient, so the drums
stem covers it exactly — it is only exposed in solo.

**`chunkSamples % hopLength !== 0` in production and `=== 0` in the tests.**
176400/512 = 344.5, so the last **272 samples** of every chunk sit past the
centre of the final analysis frame — the region `torch.istft` declines to
return. `scheduler.test.ts` cannot see this: its contract is 8192/128, an exact
multiple, so every output sample has a full set of overlapping windows.
`packages/separator/test/geometry.test.ts` covers the real geometry and asserts
the tail separately from the body, so a regression that damages only those 272
samples cannot hide behind the 99.8 % that are fine. Negative-tested: zeroing
the tail fails it with 0.59. (The tail is in fact reconstructed correctly, to
1.2e-7 — the forward transform's reflect padding covers it. And in the mixer it
carries a weight of at most `ramp[271]` ≈ 9.3e-5, so even a wrong tail would be
80 dB down except on the final segment.)

#### Measuring this again

The scripts are scratch and live in the gitignored `.test/`, alongside the
stems they ran against. The chain that matters:

| script               | answers                                                             |
| -------------------- | ------------------------------------------------------------------- |
| `lib.mjs`            | WAV IO, FFT, contract-matching STFT/iSTFT — self-tests to −150 dBFS |
| `consistency.mjs`    | the stem↔mixture lag, and whether Σstems reconstructs the mix       |
| `attribution.mjs`    | do the clicks coincide with drum onsets                             |
| `verify-highcut.mjs` | where a click's energy actually is, per octave                      |
| `perceptual.mjs`     | A-weighted click prominence, per low-pass corner                    |
| `coverage.mjs`       | click severity in singly- vs doubly-covered stretches               |
| `weighting.mjs`      | inter-segment correlation and the crossfade comparison              |

Things that cost time here:

- **Measure the lag; never reuse a constant.** The app's stems lag an ffmpeg
  decode of the same file by **529 samples** on a 60 s excerpt and by 1105 on
  the full file. Cross-correlate Σstems against the mixture each time. A wrong
  lag yields NaN, not a bad number.
- The ffmpeg decode is _shorter_ than the app's output (2,646,767 vs
  2,647,296 frames). Clamp to the overlap or `mix[i]` is `undefined`.
- Σ of the six stems reconstructs the mixture at **34.6 dB (L) / 35.0 dB (R)**
  SDR, so the mixture is a valid reference for any mixture-referenced method.
- **α-Wiener is a dead end for this model.** Mean `|bass|/|mix|` in 3–8 kHz is
  0.0012 — the model has already suppressed that band by ~58 dB, so there is no
  greedy mask to correct. BS-RoFormer estimates directly; it is not a masking
  model.
- Node needs `--max-old-space-size=8192`, and a pass over a 60 s stem takes
  2–7 minutes.
- **`.test/extract.mjs` sorts OPFS session ids**; `run-capture.mjs` does not.
  See the OPFS note below.

### `npx prettier --write` on the whole tree is not safe

The repo is not prettier-clean at HEAD and `npm run verify` does **not** run
`format:check`. Formatting everything produces churn in files you did not
touch. Format only the files you changed, or check `git diff --stat` afterwards
and `git checkout --` the rest.

### Staging the stall for a screenshot

`dev-preview.html?view=loading` seeds a compiling load plus a plausible tape,
so the loading screen — normally unreachable without the 700 MB model and a
GPU — can be inspected headlessly. `&open=1` expands the panel, `&stage=` and
`&silent=` set the clocks.

## The build story and the talk deck

`docs/build-story.md` is the long-form account of the whole project — what
broke, what measurement reversed, and what is still unverified. Everything in it
is a checkable number or a file in this repo; do not add a figure to it that has
not been measured on real hardware.

`public/talk/` is the conference deck built from that article: 23 slides in six
acts, dependency-free, served at `/talk/`. Each constraint below is load-bearing.

- **Classic script, no ES modules, relative paths only.** ES modules do not load
  from `file://`, and the deck must open from a USB stick on a conference laptop
  with no network. `eslint.config.js` has a `public/**/*.js` block that sets
  `sourceType: 'script'` for exactly this reason — do not "modernise" it.
- **Fonts are self-hosted in `public/talk/fonts/`**, copied from
  `node_modules/@fontsource/*/files/`. The origin sends `COEP: require-corp`,
  which blocks font CDNs outright — the same reason `src/main.tsx` imports
  `@fontsource` packages instead of using a `<link>`.
- **`/talk/*` must be registered in three places** or it silently half-works:
  `navigationFallback.exclude` (or Static Web Apps answers every deck path with
  `index.html` and a 200), the `/talk/fonts/*` cache route, and the `TALK_FILES`
  block in `scripts/check-isolation.mjs`, which asserts all seven files reach
  `dist/`, that no font-CDN URL appears in the HTML, and that no
  `type="module"` script slipped in.
- **The six acts are the six stems, in the model's own output order** — bass,
  drums, other, vocals, guitar, piano. `ACTS` in `deck.js` is the single source
  of act names and colours; the rail caption states the mapping so it reads as a
  fact about the system rather than decoration.
- **`--live` (the record-lamp orange) is reserved for the moments the project
  was wrong** — the `re ** 2 + im ** 2` wall, the pthread deadlock, the +115 s
  warm-up. Using it anywhere else costs the deck its one signal.
- **Space is bound twice on the hero**, by the deck and by the Play button. The
  deck's key handler bails on `event.target.closest('button, a, input')`. This
  is the same bug the app already shipped once with `Studio` and `SliceStage`.
- **Gain changes use `setTargetAtTime(..., 0.012)`**, never a jump. A step is a
  click — the same reason slice cuts are tapered.
- The transport is **not resumable**: a Web Audio source cannot restart after
  `stop()`, so `play()` rebuilds all six voices from zero. The button therefore
  says **Stop**, not Pause. A probe that expects "Pause" is wrong, not the deck.
- `.test/deck/shoot.mjs` screenshots any slide by hash (`#12` addresses slide
  12, which is a real presenter feature and not only a test hook).
  `.test/deck/audio.mjs` drives Play, solo and the playhead over CDP — headless
  screenshots cannot click, and eleven checks there are the only proof the
  signature element works.
- **The hero is the one slide that does not fit 1280x720**, a common projector
  mode. It has a `@media (max-height: 820px)` block of its own. Every other
  slide clears 720 px with room, so do not make that rule global.

### CSS specificity bites hardest in a single stylesheet

`.code code b { color: var(--bone) }` silently beat a new `.formula` class on
the one line a slide existed for, and the slide rendered in bone rather than the
accent. In a file with no modules and no hashing, a new class must out-specify
every descendant selector that already reaches the same element. Screenshot
after adding one.

### Monetization: support link, guide pages, optional ads

- `VITE_SUPPORT_URL` switches on the footer "Support Stemina" link and the
  post-separation note (`src/features/support/`). It is a plain link — never
  add a provider widget or script. Host allow-list lives in `support.ts`.
- PostHog's `cookieless_mode: 'always'` does not enforce visitor consent.
  Keep the app and guide entries behind the same local opt-in and final wire
  allowlist (ADR-0010: consent is a legal requirement under ekomloven §3-15,
  not a voluntary rule). Check real outgoing events; SDK-generated properties
  can include full URLs even when the caller supplied no properties.
- The control's wording lives once, in `src/usageNotice.ts`, and is used by the
  app footer and the guide renderer. Its "Privacy details" link targets
  `/about#privacy`; About blocks carry `scroll-margin-top`, because without it
  the sticky rail covers the Privacy heading on arrival.
- PostHog filters WebDriver traffic. For a wire check, use a fresh ordinary
  Chromium profile with the browser harness, not a production `opt_out_useragent_filter`
  override. Use a dummy token and intercept requests when testing locally.
- The note shows only after a run that finished in this page (`elapsedMs !==
null`), never on the demo sample or a restored session, and snoozes via one
  `localStorage` timestamp. Test it with `/dev-preview.html`, not a real run.
- `/how-to-separate-vocals/`, `/stem-splitter-online-free/` and `/faq/` are
  rendered at build time by the `stemina:content-pages` plugin from
  `src/content/pages.ts`. Adding one means touching four places: `pages.ts`,
  `public/sitemap.xml`, the `navigationFallback.exclude` list, and
  `CONTENT_PAGES` in `check-isolation.mjs`. Canonicals end in `/` because SWA's
  `trailingSlash: "auto"` 301s `/faq` to `/faq/`.
- Every sentence on those pages is a claim about this app. When a fact changes
  (model size, export formats, speeds), change the page. The JSON-LD once
  promised MP3/FLAC export the app never had.
- **No ads on this origin, guide pages included.** OPFS is partitioned by
  origin, not path, so a third-party script on `/faq/` can read every saved
  stem and original recording. Relaxing COOP/COEP per route or
  `crossorigin="anonymous"` creates no storage boundary. The plugin throws if
  any `CONTENT_ADS_*` variable is set; ads would need a separate origin
  (`docs/monetization/adsense.md`).
- **A post-build guard must judge the emitted output, not `process.env`.**
  Vite's `loadEnv` also reads `.env.local`/`.env.production`, which a separate
  `node scripts/…` process never sees. `check-isolation.mjs` inspects the
  guide HTML and `dist/staticwebapp.config.json` routes instead.
- **Guide-page claims that were wrong once:** the default overlap is 25 %, so a
  four-minute track is 80 segments, not 60 (`segmentCount()`); tracks over 30
  minutes are rejected and decoded source memory grows with length
  (`src/audio/decode.ts`); finished separations and the original file are
  saved automatically, not opt-in; Mix mute does not affect exports.
- Links from the app to the static guides open in a new tab: same-tab
  navigation mid-run unloads the separation.
- `SupportPrompt` re-checks its run props on every render (a restore can keep
  it mounted with `elapsedMs: null`) and stops keydown propagation, because the
  Mix and Slice benches bind Space/Enter on `window`.
- Use `--bone-dim`, never `--bone-faint`, for readable text: `--bone-faint`
  is 3.7–3.8:1 against the panels in both themes, below WCAG AA.

## Documentation lives in two layers

`README.md` is product-only: hero, features, quick start, how it works, a link
table, requirements, credits, licence. **Everything else was externalised** into
`docs/` and must go there, not back into the README:

| file                      | scope                                           |
| ------------------------- | ----------------------------------------------- |
| `docs/user-guide.md`      | the run, both benches, keyboard, export formats |
| `docs/architecture.md`    | engine, signal path, model contract, ADR index  |
| `docs/development.md`     | commands, browser harness, PyTorch parity       |
| `docs/deploying.md`       | isolation, Azure, custom domain, discovery      |
| `docs/troubleshooting.md` | when it looks stuck                             |
| `docs/audio-artifacts.md` | ticks and hiss, and why nothing filters them    |
| `docs/mobile.md`          | phones and tablets, the honest judgement        |
| `docs/build-story.md`     | the whole project as one story                  |

Adding a paragraph to the README is almost always the wrong move — add it to the
matching doc and let the link table carry it.

**There is no Opus export.** `packages/separator/src/encode/audioExport.ts`
defines `'wav16' | 'wav32' | 'mp3' | 'flac'` plus a streaming ZIP, and nothing
else. The README claimed Opus for months; check the type before documenting a
format.

**The badges are static on purpose.** They also worked when the repository was
private, without requiring GitHub API access. All six are `img.shields.io/badge/…`.

### ASCII art in a README: what actually renders

The hero panel is generated by `.test/hero.mjs`, not hand-edited. Three
discoveries, each of which broke a version that looked perfect in source:

- **Block elements (U+2581–2588 `▁▂▃▄▅▆▇█`) have a different advance width than
  box-drawing characters** in GitHub's monospace fallback chain. A diagram whose
  every line is the same code-point length still renders with a wandering right
  border. **Box-drawing (`┌─┐│└┘╔═╗║╚╝`) and pure ASCII are safe together;
  block elements are not.**
- **A multi-row figlet wordmark cannot work.** GitHub's `pre` is line-height
  1.45 and glyphs fill the em box, not the line box, so every row is separated
  by a visible gap. `█`-fill figlets read as vertical stripes; box-drawing
  figlets (Calvin S) come apart into fragments. **Engrave the name into a
  single row instead** — here, on the panel's top rail.
- **`<div align="center">` centres each `<pre>` line individually**, so every
  line must be the same width or the art shears. `.test/widths.mjs` prints the
  code-point width of every line of every fenced block; the hero must report a
  single width.

**Prettier strips trailing whitespace inside fenced code blocks**, so padding a
line to width with a trailing space does not survive `npx prettier --write`. A
non-breaking space survives, but designing art that needs no trailing pad is
better.

### Verify a README by rendering it, not by reading it

Both of the failures above are invisible in source and obvious in a screenshot.

```powershell
gh api --method POST /markdown -F text=@README.md -f mode=markdown > .test\readme.fragment.html
node .test\preview.mjs     # wraps the fragment in GitHub-like CSS
$chrome = "$env:LOCALAPPDATA\ms-playwright\chromium-1194\chrome-win\chrome.exe"
& $chrome --headless=new --no-sandbox --disable-gpu --hide-scrollbars `
  --window-size=1120,2600 --virtual-time-budget=5000 `
  --screenshot="C:/abs/path/with/forward/slashes.png" "file:///C:/abs/path.html"
```

- **Use `mode=markdown`, never `mode=gfm`.** `gfm` is _comment_ rendering: it
  turns single newlines into `<br>`, so every wrapped paragraph in the file
  renders as hard-broken lines that will not appear in the real README. Grep the
  fragment for `<br` — it should be 0.
- GitHub's `pre` metrics, for the preview CSS: `13.6px/1.45 ui-monospace`,
  background `#f6f8fa`, padding 16px, page `max-width: 1012px`.
- The screenshot path must be **absolute with forward slashes**, and Chrome
  writes its "N bytes written" confirmation to **stderr**.
- An empty leading header cell in a markdown table renders as a blank column
  head. Name it.

`.test/` also holds `links.mjs`, which resolves every relative markdown link
across the README and docs — run it after any docs move.
