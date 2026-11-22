import { create } from 'zustand';
import {
  clampRegion,
  DEFAULT_FADE_MS,
  fadeSamples,
  OpfsStemSink,
  readSampleBin,
  readSlice,
  regionLength,
  snapRegion,
  writeSampleBin,
  type Region,
  type SavedSample,
  type Slice,
  type StemId,
  type StemResult,
} from '@stemina/separator';
import { ClipPlayer } from '../audio/clipPlayer';
import { snapRegionToBeats } from '../audio/bpm';
import { useSession } from './sessionStore';
import { posthog, isPostHogConfigured } from '../posthog';

/**
 * The bench.
 *
 * A cut sample is stored as a region — a stem, a start and an end — and never
 * as audio. The stems are already on disk; keeping a second copy of every cut
 * in memory would mean a bin of twenty ten-second samples costs 70 MB for
 * nothing, and it would be thrown away on reload anyway. Audio is materialised
 * only to preview or to save, which is quick precisely because the sink can
 * read a range instead of a whole stem.
 */

export interface Sample {
  readonly id: string;
  readonly name: string;
  readonly stemId: StemId;
  readonly stemIndex: number;
  readonly region: Region;
  readonly fadeMs: number;
  readonly peakAmplitude: number;
  readonly rms: number;
}

/** The shortest cut worth making — below this it is a click, not a sample. */
export const MIN_REGION_SAMPLES = 64;

/** Narrowest visible window, so zoom stops at roughly one sample per pixel. */
const MIN_VIEW_SAMPLES = 1024;

/** How long to wait before writing the bin, so renaming does not write per keystroke. */
const PERSIST_DELAY_MS = 400;

interface Measured {
  readonly peakAmplitude: number;
  readonly rms: number;
}

interface SliceState {
  /** The stems this bench is set up for; tells a new session from a re-mount. */
  readonly attachedTo: readonly StemResult[] | null;
  readonly stemIndex: number;
  /** The visible window, in samples. */
  readonly view: Region;
  readonly selection: Region | null;
  readonly fadeMs: number;
  readonly snap: boolean;
  readonly snapToBeats: boolean;
  readonly loop: boolean;
  readonly samples: readonly Sample[];
  /** Sample id being auditioned, `'selection'`, or null. */
  readonly previewing: string | null;
  readonly busy: boolean;
  readonly error: string | null;
  /** Level of the current selection, measured on the tapered audio. */
  readonly measured: Measured | null;

  syncTo(stems: readonly StemResult[]): void;
  chooseStem(index: number): void;
  setView(view: Region): void;
  zoom(factor: number, anchor?: number): void;
  zoomToSelection(): void;
  zoomOut(): void;
  select(region: Region | null): void;
  commitSelection(region: Region): Promise<void>;
  setEdge(edge: 'start' | 'end', sample: number): void;
  nudge(edge: 'start' | 'end', samples: number): void;
  selectAll(): void;
  setFadeMs(value: number): void;
  setSnap(value: boolean): void;
  setSnapToBeats(value: boolean): void;
  setLoop(value: boolean): void;
  cut(): Promise<void>;
  renameSample(id: string, name: string): void;
  removeSample(id: string): void;
  clearError(): void;
  preview(id: string | null): Promise<void>;
  materialise(sample: Sample): Promise<Slice>;
}

let clip: ClipPlayer | null = null;
let nextId = 1;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function player(): ClipPlayer {
  clip ??= new ClipPlayer();
  return clip;
}

/** Position inside the previewing clip, for the playhead. Polled, never stored. */
export function clipTime(): number {
  return clip?.currentTime ?? 0;
}

function trackLength(): number {
  return useSession.getState().stems[0]?.lengthSamples ?? 0;
}

function sampleRate(): number {
  return useSession.getState().stems[0]?.sampleRate ?? 44100;
}

function stemAt(index: number): StemResult | undefined {
  return useSession.getState().stems[index];
}

/** The session directory, when the stems are on disk rather than in memory. */
function sessionId(): string | null {
  const sink = useSession.getState().sink;
  return sink instanceof OpfsStemSink && sink.persisted ? sink.id : null;
}

function toSaved(sample: Sample): SavedSample {
  return {
    name: sample.name,
    stemId: sample.stemId,
    stemIndex: sample.stemIndex,
    start: sample.region.start,
    end: sample.region.end,
    fadeMs: sample.fadeMs,
    peakAmplitude: sample.peakAmplitude,
    rms: sample.rms,
  };
}

function fromSaved(saved: SavedSample): Sample {
  return {
    id: `s${nextId++}`,
    name: saved.name,
    stemId: saved.stemId,
    stemIndex: saved.stemIndex,
    region: { start: saved.start, end: saved.end },
    fadeMs: saved.fadeMs,
    peakAmplitude: saved.peakAmplitude,
    rms: saved.rms,
  };
}

/** Keep a window inside the track without changing how much of it is shown. */
function slideIntoTrack(view: Region, length: number): Region {
  if (length <= 0) return { start: 0, end: 0 };
  const span = Math.min(Math.max(MIN_VIEW_SAMPLES, regionLength(view)), length);
  const start = Math.max(0, Math.min(Math.round(view.start), length - span));
  return { start, end: start + span };
}

