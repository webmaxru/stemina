# ADR-0010: Consent for usage counts where the law requires it

- **Status:** Accepted
- **Date:** 2026-12-11
- **Supersedes:** [ADR-0009](0009-opt-in-usage-counts.md)
- **Related:** [ADR-0007](0007-agentprose-on-guide-pages.md) (agentprose),
  [ADR-0008](0008-offlibrary-and-service-worker.md) (service worker)

This is an engineering record of how the site maps to the rules below. It is not
legal advice and does not certify that the site complies with the law.

## Context

ADR-0009 made usage counts opt-in as a voluntary product rule. It also blocked
the control for visitors whose browser sent Do Not Track or Global Privacy
Control. The owner's direction is now to follow what the law requires, not to
add voluntary rules. The site is run from Norway, so Norwegian and EEA rules are
the baseline. Other jurisdictions were not assessed.

Sources read on 2026-12-11:

- Nkom,
  [Informasjonskapsler (cookies)](https://nkom.no/internett/informasjonskapsler-cookies)
  (updated 16 May 2025). Since 1 January 2025, ekomloven §3-15 requires
  GDPR-standard consent before information is stored on, or read from, a user's
  device. The rule does not depend on the technology used, and it covers all
  information, not only personal data. There are two exceptions. The first is
  storage or access whose only purpose is to transmit a communication. The
  second is storage or access that is strictly necessary for a service the user
  has explicitly asked for.
- Datatilsynet,
  [Bruk av informasjonskapsler og andre sporingsteknologier](https://www.datatilsynet.no/personvern-pa-ulike-omrader/internett-og-apper/bruk-av-informasjonskapsler-og-andre-sporingsteknologier/)
  (updated 3 April 2025). The consent rule in §3-15 sits alongside the GDPR's
  legal bases; legitimate interest cannot replace it. Consent must be given by
  an active act, without pre-ticked boxes. Refusing must be as easy as
  accepting, and withdrawing must be easy. The visitor must be told what is
  processed, why and by whom before it happens.
- EDPB
  [Guidelines 2/2023 on the technical scope of Art. 5(3) ePrivacy Directive](https://www.edpb.europa.eu/system/files/documents/2024-10/edpb_guidelines_202302_technical_scope_art_53_eprivacydirective_v2_en_0.pdf)
  (v2, adopted 7 October 2024):
  - §32–34: JavaScript that makes the browser send information is within scope.
  - §44 and §53: information used only on the device is not "access", but
    information produced locally and then sent to a server is.
  - §55: tracking based on the IP address is within scope.
  - §40 and §56: being in scope does not settle whether consent is needed;
    the exceptions are assessed case by case.
- PostHog,
  [Cookieless tracking](https://posthog.com/tutorials/cookieless-tracking).
  With `cookieless_mode: 'always'` the SDK stores nothing on the device. The
  server counts visitors by hashing the team ID, a daily salt, the IP address,
  the user agent and the hostname. The project must have **Enable cookieless
  tracking** switched on. PostHog's view that this needs no banner is the
  vendor's statement, not an exception in Norwegian law.

## What the browser actually does

The sources of truth are `src/posthog.ts`, `src/usageConfig.ts` and
`src/guideAnalytics.ts`.

- Before the visitor ticks the box, the SDK is never initialized. No request,
  feature flag call or configuration fetch is made.
- After the tick, the self-hosted slim SDK posts named events to
  `https://yes.salnikov.no/e/`, the owner's proxy to PostHog EU. There is no
  fallback to PostHog's own hosts.
- `before_send` rebuilds every event from an allowlist:
  - a known page path, never a full URL, query or hash;
  - named operations;
  - fixed enum settings and outcomes;
  - counts, durations, BPM and confidence;
  - a failed operation's name, never its error text.

  Audio, filenames, clip names, typed text, referrers, DOM content and raw
  errors are dropped.

- PostHog stores nothing on the device (`persistence: 'memory'`). Stemina stores
  only the choice, as `stemina:usage-counts`, in its own `localStorage`.
- The request carries the visitor's IP address and user agent, which PostHog
  uses for the daily visitor hash.

## Decision

**Usage counts need prior consent, so the opt-in stays, and it stays because
the law requires it.** Three steps lead to that conclusion:

- The browser sends information produced on the device: the settings and
  outcomes listed above. Under EDPB §32–34 and §53 that is access. The IP
  address and user agent are used to count visitors, which is the
  IP-based tracking described in §55.
- Counting usage is not strictly necessary to separate a track, and the
  transmission exception does not apply. Nkom lists no exception for audience
  measurement.
- Cookieless mode removes storage on the device. It does not remove the access.

This conclusion is about this implementation, not every possible way of
measuring use. Counting without consent would need a different design, such as
first-party server-side counting that does not track IP addresses, together
with an exception assessment for that design. That is a separate decision and
has not been made.

The consent mechanism, mapped to the requirements:

| Requirement                           | Implementation                                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Prior consent, given by an active act | The box is unticked by default (`defaultSharing = false`). Nothing runs until it is ticked.               |
| Informed, at the control              | The label and an explanation next to it on the app and guides, linking to `/about#privacy`.               |
| As easy to withdraw as to give        | Untick the same box. This stops new events at once and in other open tabs.                                |
| A refusal is respected                | A stored `off` stays off. If storage is blocked, a tick cannot be saved: the box unticks and is disabled. |
| Documentable                          | By design and by tests: no event leaves before the tick. No per-visitor consent receipt is kept.          |

**The voluntary Do Not Track / Global Privacy Control block is removed.**
Neither signal is a legal requirement under the Norwegian rules above.
Collection still requires the visitor's own tick, and a specific, later act of
consent is valid consent. GDPR Art. 21(5) objections by automated means concern
processing based on legitimate interest or a public task, not consent. To
restore the block, reintroduce `privacySignal()` in `src/posthog.ts` from
ADR-0009's revision and check it in `sharing()` and `bindUsagePreference()`.

To switch usage counts off entirely, leave either Actions variable
(`VITE_POSTHOG_KEY` or `VITE_POSTHOG_HOST`) unset. The build then contains no
control and makes no analytics request.

## Other device storage, against the same exceptions

This is a reading of the "strictly necessary for a service the user asked for"
exception, not a certification. The site sets no cookies.

| Storage or access                                                               | Purpose                                    | Reading                                                                                                                               |
| ------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `stemina:usage-counts`                                                          | Remembers the consent choice               | Needed to respect the choice                                                                                                          |
| `stemina-theme`, welcome/support dismissals, the launch banner, `stemina:debug` | Interface state the visitor set            | Remembers a setting the visitor chose                                                                                                 |
| OPFS model cache, saved projects, `stemina:model-store`, `persist()`            | The separation the visitor started         | Strictly necessary for the requested service                                                                                          |
| Hugging Face model download                                                     | Fetches the model the visitor asked to run | Strictly necessary; the request carries ordinary connection data only                                                                 |
| `navigator.storage.estimate()`, GPU adapter details                             | Used on the device to choose settings      | Not access while it stays on the device (EDPB §44). It leaves the device only inside opted-in events                                  |
| Service worker and its precache                                                 | Offline start and faster loads             | **Least certain.** It registers by default, and a first-time visitor has not explicitly asked for offline use. `?sw=off` turns it off |

## Open items for the owner

- **agentprose Cloud beacon on the guide pages.** With `data-cloud`, agentprose
  0.1.6 always sends a beacon to `agentprose.cloud/v1/collect` when an AI agent
  calls one of its tools. The beacon carries:
  - the tool name, whether the call succeeded, its duration and a short error code;
  - the page URL;
  - the search query, up to 200 characters;
  - the result count, a citation verdict, a post URL argument;
  - a random ID for the page load.

  The library offers no switch that keeps Cloud search but turns the beacon
  off. By the reasoning above, the beacon is not strictly necessary for the
  search the agent asked for, so it likely needs the same consent. Three options:
  - drop `data-cloud` and `data-key`, so search uses the local `/agentprose.json`
    and nothing goes to agentprose Cloud;
  - load the Cloud attributes only after consent;
  - accept the risk.

  The FAQ now describes what the beacon sends. No change to the integration was
  made here, because it removes a feature ADR-0007 chose and the unit tests
  pin.

- **GDPR information.** The IP address is personal data, and consent is the
  natural legal basis. The site does not yet name a controller and contact
  details, retention, recipients and processors, transfers, or how to exercise
  data protection rights. The attribution "Made in Norway by Maxim Salnikov" is
  not a controller statement. None of this was invented here; the owner needs
  to supply it.
- **PostHog backend.** Whether **Enable cookieless tracking** is switched on,
  how long data is retained, and what the proxy forwards are not visible from
  this repository. They have not been verified. A 200 from the proxy shows only
  that the proxy accepted the request, not that PostHog stored the event.
- **Proof of consent.** Consent is shown by design and by tests, not by a
  receipt for each visitor. A per-visitor receipt would itself mean storing or
  sending more data.
- **Other jurisdictions.** For example, businesses covered by California law
  must treat GPC as an opt-out of sale or sharing. That was not assessed.

## Consequences

- The behaviour visitors see is unchanged, with one exception: a browser
  sending DNT or GPC no longer disables the box, and a visitor using one can
  now opt in.
- The privacy explanation is shown at the control on the app and guides, and in
  full on the About page.
- Copy must not claim the site has no analytics, or that cookieless means no
  consent is needed.
