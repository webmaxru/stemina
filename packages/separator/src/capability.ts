import type { Device } from './contract';

/**
 * Runtime capability detection.
 *
 * Everything here is a *probe*, not an assumption. Browser support for the
 * pieces this app needs is uneven and changes release to release, so the
 * engine asks the actual runtime what it can do and then reports that to the
 * user in plain language rather than failing later with a stack trace.
 */

/** Why a backend is or is not usable, in terms a user can act on. */
export type CapabilityStatus = 'ok' | 'degraded' | 'unavailable';

export interface WebGpuReport {
  readonly status: CapabilityStatus;
  /** True when an adapter was successfully requested. */
  readonly available: boolean;
  /** `shader-f16` support, which the fp16 weights need to be worth choosing. */
  readonly f16: boolean;
  readonly adapterLabel: string | null;
  readonly vendor: string | null;
  readonly architecture: string | null;
  /**
   * Largest single buffer the adapter will allocate, in bytes. The fp32
   * weights are ~700 MB, so this is the difference between "slow" and
   * "impossible".
   */
  readonly maxBufferSize: number | null;
  readonly maxStorageBufferBindingSize: number | null;
  readonly reason: string | null;
}

export interface WasmReport {
  readonly status: CapabilityStatus;
  /** SharedArrayBuffer plus cross-origin isolation: the gate for threading. */
  readonly threads: boolean;
  readonly simd: boolean;
  readonly crossOriginIsolated: boolean;
  /** Threads the engine will actually ask ORT for. */
  readonly suggestedThreads: number;
  readonly reason: string | null;
}

export interface StorageReport {
  readonly opfs: boolean;
  readonly quotaBytes: number | null;
  readonly usageBytes: number | null;
  readonly persisted: boolean;
  readonly reason: string | null;
}

export interface MediaReport {
  readonly webCodecs: boolean;
  readonly webAudio: boolean;
  readonly reason: string | null;
}

/**
 * What kind of machine this is, as far as it can honestly be told.
 *
 * Every other probe here asks "is this feature present". That is the wrong
 * question for a phone, which answers yes to all of them and still cannot
 * finish the job: separation is a twenty-minute sustained GPU load, and a
 * handheld will throttle, background the tab, or run out of storage long
 * before the arithmetic is the problem. None of that is detectable — so this
 * report exists to let the summary say so rather than promise a green light
 * it cannot keep.
 */
export interface PlatformReport {
  /** A phone or tablet: touch-first, no hover, and no mains power. */
  readonly handheld: boolean;
  /**
   * iOS or iPadOS, where every browser is WebKit underneath. Two consequences
   * matter: the per-tab memory ceiling is lower than a desktop's, and stored
   * data is evicted after seven days without a visit unless the site is
   * installed to the home screen — which means re-downloading the model.
   */
  readonly appleHandheld: boolean;
}

export interface CapabilityReport {
  readonly webgpu: WebGpuReport;
  readonly wasm: WasmReport;
  readonly storage: StorageReport;
  readonly media: MediaReport;
  readonly platform: PlatformReport;
  /** The backend the engine would pick for `device: 'auto'`. */
  readonly preferredDevice: Exclude<Device, 'auto'> | null;
  /** True when separation can run at all, by any route. */
  readonly usable: boolean;
  readonly summary: string;
}

/**
 * A tiny WebAssembly module compiled with SIMD instructions.
 *
 * `WebAssembly.validate` is the only reliable feature test: a browser either
 * accepts the `v128` type or it does not. The bytes below are the smallest
 * module that uses one (`(module (func (result v128) v128.const 0…0))`).
 */
const SIMD_PROBE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b, 0x03,
  0x02, 0x01, 0x00, 0x0a, 0x16, 0x01, 0x14, 0x00, 0xfd, 0x0c, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0b,
]);

function detectSimd(): boolean {
  try {
    return WebAssembly.validate(SIMD_PROBE);
  } catch {
    return false;
  }
}

/**
 * Thread count for the WASM backend.
 *
 * `hardwareConcurrency` counts logical cores, which over-reports on
 * hyperthreaded machines and includes efficiency cores that make matters
 * worse, not better. Capping at 8 avoids the point where scheduling overhead
 * starts to dominate, and leaving one core free keeps the UI responsive —
 * which matters more here than the last few percent of throughput, because the
 * page has to keep rendering progress for several minutes.
 */
function suggestThreadCount(): number {
  const cores = typeof navigator === 'undefined' ? 0 : (navigator.hardwareConcurrency ?? 0);
  if (!cores || cores < 2) return 1;
  return Math.max(1, Math.min(8, cores - 1));
}

