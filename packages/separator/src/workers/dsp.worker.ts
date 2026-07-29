import { frameCount, frequencyBins, type StftParams } from '../contract';
import { bandEnergies } from '../dsp/bandEnergy';
import { InverseStft } from '../dsp/istft';
import { ForwardStft } from '../dsp/stft';
import type { DspRequest, DspResponse } from './protocol';
import { serveWorker, type ServeResult } from './rpc';

/**
 * Spectral transform worker.
 *
 * The forward and inverse STFTs are pure number-crunching over tens of
 * megabytes per chunk. Running them here keeps the main thread free to render
 * progress at 60 fps for the several minutes a full track takes, and lets the
 * scheduler overlap the transform of one chunk with the model run of another.
 *
 * Transform plans are built once per configuration and reused, because their
 * twiddle and window tables cost more to build than a single transform costs
 * to run.
 */

interface Configured {
  readonly stft: StftParams;
  readonly chunkSamples: number;
  readonly stemCount: number;
  readonly bins: number;
  readonly frames: number;
  readonly forward: ForwardStft;
  readonly inverse: InverseStft;
}

let state: Configured | null = null;

function requireState(): Configured {
  if (!state) {
    throw new Error('The DSP worker received work before it was configured.');
  }
  return state;
}

function configure(request: Extract<DspRequest, { kind: 'configure' }>): ServeResult<DspResponse> {
  const { stft, chunkSamples, stemCount } = request;
  state = {
    stft,
    chunkSamples,
    stemCount,
    bins: frequencyBins(stft),
    frames: frameCount(chunkSamples, stft),
    forward: new ForwardStft(stft, chunkSamples),
    inverse: new InverseStft(stft, chunkSamples),
  };

  return {
    payload: { kind: 'configure', bins: state.bins, frames: state.frames },
  };
}

function runForward(request: Extract<DspRequest, { kind: 'stft' }>): ServeResult<DspResponse> {
  const { forward, chunkSamples, bins, frames } = requireState();

  if (request.planar.length < chunkSamples * 2) {
    throw new Error(
      `Expected ${chunkSamples * 2} planar samples but received ${request.planar.length}.`,
    );
  }

  const { real, imag } = forward.transform(request.planar);
  const bands = bandEnergies(real, imag, bins, frames);
  return {
    payload: { kind: 'stft', real, imag, bands },
    transfer: [real.buffer, imag.buffer, bands.buffer],
  };
}

function runInverse(request: Extract<DspRequest, { kind: 'istft' }>): ServeResult<DspResponse> {
  const { inverse, bins, frames, chunkSamples, stemCount } = requireState();
  const { real, imag, stems } = request;

  for (const stem of stems) {
    if (stem < 0 || stem >= stemCount) {
      throw new Error(`Stem index ${stem} is outside the model's ${stemCount} outputs.`);
    }
  }

  const planeLength = bins * frames;
  const expected = stemCount * 2 * planeLength;
  if (real.length < expected || imag.length < expected) {
    throw new Error(
      `Model output is ${real.length} elements but the contract implies ${expected}.`,
    );
  }

  const audio = new Float32Array(stems.length * chunkSamples * 2);
  for (let i = 0; i < stems.length; i++) {
    inverse.render(
      real,
      imag,
      stems[i] * 2 * planeLength,
      chunkSamples,
      audio,
      i * chunkSamples * 2,
    );
  }

  return {
    payload: { kind: 'istft', audio, stems },
    transfer: [audio.buffer],
  };
}

serveWorker<DspRequest, DspResponse>(async (request) => {
  switch (request.kind) {
    case 'configure':
      return configure(request);
    case 'stft':
      return runForward(request);
    case 'istft':
      return runInverse(request);
  }
});
