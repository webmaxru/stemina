import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, globSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Generate every raster brand asset from one vector mark.
 *
 * These files are committed rather than built, deliberately. They change about
 * once a year, they are needed by `<head>` before any bundler runs, and the
 * alternative is a native image dependency in CI for something that produces
 * identical bytes every time. The generator lives here so the next change is a
 * command rather than an archaeology exercise.
 *
 * The rasteriser is the Chromium that Playwright has already downloaded — the
 * same dependency-free trick `scripts/browser/` uses. Nothing is installed and
 * nothing is fetched. If that Chromium is absent the script says so and exits;
 * the committed PNGs remain valid, so a missing browser is never a build
 * failure.
 *
 * Output is deterministic: the waveforms on the social card come from a seeded
 * generator, so re-running this produces byte-identical files and no git churn.
 *
 *   node scripts/brand-assets.mjs
 */

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = resolve(here, '..', 'public');
const fontsDir = resolve(here, '..', 'node_modules', '@fontsource');

/** Design tokens, copied from `src/ui/tokens.css`. Keep them in step by hand. */
const INK = '#0c0a09';
const PANEL = '#14100d';
const RULE = '#2a231c';
const BONE = '#ede6da';
const BONE_DIM = '#a99f92';
/** The record lamp. Reserved for running state — used once, as in the mark. */
const LIVE = '#ff4d14';

/**
 * The six stems, in the order the graph emits them.
 *
 * `phrases` are the fractions of the track where the instrument is playing, and
 * they are hand-authored into an arrangement — piano intro, drums, bass, a
 * vocal that enters and rests, guitar last. That is the point of the card: six
 * separated stems do not look alike, they look like parts. `decay` separates
 * percussive from sustained, `sustain` is the body under the hits.
 */
const STEMS = [
  {
    name: 'BASS',
    color: '#6e5bff',
    density: 0.5,
    decay: 0.88,
    sustain: 0.44,
    phrases: [
      [0.14, 0.6],
      [0.66, 1],
    ],
  },
  {
    name: 'DRUMS',
    color: '#ff3d6e',
    density: 0.44,
    decay: 0.42,
    sustain: 0.08,
    phrases: [
      [0.06, 0.56],
      [0.61, 1],
    ],
  },
  {
    name: 'OTHER',
    color: '#3fa8bd',
    density: 0.28,
    decay: 0.82,
    sustain: 0.33,
    phrases: [[0, 1]],
  },
  {
    name: 'VOCALS',
    color: '#ffc244',
    density: 0.34,
    decay: 0.79,
    sustain: 0.38,
    phrases: [
      [0.2, 0.41],
      [0.48, 0.69],
      [0.78, 0.97],
    ],
  },
  {
    name: 'GUITAR',
    color: '#7fd44c',
    density: 0.4,
    decay: 0.66,
    sustain: 0.24,
    phrases: [
      [0.3, 0.58],
      [0.64, 1],
    ],
  },
  {
    name: 'PIANO',
    color: '#e07bff',
    density: 0.28,
    decay: 0.58,
    sustain: 0.06,
    phrases: [
      [0, 0.23],
      [0.4, 0.52],
      [0.62, 1],
    ],
  },
];

function findChromium() {
  const roots = [
    join(process.env.LOCALAPPDATA ?? '', 'ms-playwright'),
    join(process.env.HOME ?? '', '.cache', 'ms-playwright'),
    join(process.env.HOME ?? '', 'Library', 'Caches', 'ms-playwright'),
  ].filter(Boolean);

  for (const root of roots) {
    const found = [
      ...globSync(join(root, 'chromium-*', 'chrome-win64', 'chrome.exe')),
      ...globSync(join(root, 'chromium-*', 'chrome-linux', 'chrome')),
      ...globSync(
        join(root, 'chromium-*', 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
      ),
    ].sort();
    if (found.length > 0) return found[found.length - 1];
  }
  return null;
}

const chrome = findChromium();
if (!chrome) {
  console.error(
    '✗ no Playwright Chromium found. Install one with: npx playwright install chromium',
  );
  console.error('  The committed assets in public/ are unaffected; nothing was written.');
  process.exit(1);
}
console.log(`using ${chrome}`);

/** Inline a woff2 so the rendered page needs no network and no file access. */
function fontFace(family, file, weight) {
  const data = readFileSync(join(fontsDir, file)).toString('base64');
  return `@font-face{font-family:'${family}';font-weight:${weight};font-style:normal;src:url(data:font/woff2;base64,${data}) format('woff2');}`;
}

const FONTS = [
  fontFace('Saira Condensed', 'saira-condensed/files/saira-condensed-latin-600-normal.woff2', 600),
  fontFace('IBM Plex Sans', 'ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2', 400),
  fontFace('IBM Plex Mono', 'ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2', 400),
].join('');

const scratch = mkdtempSync(join(tmpdir(), 'stemina-brand-'));

/** Render an HTML document to a PNG of exactly `width` x `height`. */
function renderPng(html, width, height, outPath) {
  const page = join(scratch, `page-${width}x${height}-${Math.random().toString(36).slice(2)}.html`);
  writeFileSync(
    page,
    `<!doctype html><html><head><meta charset="utf-8"><style>
       html,body{margin:0;padding:0;width:${width}px;height:${height}px;overflow:hidden;background:${INK};}
       ${FONTS}
     </style></head><body>${html}</body></html>`,
  );

  execFileSync(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--default-background-color=00000000',
      `--window-size=${width},${height}`,
      '--virtual-time-budget=8000',
      `--screenshot=${outPath}`,
      pathToFileURL(page).href,
    ],
    { stdio: 'pipe' },
  );
  console.log(`  ${outPath.replace(/\\/g, '/').split('/').pop()}  ${width}x${height}`);
}

