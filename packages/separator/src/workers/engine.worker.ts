import type { DownloadProgress } from '../cache/modelCache';
import { inspectModel, loadModel } from '../cache/models';
import { specTensorLength } from '../contract';
import {
  diagnostic,
  type DiagnosticData,
  type DiagnosticEntry,
  type DiagnosticLevel,
} from '../diagnostics';
import { configureOrtEnvironment, ortVersion, verifyOrtAssets } from '../runtime/ortEnv';
import {
  createSession,
  DEFAULT_GRAPH_OPTIMIZATION_LEVEL,
  type SeparationSession,
} from '../runtime/session';
import type { EngineEvent, EngineRequest, EngineResponse, EngineStage } from './protocol';
import { emitWorkerEvent, serveWorker, type ServeResult } from './rpc';

/**
 * Inference worker: owns the model download, the ONNX Runtime session, and
 * every call into the graph.
 *
 * Keeping this off the main thread is not just about responsiveness. Session
 * creation compiles hundreds of shaders and blocks for seconds; on the main
 * thread that is a frozen tab, and browsers will show the user a "page
 * unresponsive" dialog part-way through a legitimate operation.
 *
 * That same blocking is why this file talks so much. Once `create()` is
 * running, this worker cannot answer anything — not a heartbeat, not a cancel
 * — so everything worth knowing has to be said *before* the call, and the
 * silence afterwards has to be something the page can measure.
 */

let session: SeparationSession | null = null;

/**
 * Cancels the download and compile that `init` is currently doing.
 *
 * Held at module scope because the `cancel` message arrives as a separate
 * request while `init` is still awaiting — the two handlers only meet here.
 */
let loading: AbortController | null = null;

/** Interval between proof-of-life beats while loading. */
const HEARTBEAT_MS = 1000;

function log(level: DiagnosticLevel, message: string, data?: DiagnosticData): void {
  emitWorkerEvent<EngineEvent>({
    kind: 'diagnostic',
    entry: diagnostic('engine', level, message, data),
  });
}

function forward(entry: DiagnosticEntry): void {
  emitWorkerEvent<EngineEvent>({ kind: 'diagnostic', entry });
}

/**
 * Announce a phase and start beating for it.
 *
 * Returns a stop function and an elapsed reader, so callers time the phase
 * with the same clock the heartbeat uses and the two can never disagree.
 */
function beginStage(stage: EngineStage): { stop: () => number; elapsed: () => number } {
  emitWorkerEvent<EngineEvent>({ kind: 'stage', stage });

  const startedAt = performance.now();
  let beat = 0;
  const timer = setInterval(() => {
    beat += 1;
    emitWorkerEvent<EngineEvent>({
      kind: 'heartbeat',
      stage,
      stageElapsedMs: Math.round(performance.now() - startedAt),
      beat,
    });
  }, HEARTBEAT_MS);

  return {
    stop: () => {
      clearInterval(timer);
      return Math.round(performance.now() - startedAt);
    },
    elapsed: () => Math.round(performance.now() - startedAt),
  };
}

function describeEnvironment(): DiagnosticData {
  const nav = navigator as Navigator & { deviceMemory?: number };
  return {
    ort: ortVersion(),
    userAgent: nav.userAgent.slice(0, 180),
    cores: nav.hardwareConcurrency ?? null,
    deviceMemoryGB: nav.deviceMemory ?? null,
    crossOriginIsolated: typeof crossOriginIsolated === 'boolean' ? crossOriginIsolated : false,
    webgpu: typeof navigator !== 'undefined' && 'gpu' in navigator && Boolean(navigator.gpu),
  };
}

/** Chrome-only heap readout; absent everywhere else, which is why it is optional. */
function heapMB(): number | null {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return memory ? Math.round(memory.usedJSHeapSize / 1e6) : null;
}

