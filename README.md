# Stemina

Split a track into six stems — bass, drums, vocals, guitar, piano and
everything else — without uploading it anywhere.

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
5. The result stays on the device. Finished separations are listed on the
   opening screen and reopen in a second, without re-running the model. The
   three most recent are kept; older ones are deleted to protect the quota.

## Running it

```bash
npm install
npm run dev
```

Then open the URL printed in the terminal. A WebGPU-capable browser — Chrome or
Edge 121+ — makes the difference between minutes and tens of minutes.

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server, with the cross-origin isolation headers the runtime needs |
| `npm run build` | Typecheck, then build to `dist/` |
| `npm run typecheck` | Both TypeScript projects, no emit |
| `npx eslint .` | Lint |
| `npx vitest run` | DSP correctness, scheduler integration, and app render tests |
| `npm run fixtures` | Fetch `reference.npz` (49 MB) to enable the PyTorch parity tests |

### Checking the maths against PyTorch

The transforms are verified against the model author's own capture rather than
only against themselves. `npm run fixtures` downloads `reference.npz` from the
model repo, and the parity tests then check that our forward STFT reproduces
the spectra `torch.stft` produced from the same audio, and that our inverse
reproduces the reference reconstruction. Without the fixture those tests skip,
so a fresh clone still passes.

## How it is put together

```
packages/separator/     the engine — no React, no DOM assumptions
  dsp/                  FFT, STFT, inverse STFT, band energy
  runtime/              ONNX Runtime environment and session, with EP fallback
  cache/                OPFS model cache with resumable ranged downloads
  workers/              engine and DSP workers, and the RPC between them
  sink/                 where finished stems accumulate — memory or OPFS
  encode/               WAV, FLAC, MP3, Opus and streaming ZIP
  scheduler.ts          the three-stage pipeline and the overlap-add mixer
src/                    the application
  ui/                   design tokens, primitives, and the band ladder
  audio/                decode, peaks, waveform, multi-stem player
  state/                capability, session and player stores
  features/             one directory per screen
```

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

Four decisions worth reading before changing things:

- [ADR-0001](docs/adr/0001-no-transformers-js.md) — why not Transformers.js
- [ADR-0002](docs/adr/0002-upstream-audio-to-audio.md) — what an upstream
  `audio-to-audio` task would need
- [ADR-0003](docs/adr/0003-original-implementation.md) — the originality
  boundary against the reference implementation
- [ADR-0004](docs/adr/0004-cross-origin-isolation.md) — cross-origin isolation,
  and what it costs
- [ADR-0005](docs/adr/0005-no-analytics.md) — why there is no telemetry at all

Contributor notes, including every gotcha that cost time, are in
[`.github/copilot-instructions.md`](.github/copilot-instructions.md).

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
