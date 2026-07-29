# ADR-001 — Do not build on Transformers.js

**Status:** Accepted
**Date:** 2026-02
**Deciders:** Stemina engineering

## Context

Stemina must run an ONNX model (`elicwhite/bs-roformer-sw-6stem-onnx`) entirely
in the browser. `@huggingface/transformers` (Transformers.js) is the obvious
candidate: it wraps ONNX Runtime Web, handles Hugging Face model resolution and
caching, exposes a WebGPU device option, and gives developers a familiar
`pipeline()` API.

The brief explicitly asked whether Stemina could use Transformers.js, and
whether audio-to-audio separation could be contributed to it as a new task.

Both questions were investigated against the published source of v3.8.1 and the
v4 branch.

## Findings

Each of these was verified in the library's source, not inferred from
documentation.

**1. Custom tasks cannot be registered.**
`SUPPORTED_TASKS` in `src/pipelines.js` is a module-local `Object.freeze({...})`.
It is never exported and there is no registration hook. `pipeline()` throws
`Unsupported pipeline` for anything not in that frozen object. The pull request
that would add custom-pipeline registration (#684) is open and unmerged.

**2. There is no `audio-to-audio` task.**
It is absent from the registry, and the v4 README's task-support table lists
Audio-to-Audio as explicitly unsupported. Requests for it (#788, #1192, #1340)
are open.

**3. The model cannot be loaded as published.**
`src/configs.js` fetches `config.json` as a required file; our repository has
none, because a bare ONNX export does not need one. Weight paths are also
*constructed* rather than taken literally — `${subfolder}/${model_file_name}${dtypeSuffix}.onnx`
— and the repository's layout does not match that shape. There is no public API
for handing the library pre-fetched model bytes: `env.customCache` accepts a
Cache-like object, but nothing accepts a `Uint8Array`, and `ort.InferenceSession`
is never exposed.

**4. The STFT discards phase. This is fatal.**
`spectrogram()` in `src/utils/audio.js` documents `power: null` as producing a
complex spectrogram, but the implementation writes `re ** 2 + im ** 2` in every
branch. Our model consumes `spec_real` and `spec_imag` as separate float32
tensors and produces masked complex spectra that must be inverted back to audio.
Magnitude alone cannot do this.

**5. There is no inverse STFT.**
No iSTFT, no Griffin–Lim, no reconstruction utility of any kind exists in the
tree. Transformers.js has never needed to turn a spectrogram back into audio.

**6. There is no execution-provider fallback.**
The `device` option maps to an ORT execution-provider list. A WebGPU session
that fails to create is not retried on WebAssembly. Stemina requires that
fallback to be reliable and visible to the user.

## Decision

**Build directly on `onnxruntime-web`.**

Transformers.js supplies none of the three things this problem actually needs —
the task type, a phase-preserving STFT, and an inverse STFT — while adding a
model-resolution layer that our model does not fit. It would be a wrapper we
fight rather than a foundation we stand on.

**But keep the ergonomics.** Stemina ships `@stemina/separator`, a standalone
framework-agnostic package whose public surface is deliberately shaped like a
Transformers.js pipeline:

```ts
const separate = await pipeline('audio-to-audio', 'elicwhite/bs-roformer-sw-6stem-onnx', {
  device: 'webgpu',
  dtype: 'fp16',
  progress_callback,
});
const { stems } = await separate(file, { overlap: 0.25 });
```

The snake_case `progress_callback` is not an inconsistency; it is a deliberate
echo of the API this could one day become.

## Consequences

**Good.**
- Full control over session creation, execution-provider fallback and tensor
  lifetime — all of which matter when a single tensor is 37 MiB and the model
  is 336 MB.
- The DSP is ours, so it can be exact (see ADR-003 on the real-pair FFT) and
  can be unit-tested against a reference implementation.
- `@stemina/separator` has no React dependency and could be published, reused,
  or proposed upstream unchanged.

**Bad.**
- We implement and maintain model caching, progress reporting and device
  detection ourselves. This is roughly 1,500 lines that Transformers.js would
  otherwise have provided.
- We do not inherit future Transformers.js improvements automatically.

**Mitigation.** The facade boundary is narrow and documented. If Hugging Face
ships a real `audio-to-audio` task with complex spectrogram support, migration
means reimplementing one file.

ADR-002 records what such an upstream contribution would require.
