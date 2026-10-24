# When it looks stuck

## "Preparing the model for your GPU" sits there

Starting the model takes about ten to forty seconds the first time on a device —
the runtime reads the 336 MB graph and hands it to your GPU. It cannot report
progress while that happens.

The Preparing screen shows what it can: how long the current step has run, and
how long since the engine last replied. Below it, **What's happening** is the
full record — every step, timed, including the silences, which are drawn as
dashed rules so a long pause is visible rather than merely felt. **Copy log**
puts the whole thing on the clipboard with your browser and device details
attached; there is no server to send it to, so that clipboard is the report.

After ninety seconds the app says plainly that this is longer than expected and
offers **Switch to WebAssembly** — much slower to run, but it starts on drivers
where WebGPU will not. At three minutes it stops waiting and switches by itself,
because a backend that has gone quiet is not going to answer.

Add `#debug` to the URL to make the runtime log everything it does. It costs
speed, applies from the next run, and stays on until you turn it off.

## The download keeps restarting

Resuming a ranged download requires a stored validator, because `Range` against
a mutable URL can splice a stale prefix onto a fresh suffix. If the server did
not return an ETag or `Last-Modified`, the download restarts from zero rather
than risk a corrupt file.

Interrupted downloads that _do_ have a validator resume where they stopped, and
the partial file survives a cancel.

## It re-downloads the model every visit

The weights live in the Origin Private File System. Browsers evict that under
storage pressure, and **iOS evicts it after seven idle days** regardless. Adding
the page to the home screen is what stops it there.

The app asks for persistent storage, but the browser decides.

## A stem ticks, or hisses

Neither is a bug in the export and neither is a seam between segments. See
[Ticks and hiss](audio-artifacts.md) — it is measured, and the short version is
that a tick is a drum hit the model filed under the wrong instrument.

## It is very slow

Check the device rail on the opening screen. If it says WebAssembly rather than
WebGPU, the runtime could not get a graphics adapter, and the difference is
roughly an order of magnitude.

If it says WebGPU and it is still slow, that may simply be the device: the
slowest machine profiled here — an integrated Intel Iris Xe — takes about 17.6 s
per four-second segment. At the default 25 % overlap each segment advances three
seconds, so a four-minute track is 80 segments — about 23½ minutes there.

Raising the overlap makes it slower still, proportionally.

## It uses the integrated GPU instead of the discrete GPU on Windows

Stemina asks ONNX Runtime Web for a **high-performance** WebGPU adapter, but
that is a preference, not a way to select a particular GPU. On Windows,
Chrome and Edge can expose the same adapter they use for other browser work —
often the integrated GPU on a laptop — and may ignore the preference. WebGPU
does not let Stemina select or combine adapters directly.

Try either browser/Windows setting, then fully restart the browser:

- In Chrome, enable
  [`chrome://flags/#force-high-performance-gpu`](https://developer.chrome.com/docs/web-platform/webgpu/troubleshooting-tips#windows-specific-limitations)
  and relaunch. In Edge, use `edge://flags/#force-high-performance-gpu` and
  relaunch.
- In Windows **Settings → System → Display → Graphics**, add or select the
  browser, choose **Options → High performance**, save, and restart it.

To check which adapter the browser exposed, open Stemina's diagnostics and
look for the **WebGPU adapter** entry; its vendor and description should name
the discrete GPU. In Task Manager, check the browser's GPU engine on the
**Details** tab and per-GPU activity on **Performance** while separation is
running. These settings cannot guarantee a discrete adapter on every driver
or device.

## It stops when I switch tabs on a phone

It does, and there is no way to hold it. See [Phones and tablets](mobile.md).

## Reporting something

There is no server, so there is nothing to report to automatically. **Copy log**
on the Preparing screen, or the diagnostics panel at any time, produces the
whole record — every step, every timing, the adapter, the browser, and the
silences — as text.
