import { detectCapabilities, preferredDtype, type CapabilityReport } from './capability';
import type { Device, ModelContract, ModelDtype, StemId } from './contract';
import { specTensorLength } from './contract';
import type { DownloadProgress } from './cache/modelCache';
import { deleteAllModels, inspectModel } from './cache/models';
import { resolveModelStore, type ModelStoreKind } from './cache/modelStore';
import { requestModelPersistence } from './cache/persist';
import { isOpfsAvailable } from './cache/opfs';
import { diagnostic, type DiagnosticEntry, type DiagnosticSink } from './diagnostics';
import { AiLayerUnavailableError } from './layers/errors';
import { getAiLayer } from './layers/registry';
import { resolveAiLayer } from './layers/select';
import type { AiLayerId } from './layers/types';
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
  LoadTimings,
} from './workers/protocol';
import { createWorkerClient, type WorkerClient } from './workers/rpc';
import type { GraphOptimizationLevel, SessionFallbackEvent } from './runtime/session';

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

export type LoadStage = 'probing' | 'downloading' | 'compiling' | 'warming' | 'ready';

export interface LoadProgress {
  readonly stage: LoadStage;
  readonly download: DownloadProgress | null;
  readonly message: string;
  /** Milliseconds since `pipeline()` was called. */
  readonly elapsedMs: number;
  /** Milliseconds since this stage began. */
  readonly stageElapsedMs: number;
  /**
   * Milliseconds since the engine worker last said anything, or null before
   * it has said anything at all.
   *
   * This is the number that distinguishes slow from stuck. The worker beats
   * once a second while it loads; compiling the graph blocks its event loop,
   * so a growing value here means the runtime is inside a synchronous call
   * and has been for that long. It is measured on the main thread precisely
   * because the worker cannot measure it about itself.
   */
  readonly sinceUpdateMs: number | null;
}

