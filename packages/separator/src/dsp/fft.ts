/**
 * In-place iterative radix-2 Cooley–Tukey FFT over interleaved complex data.
 *
 * Buffers are `Float32Array`s laid out as `[re0, im0, re1, im1, …]`, which is
 * the form ONNX Runtime wants for its tensors too, so no conversion pass is
 * needed anywhere in the pipeline.
 *
 * Twiddle factors and the bit-reversal permutation are computed once per
 * transform size and reused. Twiddles are stored at double precision because
 * they are constants — the rounding cost of computing them badly compounds
 * across every butterfly, whereas storing them wide is free.
 */
export class FftPlan {
  readonly size: number;

  private readonly reversal: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;

  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) {
      throw new Error(`FFT size must be a power of two ≥ 2, received ${size}.`);
    }
    this.size = size;

    const bits = Math.log2(size);
    const reversal = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >>> b) & 1) << (bits - 1 - b);
      reversal[i] = r;
    }
    this.reversal = reversal;

    // Half-turn table: exp(2πi·k/size) for k < size/2 covers every twiddle any
    // stage needs, indexed with a per-stage stride.
    const half = size >> 1;
    this.cos = new Float64Array(half);
    this.sin = new Float64Array(half);
    for (let k = 0; k < half; k++) {
      const angle = (2 * Math.PI * k) / size;
      this.cos[k] = Math.cos(angle);
      this.sin[k] = Math.sin(angle);
    }
  }

  /** Forward transform, `X[k] = Σ x[n]·exp(−2πi·kn/N)`. Modifies `buffer`. */
  forward(buffer: Float32Array): void {
    this.transform(buffer, -1);
  }

  /**
   * Unnormalised inverse, `x[n] = Σ X[k]·exp(+2πi·kn/N)`.
   *
   * The `1/N` is deliberately left to the caller: the inverse STFT folds it
   * into its window table, so applying it here would be a wasted pass over the
   * data on the hottest path in the project.
   */
  inverseUnnormalized(buffer: Float32Array): void {
    this.transform(buffer, 1);
  }

  /** Inverse transform including the `1/N` normalisation. */
  inverse(buffer: Float32Array): void {
    this.transform(buffer, 1);
    const invN = 1 / this.size;
    for (let i = 0; i < buffer.length; i++) buffer[i] *= invN;
  }

  private transform(buffer: Float32Array, sign: -1 | 1): void {
    const n = this.size;
    if (buffer.length < n * 2) {
      throw new Error(`Buffer holds ${buffer.length / 2} complex values, expected ${n}.`);
    }

    const { reversal, cos, sin } = this;

    for (let i = 0; i < n; i++) {
      const j = reversal[i];
      if (j > i) {
        const a = i << 1;
        const b = j << 1;
        const tr = buffer[a];
        const ti = buffer[a + 1];
        buffer[a] = buffer[b];
        buffer[a + 1] = buffer[b + 1];
        buffer[b] = tr;
        buffer[b + 1] = ti;
      }
    }

    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const stride = n / len;
      for (let start = 0; start < n; start += len) {
        for (let k = 0; k < half; k++) {
          const tw = k * stride;
          const wr = cos[tw];
          const wi = sign * sin[tw];

          const evenIdx = (start + k) << 1;
          const oddIdx = (start + k + half) << 1;

          const or_ = buffer[oddIdx];
          const oi = buffer[oddIdx + 1];
          const vr = or_ * wr - oi * wi;
          const vi = or_ * wi + oi * wr;

          const ur = buffer[evenIdx];
          const ui = buffer[evenIdx + 1];

          buffer[evenIdx] = ur + vr;
          buffer[evenIdx + 1] = ui + vi;
          buffer[oddIdx] = ur - vr;
          buffer[oddIdx + 1] = ui - vi;
        }
      }
    }
  }
}

const planCache = new Map<number, FftPlan>();

/** Memoised plan lookup — building twiddle tables per chunk would dominate. */
export function getFftPlan(size: number): FftPlan {
  let plan = planCache.get(size);
  if (!plan) {
    plan = new FftPlan(size);
    planCache.set(size, plan);
  }
  return plan;
}
