/**
 * Coarse spectral energy, for showing a person what the model is looking at.
 *
 * The interface renders a ladder of frequency bands while a track is being
 * separated — a direct nod to the band-split architecture the model itself
 * uses. Producing that ladder here, in the worker that already holds the
 * spectra, costs a fraction of a millisecond. Producing it on the main thread
 * would mean reading a megabyte of floats between animation frames.
 *
 * Only a handful of frames are sampled per segment. Twenty-eight bands drawn a
 * few pixels tall cannot show the difference, and the saving is an order of
 * magnitude.
 */

export const BAND_COUNT = 28;

/** Frames sampled per segment; evenly spaced across the chunk. */
const FRAME_SAMPLES = 24;

/** Everything below this is drawn as silence. */
const FLOOR_DB = -72;
const CEILING_DB = -12;

/**
 * Band edges spaced logarithmically, so low frequencies — where most musical
 * energy lives — are not compressed into a single bar.
 */
export function bandEdges(bins: number, bands = BAND_COUNT): Int32Array {
  const edges = new Int32Array(bands + 1);
  const lowest = 1;
  const ratio = Math.log(bins / lowest) / bands;

  edges[0] = 0;
  for (let b = 1; b <= bands; b++) {
    const edge = Math.round(lowest * Math.exp(ratio * b));
    // Every band gets at least one bin, even at the crowded bottom end.
    edges[b] = Math.min(bins, Math.max(edge, edges[b - 1] + 1));
  }
  edges[bands] = bins;
  return edges;
}

const edgeCache = new Map<number, Int32Array>();

function cachedEdges(bins: number): Int32Array {
  let edges = edgeCache.get(bins);
  if (!edges) {
    edges = bandEdges(bins);
    edgeCache.set(bins, edges);
  }
  return edges;
}

/**
 * Reduce a stereo complex spectrogram to one normalised value per band.
 *
 * `real` and `imag` are planar `[channel][bin][frame]`. The result is in the
 * range 0 to 1, low frequency first.
 */
export function bandEnergies(
  real: Float32Array,
  imag: Float32Array,
  bins: number,
  frames: number,
  channels = 2,
): Float32Array {
  const edges = cachedEdges(bins);
  const out = new Float32Array(BAND_COUNT);
  const planeLength = bins * frames;

  const step = Math.max(1, Math.floor(frames / FRAME_SAMPLES));
  let framesUsed = 0;
  for (let t = 0; t < frames; t += step) framesUsed++;
  if (framesUsed === 0) return out;

  for (let b = 0; b < BAND_COUNT; b++) {
    const from = edges[b];
    const to = edges[b + 1];
    let sum = 0;
    let count = 0;

    for (let c = 0; c < channels; c++) {
      const base = c * planeLength;
      for (let k = from; k < to; k++) {
        const row = base + k * frames;
        for (let t = 0; t < frames; t += step) {
          const re = real[row + t];
          const im = imag[row + t];
          sum += re * re + im * im;
          count++;
        }
      }
    }

    if (count === 0) continue;
    const power = sum / count;
    // Power, so 10·log10 rather than 20.
    const db = power > 0 ? 10 * Math.log10(power) : FLOOR_DB;
    out[b] = Math.min(1, Math.max(0, (db - FLOOR_DB) / (CEILING_DB - FLOOR_DB)));
  }

  return out;
}
