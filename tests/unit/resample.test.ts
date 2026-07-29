import { describe, expect, it } from 'vitest';
import {
  createResampleState,
  flushResample,
  resampleInto,
} from '../../src/audio/resample';

/**
 * The bug this guards against is invisible in a single-buffer test.
 *
 * A decoder hands audio over in chunks of whatever size it likes. Resampling
 * each chunk from a fresh phase snaps the read position back to an integer
 * input sample at every boundary, which puts a small step into the signal
 * every few thousand samples and quietly loses a fraction of a sample of
 * length each time. The property that matters is therefore not "the output
 * looks right" but "the output does not depend on how the input was divided".
 */

const RATIO = 44100 / 48000;

function run(chunks: readonly Float32Array[], ratio = RATIO): Float32Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const capacity = Math.ceil(total * ratio) + 2;
  const left = new Float32Array(capacity);
  const right = new Float32Array(capacity);
  const state = createResampleState();

  let written = 0;
  for (const chunk of chunks) {
    written = resampleInto(chunk, chunk, left, right, written, ratio, capacity, state);
  }
  written = flushResample(left, right, written, ratio, capacity, state);

  return left.subarray(0, written);
}

function split(source: Float32Array, sizes: readonly number[]): Float32Array[] {
  const chunks: Float32Array[] = [];
  let offset = 0;
  for (const size of sizes) {
    chunks.push(source.subarray(offset, Math.min(offset + size, source.length)));
    offset += size;
    if (offset >= source.length) break;
  }
  if (offset < source.length) chunks.push(source.subarray(offset));
  return chunks;
}

function ramp(length: number): Float32Array {
  // Deliberately small values: a ramp counting to 12000 exhausts float32's
  // significant digits, and the quantisation swamps the step it is measuring.
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) out[i] = i * 1e-3;
  return out;
}

function sine(length: number, frequency: number): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) out[i] = Math.sin((2 * Math.PI * frequency * i) / 48000);
  return out;
}

describe('resampleInto', () => {
  it('gives the same result however the input is chunked', () => {
    const source = sine(20_000, 440);
    const whole = run([source]);

    for (const sizes of [[1024], [1023], [4096, 777, 13, 9001], [1, 1, 1, 19_997]]) {
      const chunked = run(split(source, sizes));
      expect(chunked.length, `length for chunking ${sizes.join('/')}`).toBe(whole.length);
      for (let i = 0; i < whole.length; i += 1) {
        expect(chunked[i], `sample ${i} for chunking ${sizes.join('/')}`).toBeCloseTo(whole[i], 6);
      }
    }
  });

  it('keeps a linear ramp linear across chunk boundaries', () => {
    // Any phase reset shows up immediately here: a ramp resampled correctly is
    // still a ramp, with a constant step of 1/ratio.
    const out = run(split(ramp(12_000), [1000, 137, 3333, 41]));
    const step = 1e-3 / RATIO;

    // Relative tolerance, because float32 only carries ~7 digits and the
    // difference of two neighbouring ramp values sits right at that limit.
    // A phase reset would show up as a step near zero or near double — a 100%
    // error — so 1% is nowhere near loose enough to hide one.
    for (let i = 1; i < out.length - 2; i += 1) {
      const delta = out[i] - out[i - 1];
      expect(Math.abs(delta - step) / step, `step at ${i}`).toBeLessThan(0.01);
    }
  });

  it('produces the number of frames the ratio implies', () => {
    for (const [inRate, frames] of [
      [48000, 48_000],
      [22050, 22_050],
      [96000, 96_000],
      [8000, 8_000],
    ] as const) {
      const ratio = 44100 / inRate;
      const out = run(split(sine(frames, 220), [1024]), ratio);
      const expected = Math.round(frames * ratio);
      expect(Math.abs(out.length - expected), `${inRate} Hz`).toBeLessThanOrEqual(1);
    }
  });

  it('upsamples as well as it downsamples', () => {
    const source = sine(9_000, 300);
    const ratio = 44100 / 22050;
    const whole = run([source], ratio);
    const chunked = run(split(source, [500, 1, 2500, 61]), ratio);

    expect(chunked.length).toBe(whole.length);
    for (let i = 0; i < whole.length; i += 1) {
      expect(chunked[i]).toBeCloseTo(whole[i], 6);
    }
  });

  it('does nothing when there is no input', () => {
    const left = new Float32Array(8);
    const right = new Float32Array(8);
    const state = createResampleState();
    expect(resampleInto(new Float32Array(0), new Float32Array(0), left, right, 0, RATIO, 8, state))
      .toBe(0);
  });

  it('never writes past the capacity it is given', () => {
    const source = sine(5_000, 440);
    const capacity = 100;
    const left = new Float32Array(capacity);
    const right = new Float32Array(capacity);
    const state = createResampleState();

    let written = resampleInto(source, source, left, right, 0, RATIO, capacity, state);
    written = flushResample(left, right, written, RATIO, capacity, state);
    expect(written).toBeLessThanOrEqual(capacity);
  });
});
