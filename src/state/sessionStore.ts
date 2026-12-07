import { create } from 'zustand';
import {
  listSavedSessions,
  openSavedSession,
  deleteSavedSession,
  pruneSavedSessions,
  pipeline,
  type AudioToAudioPipeline,
  type Device,
  type LoadProgress,
  type LoadTimings,
  type ModelDtype,
  type SavedSession,
  type SeparationProgress,
  type StemId,
  type StemResult,
  type StemSink,
  OpfsStemSink,
  writeSavedBpm,
} from '@stemina/separator';
import { decodeAudioFile, DecodeError, type DecodedAudio } from '../audio/decode';
import { computePeaks, type PeakData } from '../audio/peaks';
import { detectBpm as analyzeBpm, type BpmDetection } from '../audio/bpm';
import { recordDiagnostic, useDiagnostics } from './diagnosticsStore';
import { posthog, posthogLog, isPostHogConfigured } from '../posthog';

/**
 * The job: one track, from the moment it is dropped to the moment its stems
 * can be played.
 *
 * Everything transient about a run lives here, in one place, because the
 * phases are genuinely sequential and splitting them across stores would only
 * move the coordination somewhere less obvious.
 *
 * Progress arrives from a worker several times a second. Zustand's selector
 * subscriptions mean the readouts that care re-render and the rest of the page
 * does not.
 */

export type Phase =
  'idle' | 'decoding' | 'configuring' | 'loading' | 'running' | 'complete' | 'failed';

export interface TrackInfo {
  readonly name: string;
  readonly sizeBytes: number;
  readonly durationSeconds: number;
  readonly sourceSampleRate: number;
  readonly sourceChannels: number;
  readonly resampled: boolean;
}

export interface RunSettings {
  readonly dtype: ModelDtype;
  readonly device: Device;
  readonly overlap: number;
  readonly stems: readonly StemId[];
}

export interface FailureInfo {
  readonly message: string;
  readonly hint: string;
}

export type BpmStatus = 'idle' | 'running' | 'complete' | 'failed';

interface SessionState {
  readonly phase: Phase;
  readonly track: TrackInfo | null;
  readonly audio: DecodedAudio | null;
  readonly sourceFile: File | null;
  readonly savedSessionId: string | null;
  readonly inputPeaks: PeakData | null;
  readonly decodeProgress: number;

  readonly settings: RunSettings;

  readonly load: LoadProgress | null;
  readonly progress: SeparationProgress | null;
  readonly fallbackNotice: string | null;
  /** What the last successful load cost, phase by phase. */
  readonly loadTimings: LoadTimings | null;

  readonly stems: readonly StemResult[];
  readonly sink: StemSink | null;
  readonly resultDevice: Device | null;
  readonly elapsedMs: number | null;
  readonly bpm: BpmDetection | null;
  readonly bpmStatus: BpmStatus;
  readonly bpmError: string | null;

  readonly failure: FailureInfo | null;

  /** Finished separations still on disk, newest first. */
  readonly savedSessions: readonly SavedSession[];

  selectFile(file: File): Promise<void>;
  updateSettings(patch: Partial<RunSettings>): void;
  start(): Promise<void>;
  /**
   * Abandon the current attempt and load again on a different backend.
   *
   * The escape hatch for a compile that will not finish. It kills the engine
   * rather than asking it to stop, because a worker blocked inside the runtime
   * cannot answer.
   */
  retryOn(device: Device): Promise<void>;
  cancel(): void;
  reset(): void;
  refreshSaved(): Promise<void>;
  restoreSession(id: string): Promise<void>;
  forgetSession(id: string): Promise<void>;
  detectBpm(): Promise<BpmDetection | null>;
}

const DEFAULT_SETTINGS: RunSettings = {
  dtype: 'fp16',
  device: 'auto',
  overlap: 0.25,
  stems: ['bass', 'drums', 'vocals', 'guitar', 'piano', 'other'],
};

/**
 * Held outside the store because none of it should trigger a render, and
 * because a loaded pipeline is worth keeping between runs — the model is
 * already compiled and on the GPU.
 */
