import { defineConfig, loadEnv, type Plugin, type ResolvedConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { CONTENT_PAGES } from './src/content/pages';
import { renderContentPage } from './src/content/render';
import {
  AGENTPROSE_DIR,
  AGENTPROSE_FILES,
  AGENTPROSE_VERSION,
  buildAgentproseIndex,
  buildAtomFeed,
} from './src/content/agentprose';
import { dirname, join } from 'node:path';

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
 * The pages carry no ads. They share an origin with the app, so a third-party
 * ad script on them could read the app's origin-private file system, saved
 * stems and original recordings included. The build refuses the old
 * CONTENT_ADS_* switches rather than silently ignoring them; ads would need a
 * separate origin (docs/monetization/adsense.md).
 */
function contentPages(): Plugin {
  const render = (path: string): string | null => {
    const page = CONTENT_PAGES.find((p) => p.path === path || p.path === `${path}/`);
    return page ? renderContentPage(page, CONTENT_PAGES) : null;
  };
  return {
    name: 'stemina:content-pages',
    configResolved(resolved) {
      const env = loadEnv(resolved.mode, resolved.root, 'CONTENT_ADS_');
      const set = Object.keys(env).filter((key) => env[key]?.trim());
      if (set.length > 0) {
        throw new Error(
          `${set.join(', ')} is set, but ads cannot be served on the app's origin: a third-party script there could read saved stems from origin-private storage. Unset it; see docs/monetization/adsense.md.`,
        );
      }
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
          source: renderContentPage(page, CONTENT_PAGES),
        });
      }
    },
  };
}

/**
 * What AI agents and the agentprose Cloud crawler read (src/content/agentprose.ts):
 *
 * - `/agentprose.json`: the site index, every guide page plus the app's own
 *   description (llms.txt) with full Markdown inline. Cloud reads it before
 *   feeds and the sitemap, so the guides are indexed whole rather than guessed
 *   at from HTML.
 * - `/feed.xml`: an Atom feed of the guide pages.
 * - `/vendor/agentprose/<version>/`: the agentprose script itself, copied from
 *   the pinned devDependency so the guide pages load no cross-origin script.
 */
function agentprose(): Plugin {
  let root = process.cwd();
  const dist = () =>
    join(dirname(require.resolve('agentprose/package.json', { paths: [root] })), 'dist');
  const homeMarkdown = () => readFileSync(join(root, 'public', 'llms.txt'), 'utf8');
  const homeUpdated = () => {
    const sitemap = readFileSync(join(root, 'public', 'sitemap.xml'), 'utf8');
    return (
      /<loc>https:\/\/stemina\.bpmtech\.no\/<\/loc>\s*<lastmod>([\d-]+)<\/lastmod>/.exec(
        sitemap,
      )?.[1] ?? '2026-07-31'
    );
  };
  const index = () =>
    `${JSON.stringify(buildAgentproseIndex(CONTENT_PAGES, { markdown: homeMarkdown(), updated: homeUpdated() }), null, 2)}\n`;
  return {
    name: 'stemina:agentprose',
    configResolved(resolved) {
      root = resolved.root;
      const installed = (
        JSON.parse(readFileSync(join(dist(), '..', 'package.json'), 'utf8')) as { version: string }
      ).version;
      if (installed !== AGENTPROSE_VERSION) {
        throw new Error(
          `agentprose ${installed} is installed but package.json pins ${AGENTPROSE_VERSION}. ` +
            'Run `npm install` (or `npm run agentprose:update`) so node_modules matches the pin.',
        );
      }
    },
    configureServer(server) {
      const prefix = `/${AGENTPROSE_DIR}/`;
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0] ?? '';
        if (url === '/agentprose.json') {
          res.setHeader('Content-Type', 'application/json');
          return res.end(index());
        }
        if (url === '/feed.xml') {
          res.setHeader('Content-Type', 'application/atom+xml; charset=utf-8');
          return res.end(buildAtomFeed(CONTENT_PAGES));
        }
        const name = url.startsWith(prefix) ? url.slice(prefix.length) : '';
        if (!(AGENTPROSE_FILES as readonly string[]).includes(name)) return next();
        res.setHeader('Content-Type', 'text/javascript');
        res.end(readFileSync(join(dist(), name)));
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'agentprose.json', source: index() });
      this.emitFile({ type: 'asset', fileName: 'feed.xml', source: buildAtomFeed(CONTENT_PAGES) });
      for (const name of AGENTPROSE_FILES) {
        this.emitFile({
          type: 'asset',
          fileName: `${AGENTPROSE_DIR}/${name}`,
          source: readFileSync(join(dist(), name)),
        });
      }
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
  plugins: [react(), ortRuntimeAssets(), contentPages(), agentprose()],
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
