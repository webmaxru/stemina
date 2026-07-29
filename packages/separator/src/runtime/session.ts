import * as ort from 'onnxruntime-web';
import type { Device, ModelContract } from '../contract';
import { inputSpecShape } from '../contract';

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
  | 'unsupported'
  | 'session-creation-failed'
  | 'first-run-failed'
  | 'requested';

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
  /**
   * Graph optimisation level.
   *
   * The published graph is already rewritten for the WebGPU provider, so extra
   * optimisation passes mostly cost startup time. `disabled` is the default on
   * that basis, but it is exposed because it is a benchmark question, not a
   * settled one.
   */
  readonly graphOptimizationLevel?: 'disabled' | 'basic' | 'extended' | 'all';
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

function buildSessionOptions(
  device: Exclude<Device, 'auto'>,
  options: CreateSessionOptions,
): ort.InferenceSession.SessionOptions {
  const base: ort.InferenceSession.SessionOptions = {
    graphOptimizationLevel: options.graphOptimizationLevel ?? 'disabled',
    executionMode: 'sequential',
    logSeverityLevel: 3,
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

  for (let i = 0; i < candidates.length; i++) {
    const device = candidates[i];
    const isLast = i === candidates.length - 1;

    if (device === 'webgpu' && !hasWebGpu()) {
      const detail = 'This browser does not expose the WebGPU API.';
      failures.push(`webgpu: ${detail}`);
      if (!isLast) {
        options.onFallback?.({ from: 'webgpu', to: candidates[i + 1], reason: 'unsupported', detail });
      }
      continue;
    }

    try {
      const session = await ort.InferenceSession.create(
        weights,
        buildSessionOptions(device, options),
      );
      return wrapSession(session, contract, device, options, candidates.slice(i + 1), weights);
    } catch (error) {
      const detail = describe(error);
      failures.push(`${device}: ${detail}`);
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
