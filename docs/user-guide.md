# Using Stemina

Everything the app does, in the order you meet it. Nothing here needs an
account, a plugin or a network connection after the first run.

## The run

1. **Open one file or a batch.** Drag tracks in or pick several at once. The
   first is decoded and resampled to 44.1 kHz stereo in a worker — MP3, WAV,
   FLAC, M4A and OGG all work.
2. **Wait for the model, once.** 336 MB is fetched from Hugging Face and kept
   in the Origin Private File System. Interrupted downloads resume where they
   stopped. Every later run starts from disk.
3. **Separate.** Confirm the settings once. Tracks then run one at a time in
   queue order. Each is cut into four-second segments, passed through the
   model, reconstructed, and cross-faded.
4. **Listen.** Six stems on one clock, with solo, mute, gain and a scrubbable
   transport.
5. **Cut samples.** Zoom into any stem, drag out a region, and turn it into its
   own file.
6. **Export.** Save WAV files individually, take the lot as a ZIP, or download
   a portable Ableton project with every stem aligned on its own audio track.

The result stays on the device. Finished separations include the original
source file and any detected BPM grid, so they can be restored with the same
beat tools after a reload. Finished separations are listed on the opening
screen and reopen without re-running the model. They remain available until
you delete them or the browser's origin storage quota requires space.

## The queue

The queue stays visible while files are being read, separated, or reviewed. It
shows the active track, per-file state, completed and failed counts, and overall
batch progress. Waiting tracks can be moved or removed; failed tracks keep
their error and can be retried without blocking the rest of the batch. Pause
stops the active run and leaves it ready to resume. Completed tracks can be
opened from the queue because their stems are already stored on the device.

Only one track is decoded and separated at a time. This keeps GPU and memory
use predictable, while the loaded model is reused between tracks.

## Configure

**Model variant.** fp16 (336 MB) is the default and is what has been profiled.
fp32 (669 MB) exists for devices whose driver dislikes half precision.

**Stem selection.** The graph always emits all six stems, so deselecting one
saves inverse-transform time, memory and encoding — **not** GPU time. The UI
says exactly that rather than implying a speed-up that will not happen.

**Overlap.** How much neighbouring segments share, from 0 % to 50 %. Raising it
buys roughly a decibel off broadband hiss and costs proportionally more time.
It does not reduce ticks; see [Ticks and hiss](audio-artifacts.md).

## The Mix bench

The whole track on one clock. Six lanes, each with its own colour, a waveform
drawn from precomputed peaks, and solo / mute / gain. Lanes read vocals first —
the display order is deliberately not the model's output order, which the
export is fixed to. Each lane carries its own fader, from silence to +3.5 dB,
with the current level shown beside it; double-click a fader to return it to
unity. The faders are monitoring only and do not change what is exported. Space
plays and pauses, arrows scrub, `Home` returns to the start. Use **Detect BPM**
to analyze the decoded track locally. Once detected, a sparse beat grid is drawn
across the lanes; the guide uses every fourth, eighth or sixteenth beat
depending on track length so it stays readable.

## The Slice bench

One stem, up close. Arm a stem by clicking its name; it grows and gains a level
grid.

| Action                  | How                                                |
| ----------------------- | -------------------------------------------------- |
| Select a region         | Drag across the lane, or grab an existing boundary |
| Zoom about the cursor   | `⌘` / `Ctrl` + wheel                               |
| Frame the selection     | `Fit`                                              |
| Back to the whole track | `All`                                              |
| Audition                | `Space`                                            |
| Cut                     | `Enter`                                            |
| Clear                   | `Escape`                                           |

Boundaries can also be typed to the millisecond, for when a pointer is not
precise enough.

Two details do the real work:

- **Edge fade.** Cutting mid-waveform leaves a step, and a step is a click. Both
  ends get a raised-cosine taper — 4 ms by default — and the curve is drawn on
  the waveform itself, so what you see is what the sample will sound like.
- **Zero-crossing snap.** Boundaries settle on the nearest zero crossing when
  the pointer is released, which leaves the taper almost nothing to do.
- **Beat snap.** After BPM detection, enable **Snap to beats** to settle both
  selection edges on the nearest beat. Beat detection currently uses one
  stable tempo for the track; variable-tempo material keeps the detected global
  grid rather than pretending its tempo is constant locally.

Cuts land in the sample bin as **regions, not audio**: a cut is a stem plus two
timestamps, so a bin full of them costs about a hundred bytes each and the file
is built at the moment you save it. Rename, audition, save individually, or take
the lot as a ZIP in any format the browser can encode.

## Export formats

| Format             | Notes                                                         |
| ------------------ | ------------------------------------------------------------- |
| WAV · 16-bit       | Universal. The safe default for a sampler or DAW.             |
| WAV · 32-bit float | Lossless at the engine's own precision.                       |
| ZIP                | Every selected stem, stored rather than deflated.             |
| Ableton project    | A zipped project folder with an `.als` set and aligned stems. |

Audio is incompressible, so the ZIP stores rather than deflates and streams
entry by entry — a thirty-minute six-stem archive never sits in memory whole.
The Ableton download uses the same bounded-memory path. Unzip it, then open the
`.als` file inside the project folder; its WAV files are collected under
`Samples/Imported`. Every stem lands on its own audio track at bar 1, with the
vocals track first, followed by the other stems, the original track (muted by
default), and the two return tracks Live expects. The project tempo is detected
from the original audio before the Ableton set is written.

## Keyboard

Both benches are fully operable from the keyboard, focus is always visible, and
progress is announced through `aria-live`. `prefers-reduced-motion` is honoured
throughout.

## Related

- [Ticks and hiss in a soloed stem](audio-artifacts.md) — what they are and why
  no filter removes them
- [When the model looks stuck](troubleshooting.md)
- [Phones and tablets](mobile.md)
