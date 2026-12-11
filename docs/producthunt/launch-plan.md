# Launch plan

Times are given in Pacific Time, which is the clock Product Hunt runs on, and in Oslo time (CET/CEST).
PH: "The site operates on 24-hour periods in PST so your post will go live on the site at 12:01 AM PST."
The launch guide recommends 12:01 AM for makers without other constraints, because that gives the post the whole 24-hour day.
12:01 AM PT is 09:01 in Oslo (08:01 during the weeks when only one side is on summer time; check the date).

## What decides Product of the Day

Product of the Day goes to "the product with the highest number of points from its launch day". Points are "a combination of upvotes and meaningful engagement (like comments or shares)".
Featuring on the homepage is a separate editorial decision, based on whether a product is useful, novel, high craft and creative, and live (no waitlists). Stemina is strong on novel and high craft. Lead with that.

## The rules that matter (from PH's "How do I share my post")

- OK: share the link organically on your own social accounts, reply to every comment, and talk about it in communities where you are already active.
- Not OK: mass-messaging people (email or DM) asking for upvotes, offering incentives for upvotes, or coordinated voting pushes.
- Phrase every share as "we're live on Product Hunt, I'd love your feedback", never "please upvote".

## T-14 to T-7 days

- [ ] Merge this PR and deploy. Check `https://stemina.bpmtech.no/?ref=producthunt` on desktop and phone.
- [ ] Decide on the GitHub repo. The footer and About page link to `github.com/webmaxru/stemina`, which is private, so visitors get a 404. Either make it public (then add the Open Source topic) or remove the link before launch.
- [ ] Run Stemina once each on Chrome, Edge, Safari 26+ and Firefox, on a Mac, on Windows with a discrete GPU and on a phone, so you can answer "does it work on X" from experience.
- [ ] Make sure your PH account is a personal account (company accounts can't post) and has finished onboarding. Post it yourself: PH says a hunter is not necessary.
- [ ] Record the demo video (script in README.md) and upload it to YouTube as unlisted or public, not private.
- [ ] Optional: draft the PH post now and schedule it. You can schedule up to 30 days ahead, and a scheduled post can still be edited until it goes live.

## T-6 to T-1 days

- [ ] Fill in the post from README.md: name, tagline #1, description, topics, Free, thumbnail, the 5 gallery images, the YouTube URL, and the website URL with `?ref=producthunt`.
- [ ] Add the first comment (draft in README.md).
- [ ] Line up 2–3 short follow-up comments for during the day, about how the in-browser model works, the on-device angle, and what's next. Post them as replies when they fit, not as a block.
- [ ] Tell your existing audience (newsletter, LinkedIn) the launch date. A heads-up is fine; asking for votes is not.
- [ ] The night before: clear site data and do one fresh run of the sample in a normal and a private window to confirm the model downloads.

## Launch day (PT · Oslo)

| PT          | Oslo        | Do                                                                                                                                                                          |
| ----------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 00:01       | 09:01       | Post goes live. Open the post and check that the gallery, video and links work. Post the first comment if it isn't already there.                                           |
| 00:15       | 09:15       | Share on your own channels (LinkedIn, X, Mastodon/Bluesky) with a short GIF or screenshot and the post link.                                                                |
| 00:30–06:00 | 09:30–15:00 | Europe is awake and the US is asleep: answer every comment within about 15 minutes. Ask commenters which browser and GPU they used, because real answers make good threads. |
| 06:00       | 15:00       | US East Coast wakes up. Post the newsletter issue or blog post about how it was built.                                                                                      |
| 06:00–12:00 | 15:00–21:00 | Peak traffic. Keep replying. If a bug report comes in, fix and deploy, then reply with what changed.                                                                        |
| 12:00       | 21:00       | Post one update comment: what people asked most, plus any fix shipped today.                                                                                                |
| 12:00–23:59 | 21:00–08:59 | Keep checking comments every hour or two until you sleep. Ask a co-maker in a US timezone to cover the night, if you have one.                                              |

## Communities to tell (where you are already active; share for feedback)

- Your own LinkedIn, X and newsletter (isainative.substack.com). Your Web AI audience is a natural fit, since this is a real WebGPU and ONNX Runtime Web app.
- Hacker News "Show HN": on a different day from PH, with a technical angle ("Six-stem source separation in the browser with WebGPU"). Follow HN's Show HN rules.
- r/WeAreTheMusicMakers and r/edmproduction: read each sub's self-promotion rules first. Usually that means a weekly thread or a substantive post with the technical story, not just a link.
- ONNX Runtime and WebGPU communities (GitHub Discussions, the WebGPU Matrix/Discord): post it as a showcase of ORT Web on WebGPU.
- Hugging Face: a short post or Space link next to the model (elicwhite/bs-roformer-sw-6stem-onnx), crediting the export.

## T+1 to T+7

- [ ] Thank commenters and post a short wrap-up comment on the PH post.
- [ ] Add the badge: set `VITE_PRODUCT_HUNT_URL` (and the self-hosted badge SVG) and redeploy.
- [ ] Turn the top three questions into About-page or FAQ copy.
- [ ] Ask happy users to leave a PH review. The launch guide suggests the "Leave a Review" badge and a friendly email to existing users.
