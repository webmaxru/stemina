// @vitest-environment jsdom
import { describe, expect, it, beforeAll, afterEach, vi } from 'vitest';
import { act, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryStemSink, diagnostic, type StemId, type StemResult } from '@stemina/separator';
import { App } from '../../src/App';
import { useSession } from '../../src/state/sessionStore';
import { useQueue } from '../../src/state/queueStore';
import { usePlayer } from '../../src/state/playerStore';
import { useSlice } from '../../src/state/sliceStore';
import { useDiagnostics } from '../../src/state/diagnosticsStore';
import { computePeaks } from '../../src/audio/peaks';

/**
 * A mount check, not a UI test.
 *
 * Every screen in this app is reached through a state machine that needs real
 * audio and a real GPU, so the thing worth guarding automatically is narrow:
 * the tree mounts, the first screen paints, and the attribution the licence
 * requires is present in the document. Rendering is the only way to catch a
 * broken import, a hook-order mistake, or a store selector that throws — all
 * of which typecheck cleanly.
 */

const canvasStub = new Proxy(
  {},
  {
    get: (_target, key) => {
      if (key === 'canvas') return undefined;
      if (key === 'measureText') return () => ({ width: 0 });
      if (key === 'createLinearGradient') return () => ({ addColorStop: () => undefined });
      return () => undefined;
    },
    set: () => true,
  },
);

beforeAll(() => {
  // jsdom ships none of the observation APIs a canvas UI needs.
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;

  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;

  HTMLCanvasElement.prototype.getContext = (() =>
    canvasStub) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;

async function render(Root: ComponentType = App): Promise<string> {
  host = document.createElement('div');
  document.body.append(host);
  const created = createRoot(host);
  root = created;
  // The async form flushes the effects the capability probe schedules, so the
  // assertions see the settled tree rather than its first frame.
  await act(async () => {
    created.render(<Root />);
  });
  return host.innerHTML;
}

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  window.history.replaceState({}, '', '/');
  useSession.setState({
    phase: 'idle',
    track: null,
    audio: null,
    inputPeaks: null,
    progress: null,
    load: null,
    stems: [],
    sink: null,
    resultDevice: null,
    elapsedMs: null,
    failure: null,
    fallbackNotice: null,
    savedSessions: [],
    loadTimings: null,
  });
  useQueue.getState().resetQueue();
  useDiagnostics.getState().clear();
  useSlice.setState({
    attachedTo: null,
    stemIndex: 0,
    selection: null,
    samples: [],
    previewing: null,
    busy: false,
    error: null,
    measured: null,
  });
});

const SAMPLE_RATE = 44100;
const LENGTH = SAMPLE_RATE * 2;

function tone(frequency: number, gain: number): Float32Array {
  const out = new Float32Array(LENGTH);
  for (let i = 0; i < LENGTH; i += 1) {
    out[i] = Math.sin((2 * Math.PI * frequency * i) / SAMPLE_RATE) * gain;
  }
  return out;
}

/**
 * React ignores a direct `el.value = …` on a controlled input, so drive the
 * native setter and dispatch the event the way a real drag would.
 */
function setRangeValue(input: HTMLInputElement, value: number): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, String(value));
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** A decoded track, shaped exactly as `decodeAudioFile` returns one. */
function decodedTrack() {
  const left = tone(220, 0.6);
  const right = tone(221, 0.6);
  return {
    audio: {
      left,
      right,
      lengthSamples: LENGTH,
      durationSeconds: LENGTH / SAMPLE_RATE,
      sourceSampleRate: 48000,
      sourceChannels: 2,
      resampled: true,
    },
    inputPeaks: computePeaks(left, right),
    track: {
      name: 'nightshift.mp3',
      sizeBytes: 5_242_880,
      durationSeconds: LENGTH / SAMPLE_RATE,
      sourceSampleRate: 48000,
      sourceChannels: 2,
      resampled: true,
    },
  };
}

