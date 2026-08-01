/**
 * Prove the discovery files are really being served, by looking at what comes
 * back rather than at the status code.
 *
 * Static Web Apps answers every path outside `navigationFallback.exclude` with
 * `index.html` and a **200**. A missing exclusion therefore does not 404: it
 * hands a crawler asking for `robots.txt` an HTML document, with a cheerful
 * status and a plausible length. This repository has already been caught by
 * that once, on the ONNX Runtime files. So every assertion here is on the body
 * and the content type, and a response that turns out to be the SPA shell is
 * reported as exactly that.
 *
 *   node scripts/check-discovery.mjs                        # the live origin
 *   ORIGIN=http://localhost:8100 node scripts/check-discovery.mjs
 */

const origin = (process.env.ORIGIN ?? 'https://stemina.bpmtech.no').replace(/\/$/, '');

const PNG = [0x89, 0x50, 0x4e, 0x47];
const ICO = [0x00, 0x00, 0x01, 0x00];

const startsWith = (bytes, magic) => magic.every((b, i) => bytes[i] === b);

/** Read a big-endian uint32, which is how PNG stores its dimensions. */
const u32 = (bytes, at) =>
  (bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3];

const checks = [
  {
    path: '/robots.txt',
    type: /^text\/plain/,
    verify: (text) => {
      if (!/^Sitemap: https:\/\//m.test(text)) return 'no absolute Sitemap: line';
      if (!/^User-agent: \*/m.test(text)) return 'no wildcard user-agent group';
      return null;
    },
  },
  {
    path: '/sitemap.xml',
    type: /xml/,
    verify: (text) => {
      if (!text.startsWith('<?xml')) return 'does not begin with an XML declaration';
      const locs = [...text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
      if (locs.length === 0) return 'contains no <loc>';
      const relative = locs.filter((l) => !l.startsWith('https://'));
      if (relative.length > 0) return `relative <loc>: ${relative.join(', ')}`;
      return null;
    },
  },
  {
    path: '/llms.txt',
    type: /^text\/plain/,
    verify: (text) => {
      if (!text.startsWith('# ')) return 'does not begin with an H1 as llms.txt requires';
      if (!/^> /m.test(text)) return 'has no summary blockquote';
      return null;
    },
  },
  {
    path: '/site.webmanifest',
    type: /manifest\+json|application\/json/,
    verify: (text) => {
      let manifest;
      try {
        manifest = JSON.parse(text);
      } catch (error) {
        return `not valid JSON: ${error.message}`;
      }
      if (!manifest.icons?.length) return 'declares no icons';
      if (!manifest.icons.some((i) => i.purpose === 'maskable')) return 'declares no maskable icon';
      return null;
    },
  },
  {
    path: '/favicon.svg',
    type: /image\/svg/,
    verify: (t) => (t.includes('<svg') ? null : 'not an SVG'),
  },
  {
    path: '/favicon.ico',
    type: /icon|image/,
    binary: (b) => (startsWith(b, ICO) ? null : 'not an ICO'),
  },
  {
    path: '/apple-touch-icon.png',
    type: /image\/png/,
    binary: (b) => (startsWith(b, PNG) ? null : 'not a PNG'),
  },
  {
    path: '/icon-192.png',
    type: /image\/png/,
    binary: (b) => (startsWith(b, PNG) ? null : 'not a PNG'),
  },
  {
    path: '/icon-512.png',
    type: /image\/png/,
    binary: (b) => (startsWith(b, PNG) ? null : 'not a PNG'),
  },
  {
    path: '/icon-maskable-512.png',
    type: /image\/png/,
    binary: (b) => (startsWith(b, PNG) ? null : 'not a PNG'),
  },
  {
    path: '/og-cover.png',
    type: /image\/png/,
    binary: (bytes) => {
      if (!startsWith(bytes, PNG)) return 'not a PNG';
      // IHDR is the first chunk: 8 bytes of signature, 4 length, 4 type, then
      // width and height. Social cards are rejected silently at the wrong size.
      const [width, height] = [u32(bytes, 16), u32(bytes, 20)];
      if (width !== 1200 || height !== 630) return `is ${width}x${height}, expected 1200x630`;
      return null;
    },
  },
  {
    path: '/',
    type: /text\/html/,
    verify: (text) => {
      const missing = [
        ['canonical', /<link[^>]+rel="canonical"[^>]+href="https:\/\//],
        ['og:image', /<meta[^>]+property="og:image"[^>]+content="https:\/\//],
        ['twitter:card', /<meta[^>]+name="twitter:card"/],
        ['manifest', /<link[^>]+rel="manifest"/],
        ['JSON-LD', /application\/ld\+json/],
        ['noscript', /<noscript>/],
      ]
        .filter(([, pattern]) => !pattern.test(text))
        .map(([name]) => name);
      return missing.length > 0 ? `missing ${missing.join(', ')}` : null;
    },
  },
];

console.log(`origin ${origin}\n`);

const failures = [];

for (const check of checks) {
  const url = `${origin}${check.path}`;
  let response;
  try {
    response = await fetch(url, { redirect: 'follow' });
  } catch (error) {
    failures.push(`${check.path} — request failed: ${error.message}`);
    console.log(`✗ ${check.path.padEnd(24)} request failed`);
    continue;
  }

  const type = response.headers.get('content-type') ?? '';
  const bytes = new Uint8Array(await response.arrayBuffer());
  const text = check.binary ? '' : new TextDecoder().decode(bytes);

  // The signature failure on this host: a 200, a sensible length, and the
  // single-page app's own HTML in place of the file that was asked for.
  const head = new TextDecoder().decode(bytes.subarray(0, 256));
  const isShell = check.path !== '/' && /^\s*<!doctype html|^\s*<html/i.test(head);

  let problem = null;
  if (isShell) problem = 'served the SPA shell instead of the file (SWA fallback)';
  else if (!check.type.test(type)) problem = `content-type ${type || '(none)'}`;
  else problem = check.binary ? check.binary(bytes) : check.verify(text);

  const size = `${bytes.length.toLocaleString()} B`.padStart(11);
  if (problem) {
    failures.push(`${check.path} — ${problem}`);
    console.log(`✗ ${check.path.padEnd(24)}${size}  ${problem}`);
  } else {
    console.log(`✓ ${check.path.padEnd(24)}${size}  ${type.split(';')[0]}`);
  }
}

if (failures.length > 0) {
  console.log(`\n✗ ${failures.length} of ${checks.length} failed`);
  process.exit(1);
}
console.log(`\n✓ all ${checks.length} discovery responses are real files`);
