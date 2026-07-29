import { detectCapabilities, preferredDtype, type CapabilityReport } from './capability';
import type { Device, ModelContract, ModelDtype, StemId } from './contract';
import { specTensorLength } from './contract';
import { evictAll, inspectCache, type DownloadProgress } from './cache/modelCache';
import { isOpfsAvailable } from './cache/opfs';
import { DEFAULT_MODEL_ID, getModel } from './registry';
import { runSeparation, type SeparationProgress } from './scheduler';
import { MemoryStemSink } from './sink/memoryStemSink';
import { OpfsStemSink } from './sink/opfsStemSink';
import type { StemResult, StemSink } from './sink/stemSink';
import type {
  DspRequest,
  DspResponse,
  EngineEvent,
  EngineRequest,
  EngineResponse,
} from './workers/protocol';
import { createWorkerClient, type WorkerClient } from './workers/rpc';
import type { SessionFallbackEvent } from './runtime/session';

/**
 * The public entry point, shaped as an `audio-to-audio` pipeline.
 *
 * Transformers.js cannot host this model — its spectrogram helper discards
 * phase, it has no inverse transform, and its task table is closed to
 * extension (see ADR-001). But its *shape* is a good one and widely
 * understood, so the API it would have had is provided here over ONNX Runtime
 * directly. If the upstream task ever lands, the migration is an import
 * change rather than a rewrite.
 */

export type PipelineTask = 'audio-to-audio';

export type LoadStage = 'probing' | 'downloading' | 'compiling' | 'ready';

export interface LoadProgress {
  readonly stage: LoadStage;
  readonly download: DownloadProgress | null;
  readonly message: string;
}

export interface PipelineOptions {
  readonly device?: Device;
  readonly dtype?: ModelDtype | 'auto';
  /** Named to match the Transformers.js option of the same purpose. */
  readonly progress_callback?: (progress: LoadProgress) => void;
  readonly onFallback?: (event: SessionFallbackEvent) => void;
  /** Ignore any cached copy and fetch the weights again. */
  readonly forceRefresh?: boolean;
  readonly signal?: AbortSignal;
}

export interface SeparateInput {
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly sampleRate: number;
  readonly lengthSamples: number;
}

export interface SeparateOptions {
  /** Fraction of each segment shared with its neighbour. Defaults to 0.25. */
  readonly overlap?: number;
  /** Stems to reconstruct. Defaults to all of them. */
  readonly stems?: readonly StemId[];
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: SeparationProgress) => void;
  /**
   * Identifier used for on-disk storage of the result. Supplying a stable
   * value lets a reload find the same output again.
   */
  readonly sessionId?: string;
  /**
   * Name of the source file, recorded alongside the stems so a restored
   * session can say which track it holds.
   */
  readonly sourceName?: string;
}

export interface SeparationResult {
  readonly stems: readonly StemResult[];
  readonly sink: StemSink;
  readonly sampleRate: number;
  readonly lengthSamples: number;
  readonly device: Exclude<Device, 'auto'>;
  readonly durationMs: number;
}

export interface AudioToAudioPipeline {
  readonly model: ModelContract;
  readonly device: Exclude<Device, 'auto'>;
  readonly dtype: ModelDtype;
  readonly ortVersion: string;
  readonly numThreads: number;
  readonly capabilities: CapabilityReport;
  separate(input: SeparateInput, options?: SeparateOptions): Promise<SeparationResult>;
  /**
   * Push one segment's spectra straight through the graph.
   *
   * `separate()` is the way to use this model; this is the way to check it.
   * The published reference capture pairs input spectra with the spectra the
   * original PyTorch run produced, and comparing the two is the only test that
   * covers the graph itself rather than the transforms either side of it — so
   * it is the only test that can tell you whether *this* GPU and *this* driver
   * are computing the right answer.
   */
  runSpectra(real: Float32Array, imag: Float32Array): Promise<GraphOutput>;
  dispose(): Promise<void>;
}

export interface GraphOutput {
  readonly real: Float32Array;
  readonly imag: Float32Array;
  readonly durationMs: number;
}

function spawnDspWorker(): WorkerClient<DspRequest, DspResponse, never> {
  return createWorkerClient<DspRequest, DspResponse, never>(
    new Worker(new URL('./workers/dsp.worker.ts', import.meta.url), {
      type: 'module',
      name: 'stemina-dsp',
    }),
  );
}

function spawnEngineWorker(): WorkerClient<EngineRequest, EngineResponse, EngineEvent> {
  return createWorkerClient<EngineRequest, EngineResponse, EngineEvent>(
    new Worker(new URL('./workers/engine.worker.ts', import.meta.url), {
      type: 'module',
      name: 'stemina-engine',
    }),
  );
}

function stageMessage(stage: LoadStage, download: DownloadProgress | null): string {
  switch (stage) {
    case 'probing':
      return 'Checking what this browser can do…';
    case 'downloading':
      return download?.resumed
        ? 'Resuming the model download where it left off…'
        : 'Downloading the separation model…';
    case 'compiling':
      return 'Preparing the model for your GPU. This takes a moment the first time.';
    case 'ready':
      return 'Ready.';
  }
}

/**
 * Load a separation model and return something you can call.
 *
 * @param task only `'audio-to-audio'` is supported; the parameter exists so
 *   the signature matches the pipeline API this deliberately imitates.
 */
