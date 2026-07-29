import { type StftParams, frameCount, frequencyBins } from '../contract';
import { getFftPlan, type FftPlan } from './fft';
import { unpackPairSpectra } from './realpair';
import { framedWindow } from './window';

/**
 * Reflect an out-of-range index back into `[0, len)`.
 *
 * Mirrors NumPy/PyTorch `reflect` padding, which excludes the endpoint: the
 * pattern repeats with period `2·(len − 1)`. `torch.stft(center=True)` uses
 * this mode, so the first and last frames of our transform only match the
 * reference if the same convention is used.
 */
export function reflectIndex(i: number, len: number): number {
  if (i >= 0 && i < len) return i;
  if (len === 1) return 0;

  const period = 2 * (len - 1);
  // `| 0` normalises the `-0` that JS's remainder yields for exact negative
  // multiples of the period. Harmless as an array index, but a trap anywhere
  // else, so it is not allowed to escape.
  let j = (i % period) | 0;
  if (j < 0) j += period;
  return j < len ? j : period - j;
}

/** A stereo complex spectrogram in `[1, 2, bins, frames]` element order. */
export interface StereoSpectrogram {
  readonly real: Float32Array;
  readonly imag: Float32Array;
  readonly bins: number;
  readonly frames: number;
}

/**
 * Forward stereo STFT, equivalent to
 * `torch.stft(x, n_fft, hop, win, hann, center=True, normalized=False)`
 * evaluated on both channels.
 *
 * Both channels ride in a single complex transform per frame (see
 * `realpair.ts`), halving the transform count relative to running each channel
 * through its own zero-padded complex FFT.
 *
 * Scratch buffers and the FFT plan live on the instance so that the per-chunk
 * hot loop allocates nothing.
 */
export class ForwardStft {
  readonly bins: number;
  readonly frames: number;

  private readonly params: StftParams;
  private readonly plan: FftPlan;
  private readonly window: Float32Array;
  private readonly scratch: Float32Array;
  private readonly numSamples: number;

  constructor(params: StftParams, numSamples: number) {
    this.params = params;
    this.numSamples = numSamples;
    this.bins = frequencyBins(params);
    this.frames = frameCount(numSamples, params);
    this.plan = getFftPlan(params.nFft);
    this.window = framedWindow(params);
    this.scratch = new Float32Array(params.nFft * 2);
  }

  /** Element count of one output plane, i.e. `2 · bins · frames`. */
  get planeLength(): number {
    return 2 * this.bins * this.frames;
  }

  /**
   * Transform planar stereo audio laid out as `[left…, right…]`.
   *
   * `left` starts at index 0 and `right` at `numSamples`, matching the buffer
   * the scheduler hands to the worker.
   */
  transform(planar: Float32Array, out?: { real: Float32Array; imag: Float32Array }): StereoSpectrogram {
    const { nFft, hopLength } = this.params;
    const { bins, frames, numSamples, window, scratch, plan } = this;

    const real = out?.real ?? new Float32Array(this.planeLength);
    const imag = out?.imag ?? new Float32Array(this.planeLength);

    const halfFft = nFft >> 1;
    const rightOffset = numSamples;
    const rightPlane = bins * frames;

    for (let t = 0; t < frames; t++) {
      const frameStart = t * hopLength - halfFft;

      // Interior frames need no reflection, which is the overwhelming majority
      // of them; keeping that path branch-free is worth the duplication.
      if (frameStart >= 0 && frameStart + nFft <= numSamples) {
        for (let i = 0; i < nFft; i++) {
          const src = frameStart + i;
          const w = window[i];
          scratch[i << 1] = planar[src] * w;
          scratch[(i << 1) + 1] = planar[rightOffset + src] * w;
        }
      } else {
        for (let i = 0; i < nFft; i++) {
          const src = reflectIndex(frameStart + i, numSamples);
          const w = window[i];
          scratch[i << 1] = planar[src] * w;
          scratch[(i << 1) + 1] = planar[rightOffset + src] * w;
        }
      }

      plan.forward(scratch);
      unpackPairSpectra(scratch, nFft, bins, real, imag, t, rightPlane + t, frames);
    }

    return { real, imag, bins, frames };
  }
}
