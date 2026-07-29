import * as ort from 'onnxruntime-web';
import type { CapabilityReport } from '../capability';
import { diagnostic, type DiagnosticSink } from '../diagnostics';

/**
 * One-time configuration of the ONNX Runtime environment.
 *
 * ORT's `env` is process-global mutable state, so it is configured exactly
 * once from a single place. Doing it lazily — rather than at module load —
 * keeps the capability probe in charge: thread counts and asset paths depend
 * on what the browser actually offers.
 */

let configured = false;
let consoleCaptured = false;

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
  readonly logLevel: string;
  readonly version: string;
}

export interface OrtEnvironmentOptions {
  /**
   * Ask the runtime for everything it knows.
   *
   * ORT reports operator placement, kernel compilation and memory patterns at
   * `verbose`, and that is the only view into what session creation is
   * actually doing. It is off by default because it is thousands of lines and
   * the logging itself is slow.
   */
  readonly debug?: boolean;
  readonly onDiagnostic?: DiagnosticSink;
}

/**
 * Configure the runtime for this browser. Safe to call repeatedly.
 *
 * @param report capability probe results, which decide the thread count.
 */
export function configureOrtEnvironment(
  report: CapabilityReport,
  options: OrtEnvironmentOptions = {},
): OrtEnvironmentSummary {
  const numThreads = report.wasm.threads ? report.wasm.suggestedThreads : 1;
  const debug = options.debug ?? false;
  const logLevel: 'verbose' | 'warning' | 'error' = debug
    ? 'verbose'
    : import.meta.env.DEV
      ? 'warning'
      : 'error';

  if (!configured) {
    // The engine already runs off the main thread, so ORT's own proxy worker
    // would only add a second hop and another copy of every tensor.
    ort.env.wasm.proxy = false;
    configured = true;
  }

  ort.env.wasm.numThreads = numThreads;
  ort.env.logLevel = logLevel;
  ort.env.debug = debug;

  if (debug && options.onDiagnostic) captureRuntimeConsole(options.onDiagnostic);

  return {
    wasmPaths: WASM_ASSET_SOURCE,
    numThreads,
    simd: report.wasm.simd,
    proxied: false,
    logLevel,
    version: ortVersion(),
  };
}

/**
 * Mirror the runtime's console output into the diagnostics log.
 *
 * ORT logs through plain `console` calls, which land in devtools and nowhere
 * a user can reach. Since the whole point of the panel is that a bug report
 * can be produced without opening devtools, the console is tapped rather than
 * replaced — the original is still called, so devtools sees everything it
 * always did.
 *
 * Only installed under the debug flag, and only once.
 */
function captureRuntimeConsole(sink: DiagnosticSink): void {
  if (consoleCaptured) return;
  consoleCaptured = true;

  const levels = [
    ['error', 'error'],
    ['warn', 'warn'],
    ['info', 'info'],
    ['log', 'debug'],
  ] as const;

  for (const [method, level] of levels) {
    // Tapping console is the entire purpose of this function; the lint rule
    // exists to stop stray logging, which this is the opposite of.
    // eslint-disable-next-line no-console
    const original = console[method].bind(console);
    // eslint-disable-next-line no-console
    console[method] = (...args: unknown[]): void => {
      original(...args);
      const text = args
        .map((arg) => (typeof arg === 'string' ? arg : safeStringify(arg)))
        .join(' ')
        .slice(0, 600);
      if (text) sink(diagnostic('ort', level, text));
    };
  }
}

function safeStringify(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** The runtime version actually loaded, for the diagnostics panel and bug reports. */
export function ortVersion(): string {
  return ort.env.versions.web ?? 'unknown';
}
