# Stemina Pro — concept (no code)

A paid tier that keeps the free app whole. Nothing here is built; it is a plan
to test, written on 2026-10-17.

## Ground rules

- **The free app does not shrink.** Six stems, the studio, the slice bench,
  batch queue, WAV/ZIP/Ableton export, offline use: all stay free. Pro adds;
  it never takes away.
- **Still nothing uploaded.** Pro features run on the device like everything
  else. The only extra network request is licence activation, made once when
  the person pastes a key, and the copy must say so.
- **No paywall on the model itself.** The free tool runs a checkpoint whose
  provenance is "not fully documented upstream" (`NOTICE.md`). Charging for
  access to those weights is the wrong place to start; charge for the work
  Stemina adds around them. Get a clear answer on the weights before selling
  anything that depends on a new model, too.

## What people would pay for

Ranked by (likely demand × confidence it can run in a browser). Each is a
hypothesis to validate, not a promise.

| #   | Feature                                                                                                             | Why it is worth paying for                                                                        | Feasibility on-device                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Stem → MIDI** for bass, piano, guitar and vocal melody                                                            | Producers and learners want notes, not just audio; it turns a separation into a transcription     | A small polyphonic transcription model in ONNX Runtime Web, same pipeline. Pick one with a permissive licence and check it.                                    |
| 2   | **More export targets** — MP3/FLAC via WebAssembly encoders, Logic / REAPER / FL Studio projects alongside Ableton  | Saves a manual step for everyone not on Live; FLAC/MP3 is the most common ask an export menu gets | Encoders exist as WASM; check each licence (LAME is LGPL). DAW project formats need the same clone-don't-synthesise care as `.als` (see copilot-instructions). |
| 3   | **Instrumental / acapella bounce** — one file from any subset of stems, plus loop export at the detected BPM        | The single most common reason people separate a song                                              | Easy: sum stems, reuse the BPM grid. **Consider shipping the plain bounce free** — it is cheap, and it is the hook.                                            |
| 4   | **Folder in, folder out** — pick a folder, get stems written next to each file (File System Access API on Chromium) | Batch already exists; writing results automatically is the paid convenience                       | Chromium-only; graceful fallback to ZIP elsewhere.                                                                                                             |
| 5   | **Higher-quality mode** — a vocal-specialist model or a two-model ensemble for vocals                               | Cleaner vocals for remixers and karaoke makers                                                    | Doubles download and run time. Only with weights whose licence permits it.                                                                                     |
| 6   | **Commercial-use pack** — invoice, a named licence for studios and teachers, priority email support                 | Organisations need paperwork more than features                                                   | No code.                                                                                                                                                       |

## Pricing hypothesis

The compute runs on the buyer's machine, so the marginal cost of a customer is
roughly the payment fee. That favours **one price, paid once**:

- **Pro (personal): €24 one-time**, all 1.x updates, 3 activations.
- **Pro (studio / education): €79 one-time**, 10 activations, invoice.
- Launch offer: €15 for the first 100 buyers, which doubles as the demand test.

Why not a subscription: no server costs to recover, and "rent a tool that runs
on my own GPU" is a hard sell to this audience. Revisit only if Pro grows a
cost of its own.

How to test before building: add a "Pro is coming — notify me" link next to the
support link that points at a pre-order or waitlist page on the payment
platform. Ten real pre-orders is a signal; zero after a Product Hunt launch is
an answer.

## Payment platforms that fit a client-only app

All three below are merchants of record (they handle VAT, which matters when
selling from Norway to the EU), and the two with licence keys can be validated
straight from the browser. CORS was checked from this machine on 2026-10-17:
both APIs answer with `Access-Control-Allow-Origin: *`, so a cross-origin
isolated page can call them in `cors` mode.

| Platform          | Licence keys                                                                                                                                                                                                                     | Browser-callable validation                                                                                                                                                                                                                                                                                                                                                     | Fees (their pricing page)                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **Lemon Squeezy** | Yes — generated per purchase, with "License length" and "Activation limit" settings ([docs](https://docs.lemonsqueezy.com/help/licensing/generating-license-keys))                                                               | License API: activate, validate, deactivate at `https://api.lemonsqueezy.com`, separate from the main API, 60 requests/minute; statuses `inactive`, `active`, `expired`, `disabled` ([License API](https://docs.lemonsqueezy.com/api/license-api)). `POST /v1/licenses/validate` returned `{"valid":false,"error":"license_key not found."}` with CORS headers for a dummy key. | 5% + 50¢ per transaction ([pricing](https://www.lemonsqueezy.com/pricing))                              |
| **Polar**         | Yes — a "License Keys" benefit with expiry, activation limits, usage quotas and automatic revocation ([docs](https://polar.sh/docs/features/benefits/license-keys))                                                              | `POST https://api.polar.sh/v1/customer-portal/license-keys/validate` answered the preflight with CORS headers                                                                                                                                                                                                                                                                   | Starter: free plan, 5% + 50¢; paid plans lower the rate ([pricing](https://polar.sh/resources/pricing)) |
| **Paddle**        | **Not built in on Paddle Billing.** Paddle's own licensing article is marked "This is only applicable to Paddle Classic" ([help](https://www.paddle.com/help/start/intro-to-paddle/selling-a-mac-app-with-trials-and-licensing)) | You would issue keys yourself (webhook → your own server), which this app does not have                                                                                                                                                                                                                                                                                         | 5% + 50¢ per checkout transaction ([pricing](https://www.paddle.com/pricing))                           |

**Recommendation: Lemon Squeezy or Polar.** Both give a key per purchase and a
validation endpoint the browser can call directly, so Stemina stays serverless.
Paddle needs a backend to mint keys.

### What client-side licensing can and cannot do

- Flow: buy on the platform's hosted checkout (a plain link, like the support
  link) → key arrives by email → paste it in Stemina → one `activate` call →
  store the instance id in `localStorage` → re-`validate` at most weekly when
  online; keep working offline in between.
- It is an honour system. Anyone can patch JavaScript in their own browser.
  For a €24 tool aimed at musicians that is acceptable; do not spend effort on
  obfuscation.
- Privacy copy must change with it: "The only requests Stemina makes are the
  model download and, if you activate Pro, a licence check with
  <platform>."
