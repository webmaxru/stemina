import * as ort from 'onnxruntime-web';
import type { Device, ModelContract } from '../contract';
import { inputSpecShape } from '../contract';
import { diagnostic, type DiagnosticData, type DiagnosticSink } from '../diagnostics';

/**
 * Creation and invocation of the ONNX Runtime session.
 *
 * The important behaviour here is the fallback. A browser advertising WebGPU
 * is not the same as a browser that can *run this graph* on WebGPU: adapters
 * get lost, buffer limits are exceeded, shader compilation fails on particular
 * drivers. All of those surface as an exception from `create()` or from the
 * first `run()`, so both are treated as recoverable and retried on WebAssembly
 * rather than shown to the user as a crash.
 */

export type SessionFallbackReason =
  'unsupported' | 'session-creation-failed' | 'first-run-failed' | 'requested';

export type GraphOptimizationLevel = 'disabled' | 'basic' | 'extended' | 'all';

export interface SessionFallbackEvent {
  readonly from: Exclude<Device, 'auto'>;
  readonly to: Exclude<Device, 'auto'>;
  readonly reason: SessionFallbackReason;
  readonly detail: string;
}

export interface CreateSessionOptions {
  readonly device: Device;
  /** Threads for the WebAssembly provider; ignored by WebGPU. */
  readonly numThreads: number;
  readonly onFallback?: (event: SessionFallbackEvent) => void;
  readonly onDiagnostic?: DiagnosticSink;
  /**
   * Graph optimisation level. Defaults to `disabled`.
   *
   * That default was arrived at by measurement rather than reasoning, after
   * an earlier guess in the opposite direction. On an Intel Iris Xe with ORT
   * 1.27 and the fp16 export: creation ~2.8 s at `disabled` against ~8.3 s at
   * `all`, and a 4-second segment ~17.6 s against ~20 s. The published graph
   * was exported for this provider, so ORT's optimiser has nothing left to
   * fuse and its rewrites cost time in both phases.
   */
  readonly graphOptimizationLevel?: GraphOptimizationLevel;
  /**
   * Give up on a backend that has stopped responding. Defaults to 180 s.
   *
   * Only meaningful because `InferenceSession.create()` can return a promise
   * that never settles.
   */
  readonly createTimeoutMs?: number;
  /** Ask the runtime to log everything, at a real cost in speed. */
  readonly debug?: boolean;
}

export interface SeparationSession {
  readonly device: Exclude<Device, 'auto'>;
  /**
   * Run one chunk.
   *
   * Takes and returns flat spectrogram planes; shapes come from the contract,
   * so callers never assemble tensor descriptors themselves.
   */
  run(specReal: Float32Array, specImag: Float32Array): Promise<SeparationOutput>;
  release(): Promise<void>;
}

export interface SeparationOutput {
  readonly real: Float32Array;
  readonly imag: Float32Array;
}

export class SessionCreationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SessionCreationError';
  }
}

/**
 * Measured on this graph, not assumed.
 *
 * On an Intel Iris Xe with ORT 1.27 and the fp16 export, session creation
 * takes ~2.8 s at `disabled` against ~8.3 s at `all`, and inference of one
 * 4-second segment ~17.6 s against ~20 s. ORT's optimiser has nothing to add
 * to a graph that was already exported for this provider, and re-tangling it
 * costs both up front and per run.
 */
export const DEFAULT_GRAPH_OPTIMIZATION_LEVEL: GraphOptimizationLevel = 'disabled';