/** Real stems from the real sink, so the studio gets data it would see live. */
async function separated(): Promise<{ sink: MemoryStemSink; stems: readonly StemResult[] }> {
  const ids: readonly StemId[] = ['bass', 'drums', 'vocals', 'guitar', 'piano', 'other'];
  const sink = new MemoryStemSink();
  await sink.begin(ids, LENGTH, SAMPLE_RATE);
  for (let index = 0; index < ids.length; index += 1) {
    const gain = index === 4 ? 0 : 0.5 / (index + 1);
    await sink.write(index, 0, tone(110 * (index + 1), gain), tone(110 * (index + 1) + 1, gain));
  }
  return { sink, stems: await sink.finish() };
}

describe('App', () => {
  it('mounts and lands on the file-picking screen', async () => {
    const html = await render();
    expect(html).toContain('Stemina');
    expect(html.toLowerCase()).toContain('drop');
  });

  it('renders a file input that only accepts audio', async () => {
    await render();
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    expect(input?.accept).toContain('audio');
    expect(input?.multiple).toBe(true);
  });

  it('shows a persistent, editable queue with clear per-file status', async () => {
    const files = [
      new File(['one'], 'one.mp3', { type: 'audio/mpeg' }),
      new File(['two'], 'two.mp3', { type: 'audio/mpeg' }),
      new File(['three'], 'three.mp3', { type: 'audio/mpeg' }),
    ];
    useQueue.setState({
      activeId: 'two',
      running: true,
      items: [
        {
          id: 'one',
          file: files[0],
          status: 'complete',
          error: null,
          savedSessionId: 'run-one',
          unsaved: false,
        },
        {
          id: 'two',
          file: files[1],
          status: 'processing',
          error: null,
          savedSessionId: 'run-two',
          unsaved: false,
        },
        {
          id: 'three',
          file: files[2],
          status: 'queued',
          error: null,
          savedSessionId: null,
          unsaved: false,
        },
      ],
    });
    useSession.setState({
      phase: 'running',
      ...decodedTrack(),
      progress: {
        segmentsCompleted: 1,
        segmentsTotal: 4,
        fraction: 0.25,
        secondsProcessed: 1,
        secondsTotal: 4,
        msPerSegment: 100,
        secondsRemaining: 1,
        realtimeFactor: 1,
        bands: null,
      },
    });

    const html = await render();
    expect(html).toContain('Processing queue');
    expect(html).toContain('one.mp3');
    expect(html).toContain('two.mp3');
    expect(html).toContain('three.mp3');
    expect(html).toContain('1 of 3 finished');
    expect(document.querySelector('[aria-label="Overall queue progress"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Move three.mp3 up"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Remove three.mp3 from queue"]')).not.toBeNull();
  });

  it('holds the queue on a result storage could not keep', async () => {
    const files = [
      new File(['one'], 'one.mp3', { type: 'audio/mpeg' }),
      new File(['two'], 'two.mp3', { type: 'audio/mpeg' }),
    ];
    useQueue.setState({
      activeId: null,
      heldId: 'one',
      running: false,
      items: [
        {
          id: 'one',
          file: files[0],
          status: 'complete',
          error: null,
          savedSessionId: null,
          unsaved: true,
        },
        {
          id: 'two',
          file: files[1],
          status: 'queued',
          error: null,
          savedSessionId: null,
          unsaved: false,
        },
      ],
    });

    const html = await render();
    expect(html).toContain('Held for export');
    expect(html).toContain('Continue queue');
    expect(html).toContain('continuing the queue replaces it');
    const buttons = Array.from(document.querySelectorAll('button')).map((b) => b.textContent);
    expect(buttons).not.toContain('Open');
    useQueue.setState({ heldId: null, items: [] });
  });

  it('shows indeterminate file-reading progress', async () => {
    useSession.setState({ phase: 'decoding', decodeProgress: 0 });
    await render();
    const status = Array.from(document.querySelectorAll('[role="status"]')).find((element) =>
      element.textContent?.includes('Reading the file'),
    );

    expect(status?.textContent).toContain('Reading the file');
    expect(status?.textContent).not.toContain('%');
    expect(status?.querySelector('div')?.getAttribute('style')).toBeNull();
  });

  it('carries the model attribution the licence requires', async () => {
    window.history.replaceState({}, '', '/about');
    const html = await render();
    expect(html).toContain('huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx');
    expect(html).toContain('lucidrains/BS-RoFormer');
    expect(html).toContain('ZFTurbo/Music-Source-Separation-Training');
  });

  it('distinguishes local recordings from optional usage counts', async () => {
    window.history.replaceState({}, '', '/about');
    const html = await render();
    expect(html).toContain('No audio or filenames leave your device.');
    expect(html).toContain('Usage sharing is off by default.');
    expect(html).toContain('id="privacy"');
    expect(html).toContain('IP address and browser user agent');
    expect(html).toContain('ekomloven §3-15');
  });

  it('explains usage sharing at the unticked control in configured builds', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test');
    vi.stubEnv('VITE_POSTHOG_HOST', 'https://yes.salnikov.no');
    vi.resetModules();
    try {
      const { App: Configured } = await import('../../src/App');
      await render(Configured);
      const box = host?.querySelector<HTMLInputElement>('input[aria-describedby="usage-notice"]');
      const notice = host?.querySelector('#usage-notice');
      expect(box?.checked).toBe(false);
      expect(notice?.textContent).toContain('IP address and browser user agent');
      expect(notice?.textContent).toContain('ekomloven §3-15');
      expect(notice?.querySelector('a')?.getAttribute('href')).toBe('/about#privacy');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps the footer focused on navigation and attribution', async () => {
    const html = await render();
    expect(html).toContain('href="/about"');
    expect(html).toContain('href="https://github.com/webmaxru/stemina"');
    expect(html).toContain('href="https://www.linkedin.com/in/webmax/"');
    expect(html).not.toContain('There is no server.');
    // The guides are separate documents; same-tab navigation mid-run would
    // unload the separation.
    for (const path of ['/how-to-separate-vocals/', '/faq/']) {
      expect(html).toMatch(new RegExp(`<a href="${path}" target="_blank" rel="noopener">`));
    }
  });

  it('shows the track and its settings once a file is decoded', async () => {
    useSession.setState({ phase: 'configuring', ...decodedTrack() });
    const html = await render();
    expect(html).toContain('nightshift.mp3');
    expect(html).toContain('48 kHz · stereo');
    expect(html).toContain('44.1 kHz stereo · resampled');
    expect(html).toContain('Separate');
  });

  it('reports progress while a run is in flight', async () => {
    useSession.setState({
      phase: 'running',
      ...decodedTrack(),
      progress: {
        segmentsCompleted: 12,
        segmentsTotal: 40,
        fraction: 0.3,
        secondsProcessed: 48,
        secondsTotal: 160,
        msPerSegment: 820,
        secondsRemaining: 23,
        realtimeFactor: 2.1,
        bands: null,
      },
    });
    const html = await render();
    expect(html).toContain('12');
    expect(html).toContain('40');
  });

  it('lists every stem once separation finishes', async () => {
    const { sink, stems } = await separated();
    useSession.setState({
      phase: 'complete',
      ...decodedTrack(),
      stems,
      sink,
      resultDevice: 'webgpu',
      elapsedMs: 74_000,
    });
    const html = await render();
    for (const id of ['Bass', 'Drums', 'Vocals', 'Guitar', 'Piano', 'Other']) {
      expect(html).toContain(id);
    }
    expect(html).toContain('Download Ableton project');
  });

  it('leads the mix lanes with vocals and gives every lane its own fader', async () => {
    const { sink, stems } = await separated();
    useSession.setState({
      phase: 'complete',
      ...decodedTrack(),
      stems,
      sink,
      resultDevice: 'webgpu',
      elapsedMs: 74_000,
    });
    await render();

    const faders = [...document.querySelectorAll<HTMLInputElement>('input[type="range"]')].filter(
      (input) => {
        const label = input.getAttribute('aria-label');
        return label !== null && label !== 'Master level' && label.endsWith(' level');
      },
    );
    const labels = faders.map((input) => input.getAttribute('aria-label'));
    expect(labels).toEqual([
      'Vocals level',
      'Bass level',
      'Drums level',
      'Guitar level',
      'Piano level',
      'Other level',
    ]);

    const vocals = faders[0];
    expect(vocals?.value).toBe('1');
    await act(async () => {
      setRangeValue(vocals as HTMLInputElement, 0.4);
    });
    expect(usePlayer.getState().gains['vocals']).toBeCloseTo(0.4);
    // The engine's own order is untouched, because the sink indexes depend on it.
    expect(useSession.getState().stems.map((stem) => stem.id)).toEqual(
      stems.map((stem) => stem.id),
    );
  });

  it('offers the persisted original as a separate Mix playback source', async () => {
    const { sink, stems } = await separated();
    useSession.setState({
      phase: 'complete',
      ...decodedTrack(),
      stems,
      sink,
      resultDevice: 'webgpu',
      elapsedMs: 74_000,
    });
    await render();

    const original = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes('Original reference'),
    );
    expect(original).toBeDefined();
    expect(original?.disabled).toBe(false);
    expect(original?.getAttribute('aria-pressed')).toBe('false');

    await act(async () => original?.click());
    expect(usePlayer.getState().mode).toBe('original');
  });

  it('does not promise to keep the model when the device cannot cache it', async () => {
    useSession.setState({ phase: 'configuring', ...decodedTrack() });
    const html = await render();
    // jsdom exposes no OPFS, so the probe lands on the uncacheable branch.
    expect(html).toContain('downloads again next visit');
    expect(html).not.toContain('once and keeps it');
  });

  it('explains a failure and offers a way out', async () => {
    useSession.setState({
      phase: 'failed',
      failure: { message: 'That file has no audio track.', hint: 'Try an MP3, WAV or FLAC.' },
    });
    const html = await render();
    expect(html).toContain('That file has no audio track.');
    expect(html).toContain('Try an MP3, WAV or FLAC.');
    expect(html).toContain('Start again');
  });
});

