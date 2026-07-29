import * as ort from 'onnxruntime-web';
import type { CapabilityReport } from '../capability';

/**
 * One-time configuration of the ONNX Runtime environment.
 *
 * ORT's `env` is process-global mutable state, so it is configured exactly
 * once from a single place. Doing it lazily — rather than at module load —
 * keeps the capability probe in charge: thread counts and asset paths depend
 * on what the browser actually offers.
 */

let configured = false;

/**
 * Where the runtime's `.wasm` binary comes from.
 *
 * The bare `onnxruntime-web` entry point resolves to ORT's *bundler* build,
 * which inlines its own JS glue and references the binary through
 * `new URL('...jsep.wasm', import.meta.url)`. Vite rewrites that to a hashed
 * asset in our own output, so we deliberately leave `env.wasm.wasmPaths`
 * unset: the binary is already served same-origin, cache-busted, and version-
 * locked to the JS wrapper it was published with.
 *
 * Overriding the path with a hand-copied directory was the previous approach.
 * It shipped 93 MB of unused ORT variants and made a version skew between the
 * wrapper and the binary possible — a failure mode that surfaces as an opaque
 * "no available backend" much later.
 */
const WASM_ASSET_SOURCE = 'bundled (hashed asset, same-origin)';

export interface OrtEnvironmentSummary {
  readonly wasmPaths: string;
  readonly numThreads: number;
  readonly simd: boolean;
  readonly proxied: boolean;
}

/**
 * Configure the runtime for this browser. Safe to call repeatedly.
 *
 * @param report capability probe results, which decide the thread count.
 */
export function configureOrtEnvironment(report: CapabilityReport): OrtEnvironmentSummary {
  const numThreads = report.wasm.threads ? report.wasm.suggestedThreads : 1;

  if (!configured) {
    ort.env.wasm.numThreads = numThreads;
    // The engine already runs off the main thread, so ORT's own proxy worker
    // would only add a second hop and another copy of every tensor.
    ort.env.wasm.proxy = false;
    ort.env.logLevel = import.meta.env.DEV ? 'warning' : 'error';
    configured = true;
  } else {
    ort.env.wasm.numThreads = numThreads;
  }

  return {
    wasmPaths: WASM_ASSET_SOURCE,
    numThreads,
    simd: report.wasm.simd,
    proxied: false,
  };
}

/** The runtime version actually loaded, for the diagnostics panel and bug reports. */
export function ortVersion(): string {
  return ort.env.versions.web ?? 'unknown';
}