function buildSessionOptions(
  device: Exclude<Device, 'auto'>,
  options: CreateSessionOptions,
): ort.InferenceSession.SessionOptions {
  const base: ort.InferenceSession.SessionOptions = {
    graphOptimizationLevel: options.graphOptimizationLevel ?? DEFAULT_GRAPH_OPTIMIZATION_LEVEL,
    executionMode: 'sequential',
    // 0 is verbose, 3 is error. Verbose is the only way to see which operators
    // the provider is placing and which kernels it is compiling.
    logSeverityLevel: options.debug ? 0 : 3,
  };

  if (device === 'webgpu') {
    return {
      ...base,
      executionProviders: [{ name: 'webgpu' }],
      // Outputs are read back to JS immediately for the inverse transform, so
      // there is nothing to gain from leaving them on the GPU.
      preferredOutputLocation: 'cpu',
    };
  }

  return { ...base, executionProviders: [{ name: 'wasm' }] };
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * How long session creation is allowed to take before it is treated as hung.
 *
 * Measured creation on this graph is under three seconds, so this is not a
 * performance budget — it is the difference between falling back to another
 * backend and waiting forever. `InferenceSession.create()` can return a
 * promise that never settles (a runtime thread pool that fails to start does
 * exactly that), and a promise that never settles cannot be distinguished
 * from slow work without a clock.
 */
const DEFAULT_CREATE_TIMEOUT_MS = 180_000;

async function withDeadline<T>(work: Promise<T>, ms: number, device: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `The ${device} backend did not finish starting within ${Math.round(ms / 1000)}s ` +
                  `and stopped responding entirely. Treating it as unavailable.`,
              ),
            ),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Order of backends to attempt for a given preference.
 *
 * `auto` is not "try WebGPU and give up"; it is an ordered list, because the
 * whole point of the fallback is that a failure on one backend should not end
 * the session.
 */
function candidateDevices(device: Device): Exclude<Device, 'auto'>[] {
  if (device === 'webgpu') return ['webgpu'];
  if (device === 'wasm') return ['wasm'];
  return ['webgpu', 'wasm'];
}

/**
 * Create a session, falling back across backends as needed.
 *
 * `weights` is consumed on the way in; callers should not retain it, as the
 * buffer is several hundred megabytes.
 */
export async function createSession(
  weights: Uint8Array,
  contract: ModelContract,
  options: CreateSessionOptions,
): Promise<SeparationSession> {
  const candidates = candidateDevices(options.device);
  const failures: string[] = [];
  const log = options.onDiagnostic;

  log?.(
    diagnostic('runtime', 'info', 'Creating the inference session', {
      candidates: candidates.join(' → '),
      weightBytes: weights.byteLength,
      graphOptimizationLevel: options.graphOptimizationLevel ?? DEFAULT_GRAPH_OPTIMIZATION_LEVEL,
      numThreads: options.numThreads,
      debug: options.debug ?? false,
    }),
  );

  for (let i = 0; i < candidates.length; i++) {
    const device = candidates[i];
    const isLast = i === candidates.length - 1;

    const unavailable = device === 'webgpu' ? await webGpuUnavailableReason() : null;
    if (unavailable) {
      const detail = unavailable;
      failures.push(`webgpu: ${detail}`);
      log?.(diagnostic('gpu', 'warn', detail));
      if (!isLast) {
        options.onFallback?.({
          from: 'webgpu',
          to: candidates[i + 1],
          reason: 'unsupported',
          detail,
        });
      }
      continue;
    }

    if (device === 'webgpu' && log) await describeAdapter(log);

    const startedAt = performance.now();
    log?.(
      diagnostic('runtime', 'info', `Compiling the graph for ${device}`, {
        note:
          device === 'webgpu'
            ? 'The worker cannot report progress while this runs — a gap in the heartbeat is expected.'
            : 'Single call into the runtime; no progress is available until it returns.',
      }),
    );

    try {
      if (device === 'webgpu') {
        ort.env.webgpu.powerPreference = 'high-performance';
      }
      const session = await withDeadline(
        ort.InferenceSession.create(weights, buildSessionOptions(device, options)),
        options.createTimeoutMs ?? DEFAULT_CREATE_TIMEOUT_MS,
        device,
      );
      log?.(
        diagnostic('runtime', 'info', `Session created on ${device}`, {
          ms: Math.round(performance.now() - startedAt),
          inputs: session.inputNames.join(','),
          outputs: session.outputNames.join(','),
        }),
      );
      if (device === 'webgpu' && log) void watchGpuDevice(log);
      return wrapSession(session, contract, device, options, candidates.slice(i + 1), weights);
    } catch (error) {
      const detail = describe(error);
      failures.push(`${device}: ${detail}`);
      log?.(
        diagnostic('runtime', 'error', `Session creation failed on ${device}`, {
          ms: Math.round(performance.now() - startedAt),
          detail,
        }),
      );
      if (!isLast) {
        options.onFallback?.({
          from: device,
          to: candidates[i + 1],
          reason: 'session-creation-failed',
          detail,
        });
      }
    }
  }

  throw new SessionCreationError(
    `Could not start the separation model on any available backend. ${failures.join(' — ')}`,
  );
}

