import pkg from '../../package.json';
import { SITE_ORIGIN, type ContentPage } from './pages';

/**
 * agentprose on the guide pages, and the files the agentprose Cloud crawler reads.
 *
 * agentprose (https://www.npmjs.com/package/agentprose) gives AI agents in the
 * browser read-only WebMCP tools for these pages: search the guides, read one
 * as Markdown, quote it with a deep link. agentprose Cloud keeps the hosted
 * search index for the site and shows which agents used it.
 *
 * Why the script is served from this origin rather than from jsDelivr: the
 * guide pages share an origin with the app, so any script on them can read the
 * app's origin-private storage (saved stems, original recordings), and
 * `scripts/check-isolation.mjs` refuses cross-origin scripts there. The file is
 * copied out of the pinned `agentprose` devDependency at build time, so the
 * exact bytes are fixed by package-lock.json and reviewed like any other
 * dependency. It registers its tools without any network request; it contacts
 * agentprose.cloud only when an AI agent calls a tool: search goes to
 * /v1/search, and a beacon to /v1/collect carries the tool name, outcome,
 * timing, page URL, search query and result counts — never page content, and
 * never anything from the app. ADR-0010 records the beacon as an open item.
 *
 * It is not on the app itself (index.html). See ADR-0007; optional product
 * usage counts are a separate integration (ADR-0010).
 */

/**
 * The exact version pinned in package.json's devDependencies, read from there so
 * an upgrade is a one-line change that Dependabot (or `npm run agentprose:update`)
 * makes on its own: the vendored path, the script tag and the index generator
 * all follow it. The build fails if the installed package disagrees, and a range
 * (`^0.1.0`) is refused, because the bytes on this origin must be the reviewed ones.
 */
export const AGENTPROSE_VERSION: string = exactVersion(pkg.devDependencies.agentprose);

function exactVersion(spec: string | undefined): string {
  if (!spec || !/^\d+\.\d+\.\d+$/.test(spec)) {
    throw new Error(
      `package.json must pin agentprose to an exact version (got ${String(spec)}); see ADR-0007.`,
    );
  }
  return spec;
}

/** The site's public key from the agentprose Cloud dashboard. Publishable by design. */
export const AGENTPROSE_SITE_KEY = 'pk_12uGOjwIQmPgmj4o';

export const AGENTPROSE_CLOUD = 'https://agentprose.cloud';

/** Version-stamped, like the ONNX Runtime files, so it can be cached forever. */
export const AGENTPROSE_DIR = `vendor/agentprose/${AGENTPROSE_VERSION}`;

/**
 * Files copied from node_modules/agentprose/dist. The loader fetches the index
 * engine from next to itself, and only when an agent first calls a site-wide tool.
 */
export const AGENTPROSE_FILES = [
  'agentprose.min.js',
  'agentprose.index.min.js',
  // Loaded by agentprose.min.js on ?agentprose-inspect (relative to its own URL).
  'agentprose.inspector.min.js',
] as const;

/**
 * `data-polyfill="false"`: from 0.1.1 the script injects the MCP-B WebMCP polyfill
 * from cdn.jsdelivr.net in browsers without native WebMCP. That would be a
 * cross-origin script on the app's origin, added at runtime where the build check
 * cannot see it, so it is turned off here ("false" means off in 0.1.0 and 0.1.x).
 */
export const AGENTPROSE_SCRIPT_TAG =
  `<script src="/${AGENTPROSE_DIR}/agentprose.min.js" ` +
  `data-cloud="${AGENTPROSE_CLOUD}" data-key="${AGENTPROSE_SITE_KEY}" data-polyfill="false" defer></script>`;

export const FEED_PATH = '/feed.xml';
export const INDEX_PATH = '/agentprose.json';

const AUTHOR = 'Maxim Salnikov';
const IMAGE = `${SITE_ORIGIN}/og-cover.png`;
const SITE_NAME = 'Stemina';
const SITE_DESCRIPTION =
  'Split any track into bass, drums, vocals, guitar, piano and other — entirely in your browser, on your GPU. Your audio never leaves your device.';

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  times: '×',
  rarr: '→',
};

