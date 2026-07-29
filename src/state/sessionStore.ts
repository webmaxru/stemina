import { create } from 'zustand';
import {
  pipeline,
  type AudioToAudioPipeline,
  type Device,
  type LoadProgress,
  type ModelDtype,
  type SeparationProgress,
  type StemId,
  type StemResult,
  type StemSink,
} from '@stemina/separator';
import { decodeAudioFile, DecodeError, type DecodedAudio } from '../audio/decode';
import { computePeaks, type PeakData } from '../audio/peaks';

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

export type Phase = 'idle' | 'decoding' | 'configuring' | 'loading' | 'running' | 'complete' | 'failed';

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

interface SessionState {
  readonly phase: Phase;
  readonly track: TrackInfo | null;
  readonly audio: DecodedAudio | null;
  readonly inputPeaks: PeakData | null;
  readonly decodeProgress: number;

  readonly settings: RunSettings;

  readonly load: LoadProgress | null;
  readonly progress: SeparationProgress | null;
  readonly fallbackNotice: string | null;

  readonly stems: readonly StemResult[];
  readonly sink: StemSink | null;
  readonly resultDevice: Device | null;
  readonly elapsedMs: number | null;

  readonly failure: FailureInfo | null;

  selectFile(file: File): Promise<void>;
  updateSettings(patch: Partial<RunSettings>): void;
  start(): Promise<void>;
  cancel(): void;
  reset(): void;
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
let controller: AbortController | null = null;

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
  inputPeaks: null,
  decodeProgress: 0,
  settings: DEFAULT_SETTINGS,
  load: null,
  progress: null,
  fallbackNotice: null,
  stems: [],
  sink: null,
  resultDevice: null,
  elapsedMs: null,
  failure: null,

  async selectFile(file) {
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;

    void get().sink?.dispose();

    set({
      phase: 'decoding',
      failure: null,
      decodeProgress: 0,
      stems: [],
      sink: null,
      progress: null,
      load: null,
      elapsedMs: null,
      fallbackNotice: null,
    });

    try {
      const audio = await decodeAudioFile(file, {
        signal,
        onProgress: (fraction) => set({ decodeProgress: fraction }),
      });

      if (signal.aborted) return;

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

  async start() {
    const { audio, settings } = get();
    if (!audio) return;

    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;

    // The previous run's sink owns an OPFS directory of streamed float data —
    // hundreds of megabytes for a long track, and durable across reloads.
    // Dropping the reference does not delete it.
    void get().sink?.dispose();

    set({
      phase: 'loading',
      failure: null,
      progress: null,
      stems: [],
      sink: null,
      fallbackNotice: null,
    });

    try {
      // A pipeline built for different settings has the wrong weights on the
      // GPU, so it is torn down rather than reused.
      if (activePipeline && (activeDtype !== settings.dtype || activeDevice !== settings.device)) {
        await activePipeline.dispose();
        activePipeline = null;
      }

      if (!activePipeline) {
        activePipeline = await pipeline('audio-to-audio', undefined, {
          device: settings.device,
          dtype: settings.dtype,
          signal,
          progress_callback: (load) => set({ load }),
          onFallback: (event) =>
            set({
              fallbackNotice: `Switched to ${event.to === 'wasm' ? 'WebAssembly' : event.to} — ${event.detail}`,
            }),
        });
        activeDtype = settings.dtype;
        activeDevice = settings.device;
      }

      if (signal.aborted) return;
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
          onProgress: (progress) => set({ progress }),
        },
      );

      if (signal.aborted) return;

      set({
        phase: 'complete',
        stems: result.stems,
        sink: result.sink,
        resultDevice: result.device,
        elapsedMs: result.durationMs,
      });
    } catch (error) {
      if (signal.aborted && error instanceof DOMException && error.name === 'AbortError') {
        set({ phase: 'configuring', progress: null, load: null });
        return;
      }
      set({ phase: 'failed', failure: describeFailure(error) });
    }
  },

  cancel() {
    controller?.abort();
    controller = null;
    set({ phase: get().audio ? 'configuring' : 'idle', progress: null, load: null });
  },

  reset() {
    controller?.abort();
    controller = null;
    void get().sink?.dispose();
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
      failure: null,
      fallbackNotice: null,
    });
  },
}));

/** Release the GPU session. Called when the page goes away. */
export async function disposeEngine(): Promise<void> {
  controller?.abort();
  const current = activePipeline;
  activePipeline = null;
  activeDtype = null;
  activeDevice = null;
  await current?.dispose();
}
