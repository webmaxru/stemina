import { describe, expect, it } from 'vitest';
import { frameCount, frequencyBins, type ModelContract } from '../src/contract';
import { bandEnergies } from '../src/dsp/bandEnergy';
import { InverseStft } from '../src/dsp/istft';
import { ForwardStft } from '../src/dsp/stft';
import { runSeparation, segmentCount } from '../src/scheduler';
import { MemoryStemSink } from '../src/sink/memoryStemSink';
import type {
  DspRequest,
  DspResponse,
  EngineEvent,
  EngineRequest,
  EngineResponse,
} from '../src/workers/protocol';
import type { WorkerClient } from '../src/workers/rpc';

/**
 * A deliberately small contract. The segmentation, crossfade and flush logic
 * is identical at any geometry, and a 512-point transform keeps the suite fast
 * enough to run on every save.
 */
const TEST_CONTRACT: ModelContract = {
  id: 'test/fixture',
  displayName: 'Test fixture',
  sampleRate: 44100,
  channels: 2,
  chunkSamples: 8192,
  stems: ['bass', 'drums', 'other', 'vocals', 'guitar', 'piano'],
  stft: {
    nFft: 512,
    hopLength: 128,
    winLength: 512,
    window: 'hann',
    center: true,
    normalized: false,
  },
  io: {
    specReal: 'spec_real',
    specImag: 'spec_imag',
    outSpecReal: 'out_spec_real',
    outSpecImag: 'out_spec_imag',
  },
  variants: {
    fp16: {
      dtype: 'fp16',
      fileName: 'x.onnx',
      url: 'https://example.invalid/x.onnx',
      byteLength: 1,
      label: 'x',
      description: 'x',
    },
    fp32: {
      dtype: 'fp32',
      fileName: 'y.onnx',
      url: 'https://example.invalid/y.onnx',
      byteLength: 1,
      label: 'y',
      description: 'y',
    },
  },
  attribution: {
    modelCard: 'https://example.invalid',
    architecture: { name: 'x', url: 'https://example.invalid' },
    trainingFramework: { name: 'x', url: 'https://example.invalid' },
    checkpoint: { name: 'x', url: 'https://example.invalid' },
    onnxExport: { name: 'x', url: 'https://example.invalid' },
    license: 'MIT',
  },
};

/** Per-stem gains applied by the stand-in model, so stem routing is checked too. */
const STEM_GAINS = [1, 0.5, 0.25, -1, 0.125, 0];

/**
 * In-process stand-ins for the DSP workers.
 *
 * They run the very same transform classes the workers do, so this exercises
 * the real signal path; only the thread boundary is removed.
 */
function fakeDspClient(): WorkerClient<DspRequest, DspResponse, never> {
  let forward: ForwardStft | null = null;
  let inverse: InverseStft | null = null;
  let bins = 0;
  let frames = 0;
  let chunkSamples = 0;
  let stemCount = 0;

  return {
    async request(payload) {
      switch (payload.kind) {
        case 'configure': {
          forward = new ForwardStft(payload.stft, payload.chunkSamples);
          inverse = new InverseStft(payload.stft, payload.chunkSamples);
          bins = frequencyBins(payload.stft);
          frames = frameCount(payload.chunkSamples, payload.stft);
          chunkSamples = payload.chunkSamples;
          stemCount = payload.stemCount;
          return { kind: 'configure', bins, frames };
        }
        case 'stft': {
          const { real, imag } = forward!.transform(payload.planar);
          return { kind: 'stft', real, imag, bands: bandEnergies(real, imag, bins, frames) };
        }
        case 'istft': {
          const planeLength = bins * frames;
          const audio = new Float32Array(payload.stems.length * chunkSamples * 2);
          for (let i = 0; i < payload.stems.length; i++) {
            inverse!.render(
              payload.real,
              payload.imag,
              payload.stems[i] * 2 * planeLength,
              chunkSamples,
              audio,
              i * chunkSamples * 2,
            );
          }
          expect(stemCount).toBe(TEST_CONTRACT.stems.length);
          return { kind: 'istft', audio, stems: payload.stems };
        }
      }
    },
    subscribe() {
      return () => undefined;
    },
    terminate() {
      /* nothing to release */
    },
  };
}

/**
 * A stand-in for the model: expands one stereo spectrogram into six, scaling
 * each by a known gain. The exact output is therefore predictable, which turns
 * "did the audio survive the round trip" into an equality assertion.
 */
