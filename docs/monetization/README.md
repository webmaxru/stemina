# Monetization

Stemina stays free, private and upload-free. Everything here is built so that
promise does not need a qualifier: with the defaults, the app makes the same
single network request it always has — the model download — and nothing else.

| Lever                                                                                               | State                                                                          | Where                                                       |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| "Support Stemina" link + thank-you note after a successful separation                               | Built, **off until `VITE_SUPPORT_URL` is set**                                 | `src/features/support/`                                     |
| Guide pages for search traffic (`/how-to-separate-vocals/`, `/stem-splitter-online-free/`, `/faq/`) | Built, live on next deploy                                                     | `src/content/`, `stemina:content-pages` in `vite.config.ts` |
| AdSense                                                                                             | **Not on the app, ever.** Optional on the guide pages only, **off by default** | [adsense.md](adsense.md)                                    |
| Pro tier                                                                                            | Concept only, no code                                                          | [pro-tier.md](pro-tier.md)                                  |

## The support link

- One build variable: `VITE_SUPPORT_URL`. Accepted: `https://ko-fi.com/<name>`,
  `https://buymeacoffee.com/<name>`, `https://github.com/sponsors/<name>`,
  `https://opencollective.com/<name>`, `https://liberapay.com/<name>`. Anything
  else (other hosts, `http:`, credentials in the URL) is ignored and nothing
  renders.
- Where it shows: a footer link on every app screen, and a one-line note under
  the stats in the studio.
- When the note shows: only when a separation **just finished in this page on
  the visitor's own file** — never on a restored session (`elapsedMs === null`),
  never on the 15-second demo sample, never with zero stems. "Not now" snoozes
  it for 30 days; clicking through snoozes it for 180 days (one `localStorage`
  key, `stemina-support-prompt`, holding a timestamp).
- What it loads: nothing. A plain `<a target="_blank" rel="noopener noreferrer">`.
  The site-wide `Referrer-Policy: no-referrer` means even the click does not
  tell the provider where it came from. No widget, no script, no image.
- Testing without a real separation: `tests/unit/support.test.tsx` covers the
  rules and the component; for a visual check run
  `VITE_SUPPORT_URL=https://ko-fi.com/<name> npm run dev` and open
  `/dev-preview.html`, which seeds a finished separation.

## Deploy variables

`.github/workflows/deploy.yml` passes these from **repository variables**
(Settings → Secrets and variables → Actions → _Variables_). Unset means off.

| Variable                                           | Effect                                                                |
| -------------------------------------------------- | --------------------------------------------------------------------- |
| `VITE_SUPPORT_URL`                                 | Support link + post-separation note                                   |
| `VITE_PRODUCT_HUNT_URL`, `VITE_PRODUCT_HUNT_BADGE` | Product Hunt footer badge (see `docs/producthunt`)                    |
| `CONTENT_ADS_CLIENT`, `CONTENT_ADS_SLOT`           | AdSense on the guide pages only — read [adsense.md](adsense.md) first |

## The guide pages

Plain HTML rendered at build time from `src/content/pages.ts` into
`dist/<path>/index.html`, so crawlers get complete pages without running the
app. Each has a unique title and description, a trailing-slash canonical
(Static Web Apps redirects `/faq` → `/faq/` under `trailingSlash: "auto"`),
Open Graph tags, `BreadcrumbList` plus `Article` or `FAQPage` JSON-LD, and an
entry in `public/sitemap.xml`. They use only same-origin resources (the
self-hosted fonts under `/talk/fonts/`, inline CSS). `check-isolation.mjs`
fails the build if a page is missing, not canonical, not in the sitemap, not
fallback-excluded, or loads anything cross-origin while ads are off.

Every claim on those pages is about this app and is checkable in the code or
`docs/`. If a fact changes (model size, formats, speeds), change the page.

While writing them, the app's own metadata turned out to promise MP3 and FLAC
export (`index.html` JSON-LD and noscript, `llms.txt`); the app exports WAV
only (`EXPORT_FORMATS`), so those lines were corrected.
