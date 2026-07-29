import { type StftParams } from '../contract';

/**
 * Periodic Hann window, matching `torch.hann_window(n)` (whose `periodic`
 * argument defaults to true): `w[i] = 0.5 · (1 − cos(2πi / n))`.
 *
 * The periodic form divides by `n` rather than `n − 1`. Getting this wrong
 * produces a window that is subtly asymmetric with respect to the analysis
 * hop, which breaks perfect reconstruction at the edges rather than failing
 * loudly — so it is worth being explicit about.
 */
export function hannPeriodic(n: number): Float32Array {
  const w = new Float32Array(n);
  const scale = (2 * Math.PI) / n;
  for (let i = 0; i < n; i++) w[i] = 0.5 * (1 - Math.cos(scale * i));
  return w;
}

/**
 * The analysis window laid out across a full `nFft` frame.
 *
 * When `winLength < nFft` the window is centred inside the frame and the
 * remainder is left as zeros, which is what `torch.stft` does internally. In
 * this project the two are equal, but encoding the general rule keeps the
 * transform honest if a future model traces with a different pair.
 */
export function framedWindow(stft: StftParams): Float32Array {
  const { nFft, winLength } = stft;
  if (winLength > nFft) {
    throw new Error(`winLength (${winLength}) cannot exceed nFft (${nFft}).`);
  }
  const w = hannPeriodic(winLength);
  if (winLength === nFft) return w;

  const framed = new Float32Array(nFft);
  framed.set(w, (nFft - winLength) >> 1);
  return framed;
}

/** Precomputed tables shared by every inverse transform of the same geometry. */
export interface WolaTables {
  /** Frame length in samples. */
  readonly nFft: number;
  /** Number of frames the tables were built for. */
  readonly frames: number;
  /** Length of the overlap-added buffer before centre padding is stripped. */
  readonly paddedLength: number;
  /** Samples of reflect padding at each end, i.e. `nFft / 2`. */
  readonly pad: number;
  /** `w[i] / nFft` — folds the inverse FFT's normalisation into the window. */
  readonly windowOverN: Float32Array;
  /** `1 / Σ_t w²[n − t·hop]`, or 0 where the sum is negligible. */
  readonly inverseWindowSum: Float32Array;
}

/**
 * Build the weighted-overlap-add normalisation tables for a fixed geometry.
 *
 * Reconstruction divides the overlap-added signal by the sum of squared
 * windows at each sample. With a Hann window and 75 % overlap that sum is
 * constant across the interior, but it tapers at both ends, so the division is
 * applied everywhere rather than assumed away.
 *
 * Near the very edges the sum can approach zero; dividing there amplifies
 * numerical noise into loud artefacts, so those samples are zeroed instead.
 * They fall inside the centre padding that gets stripped anyway.
 */
export function buildWolaTables(stft: StftParams, frames: number): WolaTables {
  const { nFft, hopLength } = stft;
  const window = framedWindow(stft);
  const paddedLength = (frames - 1) * hopLength + nFft;

  const windowSum = new Float32Array(paddedLength);
  for (let t = 0; t < frames; t++) {
    const start = t * hopLength;
    for (let i = 0; i < nFft; i++) windowSum[start + i] += window[i] * window[i];
  }

  const inverseWindowSum = new Float32Array(paddedLength);
  for (let i = 0; i < paddedLength; i++) {
    inverseWindowSum[i] = windowSum[i] > 1e-8 ? 1 / windowSum[i] : 0;
  }

  const windowOverN = new Float32Array(nFft);
  const invN = 1 / nFft;
  for (let i = 0; i < nFft; i++) windowOverN[i] = window[i] * invN;

  return {
    nFft,
    frames,
    paddedLength,
    pad: nFft >> 1,
    windowOverN,
    inverseWindowSum,
  };
}

const wolaCache = new Map<string, WolaTables>();

/** Memoised {@link buildWolaTables}; every chunk of a run shares one geometry. */
export function getWolaTables(stft: StftParams, frames: number): WolaTables {
  const key = `${stft.nFft}:${stft.hopLength}:${stft.winLength}:${frames}`;
  let tables = wolaCache.get(key);
  if (!tables) {
    tables = buildWolaTables(stft, frames);
    wolaCache.set(key, tables);
  }
  return tables;
}