function decode(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith('#x') || name.startsWith('#X'))
      return String.fromCodePoint(parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(parseInt(name.slice(1), 10));
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function absolute(href: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return href;
  return new URL(href, `${SITE_ORIGIN}/`).href;
}

/** Inline HTML (links, bold, italics) to Markdown on one line. */
function inline(html: string): string {
  return decode(
    html
      .replace(
        /<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g,
        (_m, href: string, text: string) => {
          return `[${inline(text)}](${absolute(decode(href))})`;
        },
      )
      .replace(/<(strong|b)>([\s\S]*?)<\/\1>/g, '**$2**')
      .replace(/<(em|i)>([\s\S]*?)<\/\1>/g, '_$2_')
      .replace(/<code>([\s\S]*?)<\/code>/g, '`$1`')
      .replace(/<br\s*\/?>/g, ' ')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function table(html: string): string {
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((row) =>
    [...(row[1] ?? '').matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/g)].map((cell) =>
      inline(cell[1] ?? '').replace(/\|/g, '\\|'),
    ),
  );
  if (rows.length === 0) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const line = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
  const [head = [], ...rest] = rows;
  return [line(head), `|${' --- |'.repeat(width)}`, ...rest.map(line)].join('\n');
}

function list(html: string, ordered: boolean): string {
  return [...html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)]
    .map((item, i) => `${ordered ? `${i + 1}.` : '-'} ${inline(item[1] ?? '')}`)
    .join('\n');
}

/**
 * The hand-written guide HTML as Markdown: headings, paragraphs, lists, tables,
 * links made absolute. Not a general converter; it covers the tags the guide
 * pages use, and a test keeps it honest about that.
 */
export function htmlToMarkdown(html: string): string {
  const blocks: string[] = [];
  const pattern =
    /<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>|<(p)\b[^>]*>([\s\S]*?)<\/p>|<(ul|ol)\b[^>]*>([\s\S]*?)<\/\5>|<(table)\b[^>]*>([\s\S]*?)<\/table>/g;
  for (const m of html.matchAll(pattern)) {
    if (m[1]) blocks.push(`${'#'.repeat(Number(m[1][1]))} ${inline(m[2] ?? '')}`);
    else if (m[3]) blocks.push(inline(m[4] ?? ''));
    else if (m[5]) blocks.push(list(m[6] ?? '', m[5] === 'ol'));
    else if (m[7]) blocks.push(table(m[8] ?? ''));
  }
  return blocks.filter(Boolean).join('\n\n');
}

/** The full Markdown of a guide page, as an agent should read it. */
export function pageMarkdown(page: ContentPage): string {
  const body = page.faq
    ? page.faq.map((item) => `## ${item.question}\n\n${inline(item.answerHtml)}`).join('\n\n')
    : htmlToMarkdown(page.body);
  return `# ${page.h1}\n\n${page.lede}\n\n${body}`;
}

function plain(markdown: string): string {
  return markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#*_`|>]/g, ' ')
    .replace(/^\s*-{3,}\s*$/gm, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function readingMinutes(markdown: string): number {
  return Math.max(1, Math.round(plain(markdown).split(' ').length / 220));
}

const iso = (day: string) => `${day}T00:00:00.000Z`;

export interface AgentproseIndexPost {
  url: string;
  slug: string;
  title: string;
  summary: string;
  published: string;
  updated: string;
  authors: string[];
  tags: string[];
  categories: string[];
  lang: string;
  image: string;
  readingMinutes: number;
  text: string;
  markdown: string;
}

export interface AgentproseIndex {
  version: 1;
  generator: string;
  generated: string;
  site: {
    name: string;
    description: string;
    url: string;
    language: string;
    feeds: string[];
  };
  posts: AgentproseIndexPost[];
}

/** Tags per guide, for agentprose's taxonomy and related-posts tools. */
const TAGS: Record<string, string[]> = {
  '/how-to-separate-vocals/': ['vocals', 'acapella', 'karaoke', 'how-to'],
  '/stem-splitter-online-free/': ['stem splitter', 'stems', 'free', 'privacy'],
  '/faq/': ['faq', 'privacy', 'browsers', 'formats'],
};

function post(
  path: string,
  title: string,
  summary: string,
  published: string,
  updated: string,
  markdown: string,
  tags: string[],
  category: string,
): AgentproseIndexPost {
  return {
    url: `${SITE_ORIGIN}${path}`,
    slug: path.replace(/^\/|\/$/g, '') || 'stemina',
    title,
    summary,
    published: iso(published),
    updated: iso(updated),
    authors: [AUTHOR],
    tags,
    categories: [category],
    lang: 'en',
    image: IMAGE,
    readingMinutes: readingMinutes(markdown),
    text: plain(markdown).slice(0, 1500),
    markdown,
  };
}

/**
 * `/agentprose.json`, in the format the agentprose CLI writes and agentprose
 * Cloud reads first (https://agentprose.cloud/docs/content-discovery). Markdown
 * is inline because the site is small: one request answers every tool.
 *
 * `home` is the app's own description — llms.txt, which is already the
 * Markdown account of what Stemina is and does.
 */
export function buildAgentproseIndex(
  pages: readonly ContentPage[],
  home: { markdown: string; updated: string },
): AgentproseIndex {
  const updated = [home.updated, ...pages.map((p) => p.lastmod)].sort().at(-1) ?? home.updated;
  return {
    version: 1,
    generator: `stemina build (agentprose index format, agentprose ${AGENTPROSE_VERSION})`,
    generated: iso(updated),
    site: {
      name: SITE_NAME,
      description: SITE_DESCRIPTION,
      url: `${SITE_ORIGIN}/`,
      language: 'en',
      feeds: [`${SITE_ORIGIN}${FEED_PATH}`],
    },
    posts: [
      ...pages.map((page) =>
        post(
          page.path,
          page.h1,
          page.description,
          page.published ?? page.lastmod,
          page.lastmod,
          pageMarkdown(page),
          TAGS[page.path] ?? [],
          page.faq ? 'FAQ' : 'Guides',
        ),
      ),
      post(
        '/',
        'Stemina — six-stem audio separation in your browser',
        SITE_DESCRIPTION,
        home.updated,
        home.updated,
        home.markdown.trim(),
        ['stem separation', 'webgpu', 'privacy', 'app'],
        'About',
      ),
    ],
  };
}

function xml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** `/feed.xml`: an Atom feed of the guide pages, for feed readers and crawlers. */
export function buildAtomFeed(pages: readonly ContentPage[]): string {
  const updated =
    pages
      .map((p) => p.lastmod)
      .sort()
      .at(-1) ?? '2026-10-17';
  const entries = pages.map(
    (page) => `  <entry>
    <title>${xml(page.h1)}</title>
    <link rel="alternate" type="text/html" href="${SITE_ORIGIN}${page.path}"/>
    <id>${SITE_ORIGIN}${page.path}</id>
    <published>${iso(page.published ?? page.lastmod)}</published>
    <updated>${iso(page.lastmod)}</updated>
    <author><name>${AUTHOR}</name></author>
    <summary>${xml(page.description)}</summary>
  </entry>`,
  );
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en">
  <title>Stemina guides</title>
  <subtitle>${xml(SITE_DESCRIPTION)}</subtitle>
  <link rel="alternate" type="text/html" href="${SITE_ORIGIN}/"/>
  <link rel="self" type="application/atom+xml" href="${SITE_ORIGIN}${FEED_PATH}"/>
  <id>${SITE_ORIGIN}/</id>
  <updated>${iso(updated)}</updated>
  <author><name>${AUTHOR}</name></author>
  <icon>${SITE_ORIGIN}/favicon.svg</icon>
${entries.join('\n')}
</feed>
`;
}
