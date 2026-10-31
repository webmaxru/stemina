import { readFile, stat } from 'node:fs/promises';
import { globSync, existsSync } from 'node:fs';

/**
 * Guard the things a build can lose without failing.
 *
 * Cross-origin isolation is what lets ONNX Runtime use more than one core, and
 * it is configured in a JSON file that no compiler reads. Losing a key there
 * halves throughput on every visitor's machine and produces no error anywhere.
 *
 * The runtime's Emscripten glue and its WebAssembly binary must be served as
 * their own files. ORT starts its thread pool with
 * `new Worker(new URL(import.meta.url), { type: 'module' })`, so if a bundler
 * inlines the glue into the engine worker, `import.meta.url` becomes that
 * worker: every pthread re-executes the application instead of the runtime,
 * none reports ready, and `InferenceSession.create()` never settles. No error,
 * no CPU use, no clue — the app just says it is starting, forever. This
 * repository shipped exactly that bug, and only a check on the built output
 * can stop it returning, because every source file still reads correctly.
 *
 * The discovery files are here for a related reason. Static Web Apps answers
 * every path not listed in `navigationFallback.exclude` with `index.html` and
 * a 200, so a missing exclusion does not 404 — it serves an HTML page to a
 * crawler asking for `robots.txt`, and looks fine in a browser. Status codes
 * prove nothing on this host; the file has to be checked for existence and
 * for being excluded.
 */

const REQUIRED_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

/** Emscripten's pthread bootstrap, which belongs to ORT's own module alone. */
const PTHREAD_SPAWN = /new URL\(import\.meta\.url\)/;

/** Root files a crawler or an agent will ask for, and the glob that saves each. */
const DISCOVERY_FILES = {
  'robots.txt': '/*.txt',
  'sitemap.xml': '/*.xml',
  'llms.txt': '/*.txt',
  'site.webmanifest': '/*.webmanifest',
  'favicon.svg': '/*.svg',
  'favicon.ico': '/*.ico',
  'apple-touch-icon.png': '/*.png',
  'icon-192.png': '/*.png',
  'icon-512.png': '/*.png',
  'icon-maskable-512.png': '/*.png',
  'og-cover.png': '/*.png',
  'agentprose.json': '/*.json',
  'feed.xml': '/*.xml',
};

/** Tags that decide how the page is titled, linked and previewed. */
const REQUIRED_HEAD = [
  ['canonical link', /<link[^>]+rel="canonical"[^>]+href="https:\/\/[^"]+"/],
  ['robots meta', /<meta[^>]+name="robots"/],
  ['og:title', /<meta[^>]+property="og:title"/],
  ['og:image', /<meta[^>]+property="og:image"[^>]+content="https:\/\/[^"]+"/],
  ['twitter:card', /<meta[^>]+name="twitter:card"/],
  ['manifest link', /<link[^>]+rel="manifest"/],
  ['JSON-LD block', /<script type="application\/ld\+json">/],
];

const failures = [];
const notes = [];

const config = JSON.parse(await readFile('dist/staticwebapp.config.json', 'utf8'));
const headers = config.globalHeaders ?? {};

for (const [key, value] of Object.entries(REQUIRED_HEADERS)) {
  if (headers[key] !== value) {
    failures.push(`staticwebapp.config.json: expected ${key}: ${value}, found ${headers[key]}`);
  }
}

if (!(config.navigationFallback?.exclude ?? []).includes('/ort/*')) {
  failures.push('staticwebapp.config.json: /ort/* must be excluded from the SPA fallback');
}

const html = await readFile('dist/index.html', 'utf8');
if (!html.includes('/assets/')) {
  failures.push('index.html does not reference any hashed asset');
}

for (const [label, pattern] of REQUIRED_HEAD) {
  if (!pattern.test(html)) failures.push(`index.html is missing its ${label}`);
}

const jsonLd = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
if (jsonLd) {
  try {
    JSON.parse(jsonLd);
    notes.push('JSON-LD parses');
  } catch (error) {
    failures.push(`index.html JSON-LD is not valid JSON: ${error.message}`);
  }
}