describe('saved sessions', () => {
  const SAVED = {
    id: 'run-x',
    sourceName: 'nightshift.mp3',
    createdAt: Date.now() - 90_000,
    lengthSamples: SAMPLE_RATE * 214,
    sampleRate: SAMPLE_RATE,
    durationSeconds: 214,
    stemCount: 6,
    byteLength: 214 * SAMPLE_RATE * 48,
  };

  it('says nothing at all when there is nothing saved', async () => {
    const html = await render();
    expect(html).not.toContain('Stored projects');
  });

  it('offers a finished run back, with enough detail to recognise it', async () => {
    await render();
    await act(async () => {
      useSession.setState({ savedSessions: [SAVED] });
    });

    const html = document.body.innerHTML;
    expect(html).toContain('Stored projects');
    expect(html).toContain('nightshift.mp3');
    expect(html).toContain('3:34');
    expect(html).toContain('6 stems');
  });

  it('restores into the studio when one is picked', async () => {
    const { sink, stems } = await separated();
    await render();
    await act(async () => {
      useSession.setState({ savedSessions: [SAVED] });
    });

    const open = [...document.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('nightshift.mp3'),
    );
    expect(open).toBeDefined();

    // `restoreSession` reads OPFS, which jsdom does not have, so the effect of
    // picking one is simulated: what is under test here is that the studio
    // takes over the screen once a restored result lands in the store.
    await act(async () => {
      useSession.setState({ phase: 'complete', ...decodedTrack(), stems, sink });
    });
    expect(document.body.innerHTML).toContain('Bass');
    expect(document.body.innerHTML).not.toContain('Stored projects');
  });
});

