import { describe, expect, it } from 'vitest';
import { MemoryStemSink } from '../src/sink/memoryStemSink';
import {
  clampRegion,
  findZeroCrossing,
  regionLength,
  regionSeconds,
  snapRegion,
  toMono,
} from '../src/edit/region';
import {
  applyFadeIn,
  applyFadeOut,
  DEFAULT_FADE_MS,
  fadeSamples,
  measureSlice,
  readSlice,
} from '../src/edit/slice';
import type { StemId } from '../src/contract';

const RATE = 44100;
const STEMS: readonly StemId[] = ['bass', 'drums'];

/** A sink holding a known signal, so a slice can be checked sample by sample. */
async function sinkOf(
  length: number,
  fill: (index: number, channel: 0 | 1) => number,
): Promise<MemoryStemSink> {
  const sink = new MemoryStemSink();
  await sink.begin(STEMS, length, RATE);

  const left = new Float32Array(length);
  const right = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    left[i] = fill(i, 0);
    right[i] = fill(i, 1);
  }

  for (let index = 0; index < STEMS.length; index++) await sink.write(index, 0, left, right);
  await sink.finish();
  return sink;
}

/** A ramp is the cheapest signal whose every sample identifies its own index. */
const ramp = (index: number, channel: 0 | 1): number => index * 0.001 + channel * 0.5;

describe('regions', () => {
  it('orders, truncates and bounds whatever it is given', () => {
    expect(clampRegion({ start: 900, end: 100 }, 1000)).toEqual({ start: 100, end: 900 });
    expect(clampRegion({ start: -50, end: 5000 }, 1000)).toEqual({ start: 0, end: 1000 });
    expect(clampRegion({ start: 10.9, end: 20.9 }, 1000)).toEqual({ start: 10, end: 20 });
    expect(clampRegion({ start: 400, end: 400 }, 1000)).toEqual({ start: 400, end: 400 });
  });

  it('measures length in samples and seconds', () => {
    expect(regionLength({ start: 100, end: 400 })).toBe(300);
    expect(regionSeconds({ start: 0, end: RATE / 2 }, RATE)).toBeCloseTo(0.5, 12);
  });

  it('averages channels for display and snapping', () => {
    const mono = toMono(Float32Array.from([1, -1, 0.5]), Float32Array.from([-1, 1, 0.5]));
    expect(Array.from(mono)).toEqual([0, 0, 0.5]);
  });
});

describe('zero crossings', () => {
  // A sawtooth crossing zero exactly every 50 samples. A sine would not:
  // Math.sin(Math.PI) is 1.2e-16, so its "zeros" still have a sign and the
  // crossing lands a sample later than the arithmetic suggests.
  const wave = new Float32Array(4100);
  for (let i = 0; i < wave.length; i++) {
    const phase = (i % 100) / 100;
    wave[i] = phase < 0.5 ? phase : phase - 1;
  }

  it('finds the crossing a point already sits on', () => {
    expect(findZeroCrossing(wave, 50, 64)).toBe(50);
    expect(findZeroCrossing(wave, 100, 64)).toBe(100);
  });

  it('returns the nearest crossing, not the first one in some direction', () => {
    // 60 is ten past a crossing and forty short of the next.
    expect(findZeroCrossing(wave, 60, 64)).toBe(50);
    // 45 is five short of one and forty-five past the last.
    expect(findZeroCrossing(wave, 45, 64)).toBe(50);
  });

  it('gives up rather than moving a boundary further than allowed', () => {
    expect(findZeroCrossing(wave, 75, 10)).toBe(75);
  });

  it('treats an exact zero as a crossing', () => {
    const signal = Float32Array.from([0.5, 0.5, 0, -0.5]);
    expect(findZeroCrossing(signal, 3, 4)).toBe(2);
  });

  it('never lands outside the buffer', () => {
    const constant = new Float32Array(32).fill(0.25);
    expect(findZeroCrossing(constant, 0, 64)).toBe(0);
    expect(findZeroCrossing(constant, 31, 64)).toBe(31);
  });

  it('snaps both boundaries of a region through the sink', async () => {
    const length = 4000;
    const sink = await sinkOf(length, (i) => wave[i]);

    const snapped = await snapRegion(sink, 0, { start: 1010, end: 2040 }, length);

    expect(snapped.start).toBe(1000);
    expect(snapped.end).toBe(2050);
  });
});

describe('ranged reads', () => {
  it('returns exactly the requested window', async () => {
    const sink = await sinkOf(1000, ramp);

    const window = await sink.readRange(0, 0, 100, 110);

    expect(window.length).toBe(10);
    expect(window[0]).toBeCloseTo(0.1, 6);
    expect(window[9]).toBeCloseTo(0.109, 6);
  });

  it('clamps to the stem instead of reading past the end', async () => {
    const sink = await sinkOf(1000, ramp);

    expect((await sink.readRange(0, 0, 990, 5000)).length).toBe(10);
    expect((await sink.readRange(0, 0, -50, 10)).length).toBe(10);
    expect((await sink.readRange(0, 0, 800, 700)).length).toBe(0);
  });

  it('hands back a copy, so fading a slice cannot damage the stem', async () => {
    const sink = await sinkOf(1000, ramp);

    const first = await sink.readRange(0, 0, 100, 110);
    first.fill(0);
    const second = await sink.readRange(0, 0, 100, 110);

    expect(second[0]).toBeCloseTo(0.1, 6);
  });

  it('keeps the channels apart', async () => {
    const sink = await sinkOf(1000, ramp);

    const left = await sink.readRange(0, 0, 0, 4);
    const right = await sink.readRange(0, 1, 0, 4);

    expect(right[0] - left[0]).toBeCloseTo(0.5, 6);
  });
});

