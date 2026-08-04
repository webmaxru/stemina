# Development

```bash
npm install
npm run dev
```

Then open the URL printed in the terminal. Node 20.19+ is required. A
WebGPU-capable browser — Chrome or Edge 121+ — makes the difference between
minutes and tens of minutes.

## Commands

| Command                   | What it does                                                          |
| ------------------------- | --------------------------------------------------------------------- |
| `npm run dev`             | Dev server, with the cross-origin isolation headers the runtime needs |
| `npm run build`           | Typecheck, then build to `dist/`                                      |
| `npm run typecheck`       | Both TypeScript projects, no emit                                     |
| `npm run lint`            | ESLint                                                                |
| `npm test`                | DSP correctness, scheduler integration, and app render tests          |
| `npm run fixtures`        | Fetch `reference.npz` (49 MB) to enable the PyTorch parity tests      |
| `npm run brand`           | Regenerate the icons and the social card from the vector mark         |
| `npm run audit:mobile`    | Render at five phone and tablet metrics and report layout problems    |
| `npm run check:build`     | Assert the built output is deployable and correctly packaged          |
| `npm run check:discovery` | Assert a live origin really serves `robots.txt` and friends           |
| `npm run verify`          | Typecheck, lint, tests, build, and the build guard — what CI runs     |

`npm run verify` is the gate. It is what the `Verify` workflow runs on every
push, and it should be green before anything is committed.

## Testing in a real browser

Unit tests cannot see the GPU, the workers, or cross-origin isolation, which is
where this app's hardest bug lived. `scripts/browser/` drives the built app
through real Chrome over the DevTools Protocol, with no dependencies:

```sh
npm run build
node scripts/browser/serve.mjs dist 8100
node scripts/browser/run-app.mjs          # ORIGIN=… to test a deployed site
```

It uploads an MP3 and records console, runtime log, network per worker, GPU
adapter details and the DOM, then reports what was in flight if anything
stalls. See [`scripts/browser/README.md`](../scripts/browser/README.md).

To check a deployed origin without downloading the model:

```sh
node scripts/browser/check-origin.mjs        # ORIGIN=… for another host
```

That asks the browser itself whether `crossOriginIsolated` is true, which is the
only answer that counts — response headers can look right while the page is not
actually isolated, and the difference is one WebAssembly thread versus many.

### Phone and tablet layout

```sh
node scripts/browser/mobile-audit.mjs        # the live site's landing page

npm run dev
ORIGIN=http://localhost:5173 \
PATHS='/,/dev-preview.html?view=mix,/dev-preview.html?view=slice&sel=1&cut=4' \
node scripts/browser/mobile-audit.mjs
```

Five device metrics with touch emulation and mobile client hints, reporting
horizontal overflow, touch targets under 44 px, and anything pinned that eats
more than a quarter of the screen. What it found is in
[Phones and tablets](mobile.md).

### Looking at the studio without a GPU

`dev-preview.html` seeds the session store with synthetic stems and renders the
real app, so both benches can be inspected without the model or a graphics card.
It is dev-only — Vite builds `index.html` alone, so it never reaches `dist/`.

## Checking the maths against PyTorch

The transforms are verified against the model author's own capture rather than
only against themselves. `npm run fixtures` downloads `reference.npz` from the
model repo, and the parity tests then check that our forward STFT reproduces the
spectra `torch.stft` produced from the same audio, and that our inverse
reproduces the reference reconstruction.

| link                            | result                           |
| ------------------------------- | -------------------------------- |
| audio → our forward STFT        | correlation > 0.999999           |
| reference spectra → our inverse | correlation 1.0000000, SDR 71 dB |

Without the fixture those tests skip, so a fresh clone still passes.

**Read the fixture carefully.** Its input is Gaussian noise at −40 dBFS, not
music. The model reasonably decides noise is not a bass or a voice and routes
nearly all of it into `other`, emitting digital silence at −120 dBFS for the
other five stems. Correlating against those compares float32 round-off with
float32 round-off and returns numbers that look like catastrophic failure and
mean nothing. The tests gate correlation on the reference stem having real
energy, and apply an absolute bound to every stem including the silent ones.

There is also an in-app `#qa` route that runs the same comparison on the user's
own device.

## Conventions

- TypeScript strict, both projects, no emit. `noUncheckedIndexedAccess` is
  deliberately off — the DSP indexes hot loops constantly.
- Prettier formats, but **the tree is not prettier-clean at HEAD** and
  `npm run verify` does not run `format:check`. Format only the files you
  changed.
- Every gotcha that cost someone time is written down in
  [`.github/copilot-instructions.md`](../.github/copilot-instructions.md). Read
  it before changing the runtime, the build config or `staticwebapp.config.json`.
