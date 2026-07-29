import { createRoot } from 'react-dom/client';
import { MemoryStemSink, type StemId } from '@stemina/separator';
import '@fontsource/saira-condensed/500.css';
import '@fontsource/saira-condensed/600.css';
import '@fontsource/saira-condensed/700.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './ui/tokens.css';
import { App } from './App';
import { useSession } from './state/sessionStore';
import { useSlice } from './state/sliceStore';
import { computePeaks } from './audio/peaks';

/**
 * Throwaway harness: the studio, seeded with synthetic stems, so the benches can
 * be looked at without a GPU and a 700 MB model. Not part of the shipped app.
 */

const RATE = 44100;
const LENGTH = RATE * 96;

function part(seed: number): Float32Array {
  const out = new Float32Array(LENGTH);
  let hold = 0;
  for (let i = 0; i < LENGTH; i++) {
    const t = i / RATE;
    const bar = Math.floor(t * 2);
    if (i % 4096 === 0) hold = 0.35 + 0.65 * Math.abs(Math.sin(bar * seed * 1.7));
    const env = Math.exp(-((t * 2) % 1) * (2 + seed));
    out[i] =
      hold *
      env *
      0.8 *
      (Math.sin(2 * Math.PI * (60 + seed * 90) * t) * 0.7 + (Math.random() * 2 - 1) * 0.3);
  }
  return out;
}

async function main(): Promise<void> {
  const ids: readonly StemId[] = ['bass', 'drums', 'other', 'vocals', 'guitar', 'piano'];
  const sink = new MemoryStemSink();
  await sink.begin(ids, LENGTH, RATE);
  for (let index = 0; index < ids.length; index++) {
    await sink.write(index, 0, part(index + 1), part(index + 1.3));
  }
  const stems = await sink.finish();

  const left = part(0.5);
  const right = part(0.6);
  useSession.setState({
    phase: 'complete',
    stems,
    sink,
    resultDevice: 'webgpu',
    elapsedMs: 41_000,
    track: {
      name: 'nightshift.mp3',
      sizeBytes: 7_340_032,
      durationSeconds: LENGTH / RATE,
      sourceSampleRate: 48000,
      sourceChannels: 2,
      resampled: true,
    },
    audio: {
      left,
      right,
      lengthSamples: LENGTH,
      durationSeconds: LENGTH / RATE,
      sourceSampleRate: 48000,
      sourceChannels: 2,
      resampled: true,
    },
    inputPeaks: computePeaks(left, right),
  });

  createRoot(document.getElementById('root')!).render(<App />);

  // Drive the harness from the query string so a headless screenshot can reach
  // states that normally need a pointer.
  const want = new URLSearchParams(location.search);
  if (want.get('view') === 'slice') {
    setTimeout(() => {
      const tab = [...document.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Slice',
      );
      tab?.click();
      if (want.has('drag')) {
        // Real pointer events on the real overlay: the drag path is the one
        // thing jsdom cannot exercise, and it is where the bugs would be.
        setTimeout(() => {
          const overlay = document.querySelector<HTMLElement>('[data-overlay]');
          if (!overlay) {
            document.title = 'NO OVERLAY';
            return;
          }
          overlay.setPointerCapture = () => undefined;
          overlay.releasePointerCapture = () => undefined;
          const rect = overlay.getBoundingClientRect();
          const at = (fraction: number): PointerEventInit => ({
            pointerId: 1,
            isPrimary: true,
            button: 0,
            buttons: 1,
            bubbles: true,
            clientX: rect.left + rect.width * fraction,
            clientY: rect.top + 40,
          });
          overlay.dispatchEvent(new PointerEvent('pointerdown', at(0.25)));
          overlay.dispatchEvent(new PointerEvent('pointermove', at(0.4)));
          overlay.dispatchEvent(new PointerEvent('pointermove', at(0.62)));
          overlay.dispatchEvent(new PointerEvent('pointerup', { ...at(0.62), buttons: 0 }));
          setTimeout(() => {
            const state = useSlice.getState();
            document.title = state.selection
              ? `DRAG ${state.selection.start}-${state.selection.end}`
              : 'DRAG NO SELECTION';
          }, 300);
        }, 400);
      }

      if (want.has('sel')) {
        const from = Number(want.get('from') ?? 18);
        const to = Number(want.get('to') ?? 21);
        setTimeout(() => {
          if (want.has('fade')) useSlice.getState().setFadeMs(Number(want.get('fade')));
          void useSlice.getState().commitSelection({ start: RATE * from, end: RATE * to });
          if (want.has('cut')) {
            setTimeout(() => {
              void (async () => {
                const store = useSlice.getState();
                for (let i = 0; i < Number(want.get('cut') || 1); i++) {
                  store.chooseStem(i % 6);
                  store.select({ start: RATE * (6 + i * 4), end: RATE * (8.5 + i * 4) });
                  await useSlice.getState().cut();
                }
              })();
            }, 400);
          }
          if (want.has('zoom')) {
            setTimeout(() => useSlice.getState().zoomToSelection(), 400);
          }
        }, 250);
      }
    }, 300);
  }
}

void main();