describe('fades', () => {
  it('starts a fade-in at silence and ends it at unity', () => {
    const channel = new Float32Array(64).fill(1);
    applyFadeIn(channel, 32);

    expect(channel[0]).toBe(0);
    expect(channel[31]).toBeCloseTo(1, 2);
    expect(channel[32]).toBe(1);
  });

  it('ends a fade-out at silence', () => {
    const channel = new Float32Array(64).fill(1);
    applyFadeOut(channel, 32);

    expect(channel[63]).toBe(0);
    expect(channel[32]).toBeCloseTo(1, 2);
    expect(channel[31]).toBe(1);
  });

  it('rises monotonically', () => {
    const channel = new Float32Array(128).fill(1);
    applyFadeIn(channel, 128);

    for (let i = 1; i < 128; i++) expect(channel[i]).toBeGreaterThan(channel[i - 1]);
  });

  it('has zero slope at both ends, which a linear ramp would not', () => {
    const channel = new Float32Array(256).fill(1);
    applyFadeIn(channel, 256);

    const firstStep = channel[1] - channel[0];
    const middleStep = channel[129] - channel[128];
    // A straight line would make these equal; a raised cosine starts flat.
    expect(firstStep).toBeLessThan(middleStep / 10);
  });

  it('converts milliseconds to samples', () => {
    expect(fadeSamples(RATE, DEFAULT_FADE_MS)).toBe(176);
    expect(fadeSamples(RATE, 0)).toBe(0);
  });
});

describe('slicing', () => {
  const length = 44100;

  it('cuts the requested range out of the requested stem', async () => {
    const sink = await sinkOf(length, ramp);

    const slice = await readSlice(sink, 0, { start: 1000, end: 3000 }, RATE, length, {
      fadeInSamples: 0,
      fadeOutSamples: 0,
    });

    expect(slice.lengthSamples).toBe(2000);
    expect(slice.left[0]).toBeCloseTo(1.0, 5);
    expect(slice.left[1999]).toBeCloseTo(2.999, 4);
    expect(slice.right[0]).toBeCloseTo(1.5, 5);
    expect(slice.sampleRate).toBe(RATE);
  });

  it('tapers both edges by default', async () => {
    const sink = await sinkOf(length, () => 1);

    const slice = await readSlice(sink, 0, { start: 0, end: 10000 }, RATE, length);

    expect(slice.left[0]).toBe(0);
    expect(slice.left[9999]).toBe(0);
    expect(slice.left[5000]).toBe(1);
    expect(slice.right[0]).toBe(0);
  });

  it('shrinks the fades to fit a very short cut rather than refusing it', async () => {
    const sink = await sinkOf(length, () => 1);

    // Both defaults are 176 samples; the cut is 100.
    const slice = await readSlice(sink, 0, { start: 0, end: 100 }, RATE, length);

    expect(slice.lengthSamples).toBe(100);
    expect(slice.left[0]).toBe(0);
    expect(slice.left[99]).toBe(0);
    // Something in the middle survives — the fades did not cancel the sample out.
    expect(slice.peakAmplitude).toBeGreaterThan(0.5);
  });

  it('leaves the stem it cut from untouched', async () => {
    const sink = await sinkOf(length, () => 1);

    await readSlice(sink, 0, { start: 0, end: 1000 }, RATE, length);
    const original = await sink.readRange(0, 0, 0, 4);

    expect(Array.from(original)).toEqual([1, 1, 1, 1]);
  });

  it('measures the piece that was cut, not the whole stem', async () => {
    const sink = await sinkOf(length, (i) => (i < 20000 ? 0 : 0.5));

    const quiet = await readSlice(sink, 0, { start: 0, end: 10000 }, RATE, length, {
      fadeInSamples: 0,
      fadeOutSamples: 0,
    });
    const loud = await readSlice(sink, 0, { start: 25000, end: 35000 }, RATE, length, {
      fadeInSamples: 0,
      fadeOutSamples: 0,
    });

    expect(quiet.peakAmplitude).toBe(0);
    expect(quiet.rms).toBe(0);
    expect(loud.peakAmplitude).toBeCloseTo(0.5, 6);
    expect(loud.rms).toBeCloseTo(0.5, 6);
  });

  it('clamps a region that runs past the end of the track', async () => {
    const sink = await sinkOf(length, ramp);

    const slice = await readSlice(sink, 0, { start: length - 100, end: length + 5000 }, RATE, length);

    expect(slice.lengthSamples).toBe(100);
  });

  it('measures an empty slice without dividing by zero', () => {
    expect(measureSlice(new Float32Array(0), new Float32Array(0))).toEqual({
      peakAmplitude: 0,
      rms: 0,
    });
  });
});
