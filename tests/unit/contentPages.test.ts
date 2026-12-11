import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONTENT_PAGES, SITE_ORIGIN } from '../../src/content/pages';
import { renderContentPage } from '../../src/content/render';
import { segmentCount } from '../../packages/separator/src/scheduler';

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

    it('loads nothing from another origin and carries no ad code', () => {
      const external =
        html.match(/<(?:script|link|img|iframe)\b[^>]*(?:src|href)="(?:https?:)?\/\/[^"]+"/g) ?? [];
      expect(external.filter((tag) => !tag.includes('rel="canonical"'))).toEqual([]);
      expect(html).not.toMatch(/adsbygoogle|googlesyndication|Advertisement/);
    });

    it('links back to the app and to the other guides', () => {
      expect(html).toContain('href="/"');
      for (const other of CONTENT_PAGES.filter((p) => p !== page)) {
        expect(html).toContain(`href="${other.path}"`);
      }
    });

    it('offers opt-in and loads the shared local analytics entry only in configured builds', () => {
      expect(html).not.toContain('data-usage-choice');
      const configured = renderContentPage(page, CONTENT_PAGES, '/assets/guide-usage.js');
      expect(configured).toContain('type="module" src="/assets/guide-usage.js"');
      expect(configured).toContain('type="checkbox" data-usage-choice');
      expect(configured).not.toContain('data-usage-choice checked');
      expect(configured).toContain('aria-describedby="usage-notice"');
      expect(configured).toMatch(/<p id="usage-notice"[^>]*>[^<]*ekomloven §3-15/);
      expect(configured).toContain('href="/about#privacy"');
    });

    it('makes no claim the app cannot back up', () => {
      // The app exports WAV only (EXPORT_FORMATS); an earlier noscript block
      // promised MP3 and FLAC.
      expect(html).not.toMatch(/export[^.]*\b(MP3|FLAC)\b/i);
    });
  },
);

function hex(style: string, scheme: 'dark' | 'light', name: string): string {
  const block =
    scheme === 'dark'
      ? style.slice(0, style.indexOf('@media (prefers-color-scheme:light)'))
      : style.slice(style.indexOf('@media (prefers-color-scheme:light)'));
  const value = new RegExp(`--${name}:(#[0-9a-f]{6})`).exec(block)?.[1];
  if (!value) throw new Error(`no --${name} in the ${scheme} scheme`);
  return value;
}

function contrast(a: string, b: string): number {
  const lum = (h: string) => {
    const [r, g, bl] = [1, 3, 5].map((o) => {
      const c = parseInt(h.slice(o, o + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('guide page styles', () => {
  const html = renderContentPage(CONTENT_PAGES[0], CONTENT_PAGES);
  const style = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));

  it('drops the faint token that failed WCAG AA', () => {
    expect(style).not.toContain('--bone-faint');
  });

  it.each(['dark', 'light'] as const)(
    'keeps every text colour at 4.5:1 or better (%s)',
    (scheme) => {
      for (const text of ['bone', 'bone-dim']) {
        for (const surface of ['ink', 'panel']) {
          expect(
            contrast(hex(style, scheme, text), hex(style, scheme, surface)),
            `${text} on ${surface}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    },
  );
});

describe('guide page claims match the app', () => {
  const text = CONTENT_PAGES.map((page) =>
    renderContentPage(page, CONTENT_PAGES)
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' '),
  ).join(' ');

  it('quotes the segment count the scheduler actually uses at the default overlap', () => {
    // 4 minutes, 4-second chunks, 25 % overlap (sessionStore default).
    const chunk = 176_400;
    const segments = segmentCount(240 * 44_100, chunk, Math.round(chunk * 0.75));
    expect(segments).toBe(80);
    expect(text).toContain(`${segments} segments`);
    expect(text).not.toMatch(/sixty segments|roughly 18 minutes/i);
  });

  it('states the 30-minute cap instead of promising no length limit', () => {
    expect(text).toContain('up to 30 minutes');
    expect(text).not.toMatch(/no length limit|number or length of tracks|same memory as/i);
  });

  it('describes automatic retention and how to delete it, not a vanishing tab', () => {
    expect(text).not.toMatch(/audio is gone/i);
    expect(text).toContain('saved automatically');
    expect(text).toContain('Stored projects');
  });

  it('says muting does not change exports', () => {
    const instrumental = text.match(/Mute the vocal lane[^]*?bounced/g) ?? [];
    expect(instrumental.length).toBeGreaterThanOrEqual(2);
    for (const passage of instrumental) {
      expect(passage).toMatch(/playback only/);
      expect(passage).not.toMatch(/export the other five/i);
    }
  });
});
