import { describe, expect, it } from 'vitest';
import { FftPlan, getFftPlan } from '../src/dsp/fft';

/** Direct O(n²) DFT, used only as an independent oracle in tests. */
function naiveDft(input: Float32Array, n: number, sign: -1 | 1): Float64Array {
  const out = new Float64Array(n * 2);
  for (let k = 0; k < n; k++) {
    let re = 0;
    let im = 0;
    for (let t = 0; t < n; t++) {
      const angle = (sign * 2 * Math.PI * k * t) / n;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const xr = input[t * 2];
      const xi = input[t * 2 + 1];
      re += xr * c - xi * s;
      im += xr * s + xi * c;
    }
    out[k * 2] = re;
    out[k * 2 + 1] = im;
  }
  return out;
}

function randomComplex(n: number, seed: number): Float32Array {
  const buf = new Float32Array(n * 2);
  let state = seed;
  const next = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff - 0.5;
  };
  for (let i = 0; i < n * 2; i++) buf[i] = next();
  return buf;
}

function maxAbsDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
  return worst;
}

describe('FftPlan', () => {
  it('rejects sizes that are not powers of two', () => {
    expect(() => new FftPlan(12)).toThrow(/power of two/);
    expect(() => new FftPlan(0)).toThrow(/power of two/);
    expect(() => new FftPlan(1)).toThrow(/power of two/);
  });

  it('rejects buffers that are too small', () => {
    const plan = new FftPlan(8);
    expect(() => plan.forward(new Float32Array(8))).toThrow(/expected 8/);
  });

  for (const n of [2, 4, 8, 16, 64, 256, 1024]) {
    it(`matches a naive DFT for n=${n} (forward)`, () => {
      const input = randomComplex(n, n * 7919 + 1);
      const expected = naiveDft(input, n, -1);

      const actual = input.slice();
      new FftPlan(n).forward(actual);

      // Tolerance scales with the transform size: float32 accumulation error
      // grows roughly with sqrt(n · log n).
      expect(maxAbsDiff(actual, expected)).toBeLessThan(1e-4 * Math.sqrt(n));
    });

    it(`matches a naive inverse DFT for n=${n}`, () => {
      const input = randomComplex(n, n * 104729 + 3);
      const expected = naiveDft(input, n, 1);

      const actual = input.slice();
      new FftPlan(n).inverseUnnormalized(actual);

      expect(maxAbsDiff(actual, expected)).toBeLessThan(1e-4 * Math.sqrt(n));
    });
  }

  it('round-trips forward then inverse back to the original signal', () => {
    const n = 2048;
    const original = randomComplex(n, 42);
    const buf = original.slice();

    const plan = new FftPlan(n);
    plan.forward(buf);
    plan.inverse(buf);

    expect(maxAbsDiff(buf, original)).toBeLessThan(1e-5);
  });

  it('transforms a DC signal into a single spike', () => {
    const n = 32;
    const buf = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) buf[i * 2] = 1;

    new FftPlan(n).forward(buf);

    expect(buf[0]).toBeCloseTo(n, 4);
    expect(buf[1]).toBeCloseTo(0, 4);
    for (let k = 1; k < n; k++) {
      expect(Math.abs(buf[k * 2])).toBeLessThan(1e-3);
      expect(Math.abs(buf[k * 2 + 1])).toBeLessThan(1e-3);
    }
  });

  it('places a pure tone in exactly its own bin', () => {
    const n = 64;
    const bin = 5;
    const buf = new Float32Array(n * 2);
    for (let t = 0; t < n; t++) buf[t * 2] = Math.cos((2 * Math.PI * bin * t) / n);

    new FftPlan(n).forward(buf);

    // A real cosine splits its energy between bin and n − bin.
    expect(buf[bin * 2]).toBeCloseTo(n / 2, 3);
    expect(buf[(n - bin) * 2]).toBeCloseTo(n / 2, 3);
    for (let k = 0; k < n; k++) {
      if (k === bin || k === n - bin) continue;
      expect(Math.abs(buf[k * 2])).toBeLessThan(1e-3);
    }
  });

  it('caches plans by size', () => {
    expect(getFftPlan(512)).toBe(getFftPlan(512));
    expect(getFftPlan(512)).not.toBe(getFftPlan(256));
  });
});
