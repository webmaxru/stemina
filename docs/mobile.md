# Phones and tablets

Short answer: **the interface works on a phone. The separation is another
matter, and the app says so on the device rather than letting you find out forty
minutes in.**

## What was measured

`npm run audit:mobile` drives real Chrome through the DevTools Protocol at five
device metrics — iPhone SE, iPhone 15, Pixel 8, iPhone 15 landscape, iPad mini —
with touch emulation and mobile client hints, and reports horizontal overflow,
touch targets under 44 px, and anything pinned that eats more than a quarter of
the screen. It covers the landing page and, through `dev-preview.html`, both
studio benches.

The layout holds from 375 px with no horizontal scroll anywhere. It found one
real defect: the sample bin's rows measured 420 px inside a 375 px screen and
`.rows` clips rather than scrolls, so **Save and delete were unreachable**, not
merely off-screen. Rows now wrap below 30 rem. Solo, mute and the bin's keys
keep their desk-sized 26–28 px look but get a 44 px hit area under
`@media (pointer: coarse)`, and the transport drops its keyboard hint there —
advice about the space bar is dead weight on a phone.

Emulation changes the viewport, the pointer and the user agent. **It does not
change the GPU**, so nothing below about speed or memory was measured on a
phone. It could not be: no device was available.

## What the platforms support

|                                   | WebGPU                 | Threads             | Storage                                         |
| --------------------------------- | ---------------------- | ------------------- | ----------------------------------------------- |
| **Android, Chrome 121+**          | yes                    | yes, with COOP/COEP | quota is a share of free disk, usually ample    |
| **iOS / iPadOS 26+, any browser** | yes, on by default     | yes, Safari 15.2+   | ~1 GB per origin, **evicted after 7 idle days** |
| **iOS 17–25**                     | experimental flag only | yes                 | as above                                        |

Every iOS browser is WebKit underneath, so "Chrome on iPhone" is Safari's engine
and the row above applies to all of them.

## The honest judgement

A recent flagship will very likely **start**. Whether it finishes a full track is
a different question, and these are the reasons to doubt it:

- **Time.** The slowest machine this has been profiled on — an Intel Iris Xe,
  integrated, fp16, WebGPU — takes about 17.6 s per four-second segment, four to
  six times slower than real time. That laptop is roughly the _ceiling_ of what a
  phone GPU delivers, and a phone has less memory bandwidth and no fan. At the
  default 25 % overlap each segment advances three seconds, so a four-minute
  track is 80 segments — about 23½ minutes on that laptop.
- **Heat.** Nothing in a phone is designed for twenty minutes of sustained
  compute. Throttling is not an edge case here, it is the expected path.
- **Backgrounding.** Lock the screen or switch apps and the work stops, and on
  iOS the tab may be discarded outright. There is no way to hold it.
- **Storage on iOS.** 336 MB of fp16 weights against a ~1 GB origin quota, before
  the stems, is tight — and the seven-day eviction clock means a monthly visit
  re-downloads the model every time. Adding the page to the home screen is the
  only thing that stops it.
- **Memory.** A per-tab ceiling that a 336 MB model comfortably fits on a desktop
  may not survive on a handheld. This is the most likely hard failure and the one
  thing here that is a guess.

## What the app does about it

It treats a handheld as **allowed but cautioned**. `capability.ts` has a
`platform` probe — Chromium's `userAgentData.mobile` where it exists,
coarse-pointer-and-no-hover otherwise, plus a user-agent check because iPadOS
identifies itself as a Mac and is distinguishable only by having a touchscreen —
and `handheldAdvisory()` turns that into one note on the drop screen. The runtime
estimate is multiplied and hedged.

**Nothing is blocked**: the engine cannot know that a given phone will fail, and
refusing one that would have worked is the worse error.

Where a phone _does_ earn its keep is the studio: playing six stems, soloing,
scrubbing and cutting samples are all cheap next to inference. The catch is that
a saved session lives in that device's OPFS and nowhere else, so a phone can only
open what that phone separated. Getting the work onto a handheld without doing
the work on the handheld is not something this build can do.