const excluded = config.navigationFallback?.exclude ?? [];
for (const [file, glob] of Object.entries(DISCOVERY_FILES)) {
  if (!existsSync(`dist/${file}`)) {
    failures.push(`dist/${file} is missing: crawlers and link previews will get index.html`);
  } else if (!excluded.includes(glob)) {
    failures.push(
      `staticwebapp.config.json: ${glob} is not excluded from the SPA fallback, so ` +
        `/${file} would be served as index.html with a 200`,
    );
  }
}
notes.push(`${Object.keys(DISCOVERY_FILES).length} discovery files present and fallback-excluded`);

/**
 * The talk deck is plain static files under `public/talk/`, with no build step
 * and no bundler to notice when one goes missing. Its fonts are self-hosted for
 * the same reason the app's are: COEP blocks a font CDN outright. And the same
 * fallback trap applies — without `/talk/*` in the exclusion list, every one of
 * these paths would be answered with `index.html` and a 200.
 */
const TALK_FILES = [
  'talk/index.html',
  'talk/deck.css',
  'talk/deck.js',
  'talk/fonts/saira-condensed-700.woff2',
  'talk/fonts/plex-sans-400.woff2',
  'talk/fonts/plex-mono-400.woff2',
  'talk/fonts/plex-mono-500.woff2',
];

if (!excluded.includes('/talk/*')) {
  failures.push(
    'staticwebapp.config.json: /talk/* is not excluded from the SPA fallback, so the ' +
      'deck and its fonts would each be served as index.html with a 200',
  );
}
const missingTalk = TALK_FILES.filter((file) => !existsSync(`dist/${file}`));
if (missingTalk.length > 0) {
  failures.push(`talk deck is incomplete in dist/: missing ${missingTalk.join(', ')}`);
} else {
  const deck = await readFile('dist/talk/index.html', 'utf8');
  if (/https:\/\/fonts\.googleapis\.com|https:\/\/fonts\.gstatic\.com/.test(deck)) {
    failures.push('talk/index.html loads fonts from a CDN, which COEP: require-corp blocks');
  }
  if (/<script[^>]+type="module"/.test(deck)) {
    failures.push('talk/index.html uses an ES module, which will not open over file://');
  }
  notes.push(`talk deck present (${TALK_FILES.length} files, fonts self-hosted)`);
}

/**
 * The guide pages are plain HTML written by the `stemina:content-pages` plugin.
 * Each must reach dist/, be fallback-excluded (so a typo under it 404s rather
 * than serving the app), carry a trailing-slash canonical, be listed in the
 * sitemap, and load nothing from another origin.
 *
 * There is no "ads on" mode to allow for. The pages share an origin with the
 * app, so a third-party script on them could read the app's origin-private
 * storage — saved stems and original recordings. This reads the emitted build,
 * never the shell environment, so it judges what will actually be deployed
 * whatever `.env.*` file or variable produced it.
 */
const CONTENT_PAGES = ['/how-to-separate-vocals/', '/stem-splitter-online-free/', '/faq/'];
const sitemap = existsSync('dist/sitemap.xml') ? await readFile('dist/sitemap.xml', 'utf8') : '';
for (const path of CONTENT_PAGES) {
  const file = `dist${path}index.html`;
  if (!existsSync(file)) {
    failures.push(`${file} is missing: the guide page was not prerendered`);
    continue;
  }
  const page = await readFile(file, 'utf8');
  if (!page.includes(`<link rel="canonical" href="https://stemina.bpmtech.no${path}">`)) {
    failures.push(`${file} has no trailing-slash canonical for ${path}`);
  }
  if (!excluded.includes(`${path}*`)) {
    failures.push(`staticwebapp.config.json: ${path}* is not excluded from the SPA fallback`);
  }
  if (!sitemap.includes(`<loc>https://stemina.bpmtech.no${path}</loc>`)) {
    failures.push(`sitemap.xml does not list ${path}`);
  }
  const external = [
    ...page.matchAll(/<(?:script|link|img|iframe)\b[^>]*(?:src|href)="(https?:)?\/\/[^"]+"/g),
  ]
    .map((m) => m[0])
    .filter((tag) => !/rel="canonical"/.test(tag));
  if (external.length > 0) {
    failures.push(`${file} loads a cross-origin resource on the app's origin: ${external[0]}`);
  }
  if (/adsbygoogle|googlesyndication|doubleclick/.test(page)) {
    failures.push(`${file} contains ad code, which could read saved stems on this origin`);
  }
}
// No route may override the isolation headers: a blanked COOP/COEP on a path
// was how ads were once let onto this origin.
for (const route of config.routes ?? []) {
  const overridden = Object.keys(route.headers ?? {}).filter((name) =>
    /^cross-origin-(opener|embedder)-policy$/i.test(name),
  );
  if (overridden.length > 0) {
    failures.push(
      `staticwebapp.config.json: route ${route.route} overrides ${overridden.join(', ')}`,
    );
  }
}
notes.push(
  `${CONTENT_PAGES.length} guide pages prerendered, canonical, in the sitemap, same-origin only`,
);

