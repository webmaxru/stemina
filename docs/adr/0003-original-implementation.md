# ADR-003 — Original implementation, and why the differences are real

**Status:** Accepted
**Date:** 2026-02

## Context

A browser demo of this model already exists
([`elicwhite/bs-roformer-web`](https://github.com/elicwhite/bs-roformer-web)).
Stemina was required to be a genuinely separate application, not a reskin, a
fork or a transliteration of it.

That requirement is easy to state and easy to violate accidentally. This ADR
records the rules that were followed and the substantive design differences that
resulted, so the claim can be audited rather than merely asserted.

## The rules

1. **No code is copied or transliterated.** Not the FFT, not the pipeline, not
   the user interface, not the WAV writer. Nothing.
2. **What is legitimately shared is the model and its published contract** —
   tensor names, tensor shapes, STFT parameters and stem ordering. All of it is
   documented on the model card as the model's public interface. Two independent
   programs that call the same API are not derivatives of one another.
3. **Attribution is given anyway** ([`NOTICE.md`](../../NOTICE.md)), because the
   lineage is MIT and because it is correct. Attribution is not derivation.

## The differences, and why each is a real one

These were chosen because each is better, not to manufacture distance.

### Real-input dual-channel packed FFT

A naive implementation performs one complex FFT per channel per frame, feeding
real-valued input with a zeroed imaginary part — wasting half of every
transform.

Stemina packs the stereo pair into a single complex signal, `z = L + iR`,
transforms once, and recovers both spectra from the Hermitian symmetry of the
result:

```
L̂[k] = ( Z[k] + conj(Z[N−k]) ) / 2
R̂[k] = ( Z[k] − conj(Z[N−k]) ) / 2i
```

Forward: 345 transforms per chunk instead of 690. Inverse: 2,070 instead of
4,140. This is exact, not an approximation, and it is verified against a naive
DFT in the test suite.

### Streaming sink — O(chunk) memory instead of O(track)

Holding six stems as `Float32Array` for a five-minute song costs roughly 635 MB,
on top of a 336 MB model. That is a tab crash, not a design.

The overlap-add geometry means that once segment *i+1* has been mixed, every
sample before `(i+1) · step` is final and immutable. Stemina exploits that: it
keeps a rolling window of exactly one chunk per stem and channel — about 8.5 MB
in total, **independent of track length** — and flushes finalised samples to
Origin Private File System storage as it goes.

This is the single largest architectural difference in the project, and it is
what makes long tracks work at all. It also produces session persistence and
Wave 2's editing substrate for free.

### Three-stage pipelining

The forward STFT for segment *n+1*, the model run for segment *n*, and the
inverse STFT for segment *n−1* execute concurrently across dedicated workers,
with every buffer moved as a transferable rather than copied. The GPU does not
wait for JavaScript.

### Resumable model download

Hugging Face's CDN advertises `Accept-Ranges: bytes`. Stemina therefore resumes
an interrupted 336 MB download with a ranged request guarded by `If-Range`
against the stored ETag, instead of starting over. On a poor connection this is
the difference between a usable app and an unusable one.

### Execution-provider fallback that covers first-run failure

A WebGPU session can create successfully and then fail on its first inference —
or, worse, silently return all zeros on some drivers. Stemina retries on
WebAssembly in both cases and tells the user plainly what happened.

### Mediabunny for decode and every export

One typed library covers MP3, WAV, FLAC, M4A and OGG input and WAV-16, WAV-f32,
MP3 and FLAC output, with `canEncodeAudio()` giving honest per-format feature
gating. No hand-rolled muxer.

### Library / application split

`@stemina/separator` is a standalone package with no React dependency, enforced
by a lint rule that forbids importing React, the store, or any application code
from inside it. The engine is a reusable artefact, not a folder of scripts.

### An entirely original interface

Different information architecture, different interaction model, different
visual language: a dark studio aesthetic built around a six-lane multi-track
player with per-stem accent colours, a device-readiness panel that explains what
a machine can and cannot do before anything is uploaded, and honest progress
reporting including realtime factor and per-stage timings.

## One thing Stemina says that the interface could hide

The graph always emits all six stems. Deselecting stems saves inverse-STFT time,
memory and encoding time — it does **not** save GPU time. Stemina states this in
the configuration step rather than implying a speed-up it cannot deliver.

## Consequences

More code was written than strictly necessary to make the model run in a
browser. In exchange, Stemina handles long tracks without crashing, survives
interrupted downloads, degrades honestly on machines without WebGPU, and owns
an engine that can be reused.

An originality review pass is part of the delivery plan, checking not just that
no code was copied but that no structure was unconsciously mirrored.