describe('accessibility', () => {
  it('gives every screen exactly one first-level heading', async () => {
    await render();
    expect(document.querySelectorAll('h1')).toHaveLength(1);

    await act(async () => {
      useSession.setState({ phase: 'configuring', ...decodedTrack() });
    });
    expect(document.querySelectorAll('h1')).toHaveLength(1);
  });

  it('keeps the hidden file input out of the tab order', async () => {
    await render();
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    // The visible drop zone is the control; a second invisible stop that looks
    // like it does nothing is worse than no stop at all.
    expect(input?.tabIndex).toBe(-1);
    expect(input?.getAttribute('aria-hidden')).toBe('true');
  });

  it('makes the drop zone reachable by keyboard', async () => {
    await render();
    const zone = Array.from(document.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Drop a track here'),
    );
    expect(zone).toBeDefined();
    expect(zone?.tagName).toBe('BUTTON');
  });

  it('announces a failure to assistive technology', async () => {
    useSession.setState({
      phase: 'failed',
      failure: { message: 'Out of memory.', hint: 'Close other tabs.' },
    });
    await render();
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('names every canvas it draws', async () => {
    const { sink, stems } = await separated();
    useSession.setState({
      phase: 'complete',
      ...decodedTrack(),
      stems,
      sink,
      resultDevice: 'webgpu',
      elapsedMs: 74_000,
    });
    await render();
    const canvases = Array.from(document.querySelectorAll('canvas'));
    expect(canvases.length).toBeGreaterThan(0);
    for (const canvas of canvases) {
      const named =
        canvas.getAttribute('aria-label') ??
        canvas.getAttribute('aria-hidden') ??
        canvas.textContent;
      expect(named, `canvas ${canvas.className} has no accessible name`).toBeTruthy();
    }
  });
});

describe('the slice bench', () => {
  async function intoSlice(): Promise<void> {
    const { sink, stems } = await separated();
    useSession.setState({
      phase: 'complete',
      ...decodedTrack(),
      stems,
      sink,
      resultDevice: 'wasm',
      elapsedMs: 12_000,
    });
    await render();
    const tab = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Slice',
    );
    expect(tab).toBeDefined();
    await act(async () => tab?.click());
  }

  it('is reachable from the studio without leaving it', async () => {
    await intoSlice();
    const html = document.body.innerHTML;
    // The header stays; only the bench below it changes.
    expect(html).toContain('nightshift.mp3');
    expect(html).toContain('Cut sample');
    expect(html).not.toContain('Master');
  });

  it('arms one stem and keeps the rest in view for context', async () => {
    await intoSlice();
    expect(useSlice.getState().attachedTo).not.toBeNull();
    const html = document.body.innerHTML;
    for (const label of ['Bass', 'Drums', 'Vocals', 'Guitar', 'Piano', 'Other']) {
      expect(html).toContain(label);
    }
  });

  it('refuses to cut nothing, and says so rather than doing nothing', async () => {
    await intoSlice();
    await act(async () => {
      useSlice.getState().select({ start: 0, end: 8 });
    });
    await act(async () => useSlice.getState().cut());
    expect(useSlice.getState().samples).toHaveLength(0);
    expect(useSlice.getState().error).toMatch(/too short/i);
  });

  it('cuts a region into the bin and measures what it cut', async () => {
    await intoSlice();
    await act(async () => {
      useSlice.getState().select({ start: SAMPLE_RATE / 2, end: SAMPLE_RATE });
    });
    await act(async () => useSlice.getState().cut());

    const [sample] = useSlice.getState().samples;
    expect(sample).toBeDefined();
    expect(sample.stemId).toBe('bass');
    expect(sample.peakAmplitude).toBeGreaterThan(0);
    // The selection survives the cut: the same bar is usually wanted from a
    // second stem, or one nudge away from the next sample.
    expect(useSlice.getState().selection).toEqual({ start: SAMPLE_RATE / 2, end: SAMPLE_RATE });
    expect(document.body.innerHTML).toContain(sample.name);
  });

  it('materialises a cut as tapered audio only when asked', async () => {
    await intoSlice();
    await act(async () => {
      useSlice.getState().select({ start: 1000, end: 5000 });
    });
    await act(async () => useSlice.getState().cut());

    const [sample] = useSlice.getState().samples;
    const slice = await useSlice.getState().materialise(sample);
    expect(slice.left).toHaveLength(4000);
    expect(slice.right).toHaveLength(4000);
    // The taper is the whole point of cutting rather than slicing.
    expect(Math.abs(slice.left[0])).toBeLessThan(1e-6);
    expect(Math.abs(slice.left[slice.left.length - 1])).toBeLessThan(1e-6);
  });

  it('hands the keyboard back to the mix bench when it is put away', async () => {
    await intoSlice();
    const mix = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Mix',
    );
    await act(async () => mix?.click());
    expect(document.body.innerHTML).toContain('Master');
    expect(document.body.innerHTML).not.toContain('Cut sample');
  });
});

