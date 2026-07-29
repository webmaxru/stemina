import type { ModelContract } from './contract';
import type { StemSink } from './sink/stemSink';
import type {
  DspRequest,
  DspResponse,
  EngineRequest,
  EngineResponse,
  EngineEvent,
} from './workers/protocol';
import type { WorkerClient } from './workers/rpc';

/**
 * Segment scheduling: turns a whole track into fixed-size model calls and
 * reassembles the results.
 *
 * Three things happen here that decide whether the app feels fast or slow.
 *
 * The model only accepts exactly four seconds of audio, so a track is cut into
 * overlapping segments and stitched back together with a crossfade — without
 * the overlap, every four seconds would carry an audible seam where the model
 * had no context.
 *
 * Those segments are pipelined: while the graph is running on segment *n*, the
 * forward transform of *n+1* and the inverse transform of *n−1* run in
 * parallel workers. The GPU is the bottleneck, so keeping it fed rather than
 * idling between transforms is most of the throughput.
 *
 * And output is flushed continuously. Once segment *n+1* has been mixed in,
 * everything before its start can never change again, so it is written out and
 * dropped. Peak memory therefore depends on the segment size, not on the
 * length of the track.
 */

export interface SchedulerAudio {
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly lengthSamples: number;
}

export interface SeparationProgress {
  readonly segmentsCompleted: number;
  readonly segmentsTotal: number;
  readonly fraction: number;
  readonly secondsProcessed: number;
  readonly secondsTotal: number;
  /** Rolling average time per segment, in milliseconds. */
  readonly msPerSegment: number | null;
  readonly secondsRemaining: number | null;
  /** Ratio of audio seconds produced per wall-clock second. */
  readonly realtimeFactor: number | null;
  /**
   * Coarse band levels for the segment most recently analysed, 0 to 1, low
   * frequency first. Null until the first transform lands.
   */
  readonly bands: Float32Array | null;
}

export interface SchedulerOptions {
  readonly contract: ModelContract;
  readonly audio: SchedulerAudio;
  /** Fraction of each segment shared with its neighbour, from 0 to 0.5. */
  readonly overlap: number;
  /** Indices into `contract.stems` to reconstruct. */
  readonly stems: readonly number[];
  readonly sink: StemSink;
  readonly engine: WorkerClient<EngineRequest, EngineResponse, EngineEvent>;
  readonly forwardDsp: WorkerClient<DspRequest, DspResponse, never>;
  readonly inverseDsp: WorkerClient<DspRequest, DspResponse, never>;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: SeparationProgress) => void;
}

/** Smoothing applied to the per-segment timing that drives the ETA. */
const TIMING_SMOOTHING = 0.25;

export function segmentCount(lengthSamples: number, chunkSamples: number, step: number): number {
  if (lengthSamples <= chunkSamples) return 1;
  return Math.ceil((lengthSamples - chunkSamples) / step) + 1;
}

/**
 * Crossfade ramps for stitching neighbouring segments.
 *
 * A raised cosine is used rather than a straight line because the two halves
 * sum to exactly one, so consistent content passes through untouched while
 * genuine disagreement between segments is blended smoothly instead of
 * producing a step.
 */
function buildRamp(overlap: number): Float32Array {
  const ramp = new Float32Array(overlap);
  for (let i = 0; i < overlap; i++) {
    ramp[i] = 0.5 * (1 - Math.cos((Math.PI * (i + 0.5)) / overlap));
  }
  return ramp;
}

class SegmentMixer {
  private readonly accumulators: Float32Array[][];
  private readonly weights: Float32Array;
  private readonly ramp: Float32Array;

  /** Absolute sample index that element 0 of every accumulator refers to. */
  private windowStart = 0;

  constructor(
    private readonly stemCount: number,
    private readonly chunkSamples: number,
    private readonly overlap: number,
    private readonly lengthSamples: number,
    private readonly sink: StemSink,
  ) {
    this.accumulators = Array.from({ length: stemCount }, () => [
      new Float32Array(chunkSamples),
      new Float32Array(chunkSamples),
    ]);
    this.weights = new Float32Array(chunkSamples);
    this.ramp = buildRamp(overlap);
  }

