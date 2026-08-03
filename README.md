# Stemina

Split a track into six stems — bass, drums, vocals, guitar, piano and
everything else — without uploading it anywhere.

**[stemina.bpmtech.no](https://stemina.bpmtech.no)**

Stemina runs a 700 MB source-separation transformer inside the browser tab, on
the graphics card when there is one and on WebAssembly when there is not. There
is no backend, no account, and no upload. The only network request it makes is
fetching the model once, which it then keeps on the device.

## What it does

1. You open an audio file. It is decoded and resampled to 44.1 kHz stereo in a
   worker.
2. The model is fetched from Hugging Face and cached in the Origin Private File
   System. Interrupted downloads resume where they stopped.
3. The track is cut into four-second segments. Each becomes a complex
   spectrogram, is masked by the model, and is turned back into audio. Segments
   are cross-faded so the joins are inaudible.
4. You get six stems you can solo, mute, scrub and export as WAV, FLAC, MP3,
   Opus or a single ZIP.
5. On the slice bench you zoom into any stem, drag out a region, and cut it into
   its own file — with the edges tapered so it does not click, and snapped to
   zero crossings so the taper has nothing to hide.
6. The result stays on the device. Finished separations are listed on the
   opening screen and reopen in a second, without re-running the model. The
   three most recent are kept; older ones are deleted to protect the quota.

## Cutting samples

The studio has two benches. **Mix** is the whole track on one clock — six lanes,
solo, mute, transport. **Slice** is one stem up close.

Arm a stem by clicking its name; it grows and gains a level grid. Drag across it
to select, or grab an existing boundary to move it. `⌘`/`Ctrl` + wheel zooms
about the pointer, `Fit` frames the selection, `All` returns to the whole track.
Space auditions the selection, `Enter` cuts it, `Escape` clears it. Boundaries
can also be typed to the millisecond, for when a pointer is not precise enough.

Two details do the real work:

- **Edge fade.** Cutting mid-waveform leaves a step, and a step is a click. Both
  ends get a raised-cosine taper — 4 ms by default — and the curve is drawn on
  the waveform itself, so what you see is what the sample will sound like.
- **Zero-crossing snap.** Boundaries settle on the nearest zero crossing when
  the pointer is released, which leaves the taper almost nothing to do.

Cuts land in the sample bin as regions, not audio: a cut is a stem plus two
timestamps, so a bin full of them costs nothing and the file is built at the
moment you save it. Rename, audition, save individually, or take the lot as a
ZIP in any format the browser can encode.

## Running it

```bash
npm install
npm run dev
```

Then open the URL printed in the terminal. A WebGPU-capable browser — Chrome or
Edge 121+ — makes the difference between minutes and tens of minutes.

| Command                   | What it does                                                          |
| ------------------------- | --------------------------------------------------------------------- |
| `npm run dev`             | Dev server, with the cross-origin isolation headers the runtime needs |
| `npm run build`           | Typecheck, then build to `dist/`                                      |
| `npm run typecheck`       | Both TypeScript projects, no emit                                     |
| `npx eslint .`            | Lint                                                                  |
| `npx vitest run`          | DSP correctness, scheduler integration, and app render tests          |
| `npm run fixtures`        | Fetch `reference.npz` (49 MB) to enable the PyTorch parity tests      |
| `npm run brand`           | Regenerate the icons and the social card from the vector mark         |
| `npm run audit:mobile`    | Render at five phone and tablet metrics and report layout problems    |
| `npm run verify`          | Typecheck, lint, tests, build, and the build guard                    |
| `npm run check:build`     | Assert the built output is deployable and correctly packaged          |
| `npm run check:discovery` | Assert a live origin really serves `robots.txt` and friends           |

### Testing in a real browser

Unit tests cannot see the GPU, the workers, or cross-origin isolation, which is
where this app's hardest bug lived. `scripts/browser/` drives the built app
through real Chrome over the DevTools Protocol, with no dependencies:

```sh
npm run build
node scripts/browser/serve.mjs dist 8100
node scripts/browser/run-app.mjs          # ORIGIN=… to test a deployed site
```

It uploads an MP3 and records console, runtime log, network per worker, GPU
adapter details and the DOM, then reports what was in flight if anything
stalls. See [`scripts/browser/README.md`](scripts/browser/README.md).

To check a deployed origin without downloading the model:

```sh
node scripts/browser/check-origin.mjs        # ORIGIN=… for another host
```

That asks the browser itself whether `crossOriginIsolated` is true, which is
the only answer that counts — response headers can look right while the page
is not actually isolated, and the difference is one WebAssembly thread versus
many.

To check the layout at phone and tablet sizes, see
[Phones and tablets](#phones-and-tablets).

### Checking the maths against PyTorch

The transforms are verified against the model author's own capture rather than
only against themselves. `npm run fixtures` downloads `reference.npz` from the
model repo, and the parity tests then check that our forward STFT reproduces
the spectra `torch.stft` produced from the same audio, and that our inverse
reproduces the reference reconstruction. Without the fixture those tests skip,
so a fresh clone still passes.

### Hosting it

The site is a folder of static files, but not any host will do: it has to be
able to set `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` on
every response, because those are what allow the runtime to use more than one
thread. GitHub Pages cannot set response headers, which is why this is on Azure
Static Web Apps, configured in [`public/staticwebapp.config.json`](public/staticwebapp.config.json).

To put it on a domain of your own, create a `CNAME` from your subdomain to the
app's generated hostname, then:

```sh
node scripts/add-domain.mjs sub.example.com
```

That waits for the record, registers it with Azure, waits for the certificate,
and then checks the live origin really does serve the isolation headers.

If your DNS is on Cloudflare, set the record to **DNS only** — the grey cloud,
not the orange one — and leave it that way. A proxied record hides the CNAME, so
Azure cannot validate the domain; and because the certificate re-validates every
time it renews, turning the proxy on later breaks the site months afterwards.

One warning if you debug DNS by hand: **Cloudflare's own `1.1.1.1` reports no
CNAME** for names in a Cloudflare-hosted zone when asked for that record type
specifically, even though the record is there and every other resolver returns
it. Ask `8.8.8.8` before concluding anything.

### Being found

A single-page app has one page, so its metadata is static and lives in
[`index.html`](index.html): canonical URL, description, Open Graph and Twitter
cards, a `WebApplication` + `Person` JSON-LD graph, and a `<noscript>` block
that describes the app in prose for anyone — or anything — arriving without
JavaScript. `public/` carries `robots.txt`, `sitemap.xml`, `site.webmanifest`
and an [`llms.txt`](public/llms.txt) written for agents rather than crawlers.
AI crawlers are allowed; there is nothing here to protect, because there is no
user content on the server.

The icons and the 1200×630 social card are generated from one vector mark by
`npm run brand`, which rasterises through the Chromium that Playwright has
already downloaded — no image dependency, and no dependency in CI, because the
results are committed. The card draws the six stem colours as an arrangement,
with rests, which is the honest picture of what the app produces.

**The trap on this host.** Static Web Apps answers any path not listed in
`navigationFallback.exclude` with `index.html` and a **200**. A file that is
missing from the exclusion list does not 404 — it serves an HTML page to a
crawler that asked for `robots.txt`, at a plausible length, and looks fine in a
browser. `npm run check:build` therefore asserts every discovery file exists in
`dist/` and is excluded, and against a deployed site:

```sh
npm run check:discovery        # ORIGIN=… for another host
```

fetches each one and checks the bytes — PNG signatures, the ICO header, the
card's actual pixel dimensions, valid JSON in the manifest — rather than the
status code, which on this host proves nothing.

## How it is put together

```
packages/separator/     the engine — no React, no DOM assumptions
  dsp/                  FFT, STFT, inverse STFT, band energy
  runtime/              ONNX Runtime environment and session, with EP fallback
  cache/                OPFS model cache with resumable ranged downloads
  workers/              engine and DSP workers, and the RPC between them
  sink/                 where finished stems accumulate — memory or OPFS
  edit/                 regions, zero-crossing snap, tapered slice reads
  encode/               WAV, FLAC, MP3, Opus and streaming ZIP
  scheduler.ts          the three-stage pipeline and the overlap-add mixer
src/                    the application
  ui/                   design tokens, primitives, and the band ladder
  audio/                decode, peaks, waveform, multi-stem and clip players
  state/                capability, session, player and slice stores
  features/             one directory per screen
```

### The signal path

Everything that happens to the audio, in order. There is one path and nothing
branches off it:

| stage   | what it does                                                                               |
| ------- | ------------------------------------------------------------------------------------------ |
| decode  | `decodeAudioData`, then linear resampling to 44.1 kHz stereo                               |
| segment | 176,400-sample (4 s) windows, overlapped by 25 % at the default setting                    |
| STFT    | nFft 2048, hop 512, periodic Hann, `center=true`, `normalized=false` → `[1, 2, 1025, 345]` |
| model   | one ONNX graph, all six stems at once → `[1, 6, 2, 1025, 345]`                             |
| iSTFT   | weighted overlap-add, divided by the accumulated window energy                             |
| stitch  | raised-cosine crossfade between neighbouring segments, then flush to the sink              |
| export  | mediabunny — WAV, FLAC or MP3                                                              |

**Nothing repairs the audio.** Every stage after the model is reconstruction: it
turns spectra back into a continuous waveform, and it would be there whether or
not anything sounded wrong. There is no de-clicker, no de-noiser, no filtering,
no normalisation, no dither and no second model. Every coefficient is fixed and
none of them depends on the content, so what the graph emits is what you
download — to within −120 dBFS at the geometry the app actually ships
(`packages/separator/test/geometry.test.ts`). Why it stays that way is in [When a
stem ticks or hisses](#when-a-stem-ticks-or-hisses).

Two of those stages divide by something that can reach zero, and both guard it.
The inverse transform divides by the summed squared window at each sample, which
tapers away at the ends of a frame run, so samples where that sum falls below
1e-8 are zeroed rather than amplified into noise. The mixer divides by the summed
crossfade weight, which never drops below one, because the outermost edges of the
track are deliberately left unfaded.

The three heavy stages run at the same time in separate workers: while the graph
holds the GPU on segment _n_, the forward transform of _n+1_ and the inverse
transform of _n−1_ run beside it. The GPU is the bottleneck, so keeping it fed
rather than idle between transforms is most of the throughput.

### Driving the engine

The engine is a separate package with no dependency on the UI. It is driven
through a small facade shaped like a Transformers.js pipeline:

```ts
const separator = await pipeline('audio-to-audio', undefined, {
  device: 'auto',
  dtype: 'fp16',
  progress_callback: (load) => console.log(load.message),
});

const { stems } = await separator.separate(audio, {
  overlap: 0.25,
  onProgress: (p) => console.log(p.fraction),
});
```

That shape is deliberate. Transformers.js itself cannot host this model — its
spectrogram helper discards phase, which phase-sensitive separation cannot
survive — so the engine runs on ONNX Runtime Web directly while keeping the
ergonomics people expect. The reasoning is written up in
[ADR-0001](docs/adr/0001-no-transformers-js.md).

## Design notes

Six decisions worth reading before changing things:

- [ADR-0001](docs/adr/0001-no-transformers-js.md) — why not Transformers.js
- [ADR-0002](docs/adr/0002-upstream-audio-to-audio.md) — what an upstream
  `audio-to-audio` task would need
- [ADR-0003](docs/adr/0003-original-implementation.md) — the originality
  boundary against the reference implementation
- [ADR-0004](docs/adr/0004-cross-origin-isolation.md) — cross-origin isolation,
  and what it costs
- [ADR-0005](docs/adr/0005-no-analytics.md) — why there is no telemetry at all
- [ADR-0006](docs/adr/0006-opfs-for-model-weights.md) — why the 336 MB model
  lives in OPFS rather than Cache Storage

The whole build, told as one story — what broke, what measurement reversed, and
what is still unverified — is in
[**docs/build-story.md**](docs/build-story.md). The conference talk it became is
a self-contained deck at [`/talk/`](https://stemina.bpmtech.no/talk/); it opens
from `file://` too, so it runs from a USB stick with no network.

Contributor notes, including every gotcha that cost time, are in
[`.github/copilot-instructions.md`](.github/copilot-instructions.md).

## When it looks stuck

Starting the model takes about ten to forty seconds the first time on a device
— the runtime reads the 336 MB graph and hands it to your GPU. It cannot report
progress while that happens.

The Preparing screen shows what it can: how long the current step has run, and
how long since the engine last replied. Below it, **What's happening** is the
full record — every step, timed, including the silences, which are drawn as
dashed rules so a long pause is visible rather than merely felt. **Copy log**
puts the whole thing on the clipboard with your browser and device details
attached; there is no server to send it to, so that clipboard is the report.

After ninety seconds the app says plainly that this is longer than expected and
offers **Switch to WebAssembly** — much slower to run, but it starts on drivers
where WebGPU will not. At three minutes it stops waiting and switches by itself,
because a backend that has gone quiet is not going to answer.

Add `#debug` to the URL to make the runtime log everything it does. It costs
speed and applies from the next run, and it stays on until you turn it off.

## When a stem ticks or hisses

Solo a bass stem and you may hear faint ticks in time with the drums; solo a
sparse stem and you may hear a low hiss. Neither is a bug in the export, and
neither is a seam between segments. **A tick is a drum hit the model filed under
the wrong instrument**, and nothing downstream can take it back out.

That is measured, not inferred. Detecting the forty most prominent clicks in a
bass stem and asking what else is happening at those instants:

| stem  | clicks landing on a top-1 % drum onset | expected by chance |
| ----- | -------------------------------------- | ------------------ |
| bass  | 10 / 40                                | 0.4                |
| piano | 21 / 40                                | 0.4                |

Twenty-five and fifty-three times the chance rate. The mixture itself shows no
onset there at all — a kick inside a dense mix is unremarkable — so the click is
not something the file already had. The model heard a transient, split it, and
gave a share of it to an instrument that was not playing it.

Which is why the click sits where it does. Ninety-five per cent of its energy is
**below 500 Hz**: it is a kick drum, occupying exactly the range the bass is
there for. There is no band you can remove that contains the tick and not the
instrument.

The hiss is the other half of the same story. The model works on
time–frequency cells 2048 samples long — **46 ms** — and keeps or removes each
as a unit, so a transient that is not perfectly removed spreads its residue
across the whole cell, including the half that falls _before_ the hit. Measured
on real output that residue is symmetric about the transient and reaches about
23 ms either side, exactly the window half-width. Sound cannot arrive before its
own onset, which is what identifies it: it is the shape of the window, not the
shape of a drum.

In a mix you hear none of it, because the drums mask it. Alone, there is nothing
left to do the masking.

### What was tried

Every plausible repair was built and measured against real separations of the
same track. The numbers are A-weighted click prominence — how far a click stands
above its own surroundings to the ear — and none of them is a fix:

| change                                   | effect on clicks       | verdict                               |
| ---------------------------------------- | ---------------------- | ------------------------------------- |
| Low-pass at 3 kHz, where a bass is empty | −1.2 dB                | the tick is below 500 Hz              |
| Low-pass at 1 kHz                        | −3.2 dB                | dulls the instrument to buy 3 dB      |
| Segment overlap 25 % → 50 %              | 0 dB at p99            | ~1 dB off the hiss, nothing off ticks |
| Crossfade shape (raised cosine vs Tukey) | ≤ 0.10 dB              | already within 0.03 dB of optimal     |
| Mask sharpening (α-Wiener, α = 2)        | −5.7 dB, but 11 dB SDR | musical noise; far worse overall      |

The reason averaging cannot help is that there is nothing left to average away.
Where two segments overlap, the model separates the same audio twice on
different frame grids — and the two answers correlate at **r = 0.79**. Averaging
only removes the part of an error that differs between the two, so the ceiling
is 0.48 dB, and the crossfade already achieves 0.45 dB of it. The model does not
make a random mistake that a second look would catch; it makes the same
judgement both times, because it is a judgement.

### What actually helps

- **Play the stems together.** The click is a drum transient, so the drums stem
  covers it exactly. It is only exposed in solo.
- **Start from the best source you have.** A low-bitrate MP3 carries its own
  pre-echo, for the same reason, and separation strips away the masking that was
  hiding it.
- **Raise the overlap** if the problem is hiss rather than ticks. It buys about
  a decibel, and costs half as long again to run.
- **Edit it out** where one click is ruining a take. The Slice bench cuts on
  zero crossings with raised-cosine fades, which is the surgical version of this
  and the only one that knows which click you mean.

Stemina ships no de-clicker, and that is a decision rather than an omission: on
this evidence every automatic version either does nothing or removes the
instrument along with the artefact. The export stays a faithful copy of what the
model produced — the transform chain round-trips a chunk to within 120 dB of
full scale at the exact geometry the app ships
(`packages/separator/test/geometry.test.ts`), and the segment crossfade is
tested for seams at every overlap setting.

## Phones and tablets

Short answer: **the interface works on a phone. The separation is another
matter, and the app now says so on the device rather than letting you find out
forty minutes in.**

### What was measured

`scripts/browser/mobile-audit.mjs` drives real Chrome through the DevTools
Protocol at five device metrics — iPhone SE, iPhone 15, Pixel 8, iPhone 15
landscape, iPad mini — with touch emulation and mobile client hints, and
reports horizontal overflow, touch targets under 44 px, and anything pinned
that eats more than a quarter of the screen. It covers the landing page and,
through `dev-preview.html`, both studio benches.

```sh
node scripts/browser/mobile-audit.mjs        # the live site's landing page

npm run dev
ORIGIN=http://localhost:5173 \
PATHS='/,/dev-preview.html?view=mix,/dev-preview.html?view=slice&sel=1&cut=4' \
node scripts/browser/mobile-audit.mjs
```

The layout holds up from 375 px with no horizontal scroll anywhere. It found
one real defect: the sample bin's rows measured 420 px inside a 375 px screen
and `.rows` clips rather than scrolls, so **Save and delete were unreachable**,
not merely off-screen. Rows now wrap below 30 rem. Solo, mute and the bin's
keys keep their desk-sized 26–28 px look but get a 44 px hit area under
`@media (pointer: coarse)`, and the transport drops its keyboard hint there —
advice about the space bar is dead weight on a phone.

Emulation changes the viewport, the pointer and the user agent. **It does not
change the GPU**, so nothing below about speed or memory was measured on a
phone. It could not be: no device was available here.

### What the platforms support

|                                   | WebGPU                 | Threads             | Storage                                         |
| --------------------------------- | ---------------------- | ------------------- | ----------------------------------------------- |
| **Android, Chrome 121+**          | yes                    | yes, with COOP/COEP | quota is a share of free disk, usually ample    |
| **iOS / iPadOS 26+, any browser** | yes, on by default     | yes, Safari 15.2+   | ~1 GB per origin, **evicted after 7 idle days** |
| **iOS 17–25**                     | experimental flag only | yes                 | as above                                        |

Every iOS browser is WebKit underneath, so "Chrome on iPhone" is Safari's
engine and the row above applies to all of them.

### The honest judgement

A recent flagship will very likely **start**. Whether it finishes a full track
is a different question, and these are the reasons to doubt it:

- **Time.** The slowest machine this has been profiled on — an Intel Iris Xe,
  integrated, fp16, WebGPU — takes about 17.6 s per four-second segment, four
  to six times slower than real time. That laptop is roughly the _ceiling_ of
  what a phone GPU delivers, and a phone has less memory bandwidth and no fan.
  A four-minute track is sixty segments.
- **Heat.** Nothing in a phone is designed for twenty minutes of sustained
  compute. Throttling is not an edge case here, it is the expected path.
- **Backgrounding.** Lock the screen or switch apps and the work stops, and on
  iOS the tab may be discarded outright. There is no way to hold it.
- **Storage on iOS.** 336 MB of fp16 weights against a ~1 GB origin quota,
  before the stems, is tight — and the seven-day eviction clock means a monthly
  visit re-downloads the model every time. Adding the page to the home screen
  is the only thing that stops it.
- **Memory.** A per-tab ceiling that a 336 MB model comfortably fits on a
  desktop may not survive on a handheld. This is the most likely hard failure
  and the one thing here that is a guess.

So the app treats a handheld as **allowed but cautioned**. `capability.ts`
gains a `platform` probe — Chromium's `userAgentData.mobile` where it exists,
coarse-pointer-and-no-hover otherwise, plus a user-agent check because iPadOS
identifies itself as a Mac and is distinguishable only by having a
touchscreen — and `handheldAdvisory()` turns that into one note on the drop
screen. The runtime estimate is multiplied and hedged. Nothing is blocked: the
engine cannot know that a given phone will fail, and refusing one that would
have worked is the worse error.

Where a phone _does_ earn its keep is the studio: playing six stems, soloing,
scrubbing and cutting samples are all cheap next to inference. The catch is
that a saved session lives in that device's OPFS and nowhere else, so a phone
can only open what that phone separated. Getting the work onto a handheld
without doing the work on the handheld is not something this build can do.

## Requirements

- A browser with WebGPU for reasonable speed; anything with WebAssembly SIMD
  will still work, slowly.
- About 1 GB of free storage for the cached model.
- The page must be cross-origin isolated. `staticwebapp.config.json` and the
  Vite dev server both set `COOP: same-origin` and `COEP: require-corp`; a host
  that cannot set response headers — GitHub Pages, for instance — will run the
  runtime single-threaded.

## Credits

The model is not ours. See [NOTICE.md](NOTICE.md) for the full attribution
chain: the BS-RoFormer architecture by lucidrains, the training framework by
ZFTurbo, the checkpoint by jarredou, and the ONNX export by elicwhite.

## Licence

MIT for the application code. The model weights carry their own terms — check
the [model card](https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx).
