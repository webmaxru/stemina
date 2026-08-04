# Ticks and hiss in a soloed stem

Solo a bass stem and you may hear faint ticks in time with the drums; solo a
sparse stem and you may hear a low hiss. Neither is a bug in the export, and
neither is a seam between segments. **A tick is a drum hit the model filed under
the wrong instrument**, and nothing downstream can take it back out.

## That is measured, not inferred

Detecting the forty most prominent clicks in a stem and asking what else is
happening at those instants:

| stem  | clicks landing on a top-1 % drum onset | expected by chance |
| ----- | -------------------------------------- | ------------------ |
| bass  | 10 / 40                                | 0.4                |
| piano | 21 / 40                                | 0.4                |

Twenty-five and fifty-three times the chance rate. The mixture itself shows an
onset at 1 / 40 — a kick inside a dense mix is unremarkable — so the click is
not something the file already had. The model heard a transient, split it, and
gave a share of it to an instrument that was not playing it. It is a separation
decision, and it reproduces identically every run.

Which is why the click sits where it does. Ninety-five per cent of its energy is
**below 500 Hz**: it is a kick drum, occupying exactly the range the bass is
there for. There is no band you can remove that contains the tick and not the
instrument.

## The hiss is the other half of the same story

The model works on time–frequency cells 2048 samples long — **46 ms** — and
keeps or removes each as a unit, so a transient that is not perfectly removed
spreads its residue across the whole cell, including the half that falls
_before_ the hit. Measured on real output that residue is symmetric about the
transient and reaches about 23 ms either side, exactly the window half-width.
Sound cannot arrive before its own onset, which is what identifies it: it is the
shape of the window, not the shape of a drum.

In a mix you hear none of it, because the drums mask it. Alone, there is nothing
left to do the masking.

## What was tried

Every plausible repair was built and measured against real separations of the
same track, captured from a real GPU. The numbers are A-weighted click
prominence — how far a click stands above its own surroundings to the ear — and
none of them is a fix:

| change                                   | effect on clicks       | verdict                               |
| ---------------------------------------- | ---------------------- | ------------------------------------- |
| Low-pass at 3 kHz, where a bass is empty | −1.2 dB                | the tick is below 500 Hz              |
| Low-pass at 1 kHz                        | −3.2 dB                | dulls the instrument to buy 3 dB      |
| Segment overlap 25 % → 50 %              | 0 dB at p99            | ~1 dB off the hiss, nothing off ticks |
| Crossfade shape (raised cosine vs Tukey) | ≤ 0.10 dB              | already within 0.03 dB of optimal     |
| Mask sharpening (α-Wiener, α = 2)        | −5.7 dB, but 11 dB SDR | musical noise; far worse overall      |

A complete high-cut module — calibrated detector plus a linear-phase FIR, tests
passing — was built and then **deleted**, because a tool that appears to address
clicks and does not is worse than none.

The reason averaging cannot help is that there is nothing left to average away.
Where two segments overlap, the model separates the same audio twice on
different frame grids — and the two answers correlate at **r = 0.79**. Averaging
only removes the part of an error that differs between the two, so the ceiling
is 0.48 dB, and the crossfade already achieves 0.45 dB of it. The model does not
make a random mistake that a second look would catch; it makes the same
judgement both times, because it is a judgement.

α-Wiener made things worse for a related reason: BS-RoFormer estimates stems
directly rather than predicting a mask, so there is no over-greedy mask to
correct.

## What actually helps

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

## Why no de-clicker ships

On this evidence every automatic version either does nothing or removes the
instrument along with the artefact. The export stays a faithful copy of what the
model produced — the transform chain round-trips a chunk to within 120 dB of
full scale at the exact geometry the app ships
(`packages/separator/test/geometry.test.ts`), and the segment crossfade is
tested for seams at every overlap setting.

A rule that came out of this, and that applies to any future measurement here:
**quote p99 or band energy, never p99.9 or a maximum.** An earlier "overlap 50 %
reduces the worst click by 12–25 dB" result was a single-sample order statistic.
At p99 over thousands of frames it is zero on all five stems, and the piano moves
the wrong way.
