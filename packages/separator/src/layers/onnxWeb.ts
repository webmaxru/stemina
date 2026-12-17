import { detectCapabilities } from '../capability';
import type { AiLayer } from './types';

/**
 * The layer the app ships with: ONNX Runtime Web, driven by the engine worker.
 *
 * Its probe is the capability report the app already collects, restated as one
 * layer's answer, so the two layers can be compared in the same panel without
 * one of them being described in different words than the rest of the app.
 */
export const onnxWebLayer: AiLayer = {
  id: 'onnx-web',
  label: 'ONNX Runtime Web',
  description:
    'The engine this app ships with: the graph runs on WebGPU, and on WebAssembly when the GPU cannot take it.',
  separates: true,

  async probe() {
    const report = await detectCapabilities();
    const device = report.preferredDevice;

    return {
      id: 'onnx-web',
      label: 'ONNX Runtime Web',
      status: report.usable ? 'ready' : 'unavailable',
      device,
      summary: report.usable
        ? `Runs this graph on ${device === 'webgpu' ? 'WebGPU' : 'WebAssembly'} here.`
        : report.summary,
      detail: {
        webgpu: report.webgpu.available,
        adapter: report.webgpu.adapterLabel,
        shaderF16: report.webgpu.f16,
        wasmSimd: report.wasm.simd,
        threads: report.wasm.suggestedThreads,
        crossOriginIsolated: report.wasm.crossOriginIsolated,
      },
    };
  },
};
