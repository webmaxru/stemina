import { createReadStream, statSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

/**
 * A static server for the lab.
 *
 * Serves cross-origin isolated (the runtime needs SharedArrayBuffer for
 * threads) and supports Range, because the point of the exercise is to measure
 * a resumable 336 MB download without paying for it more than once.
 */

const ROOT = process.argv[2] ?? process.cwd();
const PORT = Number(process.argv[3] ?? 8099);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  // Chrome refuses a stylesheet whose type is not text/css in standards mode,
  // whatever nosniff says, and the page then renders unstyled with no error.
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  // Kept in step with `mimeTypes` in public/staticwebapp.config.json, so
  // scripts/check-discovery.mjs means the same thing here as in production.
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let path = join(ROOT, normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, ''));
  // Directory -> index.html, and unknown paths -> index.html, because the app
  // under test is a single-page app served the same way in production.
  if (existsSync(path) && statSync(path).isDirectory()) path = join(path, 'index.html');
  if (!existsSync(path) && !extname(path)) path = join(ROOT, 'index.html');

  const headers = {
    // NO_COI=1 drops cross-origin isolation, which forces the app's capability
    // probe to report no threads. That is a way to test single-threaded ORT
    // without rebuilding the app.
    ...(process.env.NO_COI === '1'
      ? {}
      : {
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
        }),
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'ETag, Content-Length, Content-Range, Accept-Ranges',
    'Accept-Ranges': 'bytes',
  };

  if (!existsSync(path) || statSync(path).isDirectory()) {
    res.writeHead(404, headers);
    res.end('not found');
    return;
  }

  const size = statSync(path).size;
  const type = TYPES[extname(path)] ?? 'application/octet-stream';
  // A stable validator, so If-Range and resume can be exercised honestly.
  const etag = `"${size.toString(16)}-${Math.floor(statSync(path).mtimeMs).toString(16)}"`;

  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    const start = m && m[1] ? Number(m[1]) : 0;
    const end = m && m[2] ? Number(m[2]) : size - 1;
    if (start >= size) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      ...headers,
      ETag: etag,
      'Content-Type': type,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${size}`,
    });
    createReadStream(path, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, { ...headers, ETag: etag, 'Content-Type': type, 'Content-Length': size });
  createReadStream(path).pipe(res);
}).listen(PORT, () => console.log(`lab server on http://localhost:${PORT} serving ${ROOT}`));
