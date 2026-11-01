/* global URL, process, console */
/**
 * Two deployments of the same production build, for the update tests
 * (tests/e2e/update.spec.ts). Serves `dist/` the way Static Web Apps does
 * (COOP/COEP on every response, `/sw.js` no-cache, guide directories, the SPA
 * fallback) and switches between two "builds" on request:
 *
 *   build A   dist/ as built, with <meta name="stemina-build" content="A">
 *   build B   the same, content="B"; /sw.js carries index.html's new revision,
 *             exactly as a real rebuild with a changed page would
 *
 *   /__build?set=a|b   switch (answers the current build)
 *   /__build           the current build
 *   /__log             page and /sw.js requests since the last switch
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, join, normalize } from 'node:path';

const ROOT = join(process.cwd(), 'dist');
const PORT = Number(process.env.BUILD_SERVER_PORT || 4174);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
};

let build = 'a';
let log = [];

function indexHtml(which) {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  return html.replace(
    '<head>',
    `<head><meta name="stemina-build" content="${which.toUpperCase()}">`,
  );
}

function revisionOf(text) {
  return createHash('md5').update(text).digest('hex');
}

/** /sw.js with index.html's precache revision matching the page this build serves. */
function swJs(which) {
  const sw = readFileSync(join(ROOT, 'sw.js'), 'utf8');
  const revision = revisionOf(indexHtml(which));
  const swapped = sw
    .replace(
      /(\{\s*"?url"?\s*:\s*"index\.html"\s*,\s*"?revision"?\s*:\s*")[0-9a-f]+(")/,
      `$1${revision}$2`,
    )
    .replace(
      /(\{\s*"?revision"?\s*:\s*")[0-9a-f]+("\s*,\s*"?url"?\s*:\s*"index\.html")/,
      `$1${revision}$2`,
    );
  if (swapped === sw) throw new Error('index.html is not in the precache manifest of dist/sw.js');
  return swapped;
}

function send(res, status, body, type, extra = {}) {
  res.writeHead(status, {
    'Content-Type': type,
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cache-Control': 'no-cache',
    ...extra,
  });
  res.end(body);
}

createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  const path = decodeURIComponent(url.pathname);
  if (path === '/__build') {
    const set = url.searchParams.get('set');
    if (set === 'a' || set === 'b') {
      build = set;
      log = [];
    }
    return send(res, 200, build, 'text/plain');
  }
  if (path === '/__log') return send(res, 200, JSON.stringify(log), 'application/json');

  if (path === '/sw.js') {
    log.push({ path, build, at: Date.now() });
    return send(res, 200, swJs(build), 'text/javascript', { 'Service-Worker-Allowed': '/' });
  }
  if (path === '/' || path === '/index.html') {
    log.push({ path, build, mode: req.headers['sec-fetch-mode'], at: Date.now() });
    return send(res, 200, indexHtml(build), TYPES['.html']);
  }

  const file = normalize(join(ROOT, path));
  if (!file.startsWith(ROOT)) return send(res, 403, 'forbidden', 'text/plain');
  if (existsSync(file) && statSync(file).isDirectory()) {
    if (!path.endsWith('/')) {
      return send(res, 301, '', 'text/plain', { Location: `${path}/${url.search}` });
    }
    const index = join(file, 'index.html');
    if (existsSync(index)) return send(res, 200, readFileSync(index), TYPES['.html']);
  }
  if (existsSync(file) && statSync(file).isFile()) {
    return send(res, 200, readFileSync(file), TYPES[extname(file)] ?? 'application/octet-stream');
  }
  if (!extname(path)) {
    log.push({ path, build, mode: req.headers['sec-fetch-mode'], at: Date.now() });
    return send(res, 200, indexHtml(build), TYPES['.html']); // the SPA fallback
  }
  return send(res, 404, 'not found', 'text/plain');
}).listen(PORT, '127.0.0.1', () => console.log(`build server on http://127.0.0.1:${PORT}`));
