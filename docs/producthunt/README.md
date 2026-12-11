# Stemina on Product Hunt: launch kit

Everything needed to post Stemina on Product Hunt, written against the product as it is after this PR.
Product Hunt rules quoted here come from Product Hunt's own pages, listed in [Sources](#sources).

- **Launch plan, timeline and checklist:** [launch-plan.md](launch-plan.md)
- **FAQ and prepared replies:** [faq.md](faq.md)
- **Gallery (1270×760, real screenshots):** [gallery/](gallery/)

## Name

**Stemina**

## Tagline (max 60 characters, per PH's launch guide)

1. Split any song into six stems, right in your browser (52), recommended
2. Vocals, drums, bass, guitar, piano. No upload, no server. (57)
3. Stem separation that never leaves your browser tab (50)

## Description (max 260 characters)

> Stemina splits a song into vocals, drums, bass, guitar, piano and other with a transformer model running in your browser on WebGPU (or the CPU). Your audio is never uploaded. Mix, slice, and export WAVs, a ZIP or an Ableton Live project. Free.

(243 characters)

## Topics

PH advises including "only a few that most strongly relate to the product". Pick three or four of:
**Music**, **Artificial Intelligence**, **Web App**. Add **Open Source** only once the GitHub repo is public.

## Pricing tag

Free.

## Thumbnail

Use `public/icon-512.png` (square; PH recommends 240×240).

## Maker's first comment

PH's launch guide: "70% of products who achieved Product of the Day, Week, or Month had a first comment by the maker."
Draft to post as the first comment (edit freely, keep it in your voice):

> Hi Product Hunt! I'm Maxim, and I built Stemina because I wanted to take songs apart for practice and remixing without uploading my music to someone's server.
>
> Stemina splits any track into six stems: vocals, drums, bass, guitar, piano and "everything else". The separation model (BS-RoFormer-SW, exported to ONNX) runs entirely in your browser with ONNX Runtime Web: on your GPU through WebGPU, or on the CPU through WebAssembly when there is no GPU. The audio never leaves the tab.
>
> What you can do with the result:
> • solo, mute and balance the six stems on one clock
> • slice parts into a sample bin
> • detect the BPM
> • export WAV (16-bit or 32-bit float), a ZIP of all stems, or a ready-made Ableton Live project
>
> Honest notes:
> • The first run downloads the model once (353 MB on most machines) and caches it on your device.
> • A GPU makes a big difference. On the CPU a 15-second clip takes about 2 minutes.
> • No track to hand? There's a 15-second sample on the first screen.
>
> I'd love to hear what you'd use it for, and which browser or GPU you ran it on. "Verify this machine" in the footer runs a quick self-test if anything looks off.

## Gallery

Real screenshots of this branch running in Chrome (dark theme, 1270×760, captioned). Upload in this order:

| #   | File                       | What it shows                                                           |
| --- | -------------------------- | ----------------------------------------------------------------------- |
| 1   | `gallery/01-home.png`      | First screen, with the Product Hunt welcome and the sample-track button |
| 2   | `gallery/02-configure.png` | Track loaded: duration, estimate, stems to keep, model download size    |
| 3   | `gallery/03-running.png`   | Separation in progress, with the band ladder, segment count and ETA     |
| 4   | `gallery/04-mixer.png`     | Studio: six stems with solo, mute and gain                              |
| 5   | `gallery/05-export.png`    | Export: per-stem WAV, ZIP and an Ableton Live project                   |

Screenshot 3 shows the CPU (WebAssembly) path, because the capture machine had no GPU. For a GPU shot, re-capture on your own laptop.

## Demo video script (35–40 s)

PH supports YouTube links only. Record at 1920×1080 in Chrome on a machine with a WebGPU-capable GPU, with the model already cached so nothing has to wait.

| Time    | On screen                                                          | Voice-over / caption                                              |
| ------- | ------------------------------------------------------------------ | ----------------------------------------------------------------- |
| 0–4 s   | First screen, cursor over the drop zone                            | "Stemina takes a song apart, in your browser."                    |
| 4–8 s   | Drop a song (one you have rights to); the configure screen appears | "Drop a track. It is never uploaded."                             |
| 8–11 s  | Click _Process queue_; the band ladder lights up                   | "A transformer model runs on your own GPU."                       |
| 11–18 s | Speed through the run, then the studio appears                     | "Six stems: vocals, drums, bass, guitar, piano, everything else." |
| 18–28 s | Solo vocals, then drums, then mute vocals for a karaoke mix        | "Solo, mute, rebalance, on one clock."                            |
| 28–34 s | Export panel: _Save all as ZIP_, then _Download Ableton project_   | "Export WAVs, a ZIP, or an Ableton Live project."                 |
| 34–40 s | Back to the first screen; URL on screen                            | "Free at stemina.bpmtech.no. Your music stays yours."             |

## Launch-day switches in this PR

- `?ref=producthunt` (or `utm_source=producthunt`) shows a dismissible welcome above the drop zone. It mentions the one-time download and offers the sample. Link the PH post's website field to `https://stemina.bpmtech.no/?ref=producthunt`.
- "Featured on Product Hunt" badge slot: off by default. Once the post exists, set `VITE_PRODUCT_HUNT_URL=https://www.producthunt.com/posts/<slug>` at build time and the footer links to it. For the image badge, download the SVG from your launch dashboard into `public/badges/product-hunt.svg` and set `VITE_PRODUCT_HUNT_BADGE=/badges/product-hunt.svg`. Hotlinking the badge from producthunt.com will not work, because the site is cross-origin isolated (COEP `require-corp`) and the badge host sends no CORP header.
- UTM parameters: the banner reads `utm_source` directly. PostHog records only known page paths, without query strings (ADR-0011), so UTM values do not reach analytics.

## Sources

Product Hunt's help centre sits behind a Cloudflare bot check. These pages were read in a browser on 16 Oct 2026, and their text is archived with the launch notes:

- Launch guide, "Preparing for launch" (when to launch, tagline length, first comment): https://www.producthunt.com/launch/preparing-for-launch
- How to post a product (fields, gallery 1270×760, description ≤260, 12:01 AM PST go-live, scheduling): https://help.producthunt.com/en/articles/479557-how-to-post-a-product
- Product of the Day/Week/Month (points = upvotes plus meaningful engagement): https://help.producthunt.com/en/articles/11751186-product-of-the-day-week-month
- Featuring guidelines (useful, novel, high craft, creative; no waitlists or vaporware): https://help.producthunt.com/en/articles/9883485-product-hunt-featuring-guidelines
- How do I share my post (no mass-messaging, no incentives, no coordinated voting): https://help.producthunt.com/en/articles/2690626-how-do-i-share-my-post
- Launch Day duties (dashboard, Daily Digest): https://www.producthunt.com/launch/launch-day-duties
- Hunters vs makers: https://help.producthunt.com/en/articles/10082986-hunter-vs-makers-and-how-to-change-them
