<div align="center">

```
╔══ S T E M I N A ═════════════════════════════════════════════╗
║                                                              ║
║   your file  -+##*=-.-+*#+=.-=*#*=--+##*=-.-+*#+=.-=*#*=--   ║
║                              │                               ║
║       decode → STFT → BS-RoFormer → iSTFT → crossfade        ║
║             on your GPU · in a worker · offline              ║
║                              │                               ║
║   bass       .-..-..=-..-..-..=-..-..-..=-..-..-..=-..-..-   ║
║   drums      #.=.*.-.#.=-#.=.*.-.#.=-#.=.*.-.#.=-#.=.*.-.#   ║
║   other      -=-==-=--=-==-=--=-==-=--=-==-=--=-==-=--=-==   ║
║   vocals     .-+*#*+-..-=*#*=-..-+*#*+-..-=*#*=-..-+*#*+-.   ║
║   guitar     ..+*=.....+*=.....+*=.....+*=.....+*=.....+*=   ║
║   piano      #*=-.....*+-......#*=-.....*+-......#*=-.....   ║
║                                                              ║
╚══════════════════════════════════════════════════════════════╝
```

**Every track is a sample pack.** Split one into six stems in a browser tab —
on your GPU, offline, without uploading your audio.

[![Live · stemina.bpmtech.no](https://img.shields.io/badge/live-stemina.bpmtech.no-ff4d14?style=flat-square)](https://stemina.bpmtech.no)
[![Your audio never leaves the device](https://img.shields.io/badge/your%20audio-never%20uploaded-1f9d55?style=flat-square)](docs/adr/0010-legal-basis-for-usage-counts.md)
[![WebGPU with a WebAssembly fallback](https://img.shields.io/badge/WebGPU-WASM%20fallback-7a5cff?style=flat-square)](docs/adr/0004-cross-origin-isolation.md)
[![ONNX Runtime Web 1.27](https://img.shields.io/badge/ONNX%20Runtime%20Web-1.27-2b7fd4?style=flat-square)](docs/adr/0001-no-transformers-js.md)
[![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square)](docs/development.md)
[![MIT](https://img.shields.io/badge/licence-MIT-6b7280?style=flat-square)](LICENSE)

</div>

---

The sample you want is usually locked inside a finished record. Stemina runs a
336 MB source-separation transformer inside the browser tab — on the graphics
card when there is one, on WebAssembly when there is not — and hands back the
parts. There is no account or audio upload. The model is downloaded once and
kept on the device.

## Features

- **Six stems, not four** — bass, drums, vocals, guitar, piano and everything
  else, from one pass of a BS-RoFormer graph.
- **Your recordings stay on your device.** Optional cookieless usage counts
  are off until you tick the box in the footer, because Norwegian law requires
  consent for them. PostHog EU then receives known page paths, operation
  categories, settings, counts and measurements through `yes.salnikov.no`,
  with your IP address and user agent on the requests, never recordings,
  filenames or track names.
  [What is sent, and why it needs consent](docs/adr/0010-legal-basis-for-usage-counts.md).
- **WebGPU, with a real fallback.** If the adapter is missing or the driver
  refuses, the run continues on WebAssembly instead of failing.
- **Works offline after the first run, and installs as an app.** A service
  worker keeps the app and the guides on the device, so
  stemina.bpmtech.no opens with no connection. The model is kept in the Origin
  Private File System by [offlibrary](https://github.com/webmaxru/offlibrary):
  checked against the SHA-256 Hugging Face publishes, resumed where an
  interrupted download stopped, downloaded once across tabs, and deletable
  from the configure screen. A new version never reloads the page by
  itself: Stemina says one is available and applies it when you click
  Reload or reload the tab, and never during a separation. Rollback switches
  for both are in [ROLLBACK.md](ROLLBACK.md).
- **Batch processing with an editable queue.** Add several tracks, reorder or
  remove waiting work, monitor overall progress, and retry a failed file
  without stopping the rest.
- **A studio, not a download button.** Six lanes on one clock with solo, mute,
  gain and a scrubbable transport.
- **A slice bench.** Zoom into a stem, drag out a region, and cut it to its own
  file — snapped to zero crossings, with the fade curve drawn on the waveform.
- **Export into the next tool** — WAV 16-bit or float, every stem as a
  streaming ZIP, or a portable Ableton project with the stems already aligned
  on separate audio tracks.
- **Sessions come back.** Finished separations are already on disk, so they
  reopen in about a second without re-running the model.
- **Stem memory that does not grow with the track.** Stems flush to disk as they
  are made, so their buffer is the same 8.5 MB for a thirty-minute mix as for a
  three-minute one. The decoded source still sits in memory, which is why a
  track is capped at 30 minutes.

## Quick start

Open **[stemina.bpmtech.no](https://stemina.bpmtech.no)** in Chrome or Edge 121+
and drop in a file. Nothing to install.

To run it yourself:

```bash
npm install
npm run dev
```

Node 20.19+. The dev server sets the cross-origin isolation headers the runtime
needs; see [Deploying](docs/deploying.md) for why not every host can serve this.

## How it works

The track is cut into four-second segments. Each becomes a complex spectrogram,
goes through one ONNX graph that emits all six stems at once, and is turned back
into audio. Neighbouring segments are cross-faded so the joins are inaudible,
and the result is flushed to disk as it is produced.

| Piece    | What it is                                                                                                                     |
| -------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Model    | [`elicwhite/bs-roformer-sw-6stem-onnx`](https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx) — fp16 336 MB, fp32 669 MB |
| Runtime  | ONNX Runtime Web 1.27 · WebGPU, falling back to WebAssembly SIMD                                                               |
| Chunk    | 176,400 samples — exactly 4.0 s at 44.1 kHz, and not a tunable                                                                 |
| Analysis | nFft 2048 · hop 512 · Hann · `center=true` — verified against `torch.stft`                                                     |
| App      | React 19 · Vite 7 · TypeScript strict · no backend of any kind                                                                 |
| Host     | Azure Static Web Apps, free tier                                                                                               |

There is **no post-processing**. Everything after the model is reconstruction —
no de-clicker, no de-noiser, no filtering, no dither. What the graph emits is
what you download. [Why that stays true](docs/audio-artifacts.md).

## Documentation

| Document                                   | What is in it                                                        |
| ------------------------------------------ | -------------------------------------------------------------------- |
| [Using Stemina](docs/user-guide.md)        | The run, both benches, keyboard, export formats                      |
| [Architecture](docs/architecture.md)       | The engine, the signal path, the model contract                      |
| [Development](docs/development.md)         | Commands, the real-browser harness, PyTorch parity                   |
| [Deploying](docs/deploying.md)             | Cross-origin isolation, Azure, custom domains                        |
| [Troubleshooting](docs/troubleshooting.md) | When it looks stuck, and what to do                                  |
| [Ticks and hiss](docs/audio-artifacts.md)  | What they are, and why no filter removes them                        |
| [Phones and tablets](docs/mobile.md)       | What was measured, and the honest judgement                          |
| [The build story](docs/build-story.md)     | The whole thing as one story — what broke, what measurement reversed |
| [Decisions (ADRs)](docs/adr/)              | Seven of them, starting with why not Transformers.js                 |

The conference talk this became is a self-contained deck at
[`/talk/`](https://stemina.bpmtech.no/talk/). It opens from `file://` too, so it
runs from a USB stick with no network.

Contributor notes — every gotcha that cost someone time — are in
[`.github/copilot-instructions.md`](.github/copilot-instructions.md).

## Requirements

- **WebGPU** for reasonable speed. Anything with WebAssembly SIMD still works,
  slowly.
- **About 1 GB of free storage** for the cached model.
- **A cross-origin isolated page.** `COOP: same-origin` and
  `COEP: require-corp` are what allow more than one WebAssembly thread; a host
  that cannot set response headers will run the runtime single-threaded.

## Credits

The model is not ours. [NOTICE.md](NOTICE.md) has the full attribution chain:
the BS-RoFormer architecture by lucidrains, the training framework by ZFTurbo,
the checkpoint by jarredou, and the ONNX export by elicwhite.

## Licence

[MIT](LICENSE) for the application code. The model weights carry their own
terms — check the
[model card](https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx).