async function probeWebGpu(): Promise<WebGpuReport> {
  const unavailable = (reason: string): WebGpuReport => ({
    status: 'unavailable',
    available: false,
    f16: false,
    adapterLabel: null,
    vendor: null,
    architecture: null,
    maxBufferSize: null,
    maxStorageBufferBindingSize: null,
    reason,
  });

  if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) {
    return unavailable('This browser does not expose the WebGPU API.');
  }

  let adapter: GPUAdapter | null = null;
  try {
    adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch (error) {
    return unavailable(`Requesting a WebGPU adapter failed: ${describeError(error)}`);
  }

  if (!adapter) {
    return unavailable(
      'WebGPU is present but no adapter was granted. This usually means the GPU is blocklisted or hardware acceleration is switched off.',
    );
  }

  const f16 = adapter.features.has('shader-f16');
  // `requestAdapterInfo` was folded into an `info` property; support both so
  // the panel still shows a GPU name on older builds.
  const info = readAdapterInfo(adapter);

  return {
    status: f16 ? 'ok' : 'degraded',
    available: true,
    f16,
    adapterLabel: info.label,
    vendor: info.vendor,
    architecture: info.architecture,
    maxBufferSize: adapter.limits.maxBufferSize ?? null,
    maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize ?? null,
    reason: f16
      ? null
      : 'This GPU lacks the shader-f16 feature, so the half-precision weights bring no benefit. The full-precision model will be used instead.',
  };
}

interface AdapterInfo {
  label: string | null;
  vendor: string | null;
  architecture: string | null;
}

function readAdapterInfo(adapter: GPUAdapter): AdapterInfo {
  const info = (adapter as { info?: GPUAdapterInfo }).info;
  const label = (adapter as { label?: string }).label;
  return {
    label: info?.description || info?.device || label || null,
    vendor: info?.vendor || null,
    architecture: info?.architecture || null,
  };
}

function probeWasm(): WasmReport {
  if (typeof WebAssembly === 'undefined') {
    return {
      status: 'unavailable',
      threads: false,
      simd: false,
      crossOriginIsolated: false,
      suggestedThreads: 1,
      reason: 'This browser does not support WebAssembly.',
    };
  }

  const isolated = typeof crossOriginIsolated === 'boolean' ? crossOriginIsolated : false;
  const threads = isolated && typeof SharedArrayBuffer !== 'undefined';
  const simd = detectSimd();
  const suggestedThreads = threads ? suggestThreadCount() : 1;

  const notes: string[] = [];
  if (!threads) {
    notes.push(
      'Multi-threading is off because the page is not cross-origin isolated, so separation will run on a single core.',
    );
  }
  if (!simd) notes.push('SIMD is unavailable, which slows the fallback backend considerably.');

  return {
    status: threads && simd ? 'ok' : 'degraded',
    threads,
    simd,
    crossOriginIsolated: isolated,
    suggestedThreads,
    reason: notes.length ? notes.join(' ') : null,
  };
}

async function probeStorage(): Promise<StorageReport> {
  const opfs =
    typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function';

  if (!opfs) {
    return {
      opfs: false,
      quotaBytes: null,
      usageBytes: null,
      persisted: false,
      reason:
        'The Origin Private File System is unavailable, so the model cannot be cached and will be downloaded again on every visit.',
    };
  }

  let quotaBytes: number | null = null;
  let usageBytes: number | null = null;
  let persisted = false;

  try {
    const estimate = await navigator.storage.estimate();
    quotaBytes = estimate.quota ?? null;
    usageBytes = estimate.usage ?? null;
  } catch {
    // Quota reporting is advisory; its absence is not an error.
  }

  try {
    persisted = (await navigator.storage.persisted?.()) ?? false;
  } catch {
    persisted = false;
  }

  return { opfs: true, quotaBytes, usageBytes, persisted, reason: null };
}

