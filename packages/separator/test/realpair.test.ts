import { describe, expect, it } from 'vitest';
import { FftPlan } from '../src/dsp/fft';
import { packHermitianPair, unpackPairSpectra } from '../src/dsp/realpair';

function randomReal(n: number, seed: number): Float32Array {
  const buf = new Float32Array(n);
  let state = seed >>> 0;
  for (let i = 0; i < n; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    buf[i] = state / 0xffffffff - 0.5;
  }
  return buf;
}

/** Transform a real signal the wasteful way, as an oracle. */
function realFft(signal: Float32Array, n: number): Float32Array {
  const buf = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) buf[i * 2] = signal[i];
  new FftPlan(n).forward(buf);
  return buf;
}

describe('unpackPairSpectra', () => {
  for (const n of [8, 64, 512, 2048]) {
    it(`separates two real signals transformed together (n=${n})`, () => {
      const bins = n / 2 + 1;
      const a = randomReal(n, n + 11);
      const b = randomReal(n, n + 977);

      const packed = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        packed[i * 2] = a[i];
        packed[i * 2 + 1] = b[i];
      }
      new FftPlan(n).forward(packed);

      const real = new Float32Array(bins * 2);
      const imag = new Float32Array(bins * 2);
      unpackPairSpectra(packed, n, bins, real, imag, 0, bins, 1);

      const expectedA = realFft(a, n);
      const expectedB = realFft(b, n);

      for (let k = 0; k < bins; k++) {
        expect(real[k]).toBeCloseTo(expectedA[k * 2], 4);
        expect(imag[k]).toBeCloseTo(expectedA[k * 2 + 1], 4);
        expect(real[bins + k]).toBeCloseTo(expectedB[k * 2], 4);
        expect(imag[bins + k]).toBeCloseTo(expectedB[k * 2 + 1], 4);
      }
    });
  }

  it('yields purely real values at DC and Nyquist', () => {
    const n = 128;
    const bins = n / 2 + 1;
    const a = randomReal(n, 5);
    const b = randomReal(n, 6);

    const packed = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      packed[i * 2] = a[i];
      packed[i * 2 + 1] = b[i];
    }
    new FftPlan(n).forward(packed);

    const real = new Float32Array(bins * 2);
    const imag = new Float32Array(bins * 2);
    unpackPairSpectra(packed, n, bins, real, imag, 0, bins, 1);

    for (const k of [0, bins - 1]) {
      expect(Math.abs(imag[k])).toBeLessThan(1e-4);
      expect(Math.abs(imag[bins + k])).toBeLessThan(1e-4);
    }
  });

  it('scatters into a strided tensor layout', () => {
    const n = 16;
    const bins = n / 2 + 1;
    const frames = 3;
    const frame = 1;

    const packed = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      packed[i * 2] = i;
      packed[i * 2 + 1] = -i;
    }
    new FftPlan(n).forward(packed);

    const real = new Float32Array(2 * bins * frames);
    const imag = new Float32Array(2 * bins * frames);
    unpackPairSpectra(packed, n, bins, real, imag, frame, bins * frames + frame, frames);

    const contiguousReal = new Float32Array(bins * 2);
    const contiguousImag = new Float32Array(bins * 2);
    unpackPairSpectra(packed, n, bins, contiguousReal, contiguousImag, 0, bins, 1);

    for (let k = 0; k < bins; k++) {
      expect(real[k * frames + frame]).toBeCloseTo(contiguousReal[k], 5);
      expect(imag[k * frames + frame]).toBeCloseTo(contiguousImag[k], 5);
      expect(real[bins * frames + k * frames + frame]).toBeCloseTo(contiguousReal[bins + k], 5);
      expect(imag[bins * frames + k * frames + frame]).toBeCloseTo(contiguousImag[bins + k], 5);
    }
  });
});

describe('packHermitianPair', () => {
  for (const n of [8, 64, 512, 2048]) {
    it(`round-trips a pair of real signals exactly (n=${n})`, () => {
      const bins = n / 2 + 1;
      const a = randomReal(n, n * 3 + 1);
      const b = randomReal(n, n * 5 + 2);

      const packed = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        packed[i * 2] = a[i];
        packed[i * 2 + 1] = b[i];
      }
      const plan = new FftPlan(n);
      plan.forward(packed);

      const real = new Float32Array(bins * 2);
      const imag = new Float32Array(bins * 2);
      unpackPairSpectra(packed, n, bins, real, imag, 0, bins, 1);

      const rebuilt = new Float32Array(n * 2);
      packHermitianPair(real, imag, 0, bins, 1, n, bins, rebuilt);
      plan.inverse(rebuilt);

      for (let i = 0; i < n; i++) {
        expect(rebuilt[i * 2]).toBeCloseTo(a[i], 4);
        expect(rebuilt[i * 2 + 1]).toBeCloseTo(b[i], 4);
      }
    });
  }

  it('reconstructs a full spectrum with conjugate symmetry', () => {
    const n = 32;
    const bins = n / 2 + 1;
    const a = randomReal(n, 17);

    const expected = realFft(a, n);

    // Leaving the second half-spectrum at zero means the packed result should
    // be A's own full, conjugate-symmetric spectrum.
    const real = new Float32Array(bins * 2);
    const imag = new Float32Array(bins * 2);
    for (let k = 0; k < bins; k++) {
      real[k] = expected[k * 2];
      imag[k] = expected[k * 2 + 1];
    }

    const out = new Float32Array(n * 2);
    packHermitianPair(real, imag, 0, bins, 1, n, bins, out);

    for (let k = 0; k < n; k++) {
      expect(out[k * 2]).toBeCloseTo(expected[k * 2], 4);
      expect(out[k * 2 + 1]).toBeCloseTo(expected[k * 2 + 1], 4);
    }
  });
});
