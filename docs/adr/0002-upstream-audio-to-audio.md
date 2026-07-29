# ADR-002 — What first-class `audio-to-audio` in Transformers.js would require

**Status:** Informational
**Date:** 2026-02

## Context

ADR-001 records why Stemina does not build on Transformers.js today. This ADR
records the other half of that investigation: what would have to change upstream
for a model like BS-RoFormer to be a first-class Transformers.js pipeline.

It is written so that the finding survives the project — either as the basis of
an upstream contribution, or as the checklist that tells a future maintainer
whether migration has become viable.

## The five gaps

### 1. A registrable task, or an `audio-to-audio` entry

`SUPPORTED_TASKS` is frozen and module-local. Two paths exist:

- **Open registration** — export a `registerPipeline(name, definition)` hook.
  This is what PR #684 proposes. It solves the general problem and would let
  Stemina live entirely outside the library.
- **Add the task upstream** — an `audio-to-audio` entry with a
  `SourceSeparationPipeline` class. Narrower, but it makes separation a
  first-class citizen alongside `automatic-speech-recognition`.

The second is more useful to the ecosystem; the first is more useful to us.

### 2. A complex spectrogram

`spectrogram()` must honour `power: null` by returning interleaved or paired
real and imaginary components instead of `re ** 2 + im ** 2`. The option is
already documented as doing this; only the implementation is missing.

This is the smallest change with the largest effect. Every phase-sensitive audio
model — separation, enhancement, vocoding, bandwidth extension — is blocked on
it.

### 3. An inverse STFT

A `Spectrogram.invert()` or standalone `istft()` supporting:

- window-sum (WOLA) normalisation with a guard against near-zero denominators,
- `center` handling that strips the padding the forward transform added,
- true complex input, so that no phase estimation is needed.

Griffin–Lim is not a substitute. A separation model's whole output *is* phase
information; estimating it discards the result.

### 4. Model loading that tolerates bare exports

Two relaxations:

- `config.json` optional when the pipeline supplies its own contract, rather
  than fetched as required in `src/configs.js`.
- Literal weight filenames permitted, instead of only
  `${subfolder}/${model_file_name}${dtypeSuffix}.onnx`.

Many community ONNX exports — including this one — are a bare `.onnx` at the
repository root. Today the library cannot see them.

### 5. Execution-provider fallback

`device: 'auto'` should mean *try WebGPU, fall back to WebAssembly*, including
when the failure surfaces on the **first inference** rather than at session
creation. Stemina found that distinction matters in practice: a session can
create successfully and then fail on its first run, and a fallback that only
covers creation leaves the user with a dead page.

## The additional thing separation needs

Even with all five, a separation pipeline needs something the library has no
concept of: **chunked processing with overlap-add**. The BS-RoFormer trace is
rigid at exactly 176,400 input samples. Anything longer must be segmented,
processed, cross-faded and reassembled — while streaming output to storage so
that memory does not scale with track length.

That is a genuine pipeline responsibility, not a utility function. It is also
the part of Stemina we would most want to contribute, because it is the part
every future separation model will need.

## Assessment

Gaps 2 and 3 are self-contained and could be contributed independently of any
decision about task registration. They are the natural first pull request, and
they unblock far more than this project.

Until then, Stemina's own facade (`packages/separator/src/pipeline.ts`) stands
in for the API that does not yet exist, and is written to be replaceable by it.