function probeMedia(): MediaReport {
  const webCodecs = typeof globalThis.AudioDecoder === 'function';
  const webAudio =
    typeof globalThis.AudioContext === 'function' ||
    typeof (globalThis as { webkitAudioContext?: unknown }).webkitAudioContext === 'function';

  const notes: string[] = [];
  if (!webCodecs) {
    notes.push(
      'WebCodecs is unavailable, so decoding falls back to Web Audio; exports remain available as WAV.',
    );
  }
  if (!webAudio)
    notes.push('Web Audio is unavailable, so stems cannot be previewed in the browser.');

  return { webCodecs, webAudio, reason: notes.length ? notes.join(' ') : null };
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Is this a handheld?
 *
 * There is no reliable answer, so this takes the three signals that exist and
 * prefers the least guessy. `userAgentData.mobile` is a real browser-supplied
 * boolean but is Chromium-only. Failing that, a device that reports a coarse
 * pointer *and* no hover is a touchscreen without a mouse, which is the
 * property that actually matters. The user-agent string is the last resort,
 * and iPadOS makes it necessary: it identifies itself as a Mac, and is only
 * distinguishable by having a touchscreen.
 */
function probePlatform(): PlatformReport {
  if (typeof navigator === 'undefined') return { handheld: false, appleHandheld: false };

  const ua = navigator.userAgent ?? '';
  const touchPoints = navigator.maxTouchPoints ?? 0;

  // iPadOS reports itself as a Mac; a Mac with a touchscreen does not exist.
  const appleHandheld = /iPhone|iPod|iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);

  const uaMobile = (navigator as { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile;
  if (typeof uaMobile === 'boolean') {
    return { handheld: uaMobile || appleHandheld, appleHandheld };
  }

  const coarse =
    typeof matchMedia === 'function' &&
    matchMedia('(pointer: coarse)').matches &&
    matchMedia('(hover: none)').matches;

  return { handheld: coarse || appleHandheld, appleHandheld };
}

/**
 * The caution a phone earns even when every probe comes back green.
 *
 * Deliberately not a refusal. The engine has no way to know that a given
 * handheld will fail, and blocking one that would have worked is worse than
 * letting someone try. But "Ready to run" on its own is a promise about a
 * twenty-minute job that this device is the least likely to keep, so it is
 * qualified — here, once, so the engine summary and the screen cannot drift.
 */
function advisoryFor(
  platform: PlatformReport,
  preferred: Exclude<Device, 'auto'> | null,
): string | null {
  if (!platform.handheld || preferred === null) return null;

  if (preferred !== 'webgpu') {
    return 'Without WebGPU this would fall to the CPU, which on a handheld is slow enough not to be worth starting. A desktop browser is the way to run this.';
  }

  const lines = [
    'Separation runs on this device\u2019s GPU, and a handheld will take far longer than a laptop, get warm, and need this tab kept in the foreground the whole way through. Start with a short track.',
  ];
  if (platform.appleHandheld) {
    lines.push(
      'iOS also clears cached data after about a week without a visit, so the model is downloaded again unless you add this page to your home screen.',
    );
  }
  return lines.join(' ');
}

/**
 * The handheld caution for a completed report, or `null` on a desktop.
 *
 * The same text the engine folds into `summary`, exposed separately so the UI
 * can place it where the decision is made rather than restating it.
 */
export function handheldAdvisory(report: CapabilityReport): string | null {
  return advisoryFor(report.platform, report.preferredDevice);
}

function summarise(
  webgpu: WebGpuReport,
  wasm: WasmReport,
  platform: PlatformReport,
  preferred: Exclude<Device, 'auto'> | null,
): string {
  const advisory = advisoryFor(platform, preferred);

  if (preferred === 'webgpu') {
    const gpu = webgpu.adapterLabel ?? 'your GPU';
    const ready = webgpu.f16
      ? `Ready to run on ${gpu} with half-precision weights.`
      : `Ready to run on ${gpu}. Half-precision is unsupported here, so the larger full-precision model will be used.`;
    return advisory ? `${ready} ${advisory}` : ready;
  }
  if (preferred === 'wasm') {
    if (advisory) return advisory;
    return wasm.threads
      ? `WebGPU is unavailable, so separation will run on ${wasm.suggestedThreads} CPU threads. Expect it to take considerably longer.`
      : 'WebGPU is unavailable and multi-threading is off, so separation will run on a single CPU thread. Expect this to be very slow.';
  }
  return 'This browser cannot run the separation model. A recent desktop version of Chrome or Edge is the surest route.';
}

/**
 * Probe every runtime dependency once and report what the engine can do.
 *
 * Cheap enough to run on page load — the only asynchronous work is requesting
 * a GPU adapter and reading the storage estimate.
 */
export async function detectCapabilities(): Promise<CapabilityReport> {
  const [webgpu, storage] = await Promise.all([probeWebGpu(), probeStorage()]);
  const wasm = probeWasm();
  const media = probeMedia();
  const platform = probePlatform();

  const preferredDevice: Exclude<Device, 'auto'> | null = webgpu.available
    ? 'webgpu'
    : wasm.status === 'unavailable'
      ? null
      : 'wasm';

  return {
    webgpu,
    wasm,
    storage,
    media,
    platform,
    preferredDevice,
    usable: preferredDevice !== null,
    summary: summarise(webgpu, wasm, platform, preferredDevice),
  };
}

/**
 * Which weight precision to prefer given what the hardware supports.
 *
 * The fp16 file stores half-precision weights and casts them back to fp32
 * inside the graph, so it runs anywhere the fp32 file does — at half the
 * download (353 MB instead of 701 MB).
 *
 * - WebGPU with `shader-f16`: fp16.
 * - WebGPU without `shader-f16`: fp32, so no half-precision tensor ever has
 *   to touch an adapter that cannot address it.
 * - WebAssembly: fp16. The casts are folded at load, compute is fp32 either
 *   way, and the smaller file also stays well under the ~520 MiB a Chromium
 *   private window will store. Verified end to end on the WASM backend
 *   (Chrome 156, no adapter): 15 s and 8 s clips separate correctly.
 */
export function preferredDtype(report: CapabilityReport): 'fp16' | 'fp32' {
  if (report.webgpu.available) return report.webgpu.f16 ? 'fp16' : 'fp32';
  return 'fp16';
}