  /**
   * Mix one segment's audio in, flushing whatever it makes final.
   *
   * `audio` holds each requested stem's channels back to back: left then right
   * for the first stem, then the second, and so on.
   */
  async accept(
    segmentStart: number,
    audio: Float32Array,
    isFirst: boolean,
    isLast: boolean,
  ): Promise<void> {
    if (segmentStart > this.windowStart) {
      await this.flush(segmentStart - this.windowStart);
    }

    const { chunkSamples, overlap, ramp, weights, accumulators, stemCount } = this;
    const fadeOutStart = chunkSamples - overlap;

    for (let i = 0; i < chunkSamples; i++) {
      let w = 1;
      // The outermost edges are never overlapped by a neighbour, so fading
      // them would attenuate the start and end of the track.
      if (!isFirst && i < overlap) w = ramp[i];
      else if (!isLast && i >= fadeOutStart) w = ramp[chunkSamples - 1 - i];
      weights[i] += w;

      for (let s = 0; s < stemCount; s++) {
        const base = s * chunkSamples * 2;
        accumulators[s][0][i] += audio[base + i] * w;
        accumulators[s][1][i] += audio[base + chunkSamples + i] * w;
      }
    }
  }

  /** Write out the leading `count` samples and slide the window forward. */
  private async flush(count: number): Promise<void> {
    const { chunkSamples, weights, accumulators, stemCount, windowStart } = this;
    const emit = Math.min(count, Math.max(0, this.lengthSamples - windowStart));

    if (emit > 0) {
      const left = new Float32Array(emit);
      const right = new Float32Array(emit);

      for (let s = 0; s < stemCount; s++) {
        const [accL, accR] = accumulators[s];
        for (let i = 0; i < emit; i++) {
          // Every emitted sample is covered by at least one segment at full
          // weight, so this divisor is never near zero.
          const gain = weights[i] > 0 ? 1 / weights[i] : 0;
          left[i] = accL[i] * gain;
          right[i] = accR[i] * gain;
        }
        await this.sink.write(s, windowStart, left, right);
      }
    }

    const keep = chunkSamples - count;
    for (let s = 0; s < stemCount; s++) {
      for (const channel of accumulators[s]) {
        channel.copyWithin(0, count);
        channel.fill(0, keep > 0 ? keep : 0);
      }
    }
    weights.copyWithin(0, count);
    weights.fill(0, keep > 0 ? keep : 0);

    this.windowStart += count;
  }

  /** Emit everything still buffered. Call once, after the last segment. */
  async drain(): Promise<void> {
    if (this.windowStart < this.lengthSamples) {
      await this.flush(this.chunkSamples);
    }
  }
}

function sliceSegment(
  audio: SchedulerAudio,
  start: number,
  chunkSamples: number,
): Float32Array {
  const planar = new Float32Array(chunkSamples * 2);
  const available = Math.max(0, Math.min(chunkSamples, audio.lengthSamples - start));

  if (available > 0) {
    planar.set(audio.left.subarray(start, start + available), 0);
    planar.set(audio.right.subarray(start, start + available), chunkSamples);
  }
  // Anything past the end stays zero, which is what the model was trained to
  // expect for the tail of a track.
  return planar;
}

function abortError(): DOMException {
  return new DOMException('Separation was cancelled.', 'AbortError');
}

/**
 * Run separation over a whole track.
 *
 * Resolves once every segment has been mixed and flushed; the sink is *not*
 * finalised here, so callers can decide whether a cancelled run should keep
 * its partial output.
 */