/**
 * agentprose (ADR-0007): the guide pages carry exactly one agentprose script,
 * served from this origin out of the pinned devDependency; the app carries
 * none, because ADR-0005 promises the model download is its only request.
 * `/agentprose.json` is what the agentprose Cloud crawler reads first, so it
 * must parse and list every guide page with its Markdown.
 */
if (/agentprose/i.test(html)) {
  failures.push('index.html mentions agentprose: the app itself must stay script-free (ADR-0005)');
}
if (!excluded.includes('/vendor/*')) {
  failures.push('staticwebapp.config.json: /vendor/* is not excluded from the SPA fallback');
}
const agentproseSrcs = new Set();
for (const path of CONTENT_PAGES) {
  const file = `dist${path}index.html`;
  if (!existsSync(file)) continue;
  const tags =
    (await readFile(file, 'utf8')).match(/<script[^>]+agentprose[^>]*><\/script>/g) ?? [];
  if (tags.length !== 1) {
    failures.push(`${file} has ${tags.length} agentprose script tags, expected exactly one`);
    continue;
  }
  const src = /src="(\/vendor\/agentprose\/[^"]+)"/.exec(tags[0])?.[1];
  if (!src) failures.push(`${file}: the agentprose script is not served from /vendor/agentprose/`);
  else agentproseSrcs.add(src);
  if (!/data-key="pk_[A-Za-z0-9_-]+"/.test(tags[0]) || !/\bdefer\b/.test(tags[0])) {
    failures.push(`${file}: the agentprose script needs its data-key and defer`);
  }
  // From 0.1.1 agentprose injects the MCP-B polyfill from jsDelivr unless told
  // not to; that would be a cross-origin script added at runtime, out of sight of
  // the check above. Off, or a same-origin copy, are the only acceptable values.
  const polyfill = /data-polyfill="([^"]*)"/.exec(tags[0])?.[1];
  if (polyfill !== 'false' && !/^\/(?!\/)/.test(polyfill ?? '')) {
    failures.push(
      `${file}: the agentprose script needs data-polyfill="false" (or a same-origin path), ` +
        'otherwise it loads the WebMCP polyfill from a CDN onto the app origin',
    );
  }
}
for (const src of agentproseSrcs) {
  for (const name of [src, src.replace(/agentprose\.min\.js$/, 'agentprose.index.min.js')]) {
    if (!existsSync(`dist${name}`))
      failures.push(`dist${name} is missing: the guide pages would 404 it`);
  }
}
if (existsSync('dist/agentprose.json')) {
  try {
    const index = JSON.parse(await readFile('dist/agentprose.json', 'utf8'));
    const urls = (index.posts ?? []).map((post) => post.url);
    for (const path of CONTENT_PAGES) {
      if (!urls.includes(`https://stemina.bpmtech.no${path}`)) {
        failures.push(`agentprose.json does not list ${path}`);
      }
    }
    const bad = (index.posts ?? []).filter(
      (post) =>
        !post.title ||
        !post.markdown ||
        !String(post.url).startsWith('https://stemina.bpmtech.no/'),
    );
    if (bad.length > 0)
      failures.push(
        `agentprose.json has ${bad.length} post(s) without title, Markdown or a same-origin URL`,
      );
    notes.push(
      `agentprose.json lists ${urls.length} posts; guide pages load agentprose from this origin only`,
    );
  } catch (error) {
    failures.push(`agentprose.json is not valid JSON: ${error.message}`);
  }
}

