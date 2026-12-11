# ADR-0011: Product analytics with PostHog

- **Status:** Accepted
- **Date:** 2026-12-11
- **Replaces:** the removed ADR-0005, ADR-0009 and ADR-0010
- **Related:** [ADR-0004](0004-cross-origin-isolation.md) (cross-origin
  isolation), [ADR-0007](0007-agentprose-on-guide-pages.md) (agentprose),
  [ADR-0008](0008-offlibrary-and-service-worker.md) (service worker)

## Context

The owner wants page views and a small set of product events from both the app
and the static guide pages. The owner runs a PostHog reverse proxy at
`https://yes.salnikov.no`. The origin sends COOP and COEP (ADR-0004) and refuses
cross-origin scripts on the guide pages (ADR-0007), so the SDK must be
bundled and served from this origin.

## Decision

- **One module, two entries.** `src/posthog.ts` holds the configuration. The
  app calls `startUsage()` from `AppSurface` whenever the pathname changes. The
  guide pages load the `guideAnalytics` chunk, which calls `startUsage()` once.
  Vite emits that chunk, and the content-page plugin adds its
  `<script type="module">` tag, only in builds that carry both variables.
- **Starts on every page load.** No control and no stored preference: when the
  build carries `VITE_POSTHOG_KEY` and `VITE_POSTHOG_HOST`, PostHog initialises
  on the first known page and sends one `$pageview` per page.
- **Proxy only.** `usageKey()` in `src/usageConfig.ts` returns a key only when
  the host is exactly `https://yes.salnikov.no`. Any other host, including
  PostHog's own ingestion hosts, compiles analytics out. There is no fallback.
- **SDK build.** `posthog-js/dist/module.slim.no-external`, initialised with
  `defaults: '2026-08-30'`, `cookieless_mode: 'always'`,
  `person_profiles: 'never'` and `persistence: 'memory'`. Autocapture,
  automatic page views and page leaves, exception and performance capture,
  session recording, surveys, feature flags, external dependency loading and
  request batching are all off. Text and element-attribute masking are on.
- **Explicit events.** `$pageview` and these product events, called through
  `track()`:
  - `audio_file_selected`, `sample_track_selected`
  - `separation_started`, `separation_completed`, `separation_retried`,
    `separation_cancelled`
  - `bpm_detected`, `sample_cut`
  - `stems_zip_exported`, `ableton_project_exported`
  - `support_prompt_clicked`
  - `operation_failed`
- **Wire allowlist.** `before_send` rebuilds every event from scratch. It keeps
  only:
  - the token and the cookieless `distinct_id`;
  - `$host` and `$pathname`;
  - a `$current_url` built from the matched route (`/`, `/about`, `/faq/`,
    `/how-to-separate-vocals/` or `/stem-splitter-online-free/`);
  - the event's allowlisted fields: enums, finite non-negative numbers and
    booleans.

  Anything else is dropped, including every other property, query string,
  hash and referrer. `operation_failed` carries only an operation category.
  Events on unknown paths are dropped.

- **No persistent storage; retired setting.** `persistence: 'memory'` keeps
  the SDK's state in memory for the life of the page, and this module never
  reads or writes `localStorage`, `sessionStorage` or cookies. The key
  `stemina:usage-counts`, which earlier releases wrote, is retired. Nothing reads, writes or removes it, so a stored
  value is inert and has no effect on analytics.

## Consequences

- Events reach the proxy only from builds where the repository's Actions
  variables `VITE_POSTHOG_KEY` and `VITE_POSTHOG_HOST` are set (see
  [deploying](../deploying.md)). Builds without both variables, including
  local and fork builds that do not set them, send nothing.
- A transport response from the proxy shows that the request was delivered. It
  does not show that PostHog stored the event. Check the project's event list.
- PostHog's cookieless mode requires the project setting
  [cookieless tracking](https://posthog.com/tutorials/cookieless-tracking) to be
  enabled; that is a dashboard setting and is not visible from this repository.
- `tests/unit/posthog.test.ts` pins the unconfigured and configured start, the
  inert retired key, and the allowlist.
- `scripts/check-isolation.mjs` still refuses cross-origin scripts on the guide
  pages. The entry is a same-origin module.