describe('the verification page', () => {
  afterEach(() => {
    window.location.hash = '';
  });

  it('renders at #qa instead of the drop zone', async () => {
    window.location.hash = '#qa';
    const html = await render();

    expect(html).toContain('Is this machine getting');
    expect(html).toContain('Run comparison');
    // The main flow must be out of the way, not merely hidden behind it.
    expect(html).not.toContain('Drop a track');
  });

  it('says what it is going to download before it downloads it', async () => {
    window.location.hash = '#qa';
    const html = await render();

    expect(html).toMatch(/47 MB reference/);
    expect(html).toContain('plus the model');
  });

  it('stays out of the way of the normal flow', async () => {
    const html = await render();
    expect(html).not.toContain('Run comparison');
  });
});

/**
 * A load that is stuck compiling shaders, exactly as the engine reports one:
 * a stage with no fraction, an elapsed clock that only the main thread can
 * keep, and a worker that has not spoken for a while.
 */
function stalledLoad(stageElapsedMs: number, sinceUpdateMs: number) {
  return {
    phase: 'loading' as const,
    load: {
      stage: 'compiling' as const,
      message: 'Building the model into shaders for this device.',
      download: null,
      elapsedMs: stageElapsedMs + 12_000,
      stageElapsedMs,
      sinceUpdateMs,
    },
    ...decodedTrack(),
  };
}

