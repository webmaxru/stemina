import { describe, expect, it } from 'vitest';
import { type StftParams, frameCount, frequencyBins } from '../src/contract';
import { InverseStft } from '../src/dsp/istft';
import { BS_ROFORMER_SW_6STEM } from '../src/registry';
import { ForwardStft, reflectIndex } from '../src/dsp/stft';
import { framedWindow } from '../src/dsp/window';

const SMALL: StftParams = {
  nFft: 512,
  hopLength: 128,
  winLength: 512,
  window: 'hann',
  center: true,
  normalized: false,
};

function randomSignal(n: number, seed: number): Float32Array {
  const buf = new Float32Array(n);
  let state = seed >>> 0;
  for (let i = 0; i < n; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    buf[i] = (state / 0xffffffff - 0.5) * 1.6;
  }
  return buf;
}

function sineSweep(n: number, sampleRate: number): Float32Array {
  const buf = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const freq = 80 + (6000 * i) / n;
    phase += (2 * Math.PI * freq) / sampleRate;
    buf[i] = 0.8 * Math.sin(phase);
  }
  return buf;
}

/**
 * Straightforward, deliberately naive STFT written only as a test oracle: one
 * O(n²) DFT per channel per frame, no packing tricks.
 */
function referenceStft(
  planar: Float32Array,
  numSamples: number,
  params: StftParams,
): { real: Float64Array; imag: Float64Array } {
  const bins = frequencyBins(params);
  const frames = frameCount(numSamples, params);
  const window = framedWindow(params);
  const { nFft, hopLength } = params;
  const pad = nFft >> 1;

  const real = new Float64Array(2 * bins * frames);
  const imag = new Float64Array(2 * bins * frames);
  const frame = new Float64Array(nFft);

  for (let c = 0; c < 2; c++) {
    const base = c * numSamples;
    const plane = c * bins * frames;
    for (let t = 0; t < frames; t++) {
      for (let i = 0; i < nFft; i++) {
        frame[i] = planar[base + reflectIndex(t * hopLength - pad + i, numSamples)] * window[i];
      }
      for (let k = 0; k < bins; k++) {
        let re = 0;
        let im = 0;
        for (let i = 0; i < nFft; i++) {
          const angle = (-2 * Math.PI * k * i) / nFft;
          re += frame[i] * Math.cos(angle);
          im += frame[i] * Math.sin(angle);
        }
        real[plane + k * frames + t] = re;
        imag[plane + k * frames + t] = im;
      }
    }
  }

  return { real, imag };
}

describe('reflectIndex', () => {
  it('passes in-range indices through untouched', () => {
    for (let i = 0; i < 8; i++) expect(reflectIndex(i, 8)).toBe(i);
  });

  it('mirrors without repeating the edge sample', () => {
    // len = 5 → period 8, pattern 0 1 2 3 4 3 2 1 repeating.
    const expected = [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4];
    for (let i = 0; i < expected.length; i++) expect(reflectIndex(i, 5)).toBe(expected[i]);
  });

  it('mirrors negative indices symmetrically', () => {
    const expected = [1, 2, 3, 4, 3, 2, 1, 0];
    for (let i = 0; i < expected.length; i++) expect(reflectIndex(-(i + 1), 5)).toBe(expected[i]);
  });

  it('handles a degenerate single-sample signal', () => {
    expect(reflectIndex(-4, 1)).toBe(0);
    expect(reflectIndex(9, 1)).toBe(0);
  });

  it('always lands inside the signal for a full analysis frame', () => {
    const len = 600;
    for (let i = -2048; i < len + 2048; i++) {
      const j = reflectIndex(i, len);
      expect(j).toBeGreaterThanOrEqual(0);
      expect(j).toBeLessThan(len);
    }
  });
});