export interface PipelineOptions {
  readonly device?: Device;
  readonly dtype?: ModelDtype | 'auto';
  /**
   * Which AI layer runs the model. Defaults to `resolveAiLayer()` (URL,
   * localStorage, build).
   *
   * Only `onnx-web` can separate. Selecting another layer throws
   * `AiLayerUnavailableError` carrying that layer's probe, before anything is
   * downloaded — see ADR-0012 for why diffusers.js cannot host this graph.
   */
  readonly layer?: AiLayerId;
  /** Named to match the Transformers.js option of the same purpose. */
  readonly progress_callback?: (progress: LoadProgress) => void;
  readonly onFallback?: (event: SessionFallbackEvent) => void;
  /** Every timestamped thing the engine has to say about this load. */
  readonly onDiagnostic?: DiagnosticSink;
  /** Ignore any cached copy and fetch the weights again. */
  readonly forceRefresh?: boolean;
  /** Which store keeps the weights; defaults to `resolveModelStore()` (URL, localStorage, build). */
  readonly modelStore?: ModelStoreKind;
  /** Turn on verbose runtime logging. Slower, and worth it when something is wrong. */
  readonly debug?: boolean;
  /** Override the graph optimisation level. See `CreateSessionOptions`. */
  readonly graphOptimizationLevel?: GraphOptimizationLevel;
  /**
   * Run one silent chunk before reporting ready. Defaults to false.
   *
   * It was on until it was measured: on an Intel Iris Xe the silent pass costs
   * a full segment — around two minutes — for no output, roughly a third of a
   * short job. The reason it existed, giving a broken WebGPU backend a chance
   * to fail while falling back is still cheap, is already covered: the session
   * wrapper falls back on the first real `run()` too. So the same protection
   * now happens on segment one, where the time also produces audio.
   */
  readonly warmup?: boolean;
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
  /** Original source file, retained with an OPFS-backed saved session. */
  readonly sourceFile?: Blob;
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
  /** The layer that is running the graph. */
  readonly layer: AiLayerId;
  readonly device: Exclude<Device, 'auto'>;
  readonly dtype: ModelDtype;
  readonly ortVersion: string;
  readonly numThreads: number;
  readonly capabilities: CapabilityReport;
  /** What loading actually cost, phase by phase. */
  readonly timings: LoadTimings;
  readonly graphOptimizationLevel: GraphOptimizationLevel;
  /** The GPU the runtime chose, when it chose one. */
  readonly adapter: string | null;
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

/**
 * How often the page recomputes elapsed time during a load.
 *
 * Deliberately on the main thread. The worker cannot tell you it has been
 * blocked for four minutes, because being blocked is exactly what stops it
 * from telling you anything.
 */
const LOAD_TICK_MS = 500;

/** How long a shutdown waits for a polite answer before killing the worker. */
const DISPOSE_TIMEOUT_MS = 750;

function stageMessage(stage: LoadStage, download: DownloadProgress | null): string {
  switch (stage) {
    case 'probing':
      return 'Checking what this browser can do…';
    case 'downloading':
      return download?.resumed
        ? 'Resuming the model download where it left off…'
        : 'Downloading the separation model…';
    case 'compiling':
      return 'Starting the model on this device.';
    case 'warming':
      return 'Running the first pass to finish building the shaders.';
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
  const loadStartedAt = performance.now();
  const emit: DiagnosticSink = (entry: DiagnosticEntry) => options.onDiagnostic?.(entry);

  /* The layer decides whether there is anything to load at all. Asked first,
     because a layer that cannot run the model should cost a sentence rather
     than a 336 MB download. */
  const layerChoice = options.layer
    ? { id: options.layer, source: 'option' as const }
    : resolveAiLayer();
  const layer = getAiLayer(layerChoice.id);
  emit(
    diagnostic('app', 'info', 'AI layer selected', {
      layer: layer.id,
      source: layerChoice.source,
      separates: layer.separates,
    }),
  );

  if (!layer.separates) {
    const probe = await layer.probe(contract);
    emit(
      diagnostic('app', 'error', `${probe.label} cannot run this model`, {
        layer: probe.id,
        status: probe.status,
        device: probe.device,
        ...probe.detail,
      }),
    );
    throw new AiLayerUnavailableError(probe);
  }

  /* The load's own view of itself, kept on the main thread so it stays true
     while the worker is blocked. */
  let stage: LoadStage = 'probing';
  let stageStartedAt = loadStartedAt;
  let download: DownloadProgress | null = null;
  let lastWorkerSignalAt: number | null = null;

  const publish = (): void => {
    if (!options.progress_callback) return;
    const now = performance.now();
    options.progress_callback({
      stage,
      download,
      message: stageMessage(stage, download),
      elapsedMs: Math.round(now - loadStartedAt),
      stageElapsedMs: Math.round(now - stageStartedAt),
      sinceUpdateMs: lastWorkerSignalAt === null ? null : Math.round(now - lastWorkerSignalAt),
    });
  };

  const report = (next: LoadStage, nextDownload: DownloadProgress | null): void => {
    if (next !== stage) {
      stage = next;
      stageStartedAt = performance.now();
    }
    download = nextDownload;
    publish();
  };

  const storeChoice = options.modelStore
    ? { kind: options.modelStore, source: 'option' as const }
    : resolveModelStore();
  const modelStore = storeChoice.kind;
  // Asked here, on the page: a dedicated worker has no navigator.storage.persist().
  // Chromium answers from engagement heuristics without a prompt; Firefox may ask.
  const persisted = await requestModelPersistence();

  emit(
    diagnostic('app', 'info', 'Load requested', {
      modelStore,
      modelStoreSource: storeChoice.source,
      storagePersisted: persisted,
      model: contract.id,
      layer: layer.id,
      device: options.device ?? 'auto',
      dtype: options.dtype ?? 'auto',
      debug: options.debug ?? false,
    }),
  );

  report('probing', null);
  const capabilities = await detectCapabilities();
  emit(
    diagnostic('app', capabilities.usable ? 'info' : 'error', capabilities.summary, {
      preferred: capabilities.preferredDevice,
      webgpu: capabilities.webgpu.available,
      shaderF16: capabilities.webgpu.f16,
      adapter: capabilities.webgpu.adapterLabel,
      crossOriginIsolated: capabilities.wasm.crossOriginIsolated,
      threads: capabilities.wasm.suggestedThreads,
      simd: capabilities.wasm.simd,
      opfs: capabilities.storage.opfs,
      quotaMB:
        capabilities.storage.quotaBytes === null
          ? null
          : Math.round(capabilities.storage.quotaBytes / 1e6),
    }),
  );
  if (!capabilities.usable) {
    throw new Error(capabilities.summary);
  }

  const dtype =
    !options.dtype || options.dtype === 'auto' ? preferredDtype(capabilities) : options.dtype;

  const engine = spawnEngineWorker();
  const forwardDsp = spawnDspWorker();
  const inverseDsp = spawnDspWorker();

  const unsubscribe = engine.subscribe((event) => {
    lastWorkerSignalAt = performance.now();
    switch (event.kind) {
      case 'download':
        report('downloading', event.progress);
        break;
      case 'stage':
        report(event.stage, null);
        break;
      case 'heartbeat':
        publish();
        break;
      case 'diagnostic':
        emit(event.entry);
        break;
      case 'fallback':
        emit(
          diagnostic(
            'runtime',
            'warn',
            `Falling back from ${event.event.from} to ${event.event.to}`,
            {
              reason: event.event.reason,
              detail: event.event.detail,
            },
          ),
        );
        options.onFallback?.(event.event);
        break;
    }
  });

  const ticker = setInterval(publish, LOAD_TICK_MS);

  let ready: EngineResponse;
  const cancelLoad = (): void => {
    void engine.request({ kind: 'cancel' }).catch(() => undefined);
  };

  try {
    options.signal?.throwIfAborted();
    options.signal?.addEventListener('abort', cancelLoad, { once: true });

    // Raced against the signal, not merely cancelled by it. Compiling the
    // graph blocks the worker's event loop, so a `cancel` message sits
    // unread and the init reply never comes; without this race, stopping a
    // slow load would hang exactly as badly as the load itself. Whoever
    // catches the rejection terminates the worker, which is what actually
    // stops it.
    ready = await Promise.race([
      engine.request({
        kind: 'init',
        contract,
        dtype,
        device: options.device ?? 'auto',
        capability: capabilities,
        ...(options.forceRefresh ? { forceRefresh: true } : {}),
        modelStore,
        ...(options.debug ? { debug: true } : {}),
        ...(options.graphOptimizationLevel
          ? { graphOptimizationLevel: options.graphOptimizationLevel }
          : {}),
        ...(options.warmup === true ? { warmup: true } : {}),
      }),
      abortRejection(options.signal),
    ]);
  } catch (error) {
    emit(
      diagnostic('app', 'error', 'Load failed', {
        stage,
        elapsedMs: Math.round(performance.now() - loadStartedAt),
        detail: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      }),
    );
    unsubscribe();
    engine.terminate();
    forwardDsp.terminate();
    inverseDsp.terminate();
    throw error;
  } finally {
    clearInterval(ticker);
    options.signal?.removeEventListener('abort', cancelLoad);
  }

  if (ready.kind !== 'init') {
    throw new Error('The inference worker failed to report a usable state.');
  }

  report('ready', null);
  emit(
    diagnostic('app', 'info', `Engine ready on ${ready.device}`, {
      totalMs: ready.timings.totalMs,
      weightsMs: ready.timings.weightsMs,
      compileMs: ready.timings.compileMs,
      warmupMs: ready.timings.warmupMs,
      cached: ready.timings.cached,
      ort: ready.ortVersion,
      threads: ready.numThreads,
      graphOptimizationLevel: ready.graphOptimizationLevel,
      adapter: ready.adapter,
    }),
  );

  return {
    model: contract,
    layer: layer.id,
    device: ready.device,
    dtype,
    ortVersion: ready.ortVersion,
    numThreads: ready.numThreads,
    capabilities,
    timings: ready.timings,
    graphOptimizationLevel: ready.graphOptimizationLevel,
    adapter: ready.adapter,

    async separate(input, separateOptions = {}) {
      if (input.sampleRate !== contract.sampleRate) {
        throw new Error(
          `This model expects ${contract.sampleRate} Hz audio but received ${input.sampleRate} Hz. Resample before calling separate().`,
        );
      }

      const selected = resolveStems(contract, separateOptions.stems);
      const sink = createSink(
        separateOptions.sessionId,
        separateOptions.sourceName,
        separateOptions.sourceFile,
      );
      await sink.begin(
        selected.map((index) => contract.stems[index]),
        input.lengthSamples,
        input.sampleRate,
      );

      emit(
        diagnostic('app', 'info', 'Separation started', {
          seconds: Math.round(input.lengthSamples / input.sampleRate),
          overlap: separateOptions.overlap ?? 0.25,
          stems: selected.map((index) => contract.stems[index]).join(','),
          sink: sink.constructor.name,
        }),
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
        emit(
          diagnostic('app', 'error', 'Separation failed', {
            ms: Math.round(performance.now() - startedAt),
            detail: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          }),
        );
        await sink.dispose();
        throw error;
      }

      emit(
        diagnostic('app', 'info', 'Separation complete', {
          ms: Math.round(performance.now() - startedAt),
        }),
      );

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
      // A worker blocked inside the runtime will not answer a dispose, and a
      // page being closed cannot wait for one. Ask, briefly, then kill it —
      // `terminate()` is the only thing that reliably stops a blocked worker.
      await Promise.race([
        engine.request({ kind: 'dispose' }).catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, DISPOSE_TIMEOUT_MS)),
      ]);
      engine.terminate();
      forwardDsp.terminate();
      inverseDsp.terminate();
    },
  };
}

/**
 * A promise that only ever rejects, when the signal fires.
 *
 * Never resolves, so it is safe to race against real work: the winner is
 * always either the work finishing or the caller giving up.
 */
function abortRejection(signal: AbortSignal | undefined): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    if (!signal) return;
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    signal.addEventListener(
      'abort',
      () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError')),
      { once: true },
    );
  });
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
function createSink(
  sessionId: string | undefined,
  sourceName: string | undefined,
  sourceFile: Blob | undefined,
): StemSink {
  if (!isOpfsAvailable()) return new MemoryStemSink();
  const id = sessionId ?? `run-${Date.now().toString(36)}`;
  return new OpfsStemSink(id, sourceName ?? '', sourceFile ?? null);
}

/** Whether the weights for a variant are already on disk. */
/** @deprecated names kept for callers of the previous API. */
export { inspectModel as inspectCache, deleteAllModels as evictAll };
