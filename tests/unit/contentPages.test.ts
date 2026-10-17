import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONTENT_PAGES, SITE_ORIGIN } from '../../src/content/pages';
import { contentAdsFromEnv, renderContentPage } from '../../src/content/render';

const sitemap = readFileSync('public/sitemap.xml', 'utf8');
const swa = JSON.parse(readFileSync('public/staticwebapp.config.json', 'utf8')) as {
  navigationFallback: { exclude: string[] };
};

describe.each(CONTENT_PAGES.map((page) => [page.path, page] as const))(
  'guide page %s',
  (path, page) => {
    const html = renderContentPage(page, CONTENT_PAGES);

    it('has a unique, sensibly sized title and description', () => {
      expect(page.title.length).toBeLessThanOrEqual(60);
      expect(page.description.length).toBeGreaterThanOrEqual(110);
      expect(page.description.length).toBeLessThanOrEqual(160);
      const others = CONTENT_PAGES.filter((p) => p !== page);
      expect(others.map((p) => p.title)).not.toContain(page.title);
      expect(others.map((p) => p.description)).not.toContain(page.description);
    });

    it('has exactly one h1 and a trailing-slash canonical', () => {
      expect(html.match(/<h1>/g)).toHaveLength(1);
      expect(path.endsWith('/')).toBe(true);
      expect(html).toContain(`<link rel="canonical" href="${SITE_ORIGIN}${path}">`);
    });

    it('carries JSON-LD that parses', () => {
      const block = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
      expect(block).toBeDefined();
      const data = JSON.parse(block ?? '') as { '@graph': { '@type': string }[] };
      const types = data['@graph'].map((node) => node['@type']);
      expect(types).toContain('BreadcrumbList');
      expect(types).toContain(page.faq ? 'FAQPage' : 'Article');
    });

    it('is in the sitemap and excluded from the SPA fallback', () => {
      expect(sitemap).toContain(`<loc>${SITE_ORIGIN}${path}</loc>`);
      expect(swa.navigationFallback.exclude).toContain(`${path}*`);
    });

    it('loads nothing from another origin while ads are off', () => {
      const external =
        html.match(/<(?:script|link|img|iframe)\b[^>]*(?:src|href)="(?:https?:)?\/\/[^"]+"/g) ?? [];
      expect(external.filter((tag) => !tag.includes('rel="canonical"'))).toEqual([]);
      expect(html).not.toContain('adsbygoogle');
    });

    it('links back to the app and to the other guides', () => {
      expect(html).toContain('href="/"');
      for (const other of CONTENT_PAGES.filter((p) => p !== page)) {
        expect(html).toContain(`href="${other.path}"`);
      }
    });

    it('makes no claim the app cannot back up', () => {
      // The app exports WAV only (EXPORT_FORMATS); an earlier noscript block
      // promised MP3 and FLAC.
      expect(html).not.toMatch(/export[^.]*\b(MP3|FLAC)\b/i);
    });
  },
);

describe('optional guide-page ads', () => {
  it('stay off unless both ids are set and well formed', () => {
    expect(contentAdsFromEnv({})).toBeNull();
    expect(contentAdsFromEnv({ CONTENT_ADS_CLIENT: 'ca-pub-6118980043742623' })).toBeNull();
    expect(
      contentAdsFromEnv({ CONTENT_ADS_CLIENT: 'pub-1', CONTENT_ADS_SLOT: '4250080584' }),
    ).toBeNull();
    expect(
      contentAdsFromEnv({
        CONTENT_ADS_CLIENT: 'ca-pub-6118980043742623',
        CONTENT_ADS_SLOT: '4250080584',
      }),
    ).toEqual({ client: 'ca-pub-6118980043742623', slot: '4250080584' });
  });

  it('when on, load the script once, place one labelled unit between sections, and say so', () => {
    const ads = { client: 'ca-pub-6118980043742623', slot: '4250080584' };
    for (const page of CONTENT_PAGES) {
      const html = renderContentPage(page, CONTENT_PAGES, ads);
      expect(html.match(/adsbygoogle\.js/g)).toHaveLength(1);
      expect(html.match(/<ins class="adsbygoogle"/g)).toHaveLength(1);
      expect(html).toContain('Advertisement');
      expect(html).toMatch(/<\/section>\s*<aside class="ad"/);
      expect(html).toContain('The Stemina app itself shows none');
    }
  });
});
