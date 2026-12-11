# Architecture

Two halves. `packages/separator/` is the engine: no React, no DOM assumptions,
no knowledge that a user interface exists. `src/` is the application that drives
it.

```
packages/separator/     the engine
  dsp/                  FFT, STFT, inverse STFT, band energy
  runtime/              ONNX Runtime environment and session, with EP fallback
  cache/                OPFS model cache with resumable ranged downloads
  workers/              engine and DSP workers, and the RPC between them
  sink/                 where finished stems accumulate — memory or OPFS
  edit/                 regions, zero-crossing snap, tapered slice reads
  encode/               WAV, FLAC, MP3 and streaming ZIP
  scheduler.ts          the three-stage pipeline and the overlap-add mixer
src/                    the application
  ui/                   design tokens, primitives, and the band ladder
  audio/                decode, peaks, waveform, multi-stem and clip players
  state/                capability, session, player and slice stores
  features/             one directory per screen
```

## The model contract

The graph is rigid, and treating it as anything else produces wrong audio rather
than an error.

|            |                                                                                                     |
| ---------- | --------------------------------------------------------------------------------------------------- |
| Model      | [`elicwhite/bs-roformer-sw-6stem-onnx`](https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx) |
| Weights    | fp16 336 MB (default) · fp32 669 MB                                                                 |
| Input      | `spec_real`, `spec_imag` — float32 `[1, 2, 1025, 345]`                                              |
| Output     | `out_spec_real`, `out_spec_imag` — float32 `[1, 6, 2, 1025, 345]`                                   |
| Chunk      | 176,400 samples, exactly 4.0 s at 44.1 kHz                                                          |
| Analysis   | nFft 2048 · hop 512 · periodic Hann · `center=true` · `normalized=false`                            |
| Stem order | `bass, drums, other, vocals, guitar, piano`                                                         |
| Graph      | 6,627 nodes, all placed on the WebGPU provider                                                      |

**The chunk length is not a tunable.** BS-RoFormer caches rotary embeddings by
sequence length, so feeding a different `T` does not raise — it silently
produces wrong audio.

**The graph always emits all six stems.** Deselecting one saves inverse
transform, memory and encoding; it saves no GPU time.

## The signal path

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
(`packages/separator/test/geometry.test.ts`). Why it stays that way is in
[Ticks and hiss](audio-artifacts.md).

Two of those stages divide by something that can reach zero, and both guard it.
The inverse transform divides by the summed squared window at each sample, which
tapers away at the ends of a frame run, so samples where that sum falls below
1e-8 are zeroed rather than amplified into noise. The mixer divides by the summed
crossfade weight, which never drops below one, because the outermost edges of the
track are deliberately left unfaded.

## Two transforms for the price of one

A four-second stereo chunk needs 2 channels × 345 frames of complex spectra. The
obvious approach runs 690 complex FFTs over real-valued input, which throws away
half of each transform. Packing the stereo pair into one complex signal instead —
`z[n] = L[n]·w[n] + i·R[n]·w[n]` — and separating the two spectra from the
result's Hermitian symmetry costs **345** transforms. Exactly, not
approximately. The inverse does the same in reverse, so six stems cost 2,070
transforms rather than 4,140.

## Keeping the GPU fed

The three heavy stages run at the same time in separate workers: while the graph
holds the GPU on segment _n_, the forward transform of _n+1_ and the inverse
transform of _n−1_ run beside it. The GPU is the bottleneck, so keeping it fed
rather than idle between transforms is most of the throughput.

## Memory does not grow with the track

Holding six stems in memory for a five-minute song is about 635 MB, on top of a
336 MB model. Because of the overlap-add geometry, every sample before the next
segment's start is final once that segment has been mixed — so the sink flushes
it to OPFS and keeps only a rolling four-second window per stem. That is about
8.5 MB total, **independent of track length**, and it is also why a finished
separation is already on disk and can be reopened without re-running anything.

## Driving the engine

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
ergonomics people expect. The reasoning is in
[ADR-0001](adr/0001-no-transformers-js.md).

## Decisions

- [ADR-0001](adr/0001-no-transformers-js.md) — why not Transformers.js
- [ADR-0002](adr/0002-upstream-audio-to-audio.md) — what an upstream
  `audio-to-audio` task would need
- [ADR-0003](adr/0003-original-implementation.md) — the originality boundary
  against the reference implementation
- [ADR-0004](adr/0004-cross-origin-isolation.md) — cross-origin isolation, and
  what it costs
- [ADR-0006](adr/0006-opfs-for-model-weights.md) — why the model lives in OPFS
  rather than Cache Storage
- [ADR-0007](adr/0007-agentprose-on-guide-pages.md) — agentprose on the guide
  pages only, served from this origin
- [ADR-0008](adr/0008-offlibrary-and-service-worker.md) — offline library and
  the service worker
- [ADR-0011](adr/0011-product-analytics-with-posthog.md) — PostHog product
  analytics through the `yes.salnikov.no` proxy, with a wire allowlist

ADR numbers 0005, 0009 and 0010 are retired; their files were removed when
ADR-0011 replaced them.

The whole build told as one story — what broke, what measurement reversed, and
what is still unverified — is in [the build story](build-story.md).
