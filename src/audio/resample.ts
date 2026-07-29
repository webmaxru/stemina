/**
 * Linear resampling that survives being fed in chunks.
 *
 * Linear interpolation is enough for this app: the separation model is far
 * more tolerant of interpolation artefacts than of a wrong sample rate, and
 * almost every file people bring is already 44.1 kHz, in which case resampling
 * is skipped entirely.
 *
 * What is *not* optional is carrying phase across decoder buffers. Audio
 * arrives in chunks of whatever size the decoder chooses, and resampling each
 * chunk independently snaps the read position back to an integer input sample
 * at every boundary — a small discontinuity every few thousand samples, plus a
 * fraction of a sample of length lost each time. Both are audible in
 * aggregate, and both are invisible to a test that resamples a single buffer.
 *
 * So the state below tracks the global input position and the last sample of
 * the previous buffer, and output index `n` always maps to global input
 * position `n / ratio` no matter how the input was divided up.
 */

export interface ResampleState {
  /** Global index of the input frame this buffer's first sample represents. */
  base: number;
  tailLeft: number;
  tailRight: number;
}

export function createResampleState(): ResampleState {
  return { base: 0, tailLeft: 0, tailRight: 0 };
}

/**
 * Resample one decoded buffer into the output, continuing where the last call
 * left off.
 *
 * @returns the new total number of output frames written.
 */
export function resampleInto(
  srcLeft: Float32Array,
  srcRight: Float32Array,
  left: Float32Array,
  right: Float32Array,
  written: number,
  ratio: number,
  capacity: number,
  state: ResampleState,
): number {
  const inFrames = srcLeft.length;
  if (inFrames === 0) return written;

  // The final sample of this buffer is deferred: interpolating onto it needs
  // the first sample of the next one. It is kept as the tail instead.
  const maxIndex = state.base + inFrames - 2;

  let n = written;
  while (n < capacity) {
    const position = n / ratio;
    const index = Math.floor(position);
    if (index > maxIndex) break;

    const frac = position - index;
    const local = index - state.base;
    const nextLocal = Math.min(local + 1, inFrames - 1);

    const l0 = local < 0 ? state.tailLeft : srcLeft[local];
    const r0 = local < 0 ? state.tailRight : srcRight[local];

    left[n] = l0 * (1 - frac) + srcLeft[nextLocal] * frac;
    right[n] = r0 * (1 - frac) + srcRight[nextLocal] * frac;
    n += 1;
  }

  state.tailLeft = srcLeft[inFrames - 1];
  state.tailRight = srcRight[inFrames - 1];
  state.base += inFrames;

  return n;
}

/**
 * Emit the samples held back waiting for a buffer that never came.
 *
 * At most a couple of frames, but without this every resampled track is
 * slightly short and ends on a hard edge.
 */
export function flushResample(
  left: Float32Array,
  right: Float32Array,
  written: number,
  ratio: number,
  capacity: number,
  state: ResampleState,
): number {
  const lastIndex = state.base - 1;
  let n = written;
  while (n < capacity && Math.floor(n / ratio) <= lastIndex) {
    left[n] = state.tailLeft;
    right[n] = state.tailRight;
    n += 1;
  }
  return n;
}
