import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ForwardStft } from '../src/dsp/stft';
import { InverseStft } from '../src/dsp/istft';
import { DEFAULT_MODEL_ID, getModel } from '../src/registry';
import { expectFloat32, readNpz } from '../src/qa/npz';

/**
 * Numeric parity against PyTorch.
 *
 * Every other DSP test here checks our code against our own reasoning: an FFT
 * against a naive DFT, a STFT against its own inverse. Those catch mistakes but
 * they cannot catch a *shared* misunderstanding — a window applied at the wrong
 * offset, a padding convention that differs from `torch.stft`, a normalisation
 * the model was trained with and we omitted. All of those round-trip perfectly
 * and still produce wrong stems.
 *
 * `reference.npz` is the model author's capture of one 4-second chunk at every
 * stage, so it settles those questions. Two links in the chain need no GPU:
 *
 *   input_audio  --our STFT-->  spec_real / spec_imag
 *   out_spec_*   --our iSTFT->  ref_audio
 *
 * The middle link is the graph itself and needs the weights.
 *
 * Worth knowing before reading the assertions: the fixture's `input_audio` is
 * Gaussian noise at -40 dBFS, not music. The model quite reasonably decides
 * that noise is not a bass, a drum, a voice, a guitar or a piano, and routes
 * essentially all of it into `other` (-45 dBFS) while returning digital
 * silence (-120 to -136 dBFS) for the other five. So `other` is the only stem
 * whose correlation carries information; the rest are compared on absolute
 * error alone, which is the number that decides audibility anyway.
 *
 * The fixture is 49 MB and is not committed. `npm run fixtures` fetches it;
 * without it these tests skip rather than fail, so a fresh clone stays green.
 */

const FIXTURE = new URL('../../../.fixtures/reference.npz', import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  '$1',
);

const contract = getModel(DEFAULT_MODEL_ID);
const { stft, chunkSamples, stems } = contract;
const BINS = 1025;
const FRAMES = 345;
const STEMS = stems.length;

const available = existsSync(FIXTURE);
const withFixture = available ? describe : describe.skip;

if (!available) {
  console.warn(`Skipping PyTorch parity: ${FIXTURE} is absent. Run "npm run fixtures".`);
}

/** One least-significant bit of 16-bit PCM: the threshold of "could not be heard". */
const LSB_16_BIT = 1 / 32768;

/** Below this a reference stem is round-off, not signal, and correlating it is noise. */
const SILENT_DBFS = -80;

interface Deviation {
  readonly maxAbs: number;
  readonly rms: number;
  /** Correlation of the two signals, 1 when they are proportional. */
  readonly correlation: number;
}

function compare(actual: Float32Array, expected: Float32Array): Deviation {
  let maxAbs = 0;
  let sumSquaredError = 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < expected.length; i += 1) {
    const a = actual[i];
    const b = expected[i];
    const error = Math.abs(a - b);
    if (error > maxAbs) maxAbs = error;
    sumSquaredError += error * error;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }

  const denominator = Math.sqrt(normA * normB);
  return {
    maxAbs,
    rms: Math.sqrt(sumSquaredError / expected.length),
    correlation: denominator > 0 ? dot / denominator : 0,
  };
}

/** Signal-to-distortion ratio in dB — the honest measure for reconstructed audio. */
function sdr(actual: Float32Array, expected: Float32Array): number {
  let signal = 0;
  let noise = 0;
  for (let i = 0; i < expected.length; i += 1) {
    signal += expected[i] * expected[i];
    const error = actual[i] - expected[i];
    noise += error * error;
  }
  if (noise === 0) return Infinity;
  return 10 * Math.log10(signal / noise);
}

function rmsDb(signal: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < signal.length; i += 1) sum += signal[i] * signal[i];
  const rms = Math.sqrt(sum / signal.length);
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
}