let activePipeline: AudioToAudioPipeline | null = null;
let activeDtype: ModelDtype | null = null;
let activeDevice: Device | null = null;
let activeDebug = false;
let controller: AbortController | null = null;
let bpmGeneration = 0;

/**
 * A notice that must survive into the run it explains.
 *
 * `start` clears `fallbackNotice`, because a new run should not inherit the
 * last one's excuses. But a run started *by* `retryOn` exists only because of
 * one, so that message is carried across the reset rather than set before it
 * and immediately wiped.
 */
let carriedNotice: string | null = null;

/**
 * Let go of a sink without destroying a finished result.
 *
 * A completed run's stems are the whole point of the archive, and they cost
 * minutes of GPU time to produce, so replacing them in the UI must not delete
 * them from disk — `pruneSavedSessions` only removes unfinished debris by
 * default. An
 * interrupted run has no manifest and nothing will ever restore it, so it is
 * deleted immediately rather than left for the next visit to sweep up.
 */
function discardIfUnfinished(state: { phase: Phase; sink: StemSink | null }): void {
  if (state.phase !== 'complete') void state.sink?.dispose();
}

/**
 * One plain sentence for the run screen. The runtime's own words stay in the
 * diagnostics log, where they are useful; on the main screen a raw
 * "Failed to get GPU adapter… --enable-unsafe-webgpu" reads like a crash.
 */
export function describeFallback(event: { to: string; reason: string; detail: string }): string {
  const target = event.to === 'wasm' ? 'the CPU (WebAssembly)' : event.to;
  if (event.reason === 'unsupported') {
    return `No usable graphics adapter here, so this runs on ${target}. It works — just slower than on a GPU.`;
  }
  if (event.reason === 'requested') return `Running on ${target}, as requested.`;
  return `The graphics card could not run the model, so this switched to ${target}. It works — just slower. The log below has the details.`;
}

/**
 * Whether a finished result is on disk and can be reopened later. A run that
 * storage refused partway through lives only in this tab's memory.
 */
export function isResultSaved(sink: StemSink | null): boolean {
  return sink instanceof OpfsStemSink && sink.persisted;
}

function describeFailure(error: unknown): FailureInfo {
  if (error instanceof DecodeError) {
    return { message: error.message, hint: error.hint };
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return { message: 'Stopped.', hint: 'Nothing was saved. Start again whenever you like.' };
  }
  if (error instanceof Error) {
    if (/out of memory|allocation/i.test(error.message)) {
      return {
        message: 'This device ran out of memory partway through.',
        hint: 'Close other tabs, or try a shorter excerpt of the track.',
      };
    }
    if (/discarded/i.test(error.message)) {
      return { message: error.message, hint: 'Start again to download a fresh copy.' };
    }
    if (/storage filled up/i.test(error.message)) {
      return {
        message: 'Storage filled up and the separated audio could not be recovered.',
        hint: 'Free some space, or use a normal rather than a private window, then start again.',
      };
    }
    if (/network|fetch|download/i.test(error.message)) {
      return {
        message: error.message,
        hint: 'Check the connection and start again — the download resumes where it stopped.',
      };
    }
    return { message: error.message, hint: 'Reload the page and try once more.' };
  }
  return { message: 'Something went wrong.', hint: 'Reload the page and try once more.' };
}