export const useSlice = create<SliceState>((set, get) => {
  const persist = (samples: readonly Sample[]): void => {
    const id = sessionId();
    if (!id) return;
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      void writeSampleBin(id, samples.map(toSaved));
    }, PERSIST_DELAY_MS);
  };

  const measure = async (region: Region): Promise<Measured | null> => {
    const sink = useSession.getState().sink;
    if (!sink || regionLength(region) < MIN_REGION_SAMPLES) return null;

    const fade = fadeSamples(sampleRate(), get().fadeMs);
    const slice = await readSlice(sink, get().stemIndex, region, sampleRate(), trackLength(), {
      fadeInSamples: fade,
      fadeOutSamples: fade,
    });
    return { peakAmplitude: slice.peakAmplitude, rms: slice.rms };
  };

  return {
    attachedTo: null,
    stemIndex: 0,
    view: { start: 0, end: 0 },
    selection: null,
    fadeMs: DEFAULT_FADE_MS,
    snap: true,
    snapToBeats: false,
    loop: true,
    samples: [],
    previewing: null,
    busy: false,
    error: null,
    measured: null,

    /**
     * Point the bench at a set of stems.
     *
     * Called on every mount, so it has to be idempotent: switching between the
     * mix and the bench must not empty the bin, and only a genuinely different
     * separation should clear it.
     */
    syncTo(stems) {
      if (get().attachedTo === stems) return;

      player().stop();
      const length = stems[0]?.lengthSamples ?? 0;
      set({
        attachedTo: stems,
        stemIndex: 0,
        view: { start: 0, end: length },
        selection: null,
        snapToBeats: false,
        samples: [],
        previewing: null,
        busy: false,
        error: null,
        measured: null,
      });

      const id = sessionId();
      if (!id) return;
      void readSampleBin(id).then((saved) => {
        // A later session may have taken over while the read was in flight.
        if (get().attachedTo !== stems || saved.length === 0) return;
        set({ samples: saved.map(fromSaved) });
      });
    },

    chooseStem(index) {
      player().stop();
      // A selection is a range in time, not in a stem, so moving to another
      // lane keeps it: comparing the same bar across stems is the point.
      set({ stemIndex: index, previewing: null, measured: null });
      const { selection } = get();
      if (selection) void get().commitSelection(selection);
    },

    setView(view) {
      set({ view: slideIntoTrack(view, trackLength()) });
    },

    zoom(factor, anchor) {
      const length = trackLength();
      if (length === 0) return;

      const { view } = get();
      const span = regionLength(view) || length;
      const next = Math.max(MIN_VIEW_SAMPLES, Math.min(length, Math.round(span * factor)));
      const focus = anchor ?? view.start + span / 2;
      // The anchor keeps its place on screen, so zooming with the pointer over
      // a transient does not throw that transient off the edge.
      const ratio = span > 0 ? (focus - view.start) / span : 0.5;
      const start = Math.round(focus - ratio * next);

      set({ view: slideIntoTrack({ start, end: start + next }, length) });
    },

    zoomToSelection() {
      const { selection } = get();
      const length = trackLength();
      if (!selection || length === 0) return;

      // A tenth of the selection on each side, so both boundaries stay grabbable.
      const margin = Math.max(256, Math.round(regionLength(selection) * 0.1));
      set({
        view: slideIntoTrack(
          { start: selection.start - margin, end: selection.end + margin },
          length,
        ),
      });
    },

    zoomOut() {
      set({ view: { start: 0, end: trackLength() } });
    },

    select(region) {
      if (!region) {
        player().stop();
        set({ selection: null, measured: null, previewing: null });
        return;
      }
      set({ selection: clampRegion(region, trackLength()), measured: null });
    },

    /**
     * Settle a selection after a drag: snap it, then measure it.
     *
     * Snapping happens at the end of the gesture rather than during it, because
     * a boundary that jumps under the pointer is impossible to aim with.
     */
    async commitSelection(region) {
      const length = trackLength();
      const { snap, snapToBeats, stemIndex } = get();
      const sink = useSession.getState().sink;
      const bpm = useSession.getState().bpm;

      let settled = clampRegion(region, length);
      if (regionLength(settled) < MIN_REGION_SAMPLES) {
        set({ selection: settled, measured: null });
        return;
      }

      try {
        if (snapToBeats && bpm) {
          settled = snapRegionToBeats(settled, bpm, length);
        } else if (snap && sink) {
          settled = await snapRegion(sink, stemIndex, settled, length);
        }
        set({ selection: settled });

        const measured = await measure(settled);
        // Guard against a later drag having already replaced this selection.
        if (get().selection === settled) set({ measured });
      } catch (cause) {
        set({ error: cause instanceof Error ? cause.message : 'Could not read that range.' });
      }
    },

    /**
     * Move one boundary to an exact sample.
     *
     * Never snapped. Typing a number or stepping by a millisecond is how a
     * boundary gets placed precisely, and a snap would quietly move it again.
     */
    setEdge(edge, sample) {
      const { selection } = get();
      if (!selection) return;

      const moved: Region =
        edge === 'start'
          ? { start: Math.round(sample), end: selection.end }
          : { start: selection.start, end: Math.round(sample) };

      const settled = clampRegion(moved, trackLength());
      set({ selection: settled, measured: null });

      void measure(settled)
        .then((measured) => {
          if (get().selection === settled) set({ measured });
        })
        .catch(() => {
          // A failed measurement leaves the readout blank, which is honest.
        });
    },

    nudge(edge, samples) {
      const { selection } = get();
      if (!selection) return;
      get().setEdge(edge, edge === 'start' ? selection.start + samples : selection.end + samples);
    },

    selectAll() {
      const length = trackLength();
      if (length > 0) void get().commitSelection({ start: 0, end: length });
    },

    setFadeMs(value) {
      set({ fadeMs: Math.max(0, Math.min(200, Math.round(value))), measured: null });
      const { selection } = get();
      if (!selection) return;
      void measure(selection).then((measured) => {
        if (get().selection === selection) set({ measured });
      });
    },

    setSnap(value) {
      set({ snap: value });
    },

    setSnapToBeats(value) {
      set({ snapToBeats: value });
      const { selection } = get();
      if (value && selection) void get().commitSelection(selection);
    },

    setLoop(value) {
      set({ loop: value });
      if (get().previewing) void get().preview(null);
    },

    async cut() {
      const { selection, stemIndex, fadeMs, samples } = get();
      const sink = useSession.getState().sink;
      const stem = stemAt(stemIndex);
      if (!selection || !sink || !stem) return;

      if (regionLength(selection) < MIN_REGION_SAMPLES) {
        set({ error: 'That selection is too short to be a sample.' });
        return;
      }

      set({ busy: true, error: null });
      try {
        const fade = fadeSamples(sampleRate(), fadeMs);
        const slice = await readSlice(sink, stemIndex, selection, sampleRate(), trackLength(), {
          fadeInSamples: fade,
          fadeOutSamples: fade,
        });

        const ordinal = samples.filter((entry) => entry.stemId === stem.id).length + 1;
        const next: Sample[] = [
          ...samples,
          {
            id: `s${nextId++}`,
            name: `${stem.id} ${String(ordinal).padStart(2, '0')}`,
            stemId: stem.id,
            stemIndex,
            region: selection,
            fadeMs,
            peakAmplitude: slice.peakAmplitude,
            rms: slice.rms,
          },
        ];

        set({ samples: next });
        persist(next);
        if (isPostHogConfigured) {
          posthog.capture('sample_cut', {
            stem: stem.id,
            duration_ms: Math.round((regionLength(selection) / sampleRate()) * 1000),
            fade_ms: fadeMs,
          });
        }
      } catch (cause) {
        set({ error: cause instanceof Error ? cause.message : 'The cut failed.' });
      } finally {
        set({ busy: false });
      }
    },

    renameSample(id, name) {
      const next = get().samples.map((sample) => (sample.id === id ? { ...sample, name } : sample));
      set({ samples: next });
      persist(next);
    },

    removeSample(id) {
      if (get().previewing === id) player().stop();
      const next = get().samples.filter((sample) => sample.id !== id);
      set({
        samples: next,
        previewing: get().previewing === id ? null : get().previewing,
      });
      persist(next);
    },

    clearError() {
      set({ error: null });
    },

    async materialise(sample) {
      const sink = useSession.getState().sink;
      if (!sink) throw new Error('The stems are no longer available.');

      const fade = fadeSamples(sampleRate(), sample.fadeMs);
      return readSlice(sink, sample.stemIndex, sample.region, sampleRate(), trackLength(), {
        fadeInSamples: fade,
        fadeOutSamples: fade,
      });
    },

    async preview(id) {
      const current = player();

      if (id === null || get().previewing === id) {
        current.stop();
        set({ previewing: null });
        return;
      }

      const { selection, stemIndex, fadeMs, loop, samples } = get();
      const sink = useSession.getState().sink;
      if (!sink) return;

      const target: Sample | null =
        id === 'selection'
          ? selection && {
              id: 'selection',
              name: 'selection',
              stemId: stemAt(stemIndex)?.id ?? 'other',
              stemIndex,
              region: selection,
              fadeMs,
              peakAmplitude: 0,
              rms: 0,
            }
          : (samples.find((sample) => sample.id === id) ?? null);

      if (!target || regionLength(target.region) < MIN_REGION_SAMPLES) return;

      set({ error: null });
      try {
        const slice = await get().materialise(target);
        current.onEnded = () => set({ previewing: null });
        await current.play(slice.left, slice.right, slice.sampleRate, { loop });
        set({ previewing: id });
      } catch (cause) {
        set({ error: cause instanceof Error ? cause.message : 'Could not play that sample.' });
      }
    },
  };
});

/** Release the preview context; called when the session goes away. */
export async function disposeClipPlayer(): Promise<void> {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  await clip?.dispose();
  clip = null;
}