function fakeEngineClient(): WorkerClient<EngineRequest, EngineResponse, EngineEvent> {
  const bins = frequencyBins(TEST_CONTRACT.stft);
  const frames = frameCount(TEST_CONTRACT.chunkSamples, TEST_CONTRACT.stft);
  const plane = 2 * bins * frames;

  return {
    async request(payload) {
      if (payload.kind !== 'run') return { kind: 'dispose' };

      const real = new Float32Array(plane * TEST_CONTRACT.stems.length);
      const imag = new Float32Array(plane * TEST_CONTRACT.stems.length);
      for (let s = 0; s < TEST_CONTRACT.stems.length; s++) {
        const gain = STEM_GAINS[s];
        for (let i = 0; i < plane; i++) {
          real[s * plane + i] = payload.real[i] * gain;
          imag[s * plane + i] = payload.imag[i] * gain;
        }
      }
      return { kind: 'run', real, imag, durationMs: 0 };
    },
    subscribe() {
      return () => undefined;
    },
    terminate() {
      /* nothing to release */
    },
  };
}

function testSignal(length: number, seed: number, frequency: number): Float32Array {
  const buf = new Float32Array(length);
  let state = seed >>> 0;
  for (let i = 0; i < length; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const noise = state / 0xffffffff - 0.5;
    buf[i] = 0.6 * Math.sin((2 * Math.PI * frequency * i) / 44100) + 0.2 * noise;
  }
  return buf;
}

async function separate(
  lengthSamples: number,
  overlap: number,
  stems: number[] = [0, 1, 2, 3, 4, 5],
): Promise<{ sink: MemoryStemSink; left: Float32Array; right: Float32Array }> {
  const left = testSignal(lengthSamples, 11, 440);
  const right = testSignal(lengthSamples, 22, 660);

  const sink = new MemoryStemSink();
  await sink.begin(
    stems.map((i) => TEST_CONTRACT.stems[i]),
    lengthSamples,
    TEST_CONTRACT.sampleRate,
  );

  await runSeparation({
    contract: TEST_CONTRACT,
    audio: { left, right, lengthSamples },
    overlap,
    stems,
    sink,
    engine: fakeEngineClient(),
    forwardDsp: fakeDspClient(),
    inverseDsp: fakeDspClient(),
  });

  return { sink, left, right };
}

function maxDiff(a: Float32Array, b: Float32Array, gain: number, length: number): number {
  let worst = 0;
  for (let i = 0; i < length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i] * gain));
  return worst;
}

describe('segmentCount', () => {
  it('needs one segment for anything shorter than a chunk', () => {
    expect(segmentCount(1, 8192, 6144)).toBe(1);
    expect(segmentCount(8192, 8192, 6144)).toBe(1);
  });

  it('covers the tail of a ragged track', () => {
    // Two segments reach 6144 + 8192 = 14336 samples.
    expect(segmentCount(8193, 8192, 6144)).toBe(2);
    expect(segmentCount(14336, 8192, 6144)).toBe(2);
    expect(segmentCount(14337, 8192, 6144)).toBe(3);
  });

  it('tiles exactly when there is no overlap', () => {
    expect(segmentCount(24576, 8192, 8192)).toBe(3);
  });
});

