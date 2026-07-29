import { frameCount, frequencyBins, type ModelContract } from '../contract';
import { ForwardStft } from '../dsp/stft';
import { InverseStft } from '../dsp/istft';
import type { AudioToAudioPipeline } from '../pipeline';
import { expectFloat32, readNpz } from './npz';

/**
 * Checking the separation against the run it is supposed to reproduce.
 *
 * The model publishes `reference.npz`: one four-second chunk captured at every
 * stage of the original PyTorch run. That makes three independent claims
 * checkable, and the third can only be checked on real hardware:
 *
 *   1. our forward STFT reproduces the spectra `torch.stft` produced
 *   2. the graph reproduces the spectra the PyTorch model produced — *on this
 *      GPU, with this driver, at this precision*
 *   3. our inverse STFT reproduces the audio PyTorch reconstructed
 *
 * Claims 1 and 3 are covered by unit tests. Claim 2 cannot be: it needs the
 * weights and a GPU. It is also the one most likely to fail in the field,
 * because a WebGPU backend can be wrong in ways that never show up as an
 * error — an unsupported operator silently producing zeros, fp16 overflowing
 * where fp32 did not. Running it here, on the machine in question, is the only
 * honest answer.
 */

export const REFERENCE_URL =
  'https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx/resolve/main/reference.npz';

/** One least-significant bit of 16-bit PCM — the threshold of audibility. */
const LSB_16_BIT = 1 / 32768;

/** Below this a reference stem is float32 round-off, and correlating it is meaningless. */
const SILENT_DBFS = -80;

export interface CheckResult {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly verdict: 'pass' | 'warn' | 'fail';
  readonly metrics: readonly { readonly name: string; readonly value: string }[];
  readonly note?: string;
}

export interface ParityReport {
  readonly checks: readonly CheckResult[];
  readonly device: string;
  readonly dtype: string;
  readonly graphMs: number | null;
}

export type ParityStage = 'fetching' | 'analysing' | 'inferring' | 'reconstructing' | 'done';

export interface ParityProgress {
  readonly stage: ParityStage;
  readonly message: string;
  /** Present while downloading the reference capture. */
  readonly fraction?: number;
}

interface Deviation {
  readonly maxAbs: number;
  readonly correlation: number;
  readonly sdrDb: number;
}

function deviation(actual: Float32Array, expected: Float32Array): Deviation {
  let maxAbs = 0;
  let dot = 0;
  let normActual = 0;
  let normExpected = 0;
  let noise = 0;

  for (let i = 0; i < expected.length; i += 1) {
    const a = actual[i];
    const b = expected[i];
    const error = a - b;
    const magnitude = Math.abs(error);
    if (magnitude > maxAbs) maxAbs = magnitude;
    dot += a * b;
    normActual += a * a;
    normExpected += b * b;
    noise += error * error;
  }

  const denominator = Math.sqrt(normActual * normExpected);
  return {
    maxAbs,
    correlation: denominator > 0 ? dot / denominator : 0,
    sdrDb: noise > 0 ? 10 * Math.log10(normExpected / noise) : Infinity,
  };
}

function rmsDb(signal: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < signal.length; i += 1) sum += signal[i] * signal[i];
  const rms = Math.sqrt(sum / signal.length);
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
}

function isSilent(signal: Float32Array): boolean {
  return rmsDb(signal) < SILENT_DBFS;
}

function allZero(signal: Float32Array): boolean {
  for (let i = 0; i < signal.length; i += 1) if (signal[i] !== 0) return false;
  return true;
}

function fixed(value: number, places: number): string {
  if (!Number.isFinite(value)) return value > 0 ? '∞' : '−∞';
  return value.toFixed(places);
}

/** Download the reference capture, reporting progress because it is 49 MB. */
export async function fetchReference(
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<Map<string, ReturnType<typeof readNpz> extends Map<string, infer V> ? V : never>> {
  const response = await fetch(REFERENCE_URL, signal ? { signal } : {});
  if (!response.ok) {
    throw new Error(`The reference capture could not be fetched (${response.status}).`);
  }

  const total = Number(response.headers.get('Content-Length') ?? 0);
  const reader = response.body?.getReader();
  if (!reader) throw new Error('The reference capture arrived without a body.');

  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    if (total > 0) onProgress?.(received / total);
  }

  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return readNpz(bytes);
}

/**
 * Run the full three-link comparison.
 *
 * `pipeline` is optional: without it the transforms are still checked, which
 * is useful on a machine that cannot load the model at all.
 */
