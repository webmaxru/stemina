import { AGENTPROSE_SCRIPT_TAG, FEED_PATH } from './agentprose';
import { SITE_ORIGIN, type ContentPage } from './pages';
import { USAGE_DETAILS_HREF, USAGE_LABEL, USAGE_NOTICE } from '../usageNotice';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** JSON for a <script type="application/ld+json"> block, safe against `</script>`. */
function jsonLd(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(/</g, '\\u003c');
}

const STYLE = `
@font-face{font-family:'Saira Condensed';font-weight:700;font-display:swap;src:url(/talk/fonts/saira-condensed-700.woff2) format('woff2')}
@font-face{font-family:'IBM Plex Sans';font-weight:400;font-display:swap;src:url(/talk/fonts/plex-sans-400.woff2) format('woff2')}
@font-face{font-family:'IBM Plex Mono';font-weight:400;font-display:swap;src:url(/talk/fonts/plex-mono-400.woff2) format('woff2')}
:root{--ink:#0c0a09;--panel:#14100d;--rule:#2a231c;--rule-bright:#3d332a;--bone:#ede6da;--bone-dim:#a99f92;--accent:#ffc244;color-scheme:dark}
@media (prefers-color-scheme:light){:root{--ink:#f4f1eb;--panel:#fffdf8;--rule:#d7d0c5;--rule-bright:#b7aea1;--bone:#211d19;--bone-dim:#5f574e;--accent:#8a5a00;color-scheme:light}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--ink);color:var(--bone-dim);font:400 1.0625rem/1.65 'IBM Plex Sans',system-ui,sans-serif}
a{color:var(--bone);text-underline-offset:.2em}
a:hover,a:focus-visible{color:var(--accent)}
.top,.page,.foot{max-width:44rem;margin:0 auto;padding:0 1.25rem}
.top{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding-top:1.25rem;padding-bottom:1.25rem;border-bottom:1px solid var(--rule)}
.brand{font:700 1.5rem/1 'Saira Condensed',sans-serif;letter-spacing:.06em;text-transform:uppercase;text-decoration:none;color:var(--bone)}
.top nav{font-size:.9375rem;display:flex;gap:1rem;flex-wrap:wrap}
.crumbs{font:400 .8125rem/1.4 'IBM Plex Mono',monospace;color:var(--bone-dim);margin:2rem 0 .5rem}
.crumbs a{color:var(--bone-dim)}
h1{font:700 clamp(2.1rem,6vw,3rem)/1.05 'Saira Condensed',sans-serif;color:var(--bone);margin:0 0 1rem;letter-spacing:.01em}
h2{font:700 1.6rem/1.15 'Saira Condensed',sans-serif;color:var(--bone);margin:2.5rem 0 .75rem;letter-spacing:.01em}
h3{font-size:1.0625rem;color:var(--bone);margin:1.75rem 0 .35rem}
.lede{font-size:1.1875rem;color:var(--bone)}
strong{color:var(--bone)}
li{margin:.35rem 0}
table{width:100%;border-collapse:collapse;margin:1rem 0;font-size:.9375rem}
th,td{text-align:left;vertical-align:top;padding:.6rem .5rem;border-bottom:1px solid var(--rule)}
th{color:var(--bone)}
.cta{margin:2.5rem 0 1rem}
.button{display:inline-block;padding:.8rem 1.2rem;border:1px solid var(--rule-bright);border-left:2px solid var(--accent);border-radius:6px;background:var(--panel);color:var(--bone);text-decoration:none;font-weight:400}
.related{font-size:.9375rem}
.updated{font:400 .8125rem/1.4 'IBM Plex Mono',monospace;color:var(--bone-dim)}
.foot{margin-top:3rem;padding-top:1.25rem;padding-bottom:2.5rem;border-top:1px solid var(--rule);font-size:.875rem;color:var(--bone-dim)}
.foot a{color:var(--bone-dim)}
.usage-notice{max-width:42rem;margin:.5rem 0 1rem;font-size:.8125rem;line-height:1.5}
`;

function faqBody(page: ContentPage): string {
  if (!page.faq) return '';
  const items = page.faq.map(
    (item) =>
      `<section>\n<h2>${escapeHtml(item.question)}</h2>\n<p>${item.answerHtml}</p>\n</section>`,
  );
  return (
    items.join('\n') +
    `\n<p class="cta"><a class="button" href="/">Open Stemina</a></p>
<p class="related">Guides: <a href="/how-to-separate-vocals/">how to separate vocals</a> · <a href="/stem-splitter-online-free/">a free stem splitter in your browser</a></p>`
  );
}

