import type { StemSink } from '../sink/stemSink';
import { clampRegion, regionLength, type Region } from './region';

/**
 * Cutting a piece out of a stem.
 *
 * A sample is short by definition, so the whole operation reads only the range
 * it needs. That is the difference between cutting a two-second loop out of a
 * fifteen-minute mix for 350 kB and doing it for 300 MB, and it is why the sink
 * grew a ranged read.
 */

export interface Slice {
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly sampleRate: number;
  readonly lengthSamples: number;
  readonly peakAmplitude: number;
  readonly rms: number;
}

export interface SliceOptions {
  readonly fadeInSamples?: number;
  readonly fadeOutSamples?: number;
}

/**
 * Default taper on each edge.
 *
 * Four milliseconds is long enough to swallow the step left by an arbitrary cut
 * and short enough that it does not audibly soften a drum transient. It is a
 * default, not a rule — the editor exposes it, and zero is a legitimate setting
 * once both edges sit on zero crossings.
 */
export const DEFAULT_FADE_MS = 4;

export function fadeSamples(sampleRate: number, milliseconds: number): number {
  return Math.max(0, Math.round((milliseconds / 1000) * sampleRate));
}

/**
 * Raised cosine, from silence at 0 to unity at `length`.
 *
 * Chosen over a straight line because its slope is zero at both ends: a linear
 * fade removes the discontinuity in the signal but leaves one in its
 * derivative, which on a bass-heavy stem is still faintly audible as a tick.
 */
function fadeGain(position: number, length: number): number {
  if (length <= 0) return 1;
  const t = Math.min(1, Math.max(0, position / length));
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

/**
 * Fit both tapers inside the sample.
 *
 * On a very short cut the requested fades can be longer than the audio. Rather
 * than refuse, they are scaled down together so the shape is preserved and the
 * result still starts and ends at silence.
 */
function resolveFades(
  length: number,
  fadeIn: number,
  fadeOut: number,
): { readonly inSamples: number; readonly outSamples: number } {
  let inSamples = Math.max(0, Math.min(Math.trunc(fadeIn), length));
  let outSamples = Math.max(0, Math.min(Math.trunc(fadeOut), length));

  const total = inSamples + outSamples;
  if (total > length && total > 0) {
    const scale = length / total;
    inSamples = Math.floor(inSamples * scale);
    outSamples = Math.floor(outSamples * scale);
  }

  return { inSamples, outSamples };
}

/** Taper the head of a buffer in place. */
export function applyFadeIn(channel: Float32Array, length: number): void {
  const count = Math.min(length, channel.length);
  for (let i = 0; i < count; i++) channel[i] *= fadeGain(i, length);
}

/** Taper the tail of a buffer in place. */
export function applyFadeOut(channel: Float32Array, length: number): void {
  const count = Math.min(length, channel.length);
  const last = channel.length - 1;
  for (let i = 0; i < count; i++) channel[last - i] *= fadeGain(i, length);
}

/** Peak and RMS across both channels, in linear amplitude. */
export function measureSlice(
  left: Float32Array,
  right: Float32Array,
): { readonly peakAmplitude: number; readonly rms: number } {
  const length = Math.min(left.length, right.length);
  let peak = 0;
  let sumSquares = 0;

  for (let i = 0; i < length; i++) {
    const l = left[i];
    const r = right[i];
    const absL = l < 0 ? -l : l;
    const absR = r < 0 ? -r : r;
    if (absL > peak) peak = absL;
    if (absR > peak) peak = absR;
    sumSquares += l * l + r * r;
  }

  return {
    peakAmplitude: peak,
    rms: length > 0 ? Math.sqrt(sumSquares / (length * 2)) : 0,
  };
}

/**
 * Read one region of one stem, tapered and measured.
 *
 * The returned buffers are exactly what an encoder will be handed, so the
 * preview a person hears before saving is the file they get afterwards.
 */
export async function readSlice(
  sink: StemSink,
  stemIndex: number,
  region: Region,
  sampleRate: number,
  lengthSamples: number,
  options: SliceOptions = {},
): Promise<Slice> {
  const clamped = clampRegion(region, lengthSamples);
  const length = regionLength(clamped);

  const [left, right] = await Promise.all([
    sink.readRange(stemIndex, 0, clamped.start, clamped.end),
    sink.readRange(stemIndex, 1, clamped.start, clamped.end),
  ]);

  const defaultFade = fadeSamples(sampleRate, DEFAULT_FADE_MS);
  const { inSamples, outSamples } = resolveFades(
    Math.min(left.length, right.length),
    options.fadeInSamples ?? defaultFade,
    options.fadeOutSamples ?? defaultFade,
  );

  for (const channel of [left, right]) {
    applyFadeIn(channel, inSamples);
    applyFadeOut(channel, outSamples);
  }

  return {
    left,
    right,
    sampleRate,
    lengthSamples: Math.min(length, left.length, right.length),
    ...measureSlice(left, right),
  };
}