export async function runSeparation(options: SchedulerOptions): Promise<void> {
  const { contract, audio, sink, engine, forwardDsp, inverseDsp, signal, onProgress } = options;
  const { chunkSamples } = contract;

  const overlap = Math.round(chunkSamples * Math.min(0.5, Math.max(0, options.overlap)));
  const step = chunkSamples - overlap;
  const total = segmentCount(audio.lengthSamples, chunkSamples, step);
  const stems = options.stems.length > 0 ? options.stems : contract.stems.map((_, i) => i);

  const mixer = new SegmentMixer(
    stems.length,
    chunkSamples,
    overlap,
    audio.lengthSamples,
    sink,
  );

  const configure: DspRequest = {
    kind: 'configure',
    stft: contract.stft,
    chunkSamples,
    stemCount: contract.stems.length,
  };
  await Promise.all([forwardDsp.request(configure), inverseDsp.request(configure)]);

  const secondsTotal = audio.lengthSamples / contract.sampleRate;
  const startedAt = performance.now();
  let msPerSegment: number | null = null;
  let completed = 0;
  let bands: Float32Array | null = null;

  const report = (): void => {
    if (!onProgress) return;
    const secondsProcessed = Math.min(secondsTotal, (completed * step) / contract.sampleRate);
    const elapsed = (performance.now() - startedAt) / 1000;
    const remaining = total - completed;
    onProgress({
      segmentsCompleted: completed,
      segmentsTotal: total,
      fraction: completed / total,
      secondsProcessed,
      secondsTotal,
      msPerSegment,
      secondsRemaining: msPerSegment === null ? null : (remaining * msPerSegment) / 1000,
      realtimeFactor: elapsed > 0 && completed > 0 ? secondsProcessed / elapsed : null,
      bands,
    });
  };

  const requestStft = (index: number): Promise<DspResponse> => {
    const planar = sliceSegment(audio, index * step, chunkSamples);
    return forwardDsp.request({ kind: 'stft', planar }, [planar.buffer]);
  };

  report();

  let pendingStft: Promise<DspResponse> | null = requestStft(0);
  let pendingMix: { index: number; work: Promise<DspResponse> } | null = null;

  for (let index = 0; index < total; index++) {
    if (signal?.aborted) throw abortError();

    const spec = await pendingStft;
    if (spec === null || spec.kind !== 'stft') {
      throw new Error('The transform worker returned an unexpected response.');
    }
    bands = spec.bands;

    // Queue the next forward transform before waiting on the model, so the
    // transform worker is never idle while the GPU is busy.
    pendingStft = index + 1 < total ? requestStft(index + 1) : null;

    const segmentStarted = performance.now();
    const output = await engine.request({ kind: 'run', real: spec.real, imag: spec.imag }, [
      spec.real.buffer,
      spec.imag.buffer,
    ]);
    if (output.kind !== 'run') {
      throw new Error('The inference worker returned an unexpected response.');
    }

    const inverse = inverseDsp.request(
      { kind: 'istft', real: output.real, imag: output.imag, stems },
      [output.real.buffer, output.imag.buffer],
    );

    // Mix the *previous* segment while this one's inverse transform runs.
    if (pendingMix) {
      await consume(pendingMix, mixer, step, total);
      completed++;
      report();
    }
    pendingMix = { index, work: inverse };

    const elapsed = performance.now() - segmentStarted;
    msPerSegment =
      msPerSegment === null ? elapsed : msPerSegment + TIMING_SMOOTHING * (elapsed - msPerSegment);
  }

  if (pendingMix) {
    if (signal?.aborted) throw abortError();
    await consume(pendingMix, mixer, step, total);
    completed++;
  }

  await mixer.drain();
  report();
}

async function consume(
  pending: { index: number; work: Promise<DspResponse> },
  mixer: SegmentMixer,
  step: number,
  total: number,
): Promise<void> {
  const result = await pending.work;
  if (result.kind !== 'istft') {
    throw new Error('The transform worker returned an unexpected response.');
  }
  await mixer.accept(
    pending.index * step,
    result.audio,
    pending.index === 0,
    pending.index === total - 1,
  );
}
