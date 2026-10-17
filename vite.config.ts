import { defineConfig, loadEnv, type Plugin, type ResolvedConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { CONTENT_PAGES } from './src/content/pages';
import { contentAdsFromEnv, renderContentPage } from './src/content/render';
import { dirname, join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
// `onnxruntime-web/package.json` is not an exported subpath, so the package is
// located through its own entry point instead.
const ortDist = dirname(require.resolve('onnxruntime-web'));
const ortVersion = (
  JSON.parse(readFileSync(join(ortDist, '..', 'package.json'), 'utf8')) as { version: string }
).version;

/**
 * Where ORT's own runtime files are served from.
 *
 * Version-stamped so a cached binary can never be paired with a different
 * build of the JavaScript that drives it — the exact skew that made an earlier
 * attempt at self-hosting unsafe. `ortEnv.ts` derives the same path at runtime
 * from `ort.env.versions.web`, so the two cannot drift.
 */
const ORT_ASSET_DIR = `ort/${ortVersion}`;

/**
 * ORT's Emscripten glue and its WebAssembly binary, kept OUT of our bundle.
 *
 * This is not an optimisation. ORT starts its WASM worker pool with
 * `new Worker(new URL(import.meta.url), { type: 'module' })`. If the runtime
 * has been inlined into one of our chunks, `import.meta.url` is *our* worker,
 * so every pthread re-executes the application worker instead of the
 * Emscripten glue, none of them ever reports ready, and
 * `InferenceSession.create()` waits on them forever — no error, no CPU, no
 * clue. Keeping the glue in its own file makes `import.meta.url` point at
 * ORT, which is what Emscripten requires.
 *
 * Paired with the `onnxruntime-web-use-extern-wasm` resolve condition below,
 * which selects the ORT entry point that loads these files instead of
 * embedding them.
 */
const ORT_RUNTIME_FILES = ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'];

function ortRuntimeAssets(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'stemina:ort-runtime-assets',
    configResolved(resolved) {
      config = resolved;
    },
    configureServer(server) {
      const prefix = `/${ORT_ASSET_DIR}/`;
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0];
        if (!url.startsWith(prefix)) return next();
        const name = url.slice(prefix.length);
        if (!ORT_RUNTIME_FILES.includes(name)) return next();
        res.setHeader(
          'Content-Type',
          name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
        );
        res.end(readFileSync(join(ortDist, name)));
      });
    },
    writeBundle() {
      const target = join(config.root, config.build.outDir, ORT_ASSET_DIR);
      mkdirSync(target, { recursive: true });
      for (const name of ORT_RUNTIME_FILES) {
        const to = join(target, name);
        if (!existsSync(to)) copyFileSync(join(ortDist, name), to);
      }
    },
  };
}

/**
 * The guide pages (/how-to-separate-vocals/, /stem-splitter-online-free/,
 * /faq/) are plain HTML, rendered here from `src/content/pages.ts` and written
 * into `dist/<path>/index.html`. Static Web Apps serves a deployed file before
 * it considers the SPA fallback, and with `trailingSlash: "auto"` it redirects
 * `/faq` to `/faq/`, which is why every canonical ends in a slash.
 *
 * Optional ads (see docs/monetization/adsense.md): only when CONTENT_ADS_CLIENT
 * and CONTENT_ADS_SLOT are set at build time, only on these pages, and then
 * these routes drop COOP/COEP so Google's ad frames can load. The app's own
 * route keeps cross-origin isolation either way.
 */
function contentPages(): Plugin {
  let config: ResolvedConfig;
  let ads: ReturnType<typeof contentAdsFromEnv> = null;
  const render = (path: string): string | null => {
    const page = CONTENT_PAGES.find((p) => p.path === path || p.path === `${path}/`);
    return page ? renderContentPage(page, CONTENT_PAGES, ads) : null;
  };
  return {
    name: 'stemina:content-pages',
    configResolved(resolved) {
      config = resolved;
      ads = contentAdsFromEnv(loadEnv(resolved.mode, resolved.root, 'CONTENT_ADS_'));
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0];
        const html = render(url.replace(/index\.html$/, ''));
        if (html === null) return next();
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(html);
      });
    },
    generateBundle() {
      for (const page of CONTENT_PAGES) {
        this.emitFile({
          type: 'asset',
          fileName: `${page.path.slice(1)}index.html`,
          source: renderContentPage(page, CONTENT_PAGES, ads),
        });
      }
    },
    closeBundle() {
      if (!ads || config.command !== 'build') return;
      const file = resolve(config.root, config.build.outDir, 'staticwebapp.config.json');
      if (!existsSync(file)) return;
      const swa = JSON.parse(readFileSync(file, 'utf8')) as { routes?: unknown[] };
      const relaxed = CONTENT_PAGES.map((page) => ({
        route: `${page.path}*`,
        headers: { 'Cross-Origin-Embedder-Policy': '', 'Cross-Origin-Opener-Policy': '' },
      }));
      swa.routes = [...relaxed, ...(swa.routes ?? [])];
      writeFileSync(file, `${JSON.stringify(swa, null, 2)}\n`);
    },
  };
}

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
  plugins: [react(), ortRuntimeAssets(), contentPages()],
  server: { headers: crossOriginIsolationHeaders },
  preview: { headers: crossOriginIsolationHeaders },
  worker: { format: 'es' },
  resolve: {
    // Selects `ort.min.mjs`, which loads the Emscripten glue as a separate
    // module, over `ort.bundle.min.mjs`, which embeds it. See the comment on
    // ORT_RUNTIME_FILES for why embedding it deadlocks session creation.
    // The remaining entries are Vite's own client defaults, which listing
    // `conditions` at all would otherwise discard.
    conditions: ['onnxruntime-web-use-extern-wasm', 'module', 'browser', 'development|production'],
  },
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
