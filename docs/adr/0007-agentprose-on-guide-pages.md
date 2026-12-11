# ADR-0007: agentprose on the guide pages, served from this origin

- **Status:** Accepted
- **Date:** 2026-10-18
- **Related:** ADR-0004 (cross-origin isolation), ADR-0005 (no analytics)

## Context

Stemina is registered with [agentprose Cloud](https://agentprose.cloud), which
keeps a search index of the site and gives AI agents in the browser read-only
WebMCP tools for it (search the guides, read one as Markdown, quote it with a
deep link) through the open-source [agentprose](https://www.npmjs.com/package/agentprose)
script. The dashboard's install snippet loads that script from jsDelivr.

Two existing rules constrain where and how it can run:

- The guide pages share an origin with the app, so any script on them can read
  the app's origin-private storage: saved stems and original recordings.
  `scripts/check-isolation.mjs` therefore refuses cross-origin scripts there.
- At the time, ADR-0005 ruled out analytics. [ADR-0009](0009-opt-in-usage-counts.md)
  later allowed opt-in product measurement, without changing where agentprose runs.
  [ADR-0010](0010-legal-basis-for-usage-counts.md) lists the Cloud beacon as an
  open consent question.

## Decision

- The script runs on the guide pages only (`/how-to-separate-vocals/`,
  `/stem-splitter-online-free/`, `/faq/`), once, in the `<head>`, with `defer`.
- It is served from this origin, at `/vendor/agentprose/<version>/`, copied at
  build time from the exact-pinned `agentprose` devDependency. package-lock.json
  fixes the bytes. `AGENTPROSE_VERSION` in `src/content/agentprose.ts` is read
  from that pin (a range is refused), and the build fails if the installed
  version disagrees.
- The app shell (`index.html`) carries no agentprose, and the build check says so.
- The build also writes `/agentprose.json` (every guide page plus llms.txt as
  inline Markdown, the format agentprose Cloud reads first) and `/feed.xml`
  (Atom, linked from every page's `<head>`).

## What the script does on the network

Nothing on page load: it registers its tools without a request. When an AI
agent calls a site-wide tool it reads `/agentprose.json` from this origin; a
search goes to `agentprose.cloud/v1/search`, and each tool call sends a beacon
to `agentprose.cloud/v1/collect` with the tool name, outcome, timing, page URL,
search query (up to 200 characters), result counts and a random per-page-load
id, never page content and never anything from the app. Both endpoints answer
with CORS for this origin, so cross-origin isolation (COEP `require-corp`) is
unaffected. The FAQ says this in plain words.

## Updates (amended 2026-10-18)

agentprose Cloud now recommends its evergreen channel,
`https://agentprose.cloud/v/0/agentprose.min.js`, which always serves the latest
compatible 0.x (cached about an hour), so library fixes reach sites without a
code change. Stemina does not use it: it is a cross-origin script, so the
isolation check rejects it, and it would let code that nobody here reviewed run
next to the saved stems.

The self-hosted copy gets an update path instead:

- `.github/dependabot.yml` checks npm daily and opens a PR as soon as a new
  agentprose 0.x is published (majors are ignored and taken on purpose).
- That PR only touches the pin in package.json and package-lock.json; the
  vendored path, the script tag and the index generator follow the pin, so
  Verify builds and checks exactly what would ship.
- `npm run agentprose:update` does the same by hand (latest 0.x, exact pin).
- The tag carries `data-polyfill="false"`. From 0.1.1 agentprose injects the
  MCP-B WebMCP polyfill from cdn.jsdelivr.net in browsers without native
  WebMCP; that would be a cross-origin script added at runtime, which the
  static check cannot see, so it is off here and the build check requires it
  (a same-origin polyfill path would also pass). Browsers with native WebMCP,
  or an extension that provides it, still get the tools.

Trade-off: fixes arrive in a day plus a review and a deploy, not within the
hour the evergreen channel gives, and someone has to merge the PR. In exchange
the bytes on this origin are always ones that passed review and the build
check, and nothing changes underneath the app.

## Consequences

- Upgrading agentprose is a reviewed PR (usually Dependabot's) that changes the
  exact pin; nothing else needs editing. The versioned path makes the files
  safe to cache for a year.
- The jsDelivr one-liner from the dashboard would also work functionally
  (jsDelivr sends `Cross-Origin-Resource-Policy: cross-origin`), but it would put
  third-party code on the app's origin and make a cross-origin request on every
  guide page view, which is exactly what the isolation check exists to prevent.
