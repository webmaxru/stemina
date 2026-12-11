import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AGENTPROSE_SCRIPT_TAG,
  AGENTPROSE_SITE_KEY,
  AGENTPROSE_VERSION,
  buildAgentproseIndex,
  buildAtomFeed,
  htmlToMarkdown,
  pageMarkdown,
} from '../../src/content/agentprose';
import { CONTENT_PAGES, SITE_ORIGIN } from '../../src/content/pages';
import { renderContentPage } from '../../src/content/render';

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
  devDependencies: Record<string, string>;
};
const appShell = readFileSync('index.html', 'utf8');
const index = buildAgentproseIndex(CONTENT_PAGES, {
  markdown: readFileSync('public/llms.txt', 'utf8'),
  updated: '2026-07-31',
});

describe('agentprose script tag', () => {
  it('follows the exact version pinned in package.json (no ranges)', () => {
    expect(pkg.devDependencies.agentprose).toMatch(/^\d+\.\d+\.\d+$/);
    expect(AGENTPROSE_VERSION).toBe(pkg.devDependencies.agentprose);
  });

  it('is served from this origin with the site key and defer', () => {
    expect(AGENTPROSE_SCRIPT_TAG).toContain(
      `src="/vendor/agentprose/${AGENTPROSE_VERSION}/agentprose.min.js"`,
    );
    expect(AGENTPROSE_SCRIPT_TAG).toContain(`data-key="${AGENTPROSE_SITE_KEY}"`);
    expect(AGENTPROSE_SCRIPT_TAG).toContain('data-cloud="https://agentprose.cloud"');
    // No runtime-injected cross-origin polyfill on the app's origin (ADR-0007).
    expect(AGENTPROSE_SCRIPT_TAG).toContain('data-polyfill="false"');
    expect(AGENTPROSE_SCRIPT_TAG).toMatch(/\sdefer><\/script>$/);
  });

  it.each(CONTENT_PAGES.map((page) => [page.path, page] as const))(
    'appears exactly once on %s, in the head',
    (_path, page) => {
      const html = renderContentPage(page, CONTENT_PAGES);
      expect(html.split(AGENTPROSE_SCRIPT_TAG)).toHaveLength(2);
      expect(html.indexOf(AGENTPROSE_SCRIPT_TAG)).toBeLessThan(html.indexOf('</head>'));
      expect(html).toContain('<link rel="alternate" type="application/atom+xml"');
      expect(html).toContain(`<meta property="article:modified_time" content="${page.lastmod}">`);
    },
  );

  it('is not on the app itself (ADR-0007)', () => {
    expect(appShell).not.toMatch(/agentprose/i);
  });
});

describe('agentprose.json', () => {
  it('has the shape agentprose Cloud reads', () => {
    expect(index.version).toBe(1);
    expect(index.site.url).toBe(`${SITE_ORIGIN}/`);
    expect(index.site.feeds).toEqual([`${SITE_ORIGIN}/feed.xml`]);
    for (const post of index.posts) {
      expect(post.url.startsWith(`${SITE_ORIGIN}/`)).toBe(true);
      expect(post.title.length).toBeGreaterThan(0);
      expect(post.summary.length).toBeGreaterThan(0);
      expect(Number.isNaN(Date.parse(post.published))).toBe(false);
      expect(Number.isNaN(Date.parse(post.updated))).toBe(false);
      expect(post.text.length).toBeLessThanOrEqual(1500);
      expect(post.markdown.length).toBeGreaterThan(500);
    }
  });

  it('lists every guide page and the app, once each', () => {
    const urls = index.posts.map((post) => post.url);
    expect(new Set(urls).size).toBe(urls.length);
    for (const page of CONTENT_PAGES) expect(urls).toContain(`${SITE_ORIGIN}${page.path}`);
    expect(urls).toContain(`${SITE_ORIGIN}/`);
  });

  it('round-trips through JSON', () => {
    expect(JSON.parse(JSON.stringify(index))).toEqual(index);
  });
});

describe('guide Markdown', () => {
  it.each(CONTENT_PAGES.map((page) => [page.path, page] as const))(
    'keeps every heading of %s and leaves no HTML behind',
    (_path, page) => {
      const markdown = pageMarkdown(page);
      expect(markdown.startsWith(`# ${page.h1}`)).toBe(true);
      const headings = page.faq
        ? page.faq.map((item) => item.question)
        : [...page.body.matchAll(/<h2>([\s\S]*?)<\/h2>/g)].map((m) =>
            m[1]?.replace(/<[^>]+>/g, ''),
          );
      for (const heading of headings) expect(markdown).toContain(`## ${heading}`);
      expect(markdown).not.toMatch(/<\/?[a-z][^>]*>/);
    },
  );

  it('converts lists, tables and links, making links absolute', () => {
    const markdown = htmlToMarkdown(
      '<section><h2>T</h2><p>See <a href="/faq/">the <strong>FAQ</strong></a> &amp; more.</p>' +
        '<ol><li>One</li><li>Two</li></ol>' +
        '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table></section>',
    );
    expect(markdown).toBe(
      `## T\n\nSee [the **FAQ**](${SITE_ORIGIN}/faq/) & more.\n\n1. One\n2. Two\n\n| A | B |\n| --- | --- |\n| 1 | 2 |`,
    );
  });
});

describe('feed.xml', () => {
  const feed = buildAtomFeed(CONTENT_PAGES);

  it('is an Atom feed with one entry per guide page', () => {
    expect(feed.startsWith('<?xml version="1.0" encoding="utf-8"?>')).toBe(true);
    expect(feed).toContain('<feed xmlns="http://www.w3.org/2005/Atom"');
    expect(feed.match(/<entry>/g)).toHaveLength(CONTENT_PAGES.length);
    for (const page of CONTENT_PAGES) expect(feed).toContain(`<id>${SITE_ORIGIN}${page.path}</id>`);
  });

  it('escapes text and leaves no bare ampersand', () => {
    expect(feed).not.toMatch(/&(?!amp;|lt;|gt;|quot;)/);
  });
});
