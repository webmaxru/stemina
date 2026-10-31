/* global Buffer, URL, setTimeout, process, console */
/**
 * A stand-in for Hugging Face, for the e2e tests: deterministic fake model
 * files, a 302 to a fresh "signed" URL on every request (as /resolve/ does),
 * Range + If-Range with a strong ETag, CORS, and a throttle so a test can
 * interrupt a download half-way.
 *
 *   /resolve/<name>-<bytes>.onnx        302 → /cdn/<name>-<bytes>.onnx?sig=…
 *   /cdn/<name>-<bytes>.onnx            the bytes (names containing "slow" are throttled)
 *   /cdn/<name>-<bytes>.onnx?…corrupt   (name containing "corrupt": one byte flipped)
 *   /__requests                          what was asked, for assertions
 *   /__reset                             forget the request log
 */
import { createServer as createHttpServer } from 'node:http';
import { createHash } from 'node:crypto';

export function fakeBytes(size, seed = 7) {
  const out = Buffer.alloc(size);
  let x = seed;
  for (let i = 0; i < size; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out[i] = x & 0xff;
  }
  return out;
}

export function sriOf(buf) {
  return `sha256-${createHash('sha256').update(buf).digest('base64')}`;
}

function parse(name) {
  const m = /^(.+)-(\d+)\.onnx$/.exec(name);
  return m ? { stem: m[1], size: Number(m[2]) } : null;
}

export function bytesFor(name) {
  const p = parse(name);
  if (!p) return null;
  const buf = fakeBytes(p.size);
  if (p.stem.includes('corrupt')) buf[Math.floor(p.size / 2)] ^= 0xff;
  return buf;
}

export async function startModelServer({ port = 0, chunk = 64 * 1024, delayMs = 20 } = {}) {
  const requests = [];
  const cache = new Map();
  const server = createHttpServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Range, If-Range',
      'Access-Control-Expose-Headers': 'ETag, Content-Range, Content-Length, Accept-Ranges',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      return res.end();
    }
    if (url.pathname === '/__requests') {
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(requests));
    }
    if (url.pathname === '/__reset') {
      requests.length = 0;
      res.writeHead(204, cors);
      return res.end();
    }
    requests.push({
      method: req.method,
      path: url.pathname,
      range: req.headers.range ?? null,
      ifRange: req.headers['if-range'] ?? null,
    });
    if (url.pathname.startsWith('/resolve/')) {
      const name = url.pathname.slice('/resolve/'.length);
      res.writeHead(302, {
        ...cors,
        Location: `/cdn/${name}?sig=${Math.random().toString(36).slice(2)}`,
      });
      return res.end();
    }
    if (!url.pathname.startsWith('/cdn/')) {
      res.writeHead(404, cors);
      return res.end();
    }
    const name = url.pathname.slice('/cdn/'.length);
    let buf = cache.get(name);
    if (!buf) {
      buf = bytesFor(name);
      if (buf) cache.set(name, buf);
    }
    if (!buf) {
      res.writeHead(404, cors);
      return res.end();
    }
    const etag = `"${createHash('sha1').update(name).digest('hex')}"`;
    let start = 0;
    let status = 200;
    const range = req.headers.range;
    const ifRange = req.headers['if-range'];
    if (range && (!ifRange || ifRange === etag)) {
      const m = /bytes=(\d+)-/.exec(range);
      if (m) {
        start = Number(m[1]);
        if (start >= buf.length) {
          res.writeHead(416, { ...cors, 'Content-Range': `bytes */${buf.length}` });
          return res.end();
        }
        status = 206;
      }
    }
    const headers = {
      ...cors,
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(buf.length - start),
      'Accept-Ranges': 'bytes',
      ETag: etag,
      'Cache-Control': 'no-store',
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${buf.length - 1}/${buf.length}`;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') return res.end();
    const slow = name.includes('slow');
    for (let pos = start; pos < buf.length; pos += chunk) {
      if (res.destroyed) return;
      res.write(buf.subarray(pos, Math.min(buf.length, pos + chunk)));
      if (slow) await new Promise((r) => setTimeout(r, delayMs));
    }
    res.end();
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, requests, close: () => new Promise((r) => server.close(r)) };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const port = Number(process.env.MODEL_SERVER_PORT || 4180);
  const s = await startModelServer({ port });
  console.log(`fake model server on ${s.origin}`);
}
