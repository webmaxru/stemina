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
 * Where the runtime's Emscripten glue and `.wasm` binary come from.
 *
 * They are served from our own origin at a version-stamped path that the Vite
 * build fills from the installed package, so the binary can never be paired
 * with a different build of the JavaScript that drives it.
 *
 * This must stay external. ORT starts its WASM thread pool with
 * `new Worker(new URL(import.meta.url), { type: 'module' })`. Bundling the
 * glue into the engine worker makes `import.meta.url` point at *that* worker,
 * so every pthread re-executes the application instead of the runtime, none
 * of them ever reports ready, and `InferenceSession.create()` never settles:
 * an idle worker, a healthy GPU, no error and no progress. Building with more
 * than one thread is what exposes it, which is why it only ever appeared on
 * cross-origin-isolated production builds.
 */
function ortAssetBase(): string {
  const version = ort.env.versions.web;
  const base = import.meta.env.BASE_URL || '/';
  return `${base}ort/${version}/`;
}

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
  const wasmPaths = ortAssetBase();

  if (!configured) {
    // The engine already runs off the main thread, so ORT's own proxy worker
    // would only add a second hop and another copy of every tensor.
    ort.env.wasm.proxy = false;
    configured = true;
  }

  ort.env.wasm.wasmPaths = wasmPaths;
  ort.env.wasm.numThreads = numThreads;
  ort.env.logLevel = logLevel;
  ort.env.debug = debug;

  if (debug && options.onDiagnostic) captureRuntimeConsole(options.onDiagnostic);

  return {
    wasmPaths,
    numThreads,
    simd: report.wasm.simd,
    proxied: false,
    logLevel,
    version: ortVersion(),
  };
}

/**
 * Confirm the runtime's own files are actually reachable before asking it to
 * start.
 *
 * A missing glue file does not fail loudly: the thread pool simply never comes
 * up and session creation waits forever. One HEAD request turns that into a
 * sentence. Cheap, and it runs before the several-hundred-megabyte model is
 * touched.
 */
export async function verifyOrtAssets(log?: DiagnosticSink): Promise<boolean> {
  const base = ortAssetBase();
  const glue = `${base}ort-wasm-simd-threaded.jsep.mjs`;
  try {
    const response = await fetch(glue, { method: 'HEAD' });
    if (!response.ok) {
      log?.(
        diagnostic('runtime', 'error', 'The runtime files are not being served', {
          url: glue,
          status: response.status,
          hint: 'The build must copy ORT into this path; without it the worker pool never starts.',
        }),
      );
      return false;
    }
    log?.(diagnostic('runtime', 'debug', 'Runtime files reachable', { base }));
    return true;
  } catch (error) {
    log?.(
      diagnostic('runtime', 'error', 'Could not reach the runtime files', {
        url: glue,
        detail: error instanceof Error ? error.message : String(error),
      }),
    );
    return false;
  }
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