export async function runParity(
  contract: ModelContract,
  pipeline: AudioToAudioPipeline | null,
  onProgress?: (progress: ParityProgress) => void,
  signal?: AbortSignal,
): Promise<ParityReport> {
  const bins = frequencyBins(contract.stft);
  const frames = frameCount(contract.chunkSamples, contract.stft);
  const samples = contract.chunkSamples;
  const stemCount = contract.stems.length;

  onProgress?.({ stage: 'fetching', message: 'Fetching the reference capture…', fraction: 0 });
  const arrays = await fetchReference(
    (fraction) =>
      onProgress?.({ stage: 'fetching', message: 'Fetching the reference capture…', fraction }),
    signal,
  );

  const audio = expectFloat32(arrays, 'input_audio', [1, 2, samples]);
  const specReal = expectFloat32(arrays, 'spec_real', [1, 2, bins, frames]);
  const specImag = expectFloat32(arrays, 'spec_imag', [1, 2, bins, frames]);
  const outReal = expectFloat32(arrays, 'out_spec_real', [1, stemCount, 2, bins, frames]);
  const outImag = expectFloat32(arrays, 'out_spec_imag', [1, stemCount, 2, bins, frames]);
  const refAudio = expectFloat32(arrays, 'ref_audio', [1, stemCount, 2, samples]);

  const checks: CheckResult[] = [];

  /* --- 1. analysis ----------------------------------------------------- */

  onProgress?.({ stage: 'analysing', message: 'Comparing the analysis transform…' });
  const forward = new ForwardStft(contract.stft, samples);
  const spectrum = forward.transform(audio);

  const realDev = deviation(spectrum.real, specReal);
  const imagDev = deviation(spectrum.imag, specImag);
  const analysisOk = Math.min(realDev.correlation, imagDev.correlation) > 0.999999;

  checks.push({
    id: 'analysis',
    label: 'Analysis',
    description:
      'Our spectrogram against the one PyTorch computed from the same four seconds of audio.',
    verdict: analysisOk ? 'pass' : 'fail',
    metrics: [
      { name: 'real correlation', value: fixed(realDev.correlation, 7) },
      { name: 'imaginary correlation', value: fixed(imagDev.correlation, 7) },
      { name: 'largest difference', value: Math.max(realDev.maxAbs, imagDev.maxAbs).toExponential(2) },
    ],
  });

  /* --- 2. the graph ---------------------------------------------------- */

  let graphMs: number | null = null;
  let graphReal = outReal;
  let graphImag = outImag;

  if (pipeline) {
    onProgress?.({ stage: 'inferring', message: 'Running the reference chunk through the model…' });
    const output = await pipeline.runSpectra(specReal, specImag);
    graphMs = output.durationMs;
    graphReal = output.real;
    graphImag = output.imag;

    const realGraph = deviation(output.real, outReal);
    const imagGraph = deviation(output.imag, outImag);
    const zeroed = allZero(output.real) && allZero(output.imag);

    // fp16 weights genuinely lose precision against a PyTorch fp32 run, so a
    // lower correlation is expected rather than alarming. All-zero output is
    // the failure that matters: it is what a broken WebGPU backend produces,
    // and it is silent.
    const threshold = pipeline.dtype === 'fp16' ? 0.99 : 0.9999;
    const correlation = Math.min(realGraph.correlation, imagGraph.correlation);

    checks.push({
      id: 'graph',
      label: 'Model',
      description: `The graph on your ${pipeline.device === 'webgpu' ? 'GPU' : 'CPU'} against the original PyTorch run.`,
      verdict: zeroed ? 'fail' : correlation > threshold ? 'pass' : 'warn',
      metrics: [
        { name: 'real correlation', value: fixed(realGraph.correlation, 6) },
        { name: 'imaginary correlation', value: fixed(imagGraph.correlation, 6) },
        { name: 'inference', value: `${graphMs.toFixed(0)} ms` },
      ],
      ...(zeroed
        ? {
            note: 'The model returned silence. This backend is not computing the graph correctly — switch to WebAssembly.',
          }
        : pipeline.dtype === 'fp16'
          ? {
              note: 'Half-precision weights diverge slightly from the full-precision reference by design. Anything above 0.99 is healthy.',
            }
          : {}),
    });
  }

  /* --- 3. reconstruction ----------------------------------------------- */

  onProgress?.({ stage: 'reconstructing', message: 'Comparing the reconstruction…' });
  const inverse = new InverseStft(contract.stft, samples);
  const out = new Float32Array(2 * samples);
  const stemStride = 2 * bins * frames;

  let worstAudible = Infinity;
  let worstAbs = 0;
  let compared = 0;
  const silent: string[] = [];

  for (let stem = 0; stem < stemCount; stem += 1) {
    out.fill(0);
    inverse.render(graphReal, graphImag, stem * stemStride, samples, out, 0);

    const reference = refAudio.subarray(stem * 2 * samples, (stem + 1) * 2 * samples);
    const stemDev = deviation(out, reference);
    if (stemDev.maxAbs > worstAbs) worstAbs = stemDev.maxAbs;

    // The reference chunk is noise, so the model puts nearly all of it into one
    // stem and returns silence for the rest. Correlating silence against
    // silence measures float32 dust, not correctness.
    if (isSilent(reference)) {
      silent.push(contract.stems[stem]);
      continue;
    }
    compared += 1;
    if (stemDev.correlation < worstAudible) worstAudible = stemDev.correlation;
  }

  const reconstructionOk = compared > 0 && worstAudible > 0.9999 && worstAbs < LSB_16_BIT;

  checks.push({
    id: 'reconstruction',
    label: 'Reconstruction',
    description: pipeline
      ? 'Audio rebuilt from this run, against the audio PyTorch rebuilt.'
      : 'Audio rebuilt from the reference spectra, against the audio PyTorch rebuilt.',
    verdict: reconstructionOk ? 'pass' : 'warn',
    metrics: [
      { name: 'lowest correlation', value: compared > 0 ? fixed(worstAudible, 7) : '—' },
      { name: 'largest difference', value: worstAbs.toExponential(2) },
      { name: 'stems compared', value: `${compared} of ${stemCount}` },
    ],
    ...(silent.length > 0
      ? {
          note: `The reference input is noise, so ${silent.join(', ')} came back silent and cannot be correlated. They are still held to the same absolute tolerance.`,
        }
      : {}),
  });

  onProgress?.({ stage: 'done', message: 'Finished.' });

  return {
    checks,
    device: pipeline?.device ?? 'not loaded',
    dtype: pipeline?.dtype ?? '—',
    graphMs,
  };
}