describe('a load that is compiling shaders', () => {
  it('replaces the missing progress with the one number it does have', async () => {
    useSession.setState(stalledLoad(65_000, 900));
    const html = await render();

    // 1:05 in this step, 1:17 total — measured on the main thread, because the
    // worker is inside a single blocking call and cannot time itself.
    expect(html).toContain('1:05');
    expect(html).toContain('1:17');
    expect(html).toContain('in this step');
  });

  it('says why nothing is moving instead of implying it should be', async () => {
    useSession.setState(stalledLoad(20_000, 500));
    const html = await render();

    expect(html).toContain('handing it to your GPU');
    expect(html).toContain('the engine cannot answer while it does');
    expect(html).toContain('Starting the model');
  });

  it('names the silence rather than leaving it to be guessed at', async () => {
    useSession.setState(stalledLoad(30_000, 47_000));
    const html = await render();

    expect(html).toContain('Engine replied');
    expect(html).toContain('working, not frozen');
  });

  it('stays quiet about silence while the engine is still beating', async () => {
    useSession.setState(stalledLoad(30_000, 800));
    const html = await render();

    expect(html).not.toContain('working, not frozen');
  });

  it('offers a way out once patience is spent, and not before', async () => {
    useSession.setState(stalledLoad(20_000, 1000));
    expect(await render()).not.toContain('Switch to WebAssembly');

    await act(async () => root?.unmount());
    host?.remove();

    useSession.setState(stalledLoad(120_000, 1000));
    const html = await render();
    expect(html).toContain('Switch to WebAssembly');
    expect(html).toContain('Some drivers never get there');
  });

  it('does not offer WebAssembly to a run already on WebAssembly', async () => {
    useSession.setState({
      ...stalledLoad(90_000, 1000),
      settings: { ...useSession.getState().settings, device: 'wasm' },
    });
    const html = await render();
    expect(html).not.toContain('Switch to WebAssembly');
  });

  it('shows the warm-up as its own step, not as being finished', async () => {
    useSession.setState({
      ...stalledLoad(8000, 400),
      load: {
        stage: 'warming' as const,
        message: 'Running the first pass to finish building the shaders.',
        download: null,
        elapsedMs: 70_000,
        stageElapsedMs: 8000,
        sinceUpdateMs: 400,
      },
    });
    const html = await render();
    expect(html).toContain('First pass');
  });
});