async function init(
  request: Extract<EngineRequest, { kind: 'init' }>,
): Promise<ServeResult<EngineResponse>> {
  await releaseSession();

  const totalStartedAt = performance.now();
  const debug = request.debug ?? false;
  const graphOptimizationLevel = request.graphOptimizationLevel ?? DEFAULT_GRAPH_OPTIMIZATION_LEVEL;

  const env = configureOrtEnvironment(request.capability, {
    debug,
    onDiagnostic: forward,
  });

  log('info', 'Engine starting', {
    ...describeEnvironment(),
    model: request.contract.id,
    dtype: request.dtype,
    device: request.device,
    threads: env.numThreads,
    simd: env.simd,
    logLevel: env.logLevel,
    runtimeFiles: env.wasmPaths,
    graphOptimizationLevel,
    warmup: request.warmup ?? false,
  });

  // Checked before the model is fetched, because a missing runtime is the one
  // failure that produces no error at all — just a session that never starts.
  await verifyOrtAssets(forward);

  const controller = new AbortController();
  loading = controller;

  try {
    /* ------------------------------------------------------------ weights */

    const variant = request.contract.variants[request.dtype];
    const modelStore = request.modelStore ?? 'offlibrary';
    let cached = false;
    try {
      const entry = await inspectModel(request.contract, request.dtype, modelStore);
      cached = entry.complete;
      log(
        'info',
        cached
          ? 'Weights found in this origin’s OPFS store'
          : entry.bytesAvailable > 0
            ? 'A partial copy is on disk; the rest will be fetched'
            : 'Nothing on disk — the weights will be fetched in full',
        {
          file: variant.fileName,
          store:
            modelStore === 'offlibrary'
              ? 'offlibrary (OPFS: offlibrary/stemina/models/)'
              : 'legacy (OPFS: stemina/models/)',
          verified: modelStore === 'offlibrary' && Boolean(variant.integrity),
          onDisk: entry.bytesAvailable,
          expected: entry.totalBytes,
        },
      );
    } catch (error) {
      log('warn', `Could not inspect the model cache: ${message(error)}`);
    }

    const download = beginStage('downloading');

    let lastLoggedFraction = 0;
    const onProgress = (progress: DownloadProgress): void => {
      emitWorkerEvent<EngineEvent>({ kind: 'download', progress });
      // A line every tenth of the file: enough to see a stall in the log,
      // few enough that the log is still readable.
      if (progress.fraction >= lastLoggedFraction + 0.1) {
        lastLoggedFraction = Math.floor(progress.fraction * 10) / 10;
        log('debug', `Downloaded ${Math.round(progress.fraction * 100)}%`, {
          bytes: progress.bytesLoaded,
          bytesPerSecond:
            progress.bytesPerSecond === null ? null : Math.round(progress.bytesPerSecond),
          resumed: progress.resumed,
        });
      }
    };

    const weights = await loadModel(request.contract, request.dtype, modelStore, {
      onProgress,
      log: (level, text, data) => log(level, text, data),
      onCacheUnavailable: (reason) =>
        log('warn', 'Could not keep the model on this device; finishing the download in memory', {
          reason,
          note: 'It will be downloaded again next visit. Private windows have a small storage limit.',
        }),
      signal: controller.signal,
      ...(request.forceRefresh ? { forceRefresh: true } : {}),
    });

    const weightsMs = download.stop();
    // Where the bytes came from, said plainly. Clearing site data in devtools
    // empties OPFS but not the browser's own HTTP cache, so a fresh download
    // can arrive at hundreds of megabytes a second and look exactly like a
    // skipped one. Naming the rate is what tells those two apart.
    const megabytesPerSecond = weightsMs > 0 ? weights.byteLength / 1e6 / (weightsMs / 1000) : 0;
    log('info', 'Weights ready', {
      bytes: weights.byteLength,
      ms: weightsMs,
      source: cached
        ? 'OPFS (already on this device)'
        : megabytesPerSecond > 120
          ? 'network request served by the browser HTTP cache'
          : 'network',
      megabytesPerSecond: Math.round(megabytesPerSecond),
      heapMB: heapMB(),
    });

    if (weights.byteLength !== variant.byteLength) {
      log('warn', 'Weight size does not match the manifest', {
        got: weights.byteLength,
        expected: variant.byteLength,
      });
    }

    // Compiling shaders cannot be interrupted, so the cancel is honoured at
    // the last point before it starts rather than being silently ignored.
    if (controller.signal.aborted) {
      throw new DOMException('Loading was cancelled.', 'AbortError');
    }

    /* ------------------------------------------------------------ compile */

    const compile = beginStage('compiling');

    session = await createSession(weights, request.contract, {
      device: request.device,
      numThreads: env.numThreads,
      graphOptimizationLevel,
      debug,
      onFallback: (event) => emitWorkerEvent<EngineEvent>({ kind: 'fallback', event }),
      onDiagnostic: forward,
    });

    const compileMs = compile.stop();
    log('info', `Graph compiled on ${session.device}`, { ms: compileMs, heapMB: heapMB() });

    /* ------------------------------------------------------------- warmup */

    let warmupMs = 0;
    if (request.warmup ?? false) {
      const warm = beginStage('warming');
      try {
        warmupMs = await warmUp(request.contract);
        log('info', 'First inference complete', {
          ms: warmupMs,
          device: session.device,
          note: 'Shaders the compile deferred are now built; later segments run at full speed.',
        });
      } catch (error) {
        warmupMs = warm.elapsed();
        log('error', `The warm-up run failed: ${message(error)}`);
        throw error;
      } finally {
        warm.stop();
      }
    }

    const totalMs = Math.round(performance.now() - totalStartedAt);
    log('info', 'Engine ready', {
      device: session.device,
      totalMs,
      weightsMs,
      compileMs,
      warmupMs,
      heapMB: heapMB(),
    });

    return {
      payload: {
        kind: 'init',
        device: session.device,
        ortVersion: ortVersion(),
        numThreads: env.numThreads,
        graphOptimizationLevel,
        adapter: await adapterName(session.device),
        timings: {
          weightsMs,
          compileMs,
          warmupMs,
          totalMs,
          weightBytes: weights.byteLength,
          cached,
        },
      },
    };
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) {
      log('error', `Loading failed: ${message(error)}`, { heapMB: heapMB() });
    } else {
      log('info', 'Loading was cancelled');
    }
    throw error;
  } finally {
    if (loading === controller) loading = null;
  }
}