function hasWebGpu(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator && Boolean(navigator.gpu);
}

/**
 * Why WebGPU cannot be tried at all, or null when it can.
 *
 * A browser can expose `navigator.gpu` and still have no adapter to give
 * (blocklisted driver, headless, remote desktop). Asking the runtime to build a
 * WebGPU session there only fails after copying the weights and prints
 * "Failed to get GPU adapter… --enable-unsafe-webgpu" at the user, so the
 * adapter is checked first and the fallback is taken cleanly.
 */
async function webGpuUnavailableReason(): Promise<string | null> {
  if (!hasWebGpu()) return 'This browser does not expose the WebGPU API.';
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return adapter ? null : 'No WebGPU adapter is available on this device.';
  } catch {
    return 'No WebGPU adapter is available on this device.';
  }
}

/**
 * Record what the GPU actually is, before asking it to do anything.
 *
 * When a load stalls, the first question is always which adapter and which
 * driver — and a software adapter or a 128 MB storage-buffer limit explains
 * most of what follows. Requesting an adapter is cheap and does not consume a
 * device, so this costs nothing and is worth having in every log.
 */
async function describeAdapter(log: DiagnosticSink): Promise<void> {
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      log(diagnostic('gpu', 'warn', 'No WebGPU adapter was granted'));
      return;
    }
    const info = (adapter as { info?: GPUAdapterInfo }).info;
    const data: DiagnosticData = {
      vendor: info?.vendor || null,
      architecture: info?.architecture || null,
      description: info?.description || null,
      fallback: (adapter as { isFallbackAdapter?: boolean }).isFallbackAdapter ?? false,
      shaderF16: adapter.features.has('shader-f16'),
      maxBufferMB: Math.round((adapter.limits.maxBufferSize ?? 0) / 1e6),
      maxStorageBindingMB: Math.round((adapter.limits.maxStorageBufferBindingSize ?? 0) / 1e6),
      maxComputeInvocations: adapter.limits.maxComputeInvocationsPerWorkgroup ?? null,
    };
    log(diagnostic('gpu', 'info', 'WebGPU adapter', data));
  } catch (error) {
    log(diagnostic('gpu', 'warn', `Could not describe the adapter: ${describe(error)}`));
  }
}

/**
 * Watch the device the runtime ended up with.
 *
 * A lost device is the failure mode that produces no exception at all: work
 * queued against it silently never completes, which from the outside is
 * indistinguishable from a very slow compile. ORT exposes its own device, so
 * the loss can be observed rather than inferred — and an uncaptured error is
 * usually the last thing to happen before it.
 *
 * Attached after creation and never awaited, because both events may never
 * fire and a run must not wait on them.
 */
