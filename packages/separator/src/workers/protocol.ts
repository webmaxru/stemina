import type { CapabilityReport } from '../capability';
import type { Device, ModelContract, ModelDtype, StftParams } from '../contract';
import type { DownloadProgress } from '../cache/modelCache';
import type { ModelStoreKind } from '../cache/modelStore';
import type { DiagnosticEntry } from '../diagnostics';
import type { GraphOptimizationLevel, SessionFallbackEvent } from '../runtime/session';

/**
 * Message contracts for the two background workers.
 *
 * Kept in one file so the worker and its client cannot drift: both sides
 * import the same discriminated unions, and an unhandled variant is a compile
 * error rather than a message that silently does nothing.
 */

/* ---------------------------------------------------------------- DSP ---- */

export interface DspConfigureRequest {
  readonly kind: 'configure';
  readonly stft: StftParams;
  readonly chunkSamples: number;
  readonly stemCount: number;
}

export interface DspStftRequest {
  readonly kind: 'stft';
  /** Planar stereo audio: `chunkSamples` left samples then `chunkSamples` right. */
  readonly planar: Float32Array;
}

export interface DspIstftRequest {
  readonly kind: 'istft';
  readonly real: Float32Array;
  readonly imag: Float32Array;
  /** Stem indices to reconstruct; others are skipped to save the transform. */
  readonly stems: readonly number[];
}

export type DspRequest = DspConfigureRequest | DspStftRequest | DspIstftRequest;

export interface DspConfigureResponse {
  readonly kind: 'configure';
  readonly bins: number;
  readonly frames: number;
}

export interface DspStftResponse {
  readonly kind: 'stft';
  readonly real: Float32Array;
  readonly imag: Float32Array;
  /** Coarse band levels for this segment, 0 to 1, low frequency first. */
  readonly bands: Float32Array;
}

export interface DspIstftResponse {
  readonly kind: 'istft';
  /**
   * Reconstructed audio for the requested stems, concatenated in the order
   * they were requested: for each stem, `chunkSamples` left then right.
   */
  readonly audio: Float32Array;
  readonly stems: readonly number[];
}

export type DspResponse = DspConfigureResponse | DspStftResponse | DspIstftResponse;

/* ------------------------------------------------------------- Engine ---- */

export interface EngineInitRequest {
  readonly kind: 'init';
  readonly contract: ModelContract;
  readonly dtype: ModelDtype;
  readonly device: Device;
  readonly capability: CapabilityReport;
  readonly forceRefresh?: boolean;
  /**
   * Which store keeps the weights. Resolved on the page (it can read the URL
   * and localStorage; a worker cannot) and passed in. Default `offlibrary`.
   */
  readonly modelStore?: ModelStoreKind;
  /**
   * Turn on verbose runtime logging and forward the runtime's own console
   * output as diagnostics. Off by default because ORT's verbose mode is
   * thousands of lines and measurably slows session creation.
   */
  readonly debug?: boolean;
  readonly graphOptimizationLevel?: GraphOptimizationLevel;
  /**
   * Push one silent chunk through the graph before reporting readiness.
   *
   * The WebGPU provider defers much of its shader compilation to the first
   * dispatch, so without this the load looks finished and the first real
   * segment takes minutes. Defaults to on.
   */
  readonly warmup?: boolean;
}

export interface EngineRunRequest {
  readonly kind: 'run';
  readonly real: Float32Array;
  readonly imag: Float32Array;
}

export interface EngineDisposeRequest {
  readonly kind: 'dispose';
}

/**
 * Abort an in-flight `init`.
 *
 * An `AbortSignal` cannot cross a `postMessage` boundary, so cancellation
 * travels as its own message. It is answered immediately; the `init` request
 * it interrupts rejects separately with an `AbortError`.
 */
export interface EngineCancelRequest {
  readonly kind: 'cancel';
}

export type EngineRequest =
  EngineInitRequest | EngineRunRequest | EngineDisposeRequest | EngineCancelRequest;

export interface EngineInitResponse {
  readonly kind: 'init';
  readonly device: Exclude<Device, 'auto'>;
  readonly ortVersion: string;
  readonly numThreads: number;
  /** Wall-clock milliseconds spent in each phase of loading. */
  readonly timings: LoadTimings;
  readonly graphOptimizationLevel: GraphOptimizationLevel;
  /** GPU description, when one was actually used. */
  readonly adapter: string | null;
}

export interface LoadTimings {
  readonly weightsMs: number;
  readonly compileMs: number;
  readonly warmupMs: number;
  readonly totalMs: number;
  readonly weightBytes: number;
  /** True when the weights came off disk rather than the network. */
  readonly cached: boolean;
}

export interface EngineRunResponse {
  readonly kind: 'run';
  readonly real: Float32Array;
  readonly imag: Float32Array;
  /** Wall-clock milliseconds spent inside the graph, for the throughput readout. */
  readonly durationMs: number;
}

export interface EngineDisposeResponse {
  readonly kind: 'dispose';
}

export interface EngineCancelResponse {
  readonly kind: 'cancel';
}

export type EngineResponse =
  EngineInitResponse | EngineRunResponse | EngineDisposeResponse | EngineCancelResponse;

/** Phases of loading that the worker reports as it moves through them. */
export type EngineStage = 'downloading' | 'compiling' | 'warming';

/** Unsolicited progress and diagnostics from the engine worker. */
export type EngineEvent =
  | { readonly kind: 'download'; readonly progress: DownloadProgress }
  | { readonly kind: 'stage'; readonly stage: EngineStage }
  | { readonly kind: 'fallback'; readonly event: SessionFallbackEvent }
  | { readonly kind: 'diagnostic'; readonly entry: DiagnosticEntry }
  /**
   * Proof of life, emitted on a timer while the worker is loading.
   *
   * Its absence carries the information. Session creation blocks the worker's
   * event loop for as long as it runs, so a gap in the heartbeat is a direct
   * measurement of how long the runtime has been inside a synchronous call —
   * the one thing that distinguishes "compiling shaders" from "wedged".
   */
  | {
      readonly kind: 'heartbeat';
      readonly stage: EngineStage;
      readonly stageElapsedMs: number;
      /** Sequence number, so a dropped beat is detectable. */
      readonly beat: number;
    };
