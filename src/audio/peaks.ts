/**
 * Peak extraction for waveform drawing.
 *
 * A five-minute track is thirteen million samples and a waveform lane is a few
 * hundred pixels wide, so drawing from raw audio would mean reading forty
 * thousand samples per pixel on every repaint. Instead the audio is reduced
 * once to a min/max pair per bucket, and every subsequent draw reads from that.
 *
 * The bucket size matches the engine's own peak output, so waveforms computed
 * here and waveforms streamed out of a separation run are interchangeable.
 */

import { PEAK_BUCKET_SAMPLES } from '@stemina/separator';

export interface PeakData {
  /** Interleaved minimum and maximum per bucket. */
  readonly minMax: Float32Array;
  readonly bucketSamples: number;
  readonly buckets: number;
  readonly lengthSamples: number;
}

/** Reduce a stereo pair to one min/max envelope, mixed to mono for display. */
export function computePeaks(
  left: Float32Array,
  right: Float32Array,
  bucketSamples: number = PEAK_BUCKET_SAMPLES,
): PeakData {
  const lengthSamples = Math.min(left.length, right.length);
  const buckets = Math.max(1, Math.ceil(lengthSamples / bucketSamples));
  const minMax = new Float32Array(buckets * 2);

  for (let b = 0; b < buckets; b++) {
    const from = b * bucketSamples;
    const to = Math.min(from + bucketSamples, lengthSamples);
    let min = 0;
    let max = 0;

    for (let i = from; i < to; i++) {
      const value = (left[i] + right[i]) * 0.5;
      if (value < min) min = value;
      else if (value > max) max = value;
    }

    minMax[b * 2] = min;
    minMax[b * 2 + 1] = max;
  }

  return { minMax, bucketSamples, buckets, lengthSamples };
}

/**
 * Collapse a peak envelope onto a fixed number of columns.
 *
 * Called on every resize rather than every frame, so it can afford to be
 * straightforward.
 */
export function resamplePeaks(peaks: PeakData, columns: number): Float32Array {
  const out = new Float32Array(columns * 2);
  if (columns <= 0 || peaks.buckets === 0) return out;

  const perColumn = peaks.buckets / columns;

  for (let c = 0; c < columns; c++) {
    const from = Math.floor(c * perColumn);
    const to = Math.max(from + 1, Math.floor((c + 1) * perColumn));
    let min = 0;
    let max = 0;

    for (let b = from; b < to && b < peaks.buckets; b++) {
      const low = peaks.minMax[b * 2];
      const high = peaks.minMax[b * 2 + 1];
      if (low < min) min = low;
      if (high > max) max = high;
    }

    out[c * 2] = min;
    out[c * 2 + 1] = max;
  }

  return out;
}