export const useSession = create<SessionState>((set, get) => ({
  phase: 'idle',
  track: null,
  audio: null,
  sourceFile: null,
  savedSessionId: null,
  inputPeaks: null,
  decodeProgress: 0,
  settings: DEFAULT_SETTINGS,
  load: null,
  progress: null,
  fallbackNotice: null,
  loadTimings: null,
  stems: [],
  sink: null,
  resultDevice: null,
  elapsedMs: null,
  bpm: null,
  bpmStatus: 'idle',
  bpmError: null,
  failure: null,
  savedSessions: [],

  async refreshSaved() {
    try {
      // Pruning first means the list never offers something that is about to
      // be deleted, and clears the wreckage of any cancelled run.
      await pruneSavedSessions();
      set({ savedSessions: await listSavedSessions() });
    } catch {
      set({ savedSessions: [] });
    }
  },

  async restoreSession(id) {
    controller?.abort();
    controller = null;
    discardIfUnfinished(get());

    const restored = await openSavedSession(id);
    if (!restored) {
      // The files went out from under us — an eviction, or another tab.
      await get().refreshSaved();
      return;
    }

    set({
      phase: restored.sourceFile ? 'decoding' : 'complete',
      audio: null,
      sourceFile: restored.sourceFile,
      savedSessionId: id,
      inputPeaks: null,
      decodeProgress: 0,
      load: null,
      progress: null,
      fallbackNotice: null,
      failure: null,
      stems: restored.stems,
      sink: restored.sink,
      resultDevice: null,
      elapsedMs: null,
      bpm: restored.bpm,
      bpmStatus: restored.bpm ? 'complete' : 'idle',
      bpmError: null,
      track: {
        name: restored.sourceFile?.name || restored.sourceName || 'Restored session',
        sizeBytes: 0,
        durationSeconds: restored.lengthSamples / restored.sampleRate,
        sourceSampleRate: restored.sampleRate,
        sourceChannels: 2,
        resampled: false,
      },
    });

    if (restored.sourceFile) {
      try {
        const audio = await decodeAudioFile(restored.sourceFile);
        set({
          phase: 'complete',
          audio,
          inputPeaks: computePeaks(audio.left, audio.right),
          decodeProgress: 1,
          track: {
            name: restored.sourceFile.name,
            sizeBytes: restored.sourceFile.size,
            durationSeconds: audio.durationSeconds,
            sourceSampleRate: audio.sourceSampleRate,
            sourceChannels: audio.sourceChannels,
            resampled: audio.resampled,
          },
        });
      } catch {
        // The stems and persisted BPM remain usable if the source is damaged.
        set({ phase: 'complete' });
      }
    }
  },

  async forgetSession(id) {
    await deleteSavedSession(id);
    await get().refreshSaved();
  },

  async selectFile(file) {
    bpmGeneration++;
    const savedSessionId = `run-${Date.now().toString(36)}`;
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;

    discardIfUnfinished(get());

    set({
      phase: 'decoding',
      sourceFile: file,
      savedSessionId,
      failure: null,
      decodeProgress: 0,
      stems: [],
      sink: null,
      progress: null,
      load: null,
      elapsedMs: null,
      bpm: null,
      bpmStatus: 'idle',
      bpmError: null,
      fallbackNotice: null,
    });

    try {
      const audio = await decodeAudioFile(file, {
        signal,
        onProgress: (fraction) => set({ decodeProgress: fraction }),
      });

      if (signal.aborted) return;

      useDiagnostics.getState().note('info', 'Decoded', {
        seconds: Math.round(audio.durationSeconds),
        sourceRate: audio.sourceSampleRate,
        sourceChannels: audio.sourceChannels,
        resampled: audio.resampled,
        sizeBytes: file.size,
      });

      set({
        phase: 'configuring',
        audio,
        inputPeaks: computePeaks(audio.left, audio.right),
        decodeProgress: 1,
        track: {
          name: file.name,
          sizeBytes: file.size,
          durationSeconds: audio.durationSeconds,
          sourceSampleRate: audio.sourceSampleRate,
          sourceChannels: audio.sourceChannels,
          resampled: audio.resampled,
        },
      });
    } catch (error) {
      if (signal.aborted) return;
      set({ phase: 'failed', failure: describeFailure(error) });
    }
  },

  updateSettings(patch) {
    set({ settings: { ...get().settings, ...patch } });
  },

  async detectBpm() {
    const audio = get().audio;
    if (!audio) {
      set({ bpmStatus: 'failed', bpmError: 'The original audio is no longer available.' });
      return null;
    }

    const generation = ++bpmGeneration;
    set({ bpmStatus: 'running', bpmError: null });
    try {
      const bpm = await analyzeBpm(audio);
      if (generation !== bpmGeneration) return null;
      set({ bpm, bpmStatus: 'complete', bpmError: null });
      const sink = useSession.getState().sink;
      if (sink instanceof OpfsStemSink && sink.persisted) await writeSavedBpm(sink.id, bpm);
      useDiagnostics.getState().note('info', 'BPM detected', {
        bpm: bpm.bpm,
        confidence: bpm.confidence,
      });
      if (isPostHogConfigured) {
        posthog.capture('bpm_detected', {
          bpm: Math.round(bpm.bpm),
          confidence: Math.round(bpm.confidence * 100) / 100,
        });
      }
      return bpm;
    } catch (error) {
      if (generation !== bpmGeneration) return null;
      const message = error instanceof Error ? error.message : 'BPM detection failed.';
      set({ bpmStatus: 'failed', bpmError: message });
      useDiagnostics.getState().note('error', message);
      return null;
    }
  },

  async start() {
    const { audio, sourceFile, settings } = get();
    if (!audio) {
      carriedNotice = null;
      return;
    }

    controller?.abort();
    const runController = new AbortController();
    controller = runController;
    const signal = runController.signal;
    const savedSessionId = get().savedSessionId ?? `run-${Date.now().toString(36)}`;
    set({ savedSessionId });
    /** True while this call is still the current run; false once superseded. */
    const current = (): boolean => controller === runController;

    // The previous run's sink owns an OPFS directory of streamed float data —
    // hundreds of megabytes for a long track. A finished one stays, because
    // the archive is what makes it restorable; an interrupted one goes.
    discardIfUnfinished(get());

    set({
      phase: 'loading',
      failure: null,
      progress: null,
      stems: [],
      sink: null,
      fallbackNotice: carriedNotice,
    });
    carriedNotice = null;

    const debug = useDiagnostics.getState().debug;
    if (isPostHogConfigured) {
      posthog.capture('separation_started', {
        selected_stem_count: settings.stems.length,
        model_precision: settings.dtype,
        requested_device: settings.device,
        overlap_percent: Math.round(settings.overlap * 100),
      });
    }
    posthogLog.info('audio separation started', {
      selected_stem_count: settings.stems.length,
      model_precision: settings.dtype,
      requested_device: settings.device,
      overlap_percent: Math.round(settings.overlap * 100),
    });
    useDiagnostics.getState().note('info', 'Run requested', {
      track: get().track?.name ?? null,
      seconds: Math.round(audio.durationSeconds),
      device: settings.device,
      dtype: settings.dtype,
      overlap: settings.overlap,
      stems: settings.stems.join(','),
    });

    try {
      // A pipeline built for different settings has the wrong weights on the
      // GPU, so it is torn down rather than reused. Debug counts as a setting:
      // it changes the runtime's log level and the session's severity filter,
      // neither of which can be altered on a live session.
      if (
        activePipeline &&
        (activeDtype !== settings.dtype ||
          activeDevice !== settings.device ||
          activeDebug !== debug)
      ) {
        await activePipeline.dispose();
        activePipeline = null;
      }

      if (!activePipeline) {
        const built = await pipeline('audio-to-audio', undefined, {
          device: settings.device,
          dtype: settings.dtype,
          signal,
          debug,
          progress_callback: (load) => {
            if (current()) set({ load });
          },
          onDiagnostic: recordDiagnostic,
          onFallback: (event) => {
            if (!current()) return;
            set({ fallbackNotice: describeFallback(event) });
          },
        });

        // A superseded run must not install its engine over the new one's.
        if (!current()) {
          await built.dispose();
          return;
        }

        activePipeline = built;
        activeDtype = settings.dtype;
        activeDevice = settings.device;
        activeDebug = debug;
        set({ loadTimings: built.timings });
      }

      if (signal.aborted || !current()) return;
      set({ phase: 'running', load: null });

      const result = await activePipeline.separate(
        {
          left: audio.left,
          right: audio.right,
          sampleRate: 44100,
          lengthSamples: audio.lengthSamples,
        },
        {
          overlap: settings.overlap,
          stems: settings.stems,
          signal,
          sessionId: savedSessionId,
          sourceName: get().track?.name ?? '',
          ...(sourceFile ? { sourceFile } : {}),
          onProgress: (progress) => {
            if (current()) set({ progress });
          },
        },
      );

      if (signal.aborted || !current()) return;

      set({
        phase: 'complete',
        stems: result.stems,
        sink: result.sink,
        resultDevice: result.device,
        elapsedMs: result.durationMs,
      });
      if (isPostHogConfigured) {
        posthog.capture('separation_completed', {
          stem_count: result.stems.length,
          device: result.device,
          duration_seconds: Math.round(audio.durationSeconds),
          processing_duration_ms: Math.round(result.durationMs),
          result_saved: isResultSaved(result.sink),
        });
      }
      posthogLog.info('audio separation completed', {
        stem_count: result.stems.length,
        device: result.device,
        duration_seconds: Math.round(audio.durationSeconds),
        processing_duration_ms: Math.round(result.durationMs),
        result_saved: isResultSaved(result.sink),
      });

      void get().refreshSaved();
    } catch (error) {
      if (!current()) return;
      if (signal.aborted && error instanceof DOMException && error.name === 'AbortError') {
        set({ phase: 'configuring', progress: null, load: null });
        return;
      }
      const failure = describeFailure(error);
      useDiagnostics.getState().note('error', failure.message);
      set({ phase: 'failed', failure });
    }
  },

  async retryOn(device) {
    const previous = get().settings.device;
    if (isPostHogConfigured) {
      posthog.capture('separation_retried', { from_device: previous, to_device: device });
    }
    useDiagnostics
      .getState()
      .note('warn', `Abandoning the ${previous} attempt and retrying on ${device}`, {
        stage: get().load?.stage ?? null,
        elapsedMs: get().load?.elapsedMs ?? null,
      });

    // Abort first: it rejects the in-flight load, whose own handler terminates
    // the blocked worker. Then drop the pipeline reference so `start` builds a
    // fresh one rather than reusing an engine that is already being killed.
    controller?.abort();
    controller = null;

    const stale = activePipeline;
    activePipeline = null;
    activeDtype = null;
    activeDevice = null;
    if (stale) void stale.dispose().catch(() => undefined);

    carriedNotice =
      device === 'wasm'
        ? 'Retrying on WebAssembly. It is slower than the GPU, but it does not depend on shader compilation.'
        : `Retrying on ${device}.`;

    set({
      settings: { ...get().settings, device },
      load: null,
      fallbackNotice: carriedNotice,
    });

    await get().start();
  },

  cancel() {
    const phase = get().phase;
    if (isPostHogConfigured) posthog.capture('separation_cancelled', { phase });
    posthogLog.warn('audio separation cancelled', { phase });
    useDiagnostics.getState().note('info', 'Stopped by the user', {
      phase,
      stage: get().load?.stage ?? null,
      elapsedMs: get().load?.elapsedMs ?? null,
    });
    controller?.abort();
    controller = null;
    set({ phase: get().audio ? 'configuring' : 'idle', progress: null, load: null });
  },

  reset() {
    bpmGeneration++;
    controller?.abort();
    controller = null;
    discardIfUnfinished(get());
    set({
      phase: 'idle',
      track: null,
      audio: null,
      inputPeaks: null,
      decodeProgress: 0,
      load: null,
      progress: null,
      stems: [],
      sink: null,
      resultDevice: null,
      elapsedMs: null,
      bpm: null,
      bpmStatus: 'idle',
      bpmError: null,
      failure: null,
      fallbackNotice: null,
    });
    void get().refreshSaved();
  },
}));

/** Release the GPU session. Called when the page goes away. */
export async function disposeEngine(): Promise<void> {
  controller?.abort();
  const current = activePipeline;
  activePipeline = null;
  activeDtype = null;
  activeDevice = null;
  activeDebug = false;
  await current?.dispose();
}
