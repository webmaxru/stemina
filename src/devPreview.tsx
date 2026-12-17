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
import { useDiagnostics } from './state/diagnosticsStore';
import { useQueue, type QueueStatus } from './state/queueStore';
import { computePeaks } from './audio/peaks';

/**
 * Throwaway harness: the studio, seeded with synthetic stems, so the benches can
 * be looked at without a GPU and a 700 MB model. Not part of the shipped app.
 */

const RATE = 44100;
const LENGTH = RATE * 96;

function previewFile(name: string, size: number): File {
  const file = new File(['preview'], name, { type: 'audio/mpeg' });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

function seedQueue(activeStatus: QueueStatus): void {
  useQueue.setState({
    activeId: 'queue-current',
    running: activeStatus === 'processing',
    items: [
      {
        id: 'queue-done',
        file: previewFile('midnight-vocals.mp3', 8_920_000),
        status: 'complete',
        error: null,
        savedSessionId: 'run-preview-done',
        unsaved: false,
      },
      {
        id: 'queue-current',
        file: previewFile('nightshift.mp3', 7_340_032),
        status: activeStatus,
        error: null,
        savedSessionId: 'run-preview-current',
        unsaved: false,
      },
      {
        id: 'queue-next',
        file: previewFile('last-train-home.flac', 31_400_000),
        status: 'queued',
        error: null,
        savedSessionId: null,
        unsaved: false,
      },
      {
        id: 'queue-failed',
        file: previewFile('damaged-demo.wav', 12_100_000),
        status: 'failed',
        error: {
          message: 'That file has no readable audio track.',
          hint: 'Try another copy.',
        },
        savedSessionId: null,
        unsaved: false,
      },
    ],
  });
}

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

/** A plausible tape, including the long silence that is the whole point. */
function seedDiagnostics(stageElapsedMs: number): void {
  const now = Date.now();
  const at = (msAgo: number) => now - msAgo;
  const total = stageElapsedMs + 38_000;
  const record = useDiagnostics.getState().record;

  for (const entry of [
    { at: at(total), source: 'app', level: 'info', message: 'Load requested' },
    {
      at: at(total - 60),
      source: 'engine',
      level: 'info',
      message: 'Engine starting',
      data: { ort: '1.27.0', cores: 16, isolated: true, webgpu: true },
    },
    {
      at: at(total - 240),
      source: 'gpu',
      level: 'info',
      message: 'Adapter',
      data: { vendor: 'nvidia', architecture: 'ada', shaderF16: true, maxBufferMB: 2048 },
    },
    { at: at(total - 500), source: 'cache', level: 'info', message: 'Weights are cached' },
    {
      at: at(total - 34_800),
      source: 'engine',
      level: 'info',
      message: 'Weights ready',
      data: { bytes: 352778874, ms: 34300, cached: true, heapMB: 412 },
    },
    {
      at: at(stageElapsedMs),
      source: 'runtime',
      level: 'info',
      message: 'Compiling the graph for webgpu',
      data: { optimization: 'all', note: 'the worker cannot report progress during this' },
    },
  ] as const) {
    record(entry);
  }
}

async function main(): Promise<void> {
  const want = new URLSearchParams(location.search);

  // The stall, staged. Loading is the one screen that cannot be reached
  // without the real 700 MB model and a real GPU, and it is the screen this
  // whole diagnostics pass exists for — so it gets its own seed.
  if (want.get('view') === 'loading') {
    const stageElapsedMs = Number(want.get('stage') ?? 154_000);
    // In a real stall these agree: a blocked worker stops beating and stops
    // logging at the same instant.
    const sinceUpdateMs = Number(want.get('silent') ?? stageElapsedMs);
    seedDiagnostics(stageElapsedMs);
    useSession.setState({
      phase: 'loading',
      track: {
        name: 'nightshift.mp3',
        sizeBytes: 7_340_032,
        durationSeconds: LENGTH / RATE,
        sourceSampleRate: 48000,
        sourceChannels: 2,
        resampled: true,
      },
      load: {
        stage: 'compiling',
        message: 'Building the model into shaders for this device.',
        download: null,
        elapsedMs: stageElapsedMs + 38_000,
        stageElapsedMs,
        sinceUpdateMs,
      },
    });
    if (want.has('queue')) seedQueue('processing');
    createRoot(document.getElementById('root')!).render(<App />);
    if (want.has('open')) {
      setTimeout(() => {
        document.querySelector<HTMLButtonElement>('[aria-controls="diagnostics-tape"]')?.click();
      }, 300);
    }
    return;
  }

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
  if (want.has('queue')) seedQueue('complete');

  // The configure screen with a real decoded track behind it: the one screen
  // whose controls need a track and nothing else, so it can be looked at
  // without a GPU or the model.
  if (want.get('view') === 'configure') useSession.setState({ phase: 'configuring' });

  createRoot(document.getElementById('root')!).render(<App />);

  // Drive the harness from the query string so a headless screenshot can reach
  // states that normally need a pointer.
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
