import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * The failure this file exists for.
 *
 * `InferenceSession.create()` is not guaranteed to settle. When ONNX Runtime's
 * WebAssembly thread pool fails to start — which happened here because a
 * bundler inlined the runtime into the engine worker, so Emscripten spawned
 * pthreads from the application instead of from itself — creation waits on
 * workers that never report ready. Nothing throws, no CPU is used, the GPU is
 * idle and healthy, and the app says "starting" for as long as it is left
 * open. A user reported twenty-five minutes.
 *
 * A backend that has stopped answering has to be indistinguishable, to the
 * caller, from a backend that has failed. That is what these tests pin.
 */

const create = vi.fn();

vi.mock('onnxruntime-web', () => ({
  env: { versions: { web: '1.27.0' }, wasm: {}, webgpu: {} },
  InferenceSession: {
    get create() {
      return create;
    },
  },
}));

const { createSession, SessionCreationError } = await import('../src/runtime/session');
const { BS_ROFORMER_SW_6STEM } = await import('../src/registry');
const { env } = await import('onnxruntime-web');

function fakeSession() {
  return {
    inputNames: ['spec_real', 'spec_imag'],
    outputNames: ['out_spec_real', 'out_spec_imag'],
    run: vi.fn(),
    release: vi.fn(async () => undefined),
  };
}

const weights = new Uint8Array(8);

const fakeAdapter = { features: new Set<string>(), limits: {}, info: {} };

beforeEach(() => {
  create.mockReset();
  env.webgpu.powerPreference = undefined;
  // WebGPU has to look present — API and an adapter — or the backend is
  // skipped before it can hang.
  Object.defineProperty(globalThis, 'navigator', {
    value: { gpu: { requestAdapter: async () => fakeAdapter } },
    configurable: true,
    writable: true,
  });
});

describe('a browser with the WebGPU API but no adapter', () => {
  it('goes straight to WebAssembly without asking the runtime to try WebGPU', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: { gpu: { requestAdapter: async () => null } },
      configurable: true,
      writable: true,
    });
    const fallbacks: string[] = [];
    create.mockImplementation(async () => fakeSession());

    const session = await createSession(weights, BS_ROFORMER_SW_6STEM, {
      device: 'auto',
      numThreads: 4,
      onFallback: (event) => fallbacks.push(`${event.from}->${event.to}:${event.reason}`),
    });

    expect(session.device).toBe('wasm');
    expect(fallbacks).toEqual(['webgpu->wasm:unsupported']);
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('WebGPU adapter preference', () => {
  it('asks ONNX Runtime for a high-performance adapter before creating the session', async () => {
    create.mockImplementation(() => {
      expect(env.webgpu.powerPreference).toBe('high-performance');
      return Promise.resolve(fakeSession());
    });

    const session = await createSession(weights, BS_ROFORMER_SW_6STEM, {
      device: 'webgpu',
      numThreads: 4,
    });

    expect(session.device).toBe('webgpu');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('does not change the adapter preference for a WebAssembly session', async () => {
    create.mockImplementation(async () => fakeSession());

    const session = await createSession(weights, BS_ROFORMER_SW_6STEM, {
      device: 'wasm',
      numThreads: 4,
    });

    expect(session.device).toBe('wasm');
    expect(env.webgpu.powerPreference).toBeUndefined();
  });
});

describe('a backend that never answers', () => {
  it('is abandoned for the next one instead of waiting forever', async () => {
    const fallbacks: string[] = [];
    create
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockImplementationOnce(async () => fakeSession());

    const session = await createSession(weights, BS_ROFORMER_SW_6STEM, {
      device: 'auto',
      numThreads: 4,
      createTimeoutMs: 40,
      onFallback: (event) => fallbacks.push(`${event.from}->${event.to}:${event.reason}`),
    });

    expect(session.device).toBe('wasm');
    expect(fallbacks).toEqual(['webgpu->wasm:session-creation-failed']);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('says it stopped responding, rather than reporting nothing', async () => {
    create.mockImplementation(() => new Promise(() => {}));

    await expect(
      createSession(weights, BS_ROFORMER_SW_6STEM, {
        device: 'webgpu',
        numThreads: 4,
        createTimeoutMs: 40,
      }),
    ).rejects.toBeInstanceOf(SessionCreationError);
  });

  it('reports the timeout in words a bug report can carry', async () => {
    create.mockImplementation(() => new Promise(() => {}));
    const said: string[] = [];

    await createSession(weights, BS_ROFORMER_SW_6STEM, {
      device: 'webgpu',
      numThreads: 4,
      createTimeoutMs: 40,
      onDiagnostic: (entry) =>
        said.push(`${entry.level}:${entry.message} ${JSON.stringify(entry.data ?? {})}`),
    }).catch(() => undefined);

    expect(said.join('\n')).toContain('stopped responding entirely');
  });

  it('does not hold a timer open once creation succeeds', async () => {
    create.mockImplementation(async () => fakeSession());
    const session = await createSession(weights, BS_ROFORMER_SW_6STEM, {
      device: 'wasm',
      numThreads: 4,
      createTimeoutMs: 40,
    });

    // If the deadline timer outlived the call, waiting past it would produce an
    // unhandled rejection and fail the run.
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(session.device).toBe('wasm');
  });
});
