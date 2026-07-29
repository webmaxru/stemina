import { type StftParams, frameCount, frequencyBins } from '../contract';
import { getFftPlan, type FftPlan } from './fft';
import { packHermitianPair } from './realpair';
import { getWolaTables, type WolaTables } from './window';

/**
 * Inverse stereo STFT with weighted overlap-add, equivalent to
 * `torch.istft(..., center=True, normalized=False)`.
 *
 * The model emits `[1, stems, 2, bins, frames]`, so each stem already arrives
 * as a stereo pair of Hermitian half-spectra. Those two spectra are combined
 * into one complex spectrum and inverted in a single transform, with the left
 * channel falling out of the real part and the right out of the imaginary part
 * (see `realpair.ts`) — half the transforms of the naive approach.
 *
 * Scratch buffers are owned by the instance, so rendering a whole chunk of six
 * stems allocates nothing.
 */
export class InverseStft {
  readonly bins: number;
  readonly frames: number;

  private readonly params: StftParams;
  private readonly plan: FftPlan;
  private readonly tables: WolaTables;
  private readonly spectrum: Float32Array;
  private readonly leftAccum: Float32Array;
  private readonly rightAccum: Float32Array;

  constructor(params: StftParams, numSamples: number) {
    this.params = params;
    this.bins = frequencyBins(params);
    this.frames = frameCount(numSamples, params);
    this.plan = getFftPlan(params.nFft);
    this.tables = getWolaTables(params, this.frames);
    this.spectrum = new Float32Array(params.nFft * 2);
    this.leftAccum = new Float32Array(this.tables.paddedLength);
    this.rightAccum = new Float32Array(this.tables.paddedLength);
  }

  /**
   * Reconstruct one stem's stereo audio.
   *
   * `stemBase` is the element offset of this stem's `[2, bins, frames]` block
   * inside the flat model output. The result is written to `out` in planar
   * order — `outLength` left samples followed by `outLength` right samples —
   * starting at `outOffset`.
   */
  render(
    real: Float32Array,
    imag: Float32Array,
    stemBase: number,
    outLength: number,
    out: Float32Array,
    outOffset: number,
  ): void {
    const { nFft, hopLength } = this.params;
    const { bins, frames, plan, tables, spectrum, leftAccum, rightAccum } = this;
    const { windowOverN, inverseWindowSum, pad } = tables;

    leftAccum.fill(0);
    rightAccum.fill(0);

    const channelStride = bins * frames;
    const leftBase = stemBase;
    const rightBase = stemBase + channelStride;

    for (let t = 0; t < frames; t++) {
      packHermitianPair(real, imag, leftBase + t, rightBase + t, frames, nFft, bins, spectrum);
      plan.inverseUnnormalized(spectrum);

      const start = t * hopLength;
      for (let i = 0; i < nFft; i++) {
        const w = windowOverN[i];
        leftAccum[start + i] += spectrum[i << 1] * w;
        rightAccum[start + i] += spectrum[(i << 1) + 1] * w;
      }
    }

    // Strip the centre padding and divide out the accumulated window energy.
    const rightOut = outOffset + outLength;
    for (let i = 0; i < outLength; i++) {
      const g = inverseWindowSum[pad + i];
      out[outOffset + i] = leftAccum[pad + i] * g;
      out[rightOut + i] = rightAccum[pad + i] * g;
    }
  }
}