/**
 * Turn a ContentPage into a complete, self-contained HTML document.
 *
 * Self-contained on purpose: the page is served cross-origin isolated like the
 * rest of the site (COEP: require-corp), so it uses only same-origin resources —
 * the fonts already self-hosted for the talk deck — and inline CSS. It loads
 * nothing from any other origin.
 *
 * There is deliberately no ad slot. These pages share an origin with the app,
 * so any third-party script on them could read the app's origin-private file
 * system — saved stems and original recordings included. Ads, if ever wanted,
 * belong on a separate origin; see docs/monetization/adsense.md.
 *
 * Both agentprose and the optional usage-counts entry are served from this
 * origin, never from a CDN (ADR-0007 and ADR-0010).
 */
export function renderContentPage(page: ContentPage, all: readonly ContentPage[], usageScript?: string): string {
  const url = `${SITE_ORIGIN}${page.path}`;
  const body = page.faq ? faqBody(page) : page.body;

  const graph: unknown[] = [
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Stemina', item: `${SITE_ORIGIN}/` },
        { '@type': 'ListItem', position: 2, name: page.h1, item: url },
      ],
    },
    page.faq
      ? {
          '@type': 'FAQPage',
          '@id': `${url}#faq`,
          url,
          name: page.title,
          inLanguage: 'en',
          datePublished: page.published ?? page.lastmod,
          dateModified: page.lastmod,
          isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
          mainEntity: page.faq.map((item) => ({
            '@type': 'Question',
            name: item.question,
            acceptedAnswer: { '@type': 'Answer', text: item.answer },
          })),
        }
      : {
          '@type': 'Article',
          '@id': `${url}#article`,
          headline: page.h1,
          description: page.description,
          url,
          mainEntityOfPage: url,
          inLanguage: 'en',
          datePublished: page.published ?? page.lastmod,
          dateModified: page.lastmod,
          image: `${SITE_ORIGIN}/og-cover.png`,
          author: { '@type': 'Person', name: 'Maxim Salnikov', url: 'https://github.com/webmaxru' },
          about: { '@id': `${SITE_ORIGIN}/#app` },
          isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
        },
  ];

  const nav = all
    .filter((other) => other.path !== page.path)
    .map((other) => `<a href="${other.path}">${escapeHtml(navLabel(other))}</a>`)
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title)}</title>
<meta name="description" content="${escapeHtml(page.description)}">
<link rel="canonical" href="${url}">
<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1">
<meta name="author" content="Maxim Salnikov">
<meta name="theme-color" content="#0c0a09">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Stemina">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${escapeHtml(page.title)}">
<meta property="og:description" content="${escapeHtml(page.description)}">
<meta property="og:image" content="${SITE_ORIGIN}/og-cover.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:locale" content="en">
<meta property="article:published_time" content="${page.published ?? page.lastmod}">
<meta property="article:modified_time" content="${page.lastmod}">
<meta property="article:author" content="Maxim Salnikov">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(page.title)}">
<meta name="twitter:description" content="${escapeHtml(page.description)}">
<meta name="twitter:image" content="${SITE_ORIGIN}/og-cover.png">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="alternate" type="application/atom+xml" title="Stemina guides" href="${FEED_PATH}">
<link rel="preload" href="/talk/fonts/saira-condensed-700.woff2" as="font" type="font/woff2" crossorigin>
<style>${STYLE}</style>
<script type="application/ld+json">
${jsonLd({ '@context': 'https://schema.org', '@graph': graph })}
</script>
${AGENTPROSE_SCRIPT_TAG}
<script src="/sw-register.js" defer></script>
${usageScript ? `<script type="module" src="${escapeHtml(usageScript)}"></script>` : ''}
</head>
<body>
<header class="top">
<a class="brand" href="/">Stemina</a>
<nav aria-label="Guides">${nav}</nav>
</header>
<main class="page">
<p class="crumbs"><a href="/">Stemina</a> / ${escapeHtml(navLabel(page))}</p>
<article>
<h1>${escapeHtml(page.h1)}</h1>
<p class="lede">${escapeHtml(page.lede)}</p>
${body}
<p class="updated">Last updated <time datetime="${page.lastmod}">${formatDate(page.lastmod)}</time></p>
</article>
</main>
<footer class="foot">
${usageScript ? `<label><input type="checkbox" data-usage-choice aria-describedby="usage-notice"> ${escapeHtml(USAGE_LABEL)}</label>\n<p id="usage-notice" class="usage-notice">${escapeHtml(USAGE_NOTICE)} <a href="${USAGE_DETAILS_HREF}">Privacy details</a></p>` : ''}
<p>Stemina · <a href="/">open the app</a> · <a href="/about">about</a> · Made in Norway by <a href="https://www.linkedin.com/in/webmax/" rel="noopener noreferrer">Maxim Salnikov</a></p>
</footer>
</body>
</html>
`;
}

function navLabel(page: ContentPage): string {
  if (page.path === '/faq/') return 'FAQ';
  if (page.path === '/how-to-separate-vocals/') return 'Separate vocals';
  return 'Stem splitter';
}

function formatDate(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  const months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  return `${day} ${months[month - 1]} ${year}`;
}