describe('ForwardStft', () => {
  it('matches a naive per-channel DFT implementation', () => {
    const numSamples = 2048;
    const params: StftParams = { ...SMALL, nFft: 128, hopLength: 32, winLength: 128 };

    const planar = new Float32Array(numSamples * 2);
    planar.set(randomSignal(numSamples, 21), 0);
    planar.set(sineSweep(numSamples, 44100), numSamples);

    const stft = new ForwardStft(params, numSamples);
    const actual = stft.transform(planar);
    const expected = referenceStft(planar, numSamples, params);

    let worst = 0;
    for (let i = 0; i < actual.real.length; i++) {
      worst = Math.max(worst, Math.abs(actual.real[i] - expected.real[i]));
      worst = Math.max(worst, Math.abs(actual.imag[i] - expected.imag[i]));
    }
    expect(worst).toBeLessThan(1e-3);
  });

  it('derives shapes from the model contract', () => {
    const { stft: params, chunkSamples } = BS_ROFORMER_SW_6STEM;
    const forward = new ForwardStft(params, chunkSamples);

    expect(forward.bins).toBe(1025);
    expect(forward.frames).toBe(345);
    expect(forward.planeLength).toBe(2 * 1025 * 345);
  });

  it('writes into caller-supplied output buffers', () => {
    const numSamples = 1024;
    const planar = new Float32Array(numSamples * 2);
    planar.set(randomSignal(numSamples, 3), 0);
    planar.set(randomSignal(numSamples, 4), numSamples);

    const forward = new ForwardStft(SMALL, numSamples);
    const real = new Float32Array(forward.planeLength);
    const imag = new Float32Array(forward.planeLength);
    const result = forward.transform(planar, { real, imag });

    expect(result.real).toBe(real);
    expect(result.imag).toBe(imag);
    expect(real.some((v) => v !== 0)).toBe(true);
  });

  it('produces a purely real DC bin', () => {
    const numSamples = 2048;
    const planar = new Float32Array(numSamples * 2);
    planar.set(randomSignal(numSamples, 99), 0);
    planar.set(randomSignal(numSamples, 100), numSamples);

    const forward = new ForwardStft(SMALL, numSamples);
    const { imag, bins, frames } = forward.transform(planar);

    for (let c = 0; c < 2; c++) {
      for (let t = 0; t < frames; t++) {
        expect(Math.abs(imag[c * bins * frames + t])).toBeLessThan(1e-3);
      }
    }
  });
});

