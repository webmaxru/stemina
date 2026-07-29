import type { StemId } from '../contract';

/**
 * Where separated audio goes as it is produced.
 *
 * Separation emits audio in 4-second segments, and a five-minute track yields
 * roughly 635 MB of float samples across six stereo stems — before the model,
 * the runtime and anything the browser is already holding. Rather than assume
 * that fits, output is pushed through this interface so the destination can be
 * chosen at runtime: memory for short clips, the origin private file system
 * for anything longer.
 */

/** Samples per bucket in the peak envelope used for waveform drawing. */
export const PEAK_BUCKET_SAMPLES = 512;

export interface StemPeaks {
  /** Minimum sample value in each bucket, across both channels. */
  readonly min: Float32Array;
  /** Maximum sample value in each bucket, across both channels. */
  readonly max: Float32Array;
  readonly bucketSamples: number;
}

export interface StemResult {
  readonly id: StemId;
  readonly index: number;
  readonly sampleRate: number;
  readonly channels: 2;
  readonly lengthSamples: number;
  /** Largest absolute sample value, for the clipping indicator and normalising. */
  readonly peakAmplitude: number;
  /** Root-mean-square level, used to order stems by prominence. */
  readonly rms: number;
  readonly peaks: StemPeaks;
  /** True when the stem is silent enough to be worth flagging as empty. */
  readonly silent: boolean;
}

export interface StemSink {
  /** Prepare storage. Called once, before any writes. */
  begin(stems: readonly StemId[], lengthSamples: number, sampleRate: number): Promise<void>;

  /**
   * Append a finalised, non-overlapping run of samples for one stem.
   *
   * `left` and `right` are views valid only for the duration of the call, so
   * implementations must copy anything they intend to keep.
   */
  write(stemIndex: number, offset: number, left: Float32Array, right: Float32Array): Promise<void>;

  /** Flush and summarise. */
  finish(): Promise<readonly StemResult[]>;

  /**
   * Read one channel back in full.
   *
   * Used lazily by playback and export, so that only the stems a user actually
   * touches are ever resident in memory at once.
   */
  read(stemIndex: number, channel: 0 | 1): Promise<Float32Array>;

  /**
   * Read part of one channel.
   *
   * `start` is inclusive and `end` exclusive, both in samples, and both are
   * clamped to the stem. The result is always a fresh array the caller owns
   * outright, so slicing can taper its own edges without reaching back through
   * the sink and damaging the stem it came from.
   *
   * Editing works in windows — a few seconds on screen, a few seconds cut out
   * — so reading whole channels for it would page tens of megabytes off disk
   * to produce a two-second sample.
   */
  readRange(stemIndex: number, channel: 0 | 1, start: number, end: number): Promise<Float32Array>;

  /** Release any storage held. Safe to call more than once. */
  dispose(): Promise<void>;
}

/**
 * Running summary of one stem, updated as segments arrive.
 *
 * Computing this during the write pass costs one extra sweep over data that is
 * already in cache, and saves reading every stem back later just to draw a
 * waveform — which for a long track would mean paging hundreds of megabytes
 * off disk to render a few thousand pixels.
 */
export class StemStatistics {
  private readonly minima: Float32Array;
  private readonly maxima: Float32Array;
  private peak = 0;
  private sumSquares = 0;
  private count = 0;

  constructor(lengthSamples: number) {
    const buckets = Math.max(1, Math.ceil(lengthSamples / PEAK_BUCKET_SAMPLES));
    this.minima = new Float32Array(buckets);
    this.maxima = new Float32Array(buckets);
  }

  observe(offset: number, left: Float32Array, right: Float32Array, length: number): void {
    const { minima, maxima } = this;

    for (let i = 0; i < length; i++) {
      const l = left[i];
      const r = right[i];
      const bucket = Math.min(minima.length - 1, ((offset + i) / PEAK_BUCKET_SAMPLES) | 0);

      const lo = l < r ? l : r;
      const hi = l < r ? r : l;
      if (lo < minima[bucket]) minima[bucket] = lo;
      if (hi > maxima[bucket]) maxima[bucket] = hi;

      const absL = l < 0 ? -l : l;
      const absR = r < 0 ? -r : r;
      if (absL > this.peak) this.peak = absL;
      if (absR > this.peak) this.peak = absR;

      this.sumSquares += l * l + r * r;
    }

    this.count += length * 2;
  }

  summarise(id: StemId, index: number, lengthSamples: number, sampleRate: number): StemResult {
    const rms = this.count > 0 ? Math.sqrt(this.sumSquares / this.count) : 0;
    return {
      id,
      index,
      sampleRate,
      channels: 2,
      lengthSamples,
      peakAmplitude: this.peak,
      rms,
      peaks: { min: this.minima, max: this.maxima, bucketSamples: PEAK_BUCKET_SAMPLES },
      // −60 dBFS peak: quiet enough that the stem carries no usable content,
      // which happens routinely for guitar or piano on material that has none.
      silent: this.peak < 0.001,
    };
  }
}