describe('the diagnostics record', () => {
  it('is on every run screen, collapsed, showing the latest line', async () => {
    useDiagnostics.getState().record(diagnostic('engine', 'info', 'Weights ready', { ms: 4200 }));
    useSession.setState(stalledLoad(10_000, 500));
    const html = await render();

    expect(html).toContain("What's happening");
    expect(html).toContain('Weights ready');
    const toggle = document.querySelector('[aria-controls="diagnostics-tape"]');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens to the full tape, with offsets from the first entry', async () => {
    const store = useDiagnostics.getState();
    store.record(diagnostic('engine', 'info', 'Engine starting'));
    store.record(diagnostic('gpu', 'info', 'Adapter', { vendor: 'nvidia' }));
    useSession.setState(stalledLoad(10_000, 500));
    await render();

    const toggle = document.querySelector<HTMLButtonElement>('[aria-controls="diagnostics-tape"]');
    await act(async () => toggle?.click());

    const tape = document.getElementById('diagnostics-tape');
    expect(tape).not.toBeNull();
    expect(tape?.textContent).toContain('Engine starting');
    // Rendered as separate spans; the `=` is drawn by CSS so it cannot be
    // selected into a paste. The copy button uses the text formatter instead.
    expect(tape?.textContent).toContain('vendor');
    expect(tape?.textContent).toContain('nvidia');
    expect(tape?.textContent).toContain('00:00.000');
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
  });

  it('draws the silences, because the gap is the diagnosis', async () => {
    const store = useDiagnostics.getState();
    const at = Date.now();
    store.record({ at, source: 'engine', level: 'info', message: 'Compiling the graph' });
    store.record({ at: at + 154_000, source: 'engine', level: 'info', message: 'Graph compiled' });
    useSession.setState(stalledLoad(10_000, 500));
    await render();

    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-controls="diagnostics-tape"]')?.click(),
    );

    const tape = document.getElementById('diagnostics-tape');
    expect(tape?.textContent).toContain('no reply');
    expect(tape?.textContent).toMatch(/2:34/);
  });

  it('opens by itself when a run has failed, since that is when it is needed', async () => {
    useDiagnostics.getState().record(diagnostic('engine', 'error', 'Session creation failed'));
    useSession.setState({
      phase: 'failed',
      failure: { message: 'The engine could not start.', hint: 'Try WebAssembly.' },
    });
    await render();

    const toggle = document.querySelector('[aria-controls="diagnostics-tape"]');
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById('diagnostics-tape')?.textContent).toContain(
      'Session creation failed',
    );
  });

  it('exports a report that stands on its own', () => {
    const store = useDiagnostics.getState();
    store.record(diagnostic('engine', 'info', 'Engine starting', { ort: '1.27.0' }));
    const text = useDiagnostics.getState().asText();

    expect(text).toContain('Stemina diagnostics');
    expect(text).toContain('agent ');
    expect(text).toContain('1 entries');
    expect(text).toContain('ort=1.27.0');
  });
});

describe('the escape hatch', () => {
  it('keeps the reason for the retry visible into the run it explains', async () => {
    useSession.setState({ phase: 'configuring', ...decodedTrack() });

    // Not awaited, and deliberately not stubbed: `start` clears the notice as
    // part of resetting for a new run, and that reset is exactly what this
    // guards. Everything up to `start`'s first await runs synchronously, so
    // the state is settled by the time control comes back here. The run itself
    // then fails in jsdom, which is fine — it is not what is under test.
    void useSession
      .getState()
      .retryOn('wasm')
      .catch(() => undefined);

    expect(useSession.getState().settings.device).toBe('wasm');
    expect(useSession.getState().phase).toBe('loading');
    expect(useSession.getState().fallbackNotice).toContain('Retrying on WebAssembly');
  });

  it('shows that reason on the run screen', async () => {
    useSession.setState({
      ...stalledLoad(5000, 500),
      fallbackNotice: 'Retrying on WebAssembly. It is slower than the GPU.',
    });
    const html = await render();
    expect(html).toContain('Retrying on WebAssembly');
  });
});