describe('ForwardStft → InverseStft', () => {
  /**
   * Reshape a `[2, bins, frames]` spectrogram into the `[stems, 2, bins,
   * frames]` layout the model emits, so the inverse transform is exercised
   * through exactly the indexing the pipeline uses.
   */
  function asStemBlock(
    real: Float32Array,
    imag: Float32Array,
    stemIndex: number,
    stemCount: number,
  ): { real: Float32Array; imag: Float32Array; stemBase: number } {
    const plane = real.length;
    const packedReal = new Float32Array(plane * stemCount);
    const packedImag = new Float32Array(plane * stemCount);
    packedReal.set(real, stemIndex * plane);
    packedImag.set(imag, stemIndex * plane);
    return { real: packedReal, imag: packedImag, stemBase: stemIndex * plane };
  }

  it('reconstructs random stereo noise', () => {
    const numSamples = 8192;
    const left = randomSignal(numSamples, 1234);
    const right = randomSignal(numSamples, 5678);
    const planar = new Float32Array(numSamples * 2);
    planar.set(left, 0);
    planar.set(right, numSamples);

    const forward = new ForwardStft(SMALL, numSamples);
    const { real, imag } = forward.transform(planar);
    const packed = asStemBlock(real, imag, 2, 6);

    const inverse = new InverseStft(SMALL, numSamples);
    const out = new Float32Array(numSamples * 2);
    inverse.render(packed.real, packed.imag, packed.stemBase, numSamples, out, 0);

    let worst = 0;
    for (let i = 0; i < numSamples * 2; i++) {
      worst = Math.max(worst, Math.abs(out[i] - planar[i]));
    }
    expect(worst).toBeLessThan(2e-4);
  });

  it('reconstructs a sine sweep', () => {
    const numSamples = 8192;
    const planar = new Float32Array(numSamples * 2);
    planar.set(sineSweep(numSamples, 44100), 0);
    planar.set(sineSweep(numSamples, 22050), numSamples);

    const forward = new ForwardStft(SMALL, numSamples);
    const { real, imag } = forward.transform(planar);
    const packed = asStemBlock(real, imag, 0, 1);

    const inverse = new InverseStft(SMALL, numSamples);
    const out = new Float32Array(numSamples * 2);
    inverse.render(packed.real, packed.imag, packed.stemBase, numSamples, out, 0);

    let worst = 0;
    for (let i = 0; i < numSamples * 2; i++) {
      worst = Math.max(worst, Math.abs(out[i] - planar[i]));
    }
    expect(worst).toBeLessThan(2e-4);
  });

  it('keeps the channels independent', () => {
    const numSamples = 4096;
    const planar = new Float32Array(numSamples * 2);
    planar.set(randomSignal(numSamples, 7), 0);
    // Right channel deliberately silent.

    const forward = new ForwardStft(SMALL, numSamples);
    const { real, imag } = forward.transform(planar);
    const packed = asStemBlock(real, imag, 1, 3);

    const inverse = new InverseStft(SMALL, numSamples);
    const out = new Float32Array(numSamples * 2);
    inverse.render(packed.real, packed.imag, packed.stemBase, numSamples, out, 0);

    let leftWorst = 0;
    let rightWorst = 0;
    for (let i = 0; i < numSamples; i++) {
      leftWorst = Math.max(leftWorst, Math.abs(out[i] - planar[i]));
      rightWorst = Math.max(rightWorst, Math.abs(out[numSamples + i]));
    }
    expect(leftWorst).toBeLessThan(2e-4);
    expect(rightWorst).toBeLessThan(1e-5);
  });

  it('round-trips at the real model geometry', () => {
    const { stft: params, chunkSamples } = BS_ROFORMER_SW_6STEM;
    const planar = new Float32Array(chunkSamples * 2);
    planar.set(sineSweep(chunkSamples, 44100), 0);
    planar.set(randomSignal(chunkSamples, 2024), chunkSamples);

    const forward = new ForwardStft(params, chunkSamples);
    const { real, imag } = forward.transform(planar);
    const packed = asStemBlock(real, imag, 5, 6);

    const inverse = new InverseStft(params, chunkSamples);
    const out = new Float32Array(chunkSamples * 2);
    inverse.render(packed.real, packed.imag, packed.stemBase, chunkSamples, out, 0);

    let worst = 0;
    for (let i = 0; i < chunkSamples * 2; i++) {
      worst = Math.max(worst, Math.abs(out[i] - planar[i]));
    }
    expect(worst).toBeLessThan(1e-3);
  });

  it('writes each stem to its own slice of a shared output buffer', () => {
    const numSamples = 2048;
    const stems = 6;
    const planar = new Float32Array(numSamples * 2);
    planar.set(randomSignal(numSamples, 31), 0);
    planar.set(randomSignal(numSamples, 32), numSamples);

    const forward = new ForwardStft(SMALL, numSamples);
    const { real, imag } = forward.transform(planar);

    const plane = real.length;
    const allReal = new Float32Array(plane * stems);
    const allImag = new Float32Array(plane * stems);
    for (let s = 0; s < stems; s++) {
      allReal.set(real, s * plane);
      allImag.set(imag, s * plane);
    }

    const inverse = new InverseStft(SMALL, numSamples);
    const out = new Float32Array(numSamples * 2 * stems);
    for (let s = 0; s < stems; s++) {
      inverse.render(allReal, allImag, s * plane, numSamples, out, s * numSamples * 2);
    }

    for (let s = 0; s < stems; s++) {
      let worst = 0;
      for (let i = 0; i < numSamples * 2; i++) {
        worst = Math.max(worst, Math.abs(out[s * numSamples * 2 + i] - planar[i]));
      }
      expect(worst).toBeLessThan(2e-4);
    }
  });
});
