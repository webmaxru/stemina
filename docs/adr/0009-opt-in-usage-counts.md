# ADR-0009: Visitor opt-in for cookieless usage counts

- **Status:** Superseded by [ADR-0010: Consent for usage counts where the law requires it](0010-legal-basis-for-usage-counts.md). The opt-in remains, now for a legal reason; the Do Not Track / Global Privacy Control block was removed. The decision below is historical.
- **Supersedes:** [ADR-0005](0005-no-analytics.md) for optional product analytics

## Decision

Audio, filenames, clip names, diagnostic logs and exception text stay local.
The app and static guides offer the same unchecked **Share cookieless usage
counts with PostHog EU** control. No PostHog initialization, configuration
request or pageview occurs until the visitor chooses it. Only the on/off
preference is saved by Stemina. Clearing site data resets it; unchecking
stops new events across tabs. Browser Do Not Track and Global Privacy Control
also suppress measurement.

The self-hosted SDK sends explicit pageviews for known paths and named operations
(file selection, demo, separation, retry/cancel, BPM, cut, export and support).
Fields are limited to operation categories, settings, counts, durations, BPM,
confidence, stem type, save status and support provider. Failures send only
the operation name. The final payload drops arbitrary properties, full URLs,
referrers, query strings, hashes, DOM text and person properties. No
autocapture, replay, raw exceptions, remote scripts, analytics cookies or
persistent visitor identifiers.

Requests go through **yes.salnikov.no** to PostHog EU. The proxy and receiver
see ordinary connection metadata such as IP and user agent. PostHog describes
[using a daily salted hash](https://posthog.com/tutorials/cookieless-tracking) for
cookieless audience measurement; this is not a claim that the network is anonymous.

## Consequences

These are counts from participating visitors, not all users. They can identify
frequent failures but cannot recover a recording or explain an individual
failure. Detailed diagnostics remain available locally. Missing/blocked
analytics must not prevent processing audio. See [deployment setup](../deploying.md).