/**
 * Push one silent chunk through the graph.
 *
 * The WebGPU provider builds its compute pipelines lazily, so a session that
 * "created successfully" has often done only part of the work. Without this,
 * the load reports ready and then the first real segment takes minutes with
 * the progress bar showing 0 of N — which reads as a hang. Doing it here puts
 * that cost inside a stage the user can see, and lets the first-run fallback
 * in `wrapSession` fire while there is still something sensible to fall back
 * to.
 */
async function warmUp(contract: Parameters<typeof createSession>[1]): Promise<number> {
  if (!session) throw new Error('No session to warm up.');
  const length = specTensorLength(contract);
  const startedAt = performance.now();
  await session.run(new Float32Array(length), new Float32Array(length));
  return Math.round(performance.now() - startedAt);
}

/** The GPU's own name, read back after the runtime chose it. */
async function adapterName(device: string): Promise<string | null> {
  if (device !== 'webgpu') return null;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    const info = (adapter as { info?: GPUAdapterInfo } | null)?.info;
    if (!info) return null;
    return [info.vendor, info.architecture, info.description].filter(Boolean).join(' ') || null;
  } catch {
    return null;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

async function run(
  request: Extract<EngineRequest, { kind: 'run' }>,
): Promise<ServeResult<EngineResponse>> {
  if (!session) {
    throw new Error('The engine worker received a chunk before the model was loaded.');
  }

  const started = performance.now();
  const output = await session.run(request.real, request.imag);
  const durationMs = performance.now() - started;

  // The runtime hands back tensor-owned buffers. Transferring them detaches
  // ORT's copy, which is what we want: the DSP worker becomes the sole owner
  // and no 17 MB plane is duplicated on the way there.
  const real = detachable(output.real);
  const imag = detachable(output.imag);

  return {
    payload: { kind: 'run', real, imag, durationMs },
    transfer: [real.buffer, imag.buffer],
  };
}

/**
 * Guarantee an array that owns its whole buffer.
 *
 * Transferring the buffer behind a *view* would hand over more memory than
 * intended and leave the receiver's indexing off by the view's offset. ONNX
 * Runtime currently allocates exact buffers for CPU outputs, but that is an
 * implementation detail rather than a promise, so it is checked instead of
 * assumed.
 */
function detachable(array: Float32Array): Float32Array {
  const ownsBuffer = array.byteOffset === 0 && array.byteLength === array.buffer.byteLength;
  return ownsBuffer ? array : new Float32Array(array);
}

async function releaseSession(): Promise<void> {
  if (session) {
    await session.release();
    session = null;
  }
}

serveWorker<EngineRequest, EngineResponse>(async (request) => {
  switch (request.kind) {
    case 'init':
      return init(request);
    case 'run':
      return run(request);
    case 'cancel':
      log('info', 'Cancel received');
      loading?.abort();
      return { payload: { kind: 'cancel' } };
    case 'dispose':
      loading?.abort();
      await releaseSession();
      return { payload: { kind: 'dispose' } };
  }
});
