import type { StemSink } from '../sink/stemSink';

/**
 * Where a sample starts and stops.
 *
 * Regions are held in samples rather than seconds throughout. Seconds are for
 * the screen; at 44.1 kHz a float second carries about a nanosecond of slop,
 * and rounding it back to an integer at three different layers is how cuts end
 * up one sample away from where they were dragged.
 */
export interface Region {
  /** First sample in the region. */
  readonly start: number;
  /** One past the last sample. */
  readonly end: number;
}

export function regionLength(region: Region): number {
  return Math.max(0, region.end - region.start);
}

export function regionSeconds(region: Region, sampleRate: number): number {
  return regionLength(region) / sampleRate;
}

/** Pull a region inside the track, keeping it ordered and whole-sampled. */
export function clampRegion(region: Region, lengthSamples: number): Region {
  const lo = Math.trunc(Math.min(region.start, region.end));
  const hi = Math.trunc(Math.max(region.start, region.end));
  const start = Math.max(0, Math.min(lo, lengthSamples));
  const end = Math.max(start, Math.min(hi, lengthSamples));
  return { start, end };
}

/**
 * Does the waveform pass through zero on the way into this sample?
 *
 * The crossing is attributed to the later of the two samples, so cutting at the
 * returned index puts the boundary on the zero itself rather than one sample
 * after it.
 */
function crossesAt(samples: Float32Array, index: number): boolean {
  if (index <= 0 || index >= samples.length) return false;
  const previous = samples[index - 1];
  const current = samples[index];
  if (current === 0) return true;
  return (previous < 0 && current > 0) || (previous > 0 && current < 0);
}

/**
 * The zero crossing nearest a point, or the point itself if there is none.
 *
 * Cutting mid-waveform leaves a step, and a step is a click. A fade hides it,
 * but a fade also eats the transient you were trying to keep — which on a drum
 * hit is the entire sample. Landing on a zero crossing avoids both.
 *
 * Searched outward so the result is the closest crossing, not the first one
 * found in a chosen direction: nudging a boundary should never move it further
 * than it has to.
 */
export function findZeroCrossing(samples: Float32Array, index: number, radius: number): number {
  if (crossesAt(samples, index)) return index;

  for (let distance = 1; distance <= radius; distance++) {
    const before = index - distance;
    const after = index + distance;
    if (crossesAt(samples, before)) return before;
    if (crossesAt(samples, after)) return after;
  }

  return index;
}

/** Both channels averaged, which is what the waveform draws and what to snap on. */
export function toMono(left: Float32Array, right: Float32Array): Float32Array {
  const length = Math.min(left.length, right.length);
  const mono = new Float32Array(length);
  for (let i = 0; i < length; i++) mono[i] = (left[i] + right[i]) * 0.5;
  return mono;
}

/** How far either boundary may move when snapping, in samples — about 12 ms. */
export const SNAP_RADIUS = 512;

/**
 * Move both boundaries of a region onto zero crossings.
 *
 * Only two short windows are read — a thousand samples at each end — so this
 * costs nothing next to the slice it precedes.
 */
export async function snapRegion(
  sink: StemSink,
  stemIndex: number,
  region: Region,
  lengthSamples: number,
  radius: number = SNAP_RADIUS,
): Promise<Region> {
  const clamped = clampRegion(region, lengthSamples);
  if (regionLength(clamped) === 0) return clamped;

  const snapPoint = async (point: number): Promise<number> => {
    const from = Math.max(0, point - radius);
    const to = Math.min(lengthSamples, point + radius + 1);
    if (to - from < 2) return point;

    const [left, right] = await Promise.all([
      sink.readRange(stemIndex, 0, from, to),
      sink.readRange(stemIndex, 1, from, to),
    ]);
    return from + findZeroCrossing(toMono(left, right), point - from, radius);
  };

  const [start, end] = await Promise.all([snapPoint(clamped.start), snapPoint(clamped.end)]);
  return clampRegion({ start, end }, lengthSamples);
}