/**
 * The mark: a descending ladder of level bars with one lit block, which is the
 * app reduced to its smallest honest statement — a meter, mid-separation.
 *
 * `bars` drops from six to four for the 16 px favicon. Six bars in 16 pixels is
 * three device pixels per bar including its gap, which reads as grey mud; the
 * simplified ladder is still recognisably the same mark.
 */
const MARK_VIEWBOX = 32;

/**
 * The mark's contents, on a 32-unit grid, without the `<svg>` wrapper.
 *
 * `radius` is a fraction of the tile, not user units, so it cannot silently
 * exceed half the width and turn the tile into a circle. The horizontal inset
 * is derived from the widest bar rather than passed in, because passing it was
 * how the first attempt ended up drawing the mark 19 px left of centre inside
 * the maskable icon's safe zone.
 */
function markInner({ bars = 6, radius = 3 / 32 }) {
  const widths = bars === 6 ? [5, 8, 14, 11, 16, 20] : [7, 13, 10, 19];
  const barH = bars === 6 ? 2.5 : 3.5;
  const gap = bars === 6 ? 4 : 5.5;

  const inset = (MARK_VIEWBOX - Math.max(...widths)) / 2;
  const top = (MARK_VIEWBOX - ((bars - 1) * gap + barH)) / 2;

  const rows = widths
    .map((w, i) => {
      const y = top + i * gap;
      const opacity = 0.3 + (i / (bars - 1)) * 0.7;
      return `<rect x="${inset}" y="${y.toFixed(2)}" width="${w}" height="${barH}" rx="0.5" fill="${BONE}" opacity="${opacity.toFixed(2)}"/>`;
    })
    .join('');

  // One block on one lane, in the reserved colour: the separation in progress.
  const litIndex = bars === 6 ? 2 : 1;
  const lit = `<rect x="${inset}" y="${(top + litIndex * gap).toFixed(2)}" width="${barH + 0.5}" height="${barH}" rx="0.5" fill="${LIVE}"/>`;

  return `<rect width="${MARK_VIEWBOX}" height="${MARK_VIEWBOX}" rx="${(radius * MARK_VIEWBOX).toFixed(2)}" fill="${INK}"/>${rows}${lit}`;
}

function markSvg({ size, ...shape }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${MARK_VIEWBOX} ${MARK_VIEWBOX}" width="${size}" height="${size}" shape-rendering="geometricPrecision">${markInner(shape)}</svg>`;
}

function svgPage(svg) {
  return `<div style="width:100%;height:100%;line-height:0">${svg}</div>`;
}

/** Deterministic value noise, so every run writes identical bytes. */
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * A plausible level envelope for one instrument.
 *
 * Events arrive at `density`, decay at `decay`, and sit on a `sustain` floor
 * while the instrument is playing. Phrase edges ramp over ~2% of the width so
 * an entry is a fade rather than a cliff.
 */
function envelope(seed, count, { density, decay, sustain, phrases }) {
  const rand = seeded(seed);
  const out = [];
  let level = 0;

  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const phrase = phrases.find(([a, b]) => t >= a && t <= b);
    const gate = phrase ? Math.min(1, Math.min(t - phrase[0], phrase[1] - t) / 0.018) : 0;

    level *= decay;
    if (phrase && rand() < density) level = Math.max(level, 0.4 + rand() * 0.6);

    const body = phrase ? sustain * (0.75 + rand() * 0.25) : 0;
    out.push(Math.min(1, Math.max(level, body) * gate));
  }
  return out;
}

