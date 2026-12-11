# ADR-0005: No analytics, not even cookieless

- **Status:** Superseded by [ADR-0009: Visitor opt-in for cookieless usage counts](0009-opt-in-usage-counts.md), itself superseded by [ADR-0010](0010-legal-basis-for-usage-counts.md). The decision below is historical.
- **Date:** 2026-07-29
- **Supersedes:** the "cookieless Application Insights" item in the original plan

## Context

The plan for this app included cookieless Real User Monitoring through Azure
Application Insights. The appeal was real: WebGPU availability, execution
provider fallbacks, model download failures and per-device throughput are
exactly the things you cannot learn from a laptop, and a browser-only AI app
lives or dies on how it behaves across a long tail of hardware.

Cookieless Application Insights is also a genuinely respectful option. It sets
no cookies, needs no consent banner, and can be configured to collect nothing
that identifies a person.

## Decision

Ship no analytics of any kind.

## Why

The product makes one promise, in three places, in plain language:

> There is no server. Nothing you open is uploaded, and no audio leaves this
> tab. The only network request Stemina makes is fetching the model itself,
> once, and caching it on this device.

That sentence is the reason someone would trust this app with an unreleased
mix. Adding telemetry would make it false. Not misleading — false. We would
then have to soften it to something like "the only request *involving your
audio*", and the moment the claim needs a qualifier it stops doing its job.

The trade is therefore not "privacy versus insight". It is "a verifiable
promise versus aggregate diagnostics", and for this app the promise is the
feature. A person can open devtools, watch the network tab, and confirm that
the only outbound request is to `huggingface.co`. That is worth more than
knowing the WebGPU adoption rate among visitors.

Two supporting points:

- The diagnostics are not lost, only relocated. The device rail reports what
  the machine can do, the run screen reports throughput and any execution
  provider fallback, and both are visible to the person in front of the screen.
  A bug report can carry that information deliberately rather than
  automatically.
- Analytics would add a third-party origin to a page that is deliberately
  cross-origin isolated, which is one more thing to keep working.

## Consequences

- We will not know how many people hit the WASM fallback, or how often a model
  download fails. Accepted.
- Any future change here needs to come with a change to the copy, and should be
  opt-in rather than on by default.
- No Application Insights resource is provisioned, which also keeps the Azure
  footprint to a single free-tier Static Web App.