describe('runSeparation', () => {
  for (const overlap of [0, 0.25, 0.5]) {
    it(`reconstructs the input through the full chain at ${overlap * 100}% overlap`, async () => {
      const lengthSamples = 30_000;
      const { sink, left, right } = await separate(lengthSamples, overlap);
      const results = await sink.finish();

      expect(results).toHaveLength(6);

      for (let s = 0; s < 6; s++) {
        const outL = await sink.read(s, 0);
        const outR = await sink.read(s, 1);
        expect(maxDiff(outL, left, STEM_GAINS[s], lengthSamples)).toBeLessThan(2e-4);
        expect(maxDiff(outR, right, STEM_GAINS[s], lengthSamples)).toBeLessThan(2e-4);
      }
    });
  }

  it('has no seam at the segment boundaries', async () => {
    const lengthSamples = 40_000;
    const { sink, left } = await separate(lengthSamples, 0.25);
    const out = await sink.read(0, 0);

    // A stitching error shows up as a spike in the difference exactly at the
    // segment step, which a whole-signal tolerance could hide among noise.
    const step = TEST_CONTRACT.chunkSamples - Math.round(TEST_CONTRACT.chunkSamples * 0.25);
    for (let boundary = step; boundary < lengthSamples; boundary += step) {
      for (let i = boundary - 64; i < boundary + 64; i++) {
        expect(Math.abs(out[i] - left[i])).toBeLessThan(2e-4);
      }
    }
  });

  it('handles a track shorter than a single segment', async () => {
    const lengthSamples = 1000;
    const { sink, left, right } = await separate(lengthSamples, 0.25);
    await sink.finish();

    expect(maxDiff(await sink.read(0, 0), left, 1, lengthSamples)).toBeLessThan(2e-4);
    expect(maxDiff(await sink.read(0, 1), right, 1, lengthSamples)).toBeLessThan(2e-4);
  });

  it('handles a track that is an exact multiple of the step', async () => {
    const step = TEST_CONTRACT.chunkSamples - Math.round(TEST_CONTRACT.chunkSamples * 0.25);
    const lengthSamples = step * 4;
    const { sink, left } = await separate(lengthSamples, 0.25);
    await sink.finish();

    expect(maxDiff(await sink.read(0, 0), left, 1, lengthSamples)).toBeLessThan(2e-4);
  });

  it('reconstructs only the stems that were asked for', async () => {
    const lengthSamples = 20_000;
    const { sink, left } = await separate(lengthSamples, 0.25, [3, 1]);
    const results = await sink.finish();

    expect(results.map((r) => r.id)).toEqual(['vocals', 'drums']);
    expect(maxDiff(await sink.read(0, 0), left, STEM_GAINS[3], lengthSamples)).toBeLessThan(2e-4);
    expect(maxDiff(await sink.read(1, 0), left, STEM_GAINS[1], lengthSamples)).toBeLessThan(2e-4);
  });

  it('reports monotonic progress that ends at one', async () => {
    const lengthSamples = 30_000;
    const seen: number[] = [];

    const sink = new MemoryStemSink();
    await sink.begin(TEST_CONTRACT.stems, lengthSamples, TEST_CONTRACT.sampleRate);

    await runSeparation({
      contract: TEST_CONTRACT,
      audio: {
        left: testSignal(lengthSamples, 1, 440),
        right: testSignal(lengthSamples, 2, 660),
        lengthSamples,
      },
      overlap: 0.25,
      stems: [0, 1, 2, 3, 4, 5],
      sink,
      engine: fakeEngineClient(),
      forwardDsp: fakeDspClient(),
      inverseDsp: fakeDspClient(),
      onProgress: (progress) => seen.push(progress.fraction),
    });

    expect(seen.length).toBeGreaterThan(1);
    expect(seen[0]).toBe(0);
    expect(seen[seen.length - 1]).toBe(1);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
  });

  it('summarises level and silence per stem', async () => {
    const { sink } = await separate(20_000, 0.25);
    const results = await sink.finish();

    const vocals = results.find((r) => r.id === 'vocals')!;
    const piano = results.find((r) => r.id === 'piano')!;

    expect(vocals.peakAmplitude).toBeGreaterThan(0.1);
    expect(vocals.silent).toBe(false);
    // The stand-in model zeroes the piano stem entirely.
    expect(piano.peakAmplitude).toBeLessThan(1e-6);
    expect(piano.silent).toBe(true);
    expect(vocals.peaks.min.length).toBeGreaterThan(0);
  });

  it('stops promptly when cancelled', async () => {
    const controller = new AbortController();
    const lengthSamples = 200_000;

    const sink = new MemoryStemSink();
    await sink.begin(TEST_CONTRACT.stems, lengthSamples, TEST_CONTRACT.sampleRate);

    const run = runSeparation({
      contract: TEST_CONTRACT,
      audio: {
        left: testSignal(lengthSamples, 3, 440),
        right: testSignal(lengthSamples, 4, 660),
        lengthSamples,
      },
      overlap: 0.25,
      stems: [0],
      sink,
      engine: fakeEngineClient(),
      forwardDsp: fakeDspClient(),
      inverseDsp: fakeDspClient(),
      signal: controller.signal,
      onProgress: (progress) => {
        if (progress.segmentsCompleted >= 2) controller.abort();
      },
    });

    await expect(run).rejects.toThrow(/cancelled/i);
  });
});