function ogCard() {
  const W = 1200;
  const H = 630;
  const laneH = 52;
  const laneGap = 6;
  const lanesTop = H - (STEMS.length * (laneH + laneGap) - laneGap) - 44;
  const labelW = 104;
  const waveX = labelW + 34;
  const waveW = W - waveX - 44;
  const bars = 116;
  const barW = waveW / bars;

  const lanes = STEMS.map((stem, s) => {
    const top = lanesTop + s * (laneH + laneGap);
    const mid = top + laneH / 2;
    const levels = envelope(0x57e * (s + 1) + 17, bars, stem);
    const rects = levels
      .map((v, i) => {
        const h = Math.max(1.5, v * (laneH - 14));
        const x = waveX + i * barW;
        return `<rect x="${x.toFixed(2)}" y="${(mid - h / 2).toFixed(2)}" width="${(barW * 0.6).toFixed(2)}" height="${h.toFixed(2)}" rx="1" fill="${stem.color}"/>`;
      })
      .join('');
    return `
      <rect x="44" y="${top}" width="${W - 88}" height="${laneH}" rx="4" fill="${PANEL}"/>
      <rect x="44" y="${top}" width="3" height="${laneH}" rx="1.5" fill="${stem.color}"/>
      <text x="70" y="${mid + 4}" font-family="IBM Plex Mono" font-size="13" letter-spacing="1.2" fill="${BONE_DIM}">${stem.name}</text>
      <rect x="${waveX}" y="${mid - 0.5}" width="${waveW}" height="1" fill="${stem.color}" opacity="0.22"/>
      <g opacity="0.95">${rects}</g>`;
  }).join('');

  return `
  <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <rect width="${W}" height="${H}" fill="${INK}"/>
    <rect x="44" y="${lanesTop - 18}" width="${W - 88}" height="1" fill="${RULE}"/>

    <g transform="translate(44,58) scale(1.75)">${markInner({ radius: 4 / 32 })}</g>

    <text x="128" y="106" font-family="Saira Condensed" font-weight="600" font-size="72" letter-spacing="1" fill="${BONE}">STEMINA</text>
    <text x="132" y="146" font-family="IBM Plex Sans" font-size="21" fill="${BONE_DIM}">Split any track into six stems — in your browser, on your GPU.</text>
    <text x="132" y="180" font-family="IBM Plex Mono" font-size="14" letter-spacing="1.6" fill="${LIVE}">YOUR AUDIO IS NEVER UPLOADED</text>

    ${lanes}
  </svg>`;
}

/**
 * Wrap PNGs in an ICO container.
 *
 * ICO is a 6-byte header, then one 16-byte directory entry per image, then the
 * payloads. Storing PNG rather than BMP is legal and is what every modern
 * browser and Windows itself prefer; a side 0 in the entry means 256.
 */
function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  const directory = Buffer.alloc(16 * images.length);
  let offset = header.length + directory.length;

  images.forEach((image, i) => {
    const at = i * 16;
    directory.writeUInt8(image.size >= 256 ? 0 : image.size, at + 0);
    directory.writeUInt8(image.size >= 256 ? 0 : image.size, at + 1);
    directory.writeUInt8(0, at + 2);
    directory.writeUInt8(0, at + 3);
    directory.writeUInt16LE(1, at + 4);
    directory.writeUInt16LE(32, at + 6);
    directory.writeUInt32LE(image.data.length, at + 8);
    directory.writeUInt32LE(offset, at + 12);
    offset += image.data.length;
  });

  return Buffer.concat([header, directory, ...images.map((i) => i.data)]);
}

/**
 * `node scripts/brand-assets.mjs` writes everything; `… icons` or `… og`
 * narrows it, because each render is a browser launch and iterating on the
 * social card should not cost eight of them.
 */
const only = process.argv[2];
const wants = (group) => !only || only === group;

if (wants('icons')) {
  console.log('icons');

  const icoSizes = [16, 32, 48];
  const icoImages = icoSizes.map((size) => {
    const out = join(scratch, `ico-${size}.png`);
    // Six 2.5-unit bars in 16 pixels is three device pixels each including the
    // gap, which reads as grey mud. The four-bar ladder survives the size.
    renderPng(svgPage(markSvg({ size, bars: size <= 16 ? 4 : 6 })), size, size, out);
    return { size, data: readFileSync(out) };
  });
  writeFileSync(join(publicDir, 'favicon.ico'), buildIco(icoImages));
  console.log(`  favicon.ico  ${icoSizes.join('/')}`);

  // iOS applies its own rounded mask and shows nothing behind the icon, so this
  // one is full-bleed with square corners and no transparency.
  renderPng(
    svgPage(markSvg({ size: 180, radius: 0 })),
    180,
    180,
    join(publicDir, 'apple-touch-icon.png'),
  );

  renderPng(
    svgPage(markSvg({ size: 192, radius: 0.18 })),
    192,
    192,
    join(publicDir, 'icon-192.png'),
  );
  renderPng(
    svgPage(markSvg({ size: 512, radius: 0.18 })),
    512,
    512,
    join(publicDir, 'icon-512.png'),
  );

  // A maskable icon may be cropped to a circle of 80% width, so the mark shrinks
  // into the safe zone and the background runs to every edge.
  renderPng(
    `<div style="width:512px;height:512px;background:${INK};display:flex;align-items:center;justify-content:center;line-height:0">${markSvg({ size: 300, radius: 0 })}</div>`,
    512,
    512,
    join(publicDir, 'icon-maskable-512.png'),
  );
}

if (wants('og')) {
  console.log('social card');
  renderPng(svgPage(ogCard()), 1200, 630, join(publicDir, 'og-cover.png'));
}

rmSync(scratch, { recursive: true, force: true });
console.log('\n✓ brand assets written to public/');