export async function pipeline(
  task: PipelineTask,
  model: string = DEFAULT_MODEL_ID,
  options: PipelineOptions = {},
): Promise<AudioToAudioPipeline> {
  if (task !== 'audio-to-audio') {
    throw new Error(`Unsupported task "${task}". This pipeline only performs audio-to-audio.`);
  }

  const contract = getModel(model);
  const report = (stage: LoadStage, download: DownloadProgress | null): void =>
    options.progress_callback?.({ stage, download, message: stageMessage(stage, download) });

  report('probing', null);
  const capabilities = await detectCapabilities();
  if (!capabilities.usable) {
    throw new Error(capabilities.summary);
  }

  const dtype =
    !options.dtype || options.dtype === 'auto' ? preferredDtype(capabilities) : options.dtype;

  const engine = spawnEngineWorker();
  const forwardDsp = spawnDspWorker();
  const inverseDsp = spawnDspWorker();

  const unsubscribe = engine.subscribe((event) => {
    switch (event.kind) {
      case 'download':
        report('downloading', event.progress);
        break;
      case 'stage':
        report(event.stage === 'downloading' ? 'downloading' : 'compiling', null);
        break;
      case 'fallback':
        options.onFallback?.(event.event);
        break;
    }
  });

  let ready: EngineResponse;
  const cancelLoad = (): void => {
    void engine.request({ kind: 'cancel' }).catch(() => undefined);
  };

  try {
    options.signal?.throwIfAborted();
    options.signal?.addEventListener('abort', cancelLoad, { once: true });

    ready = await engine.request({
      kind: 'init',
      contract,
      dtype,
      device: options.device ?? 'auto',
      capability: capabilities,
      ...(options.forceRefresh ? { forceRefresh: true } : {}),
    });
  } catch (error) {
    unsubscribe();
    engine.terminate();
    forwardDsp.terminate();
    inverseDsp.terminate();
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', cancelLoad);
  }

  if (ready.kind !== 'init') {
    throw new Error('The inference worker failed to report a usable state.');
  }

  report('ready', null);

  return {
    model: contract,
    device: ready.device,
    dtype,
    ortVersion: ready.ortVersion,
    numThreads: ready.numThreads,
    capabilities,

    async separate(input, separateOptions = {}) {
      if (input.sampleRate !== contract.sampleRate) {
        throw new Error(
          `This model expects ${contract.sampleRate} Hz audio but received ${input.sampleRate} Hz. Resample before calling separate().`,
        );
      }

      const selected = resolveStems(contract, separateOptions.stems);
      const sink = createSink(separateOptions.sessionId, separateOptions.sourceName);
      await sink.begin(
        selected.map((index) => contract.stems[index]),
        input.lengthSamples,
        input.sampleRate,
      );

      const startedAt = performance.now();
      try {
        await runSeparation({
          contract,
          audio: {
            left: input.left,
            right: input.right,
            lengthSamples: input.lengthSamples,
          },
          overlap: separateOptions.overlap ?? 0.25,
          stems: selected,
          sink,
          engine,
          forwardDsp,
          inverseDsp,
          ...(separateOptions.signal ? { signal: separateOptions.signal } : {}),
          ...(separateOptions.onProgress ? { onProgress: separateOptions.onProgress } : {}),
        });
      } catch (error) {
        await sink.dispose();
        throw error;
      }

      return {
        stems: await sink.finish(),
        sink,
        sampleRate: input.sampleRate,
        lengthSamples: input.lengthSamples,
        device: ready.kind === 'init' ? ready.device : 'wasm',
        durationMs: performance.now() - startedAt,
      };
    },

    async runSpectra(real, imag) {
      const expected = specTensorLength(contract);
      if (real.length !== expected || imag.length !== expected) {
        throw new Error(
          `This model takes ${expected} coefficients per plane but received ${real.length} and ${imag.length}.`,
        );
      }

      // Copies, because the worker takes ownership of what it is sent and a
      // caller comparing against these arrays afterwards would find them
      // detached.
      const response = await engine.request(
        { kind: 'run', real: real.slice(), imag: imag.slice() },
        [],
      );
      if (response.kind !== 'run') {
        throw new Error('The inference worker returned an unexpected reply.');
      }
      return { real: response.real, imag: response.imag, durationMs: response.durationMs };
    },

    async dispose() {
      unsubscribe();
      await engine.request({ kind: 'dispose' }).catch(() => undefined);
      engine.terminate();
      forwardDsp.terminate();
      inverseDsp.terminate();
    },
  };
}

function resolveStems(contract: ModelContract, requested?: readonly StemId[]): number[] {
  if (!requested || requested.length === 0) return contract.stems.map((_, index) => index);

  return requested.map((id) => {
    const index = contract.stems.indexOf(id);
    if (index < 0) {
      throw new Error(`"${id}" is not one of this model's stems: ${contract.stems.join(', ')}.`);
    }
    return index;
  });
}

/**
 * Six stereo stems cost 48 bytes per input sample, so a five-minute track is
 * about 600 MB of float data — and playback needs a second copy of whatever is
 * audible. Streaming to disk keeps resident memory flat regardless of length,
 * so it is the default whenever the origin private file system is available,
 * and it is also what makes a finished run survive a reload. Memory is the
 * fallback for browsers without OPFS, where the ceiling is the tab's own.
 */
function createSink(sessionId: string | undefined, sourceName: string | undefined): StemSink {
  if (!isOpfsAvailable()) return new MemoryStemSink();
  const id = sessionId ?? `run-${Date.now().toString(36)}`;
  return new OpfsStemSink(id, sourceName ?? '');
}

/** Whether the weights for a variant are already on disk. */
export { inspectCache, evictAll };
