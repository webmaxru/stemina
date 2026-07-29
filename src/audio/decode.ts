import {
  ALL_FORMATS,
  AudioBufferSink,
  BlobSource,
  Input,
  type InputAudioTrack,
} from 'mediabunny';

/**
 * Getting a file ready for the model.
 *
 * The model was traced at 44.1 kHz stereo and cannot be talked out of it, so
 * everything that arrives here leaves as 44.1 kHz stereo: mono is duplicated
 * across both channels, other sample rates are resampled, and extra channels
 * are folded down.
 *
 * Decoding runs through Mediabunny rather than `decodeAudioData` because it
 * reports progress, handles containers the Web Audio API refuses, and does not
 * require holding a second full copy of the file as an `ArrayBuffer`.
 */

export const TARGET_SAMPLE_RATE = 44100;

export interface DecodedAudio {
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly lengthSamples: number;
  readonly durationSeconds: number;
  /** What the file actually contained, for the ingest summary. */
  readonly sourceSampleRate: number;
  readonly sourceChannels: number;
  readonly resampled: boolean;
}

export interface DecodeOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (fraction: number) => void;
}

export class DecodeError extends Error {
  readonly hint: string;

  constructor(message: string, hint: string) {
    super(message);
    this.name = 'DecodeError';
    this.hint = hint;
  }
}

/**
 * The longest track worth attempting.
 *
 * Not a licensing or product limit — just the point past which the arithmetic
 * stops working. Thirty minutes of 44.1 kHz stereo float is 635 MB of input,
 * before the model, the spectrograms or the stems.
 */
const MAX_DURATION_SECONDS = 30 * 60;

function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return minutes >= 60
    ? `${(minutes / 60).toFixed(1)} hours`
    : `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/** Decode any supported container into 44.1 kHz stereo float. */
export async function decodeAudioFile(file: File, options: DecodeOptions = {}): Promise<DecodedAudio> {
  const { signal, onProgress } = options;
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });

  try {
    if (!(await input.canRead())) {
      throw new DecodeError(
        `Stemina could not read ${file.name}.`,
        'Try MP3, WAV, FLAC, M4A, OGG or WebM.',
      );
    }

    const track = await input.getPrimaryAudioTrack();
    if (!track) {
      throw new DecodeError(`${file.name} has no audio track.`, 'Pick a file that contains music.');
    }
    if (!(await track.canDecode())) {
      throw new DecodeError(
        `This browser cannot decode the audio in ${file.name}.`,
        'Convert it to WAV or MP3 and try again.',
      );
    }

    const duration = await track.computeDuration();
    if (duration <= 0) {
      throw new DecodeError(`${file.name} appears to be empty.`, 'Pick a file with audio in it.');
    }
    if (duration > MAX_DURATION_SECONDS) {
      // 44.1 kHz stereo float is 353 kB per second for the input alone, and
      // six stems multiply that. Past this point a tab reliably runs out of
      // memory partway through, which is a far worse experience than being
      // told up front.
      throw new DecodeError(
        `${file.name} is ${formatDuration(duration)} long, past the ${formatDuration(MAX_DURATION_SECONDS)} a browser tab can hold.`,
        'Split it into shorter sections and separate them one at a time.',
      );
    }

    return await collect(track, duration, signal, onProgress);
  } finally {
    input.dispose?.();
  }
}

async function collect(
  track: InputAudioTrack,
  duration: number,
  signal: AbortSignal | undefined,
  onProgress: ((fraction: number) => void) | undefined,
): Promise<DecodedAudio> {
  const sourceSampleRate = track.sampleRate;
  const sourceChannels = track.numberOfChannels;
  const ratio = TARGET_SAMPLE_RATE / sourceSampleRate;

  // One extra sample of headroom absorbs rounding at the tail.
  const capacity = Math.ceil(duration * TARGET_SAMPLE_RATE) + 1;
  const left = new Float32Array(capacity);
  const right = new Float32Array(capacity);

  const sink = new AudioBufferSink(track);
  let written = 0;
  let lastReport = 0;

  for await (const wrapped of sink.buffers()) {
    if (signal?.aborted) throw new DOMException('Decoding was cancelled.', 'AbortError');

    const buffer = wrapped.buffer;
    const inFrames = buffer.length;
    if (inFrames === 0) continue;

    const srcLeft = buffer.getChannelData(0);
    const srcRight = sourceChannels > 1 ? buffer.getChannelData(1) : srcLeft;

    if (ratio === 1) {
      const room = Math.min(inFrames, capacity - written);
      if (room <= 0) break;
      left.set(srcLeft.subarray(0, room), written);
      right.set(srcRight.subarray(0, room), written);
      written += room;
    } else {
      written = resampleInto(srcLeft, srcRight, left, right, written, ratio, capacity);
    }

    if (onProgress) {
      const now = performance.now();
      if (now - lastReport > 80) {
        lastReport = now;
        onProgress(Math.min(1, written / TARGET_SAMPLE_RATE / duration));
      }
    }
  }

  onProgress?.(1);

  if (written === 0) {
    throw new DecodeError('The file decoded to silence.', 'Check the file plays elsewhere.');
  }

  // Trim the headroom so downstream length arithmetic stays honest.
  return {
    left: left.subarray(0, written),
    right: right.subarray(0, written),
    lengthSamples: written,
    durationSeconds: written / TARGET_SAMPLE_RATE,
    sourceSampleRate,
    sourceChannels,
    resampled: ratio !== 1,
  };
}

/**
 * Linear resampling into the output buffers.
 *
 * Linear interpolation is enough here: the separation model is far more
 * tolerant of resampling artefacts than of a wrong sample rate, and almost
 * every file people bring is already 44.1 kHz, in which case this is skipped
 * entirely. Anything more elaborate would cost decode time nobody notices the
 * benefit of.
 */
function resampleInto(
  srcLeft: Float32Array,
  srcRight: Float32Array,
  left: Float32Array,
  right: Float32Array,
  written: number,
  ratio: number,
  capacity: number,
): number {
  const inFrames = srcLeft.length;
  const outFrames = Math.min(Math.floor(inFrames * ratio), capacity - written);

  for (let i = 0; i < outFrames; i++) {
    const position = i / ratio;
    const index = Math.floor(position);
    const frac = position - index;
    const next = Math.min(index + 1, inFrames - 1);

    left[written + i] = srcLeft[index] * (1 - frac) + srcLeft[next] * frac;
    right[written + i] = srcRight[index] * (1 - frac) + srcRight[next] * frac;
  }

  return written + Math.max(0, outFrames);
}
