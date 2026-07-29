import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Cross-origin isolation is required for SharedArrayBuffer, which ONNX Runtime
 * Web needs for multi-threaded WASM. The dev server must mirror the headers
 * that `staticwebapp.config.json` sets in production, otherwise threading
 * silently differs between local and deployed builds.
 *
 * `require-corp` does not block the Hugging Face model download: the
 * cross-origin resource policy check only applies to `no-cors` requests, and
 * the HF CDN serves the weights with `Access-Control-Allow-Origin: *`.
 */
const crossOriginIsolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  plugins: [react()],
  server: { headers: crossOriginIsolationHeaders },
  preview: { headers: crossOriginIsolationHeaders },
  worker: { format: 'es' },
  optimizeDeps: {
    // ORT ships prebuilt ESM + wasm assets; esbuild pre-bundling mangles the
    // dynamic wasm/worker URL resolution.
    exclude: ['onnxruntime-web'],
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
});