withFixture('PyTorch parity', () => {
  const arrays = readNpz(new Uint8Array(readFileSync(FIXTURE)));

  it('reads the fixture the model card describes', () => {
    expect([...arrays.keys()].sort()).toEqual([
      'input_audio',
      'out_spec_imag',
      'out_spec_real',
      'ref_audio',
      'samples',
      'spec_imag',
      'spec_real',
    ]);
    expect(Number(arrays.get('samples')!.data[0])).toBe(chunkSamples);
  });

  it('computes the same spectra torch.stft does', () => {
    const audio = expectFloat32(arrays, 'input_audio', [1, 2, chunkSamples]);
    const expectedReal = expectFloat32(arrays, 'spec_real', [1, 2, BINS, FRAMES]);
    const expectedImag = expectFloat32(arrays, 'spec_imag', [1, 2, BINS, FRAMES]);

    // `input_audio` is already planar stereo, which is the layout our
    // transform takes: all of the left channel, then all of the right.
    const forward = new ForwardStft(stft, chunkSamples);
    expect(forward.bins).toBe(BINS);
    expect(forward.frames).toBe(FRAMES);

    const spectrum = forward.transform(audio);

    const real = compare(spectrum.real, expectedReal);
    const imag = compare(spectrum.imag, expectedImag);

    // float32 accumulation over a 2048-point transform of full-scale audio
    // leaves a few ULPs at the magnitudes involved here; the correlation is
    // what proves the convention matches rather than merely being close.
    expect(real.correlation).toBeGreaterThan(0.999999);
    expect(imag.correlation).toBeGreaterThan(0.999999);
    expect(real.rms).toBeLessThan(1e-3);
    expect(imag.rms).toBeLessThan(1e-3);
    expect(real.maxAbs).toBeLessThan(0.05);
    expect(imag.maxAbs).toBeLessThan(0.05);
  });

  it('reconstructs the reference audio from the reference output spectra', () => {
    const real = expectFloat32(arrays, 'out_spec_real', [1, STEMS, 2, BINS, FRAMES]);
    const imag = expectFloat32(arrays, 'out_spec_imag', [1, STEMS, 2, BINS, FRAMES]);
    const expected = expectFloat32(arrays, 'ref_audio', [1, STEMS, 2, chunkSamples]);

    const inverse = new InverseStft(stft, chunkSamples);
    const out = new Float32Array(2 * chunkSamples);
    const stemStride = 2 * BINS * FRAMES;
    let audible = 0;

    for (let stem = 0; stem < STEMS; stem += 1) {
      out.fill(0);
      inverse.render(real, imag, stem * stemStride, chunkSamples, out, 0);

      const reference = expected.subarray(stem * 2 * chunkSamples, (stem + 1) * 2 * chunkSamples);
      const deviation = compare(out, reference);
      const label = stems[stem];

      // Every stem, loud or silent, has to land inside one 16-bit
      // quantisation step. That is the bound that decides whether a listener
      // could ever hear the difference, and it holds even where the reference
      // is nothing but round-off.
      expect(deviation.maxAbs, `${label} max abs`).toBeLessThan(LSB_16_BIT);

      // Correlation and SDR only mean something where there is a signal to
      // correlate with. The fixture's input is noise, so the model routes
      // essentially all of it into `other` and returns digital silence for the
      // rest — comparing those five would be float32 dust against float32
      // dust, and would report a failure that says nothing about our code.
      if (rmsDb(reference) < SILENT_DBFS) continue;

      expect(deviation.correlation, `${label} correlation`).toBeGreaterThan(0.99999);
      expect(sdr(out, reference), `${label} SDR dB`).toBeGreaterThan(60);
      audible += 1;
    }

    // Without this the test would pass vacuously if the fixture were ever
    // replaced by one that excites no stem at all.
    expect(audible, 'stems carrying enough signal to compare').toBeGreaterThan(0);
  });

  it('round-trips the reference spectra back to themselves', () => {
    // Our forward and inverse are separate implementations of inverse
    // operations; agreeing with PyTorch individually is stronger evidence
    // than agreeing with each other, but this catches a sign error that
    // happens to be symmetric.
    const audio = expectFloat32(arrays, 'input_audio', [1, 2, chunkSamples]);
    const forward = new ForwardStft(stft, chunkSamples);
    const spectrum = forward.transform(audio);

    const inverse = new InverseStft(stft, chunkSamples);
    const out = new Float32Array(2 * chunkSamples);
    inverse.render(spectrum.real, spectrum.imag, 0, chunkSamples, out, 0);

    expect(sdr(out, audio)).toBeGreaterThan(60);
  });
});
