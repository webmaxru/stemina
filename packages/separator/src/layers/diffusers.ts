import type { ModelContract } from '../contract';
import type { DiagnosticData } from '../diagnostics';
import type { AiLayer, AiLayerProbe } from './types';

/**
 * The `@huggingface/diffusers` layer: the library loaded, asked what it can do
 * on this device, and asked to run this model.
 *
 * This is a real probe, not a placeholder. The package is a dependency of this
 * branch, `DiffusionPipeline.checkAvailability()` is called with the
 * separation model's repository id, and the registry it answers from is read
 * directly. What it finds is that the library has no source-separation
 * pipeline at all: its one audio pipeline generates music from a prompt.
 *
 * So the layer reports `unavailable`, with the reason it actually got, and the
 * app says so rather than pretending the swap happened. The investigation
 * behind that answer — and what would have to change upstream for the answer
 * to become yes — is ADR-0012.
 */

/**
 * The part of the library this layer uses, declared structurally.
 *
 * Narrow on purpose: a preview package's full type surface would leak into the
 * engine's public API, and a test can then hand the probe a fake registry
 * without pretending to be a diffusion pipeline.
 */
export interface DiffusersRegistry {
  readonly DiffusionPipeline: {
    checkAvailability(model: string): Promise<{ readonly ok: boolean; readonly reason?: string }>;
  };
  readonly SUPPORTED_MODELS: Readonly<
    Record<string, { readonly kind?: string; readonly pipeline?: string }>
  >;
}

export type DiffusersLoader = () => Promise<DiffusersRegistry>;

/** What the device answered when asked for a GPU adapter. */
export interface GpuReport {
  readonly available: boolean;
  readonly adapter: string | null;
}

/**
 * Pipeline classes that put audio out.
 *
 * Matched by name, because the registry is the library's own list of what it
 * can run and a new audio family appears there before it appears anywhere
 * else. Today it holds exactly one, and it generates music from text.
 */
const AUDIO_PIPELINE = /Audio|AceStep/i;

export const diffusersLayer: AiLayer = {
  id: 'diffusers',
  label: 'diffusers.js',
  description:
    "Hugging Face's WebGPU library for diffusion models: image, video and music generation in the browser.",
  // It can run. It cannot separate. The distinction is the whole finding.
  separates: false,

  probe(contract) {
    return probeDiffusersLayer(contract);
  },
};

/** One probe per model per page: the library is a 1.3 MB chunk and the answer does not change. */
const probes = new Map<string, Promise<AiLayerProbe>>();

export function probeDiffusersLayer(
  contract: ModelContract,
  options: {
    readonly load?: DiffusersLoader;
    /**
     * The device's answer, when it is already known.
     *
     * Injected by the tests, because Node has no `navigator.gpu` and the
     * interesting branch — the library works and the model still cannot run
     * there — is the one that needs a GPU to be present.
     */
    readonly gpu?: GpuReport;
    readonly force?: boolean;
  } = {},
): Promise<AiLayerProbe> {
  const cached = probes.get(contract.id);
  if (cached && !options.force && !options.load && !options.gpu) return cached;

  const probe = runProbe(contract, options.load ?? loadDiffusers, options.gpu);
  if (!options.load && !options.gpu) probes.set(contract.id, probe);
  return probe;
}

async function runProbe(
  contract: ModelContract,
  load: DiffusersLoader,
  knownGpu?: GpuReport,
): Promise<AiLayerProbe> {
  const base = { id: 'diffusers' as const, label: 'diffusers.js' as const };

  let library: DiffusersRegistry;
  try {
    library = await load();
  } catch (error) {
    return {
      ...base,
      status: 'unavailable',
      device: null,
      summary:
        'The diffusers.js package did not load in this browser, so it cannot be asked what it supports.',
      detail: { package: '@huggingface/diffusers', reason: describe(error) },
    };
  }

  const registry = library.SUPPORTED_MODELS ?? {};
  const checkpoints = Object.keys(registry);
  const audio = checkpoints.filter((id) => AUDIO_PIPELINE.test(registry[id]?.pipeline ?? ''));

  const gpu = knownGpu ?? (await gpuReport());

  // Never throws by contract, and guarded anyway: a probe that trusts the
  // library's promise not to throw is not a probe.
  let separation: { ok: boolean; reason?: string };
  try {
    separation = await library.DiffusionPipeline.checkAvailability(contract.id);
  } catch (error) {
    separation = { ok: false, reason: describe(error) };
  }

  const detail: DiagnosticData = {
    package: '@huggingface/diffusers',
    model: contract.id,
    webgpu: gpu.available,
    adapter: gpu.adapter,
    checkpoints: checkpoints.length,
    audioCheckpoints: audio.length > 0 ? audio.join(',') : null,
    reportsModel: separation.ok,
    reason: separation.reason ?? null,
  };

  if (separation.ok) {
    // Unreachable with today's registry — BS-RoFormer is not a diffusion
    // checkpoint — but a probe reports what it is told, not what it expects.
    return {
      ...base,
      status: 'ready',
      device: 'webgpu',
      summary: `diffusers.js reports it can run ${contract.id} on this device.`,
      detail,
    };
  }

  if (!gpu.available) {
    return {
      ...base,
      status: 'unavailable',
      device: null,
      summary:
        'diffusers.js needs WebGPU and this browser did not grant a graphics adapter. It has no WebAssembly fallback, so the ONNX layer is the only route to a separation here.',
      detail,
    };
  }

  return {
    ...base,
    status: 'unavailable',
    device: 'webgpu',
    summary:
      'diffusers.js loads here and WebGPU is available, but the library has no source-separation pipeline. ' +
      `Its ${audio.length === 1 ? 'only audio pipeline generates' : 'audio pipelines generate'} music from a prompt, ` +
      'and it reads safetensors and GGUF weights rather than this ONNX graph, so this model has nowhere to run on it.',
    detail,
  };
}

/**
 * The library is loaded on demand: nobody who stays on the ONNX layer should
 * download it, and its kernels are fetched from the Hub only when a pipeline
 * is actually created.
 */
async function loadDiffusers(): Promise<DiffusersRegistry> {
  const module = await import('@huggingface/diffusers');
  return module as unknown as DiffusersRegistry;
}

async function gpuReport(): Promise<GpuReport> {
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    return { available: false, adapter: null };
  }
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return { available: false, adapter: null };
    const info = (adapter as { info?: GPUAdapterInfo }).info;
    return { available: true, adapter: info?.description || info?.device || null };
  } catch {
    return { available: false, adapter: null };
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
