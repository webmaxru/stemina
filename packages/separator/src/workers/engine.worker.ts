import { loadModelWeights, type DownloadProgress } from '../cache/modelCache';
import { configureOrtEnvironment, ortVersion } from '../runtime/ortEnv';
import { createSession, type SeparationSession } from '../runtime/session';
import type { EngineEvent, EngineRequest, EngineResponse } from './protocol';
import { emitWorkerEvent, serveWorker, type ServeResult } from './rpc';

/**
 * Inference worker: owns the model download, the ONNX Runtime session, and
 * every call into the graph.
 *
 * Keeping this off the main thread is not just about responsiveness. Session
 * creation compiles hundreds of shaders and blocks for seconds; on the main
 * thread that is a frozen tab, and browsers will show the user a "page
 * unresponsive" dialog part-way through a legitimate operation.
 */

let session: SeparationSession | null = null;

/**
 * Cancels the download and compile that `init` is currently doing.
 *
 * Held at module scope because the `cancel` message arrives as a separate
 * request while `init` is still awaiting — the two handlers only meet here.
 */
let loading: AbortController | null = null;

async function init(request: Extract<EngineRequest, { kind: 'init' }>): Promise<ServeResult<EngineResponse>> {
  await releaseSession();

  const env = configureOrtEnvironment(request.capability);
  const controller = new AbortController();
  loading = controller;

  try {
    emitWorkerEvent<EngineEvent>({ kind: 'stage', stage: 'downloading' });

    const onProgress = (progress: DownloadProgress): void =>
      emitWorkerEvent<EngineEvent>({ kind: 'download', progress });

    const weights = await loadModelWeights(request.contract, request.dtype, {
      onProgress,
      signal: controller.signal,
      ...(request.forceRefresh ? { forceRefresh: true } : {}),
    });

    // Compiling shaders cannot be interrupted, so the cancel is honoured at
    // the last point before it starts rather than being silently ignored.
    if (controller.signal.aborted) {
      throw new DOMException('Loading was cancelled.', 'AbortError');
    }

    emitWorkerEvent<EngineEvent>({ kind: 'stage', stage: 'compiling' });

    session = await createSession(weights, request.contract, {
      device: request.device,
      numThreads: env.numThreads,
      onFallback: (event) => emitWorkerEvent<EngineEvent>({ kind: 'fallback', event }),
    });

    return {
      payload: {
        kind: 'init',
        device: session.device,
        ortVersion: ortVersion(),
        numThreads: env.numThreads,
      },
    };
  } finally {
    if (loading === controller) loading = null;
  }
}

async function run(request: Extract<EngineRequest, { kind: 'run' }>): Promise<ServeResult<EngineResponse>> {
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
  const ownsBuffer =
    array.byteOffset === 0 && array.byteLength === array.buffer.byteLength;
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
      loading?.abort();
      return { payload: { kind: 'cancel' } };
    case 'dispose':
      loading?.abort();
      await releaseSession();
      return { payload: { kind: 'dispose' } };
  }
});
