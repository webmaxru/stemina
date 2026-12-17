import { describe, expect, it } from 'vitest';
import {
  AI_LAYER_STORAGE_KEY,
  AiLayerUnavailableError,
  BS_ROFORMER_SW_6STEM,
  diffusersLayer,
  getAiLayer,
  listAiLayers,
  onnxWebLayer,
  probeDiffusersLayer,
  rememberAiLayer,
  resolveAiLayer,
  type DiffusersRegistry,
} from '../src';

/**
 * The AI layer seam.
 *
 * Two things are worth testing here and they are different questions: the
 * switch (which layer a page runs, and that the answer is remembered) and the
 * probe (that a library which cannot run the model says so, with its own
 * reason, instead of failing somewhere later).
 */

function fakeStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    read: (key: string) => values.get(key) ?? null,
  };
}

const registry = (
  models: Record<string, { kind?: string; pipeline?: string }>,
  ok: boolean,
  reason?: string,
): DiffusersRegistry => ({
  DiffusionPipeline: {
    checkAvailability: async () => (reason === undefined ? { ok } : { ok, reason }),
  },
  SUPPORTED_MODELS: models,
});

describe('which AI layer a page runs', () => {
  it('defaults to the ONNX layer, which is the one that separates', () => {
    expect(resolveAiLayer({ search: '', storage: null }).id).toBe('onnx-web');
  });

  it('takes the query parameter and remembers it', () => {
    const storage = fakeStorage();
    expect(resolveAiLayer({ search: '?ai-layer=diffusers', storage }).source).toBe('query');
    expect(storage.read(AI_LAYER_STORAGE_KEY)).toBe('diffusers');
  });

  it('forgets the remembered value when the query says default', () => {
    const storage = fakeStorage({ [AI_LAYER_STORAGE_KEY]: 'diffusers' });
    expect(resolveAiLayer({ search: '?ai-layer=default', storage }).id).toBe('onnx-web');
    expect(storage.read(AI_LAYER_STORAGE_KEY)).toBeNull();
  });

  it('keeps a remembered choice on a later visit', () => {
    const storage = fakeStorage({ [AI_LAYER_STORAGE_KEY]: 'diffusers' });
    expect(resolveAiLayer({ search: '', storage })).toEqual({
      id: 'diffusers',
      source: 'localStorage',
    });
  });

  it('falls back to the build default rather than to a guess', () => {
    expect(
      resolveAiLayer({ search: '?ai-layer=nonsense', storage: null, buildDefault: 'diffusers' }),
    ).toEqual({ id: 'diffusers', source: 'build' });
  });

  it('remembers a choice made in the interface', () => {
    const storage = fakeStorage();
    rememberAiLayer('diffusers', storage);
    expect(storage.read(AI_LAYER_STORAGE_KEY)).toBe('diffusers');
  });
});

describe('the layer registry', () => {
  it('lists both layers, and only the ONNX one separates', () => {
    expect(listAiLayers().map((layer) => layer.id)).toEqual(['onnx-web', 'diffusers']);
    expect(onnxWebLayer.separates).toBe(true);
    expect(diffusersLayer.separates).toBe(false);
  });

  it('refuses an unknown layer instead of running the model on it', () => {
    // @ts-expect-error -- the point of the test is a value outside the union.
    expect(() => getAiLayer('transformers-js')).toThrow(/Unknown AI layer/);
  });
});

describe('the diffusers.js probe', () => {
  const gpu = { available: true, adapter: 'Test GPU' };

  it('reports the library has no pipeline for this model, and says why', async () => {
    const probe = await probeDiffusersLayer(BS_ROFORMER_SW_6STEM, {
      gpu,
      load: async () =>
        registry(
          {
            'ACE-Music/acestep-v15-xl-turbo-diffusers': {
              kind: 'pipeline',
              pipeline: 'AceStepPipeline',
            },
            'Qwen/Qwen-Image-2.1': { kind: 'pipeline', pipeline: 'QwenImage21Pipeline' },
          },
          false,
          'elicwhite/bs-roformer-sw-6stem-onnx is not a supported pipeline',
        ),
    });

    expect(probe.status).toBe('unavailable');
    expect(probe.device).toBe('webgpu');
    expect(probe.summary).toMatch(/no source-separation pipeline/);
    expect(probe.detail).toMatchObject({
      checkpoints: 2,
      audioCheckpoints: 'ACE-Music/acestep-v15-xl-turbo-diffusers',
      reportsModel: false,
      reason: 'elicwhite/bs-roformer-sw-6stem-onnx is not a supported pipeline',
      webgpu: true,
    });
  });

  it('names the missing GPU when there is none, because the library has no WASM fallback', async () => {
    const probe = await probeDiffusersLayer(BS_ROFORMER_SW_6STEM, {
      gpu: { available: false, adapter: null },
      load: async () => registry({}, false, 'not a supported pipeline'),
    });

    expect(probe.status).toBe('unavailable');
    expect(probe.device).toBeNull();
    expect(probe.summary).toMatch(/needs WebGPU/);
  });

  it('reports a package that will not load rather than throwing', async () => {
    const probe = await probeDiffusersLayer(BS_ROFORMER_SW_6STEM, {
      gpu,
      load: async () => {
        throw new Error('Failed to fetch dynamically imported module');
      },
    });

    expect(probe.status).toBe('unavailable');
    expect(probe.summary).toMatch(/did not load/);
    expect(probe.detail.reason).toMatch(/Failed to fetch/);
  });

  it('believes the library when it says it can run the model', async () => {
    // Unreachable with today's registry. A probe that assumes its own answer
    // is not a probe, so the branch is exercised rather than trusted.
    const probe = await probeDiffusersLayer(BS_ROFORMER_SW_6STEM, {
      gpu,
      load: async () => registry({}, true),
    });

    expect(probe.status).toBe('ready');
  });

  it('carries its finding in the error the pipeline throws', () => {
    const error = new AiLayerUnavailableError({
      id: 'diffusers',
      label: 'diffusers.js',
      status: 'unavailable',
      device: 'webgpu',
      summary: 'No source-separation pipeline.',
      detail: {},
    });

    expect(error.name).toBe('AiLayerUnavailableError');
    expect(error.message).toBe('No source-separation pipeline.');
    expect(error.probe.id).toBe('diffusers');
  });
});