async function watchGpuDevice(log: DiagnosticSink): Promise<void> {
  try {
    const device = (await ort.env.webgpu.device) as GPUDevice | undefined;
    if (!device) return;

    log(
      diagnostic('gpu', 'info', 'Runtime device acquired', {
        label: device.label || null,
        shaderF16: device.features.has('shader-f16'),
        maxBufferMB: Math.round((device.limits.maxBufferSize ?? 0) / 1e6),
        maxStorageBindingMB: Math.round((device.limits.maxStorageBufferBindingSize ?? 0) / 1e6),
      }),
    );

    device.addEventListener('uncapturederror', (event) => {
      const detail = (event as GPUUncapturedErrorEvent).error;
      log(diagnostic('gpu', 'error', `Uncaptured GPU error: ${detail.message}`));
    });

    void device.lost.then((info) => {
      log(
        diagnostic('gpu', 'error', 'The GPU device was lost', {
          reason: info.reason ?? null,
          message: info.message || null,
        }),
      );
    });
  } catch (error) {
    log(diagnostic('gpu', 'debug', `Device not observable: ${describe(error)}`));
  }
}

/**
 * Wrap a live session so the first failing run can still fall back.
 *
 * A WebGPU session frequently constructs cleanly and only fails when shaders
 * are actually compiled and dispatched — which happens on the first `run()`.
 * Treating that first call as part of initialisation is what turns a dead end
 * into a slower but working session.
 *
 * Retrying costs a second copy of the weights, so the buffer is held only
 * until a run succeeds and then released. Keeping several hundred megabytes
 * alive for the whole job to guard against a failure that can no longer happen
 * would be a poor trade.
 */
function wrapSession(
  session: ort.InferenceSession,
  contract: ModelContract,
  device: Exclude<Device, 'auto'>,
  options: CreateSessionOptions,
  remaining: Exclude<Device, 'auto'>[],
  weights: Uint8Array,
): SeparationSession {
  const shape = inputSpecShape(contract) as number[];
  let active = session;
  let activeDevice = device;
  let fallbackRemaining = remaining;
  let retainedWeights: Uint8Array | null = remaining.length > 0 ? weights : null;

  const invoke = async (
    target: ort.InferenceSession,
    specReal: Float32Array,
    specImag: Float32Array,
  ): Promise<SeparationOutput> => {
    const feeds: Record<string, ort.Tensor> = {
      [contract.io.specReal]: new ort.Tensor('float32', specReal, shape),
      [contract.io.specImag]: new ort.Tensor('float32', specImag, shape),
    };

    const results = await target.run(feeds, [contract.io.outSpecReal, contract.io.outSpecImag]);
    const real = results[contract.io.outSpecReal];
    const imag = results[contract.io.outSpecImag];

    if (!real || !imag) {
      throw new Error(
        `The model did not return the expected outputs "${contract.io.outSpecReal}" and "${contract.io.outSpecImag}".`,
      );
    }

    return { real: real.data as Float32Array, imag: imag.data as Float32Array };
  };

  return {
    get device() {
      return activeDevice;
    },

    async run(specReal, specImag) {
      try {
        const output = await invoke(active, specReal, specImag);
        retainedWeights = null;
        return output;
      } catch (error) {
        const weightsForRetry = retainedWeights;
        if (!weightsForRetry || fallbackRemaining.length === 0) throw error;

        const detail = describe(error);
        const next = fallbackRemaining[0];
        options.onDiagnostic?.(
          diagnostic(
            'runtime',
            'error',
            `First run failed on ${activeDevice}, retrying on ${next}`,
            {
              detail,
            },
          ),
        );
        options.onFallback?.({
          from: activeDevice,
          to: next,
          reason: 'first-run-failed',
          detail,
        });

        await active.release().catch(() => undefined);
        active = await ort.InferenceSession.create(
          weightsForRetry,
          buildSessionOptions(next, options),
        );
        activeDevice = next;
        fallbackRemaining = fallbackRemaining.slice(1);

        const output = await invoke(active, specReal, specImag);
        retainedWeights = null;
        return output;
      }
    },

    async release() {
      retainedWeights = null;
      await active.release().catch(() => undefined);
    },
  };
}