/**
 * The service worker (ADR-0008). `/sw.js` must be a real file, never the SPA
 * fallback (a worker script answered with index.html fails to install, and an
 * installed worker that suddenly gets HTML stops updating). It must be served
 * `no-cache` so a new version is found on the next visit. Its precache must
 * hold the app shell and every guide page, and must not hold the model or
 * ORT's 27 MB WebAssembly: the weights live in OPFS (offlibrary), and the
 * runtime is cached on first use.
 */
if (!existsSync('dist/sw.js')) {
  failures.push('dist/sw.js is missing: the app would not open offline');
} else {
  const sw = await readFile('dist/sw.js', 'utf8');
  if (!excluded.includes('/sw.js')) {
    failures.push('staticwebapp.config.json: /sw.js is not excluded from the SPA fallback');
  }
  const swRoute = (config.routes ?? []).find((route) => route.route === '/sw.js');
  if (!/no-cache|max-age=0/.test(swRoute?.headers?.['Cache-Control'] ?? '')) {
    failures.push('staticwebapp.config.json: /sw.js needs Cache-Control: no-cache');
  }
  if (/VITE_SW=off/.test(sw)) {
    notes.push('service worker switched off (VITE_SW=off): dist/sw.js unregisters itself');
  } else {
    const precached = [...sw.matchAll(/"url":"([^"]+)"/g)].map((m) => m[1]);
    const want = ['index.html', ...CONTENT_PAGES.map((path) => `${path.slice(1)}index.html`)];
    const missing = want.filter((url) => !precached.includes(url));
    if (missing.length > 0) failures.push(`sw.js does not precache ${missing.join(', ')}`);
    const forbidden = precached.filter((url) => /\.onnx$|^ort\/|\.map$/.test(url));
    if (forbidden.length > 0) failures.push(`sw.js precaches ${forbidden.join(', ')}`);
    if (/huggingface/.test(sw))
      failures.push('sw.js mentions huggingface: the model must not enter Cache Storage');
    notes.push(`service worker precaches ${precached.length} files (shell, guides, fonts, icons)`);
  }
}

const manifest = existsSync('dist/site.webmanifest')
  ? JSON.parse(await readFile('dist/site.webmanifest', 'utf8'))
  : {};
for (const icon of manifest.icons ?? []) {
  if (!existsSync(`dist${icon.src}`)) {
    failures.push(`site.webmanifest points at ${icon.src}, which is not in dist/`);
  }
}

if (
  existsSync('dist/robots.txt') &&
  !(await readFile('dist/robots.txt', 'utf8')).includes('Sitemap: https://')
) {
  failures.push('robots.txt has no absolute Sitemap: line');
}

const glue = globSync('dist/ort/*/ort-wasm-simd-threaded.jsep.mjs');
const binary = globSync('dist/ort/*/ort-wasm-simd-threaded.jsep.wasm');

if (glue.length === 0) {
  failures.push('no ONNX Runtime glue emitted into dist/ort/<version>/');
} else {
  notes.push(`runtime glue served separately (${glue[0].replace(/\\/g, '/')})`);
}

if (binary.length === 0) {
  failures.push('no ONNX Runtime .wasm emitted into dist/ort/<version>/');
} else {
  const { size } = await stat(binary[0]);
  if (size < 5_000_000) {
    failures.push(`${binary[0]} is ${size} bytes, far smaller than an ORT build`);
  } else {
    notes.push(`runtime binary emitted (${(size / 1e6).toFixed(1)} MB)`);
  }
}

if (globSync('dist/assets/*.wasm').length > 0) {
  failures.push(
    'a .wasm was bundled into dist/assets: the runtime has been inlined again, ' +
      'which deadlocks session creation on any thread count above one',
  );
}

for (const file of globSync('dist/assets/*worker*.js')) {
  const source = await readFile(file, 'utf8');
  if (PTHREAD_SPAWN.test(source)) {
    failures.push(
      `${file.replace(/\\/g, '/')} contains ORT's pthread bootstrap: the runtime has been ` +
        'inlined into an application worker, which makes session creation hang forever',
    );
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`✗ ${failure}`);
  process.exit(1);
}

console.log('✓ cross-origin isolation headers present');
for (const note of notes) console.log(`✓ ${note}`);
console.log('✓ ONNX Runtime is not inlined into any application worker');
