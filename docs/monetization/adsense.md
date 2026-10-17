# Does AdSense belong on Stemina?

**Decision: not on the app, and not on the guide pages either while they share
the app's origin. Ads would need the guides on a separate origin, and that is
not worth building until those pages have real search traffic.**

Policy text below was read from Google's own help pages on 2026-10-17; quotes
are verbatim.

## The app screen (`/`): no

1. **It is a screen without publisher content.** Google Publisher Policies,
   _Inventory value_: "We do not allow Google-served ads on screens: without
   publisher-content or with low-value content, that are under construction,
   that are used for alerts, navigation or other behavioral purposes."
   ([Google Publisher Policies](https://support.google.com/adsense/answer/10502938?hl=en))
   The detail page adds: "The content you provide should be of value to the
   user and be the focal point for users visiting your site", and "Ads should
   not be placed on 'dead end' or no content screens (e.g., Thank You, Exit,
   Error pages, etc.)".
   ([Ads on screens without publisher-content](https://support.google.com/publisherpolicies/answer/11112688?hl=en))
   Stemina's screens are a drop zone, a progress screen, a player and an
   export panel — a tool, not content. The "Stopped" error screen is exactly
   the dead-end example.

2. **Attention is elsewhere during the long part.** A separation takes minutes
   (about 17.6 s per four-second segment on an integrated Iris Xe;
   `docs/troubleshooting.md`), and people switch tabs while it runs. Policy:
   "We do not allow Google-served ads: in apps or web pages that run in the
   background, … when the user's attention is expected to be elsewhere and not
   on the screen hosting the ad."
   ([Out of context ads](https://support.google.com/publisherpolicies/answer/11190357?hl=en))

3. **Every other screen is controls.** "Google-served ads should not overlay or
   be placed immediately next to interactive elements", naming "play buttons,
   download buttons, navigation buttons … video players, drop-down menus, or
   applications".
   ([Ads interfering](https://support.google.com/publisherpolicies/answer/11035030?hl=en))
   The studio is six lanes of solo/mute/gain, a transport and export buttons.

4. **It would break cross-origin isolation, and with it the fast CPU path.**
   The site is served with `COEP: require-corp` so WebAssembly can use threads
   (ADR-0004). MDN: the policy "applies to loaded resources, and resources in
   `<iframe>`s and nested frames", and `require-corp` blocks cross-origin
   `no-cors` resources without a CORP header.
   ([MDN: Cross-Origin-Embedder-Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Embedder-Policy))
   Ad creatives are third-party frames and images; serving them means dropping
   isolation on the app, which `check-isolation.mjs` exists to prevent.

5. **It would make the product's one promise false.** ADR-0005 (no analytics)
   rests on: "The only network request Stemina makes is fetching the model
   itself". Ads load scripts, frames and trackers from several origins.

6. **Consent.** "Partners using our publisher products—Google AdSense … are
   required to use a consent management platform (CMP) that has been certified
   by Google and integrates with the IAB's Transparency and Consent Framework
   (TCF) when serving personalized ads to users in" the EEA and UK (since
   16 January 2024) and Switzerland (since 31 July 2024).
   ([Consent management requirements](https://support.google.com/adsense/answer/13554116?hl=en))
   Norway is in the EEA. A consent banner on an app that tracks nothing is the
   wrong first impression.

## The guide pages: not on this origin

The three guide pages are real, hand-written content about the tool, so by
Google's policies they are the kind of screen ads are allowed on. They still
carry none, because they are served from the **same origin as the app**.

The app keeps every finished separation — the stems and a copy of the original
recording — in the origin private file system (`sink/archive.ts`). Storage is
partitioned by origin, not by path, so a third-party script running on
`stemina.bpmtech.no/faq/` has exactly the same access to that storage as the
app does. Loading it with `crossorigin="anonymous"` or relaxing COOP/COEP for
the guide routes changes nothing about that. Nothing suggests an ad script
would upload audio, but the product promise is that nothing on this origin
can, and an ad network's code is not ours to audit.

An earlier version of this branch added an opt-in `CONTENT_ADS_CLIENT` /
`CONTENT_ADS_SLOT` build switch that put AdSense on the guides and blanked
COOP/COEP for their routes. It was removed before release. The build now
**refuses** those variables (the `stemina:content-pages` plugin throws if
either is set, from the shell or any `.env.*` file), and
`scripts/check-isolation.mjs` fails if an emitted guide page contains ad code
or any cross-origin resource, or if any route in `staticwebapp.config.json`
overrides COOP/COEP. It reads the built output, not the environment, so it
judges what will actually be deployed.

### If ads are ever wanted

Put the guides on a **separate origin** — for example `guides.bpmtech.no` as
its own Static Web App — that never runs the app and so has no saved audio to
read. Link to the app from there. Then:

1. bpmtech.no is already in AdSense with `ads.txt` at the root. Google: "Google
   crawls and enforces ads.txt files placed on subdomains, where one exists, and
   is referenced from the ads.txt file on the root domain"
   ([Ads.txt FAQs](https://support.google.com/adsense/answer/9785052?hl=en)).
   Whether a subdomain serves under the parent domain's approval is
   **unverified**; check the Sites page in AdSense.
2. Publish a Google-certified CMP message (AdSense → Privacy & messaging) for
   EEA/UK/Switzerland traffic.
3. Compare against the support link's results first: three pages with no
   search history will earn close to nothing, and a consent banner is a poor
   first impression for a site whose pitch is "nothing leaves your device".
4. The program policies also say "AdSense code may not be placed in
   inappropriate places such as pop-ups, emails or software" — another reason
   the app itself stays out.
   ([AdSense Program policies](https://support.google.com/adsense/answer/48182?hl=en))
