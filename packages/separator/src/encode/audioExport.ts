import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  Output,
  WavOutputFormat,
} from 'mediabunny';

/**
 * Turning separated stems back into files people can use.
 *
 * Every format here goes through one code path — build a container, feed it
 * planar float samples, finalise — because the alternative is four
 * hand-written muxers and four sets of bugs. WAV is available in every
 * browser, so exports do not depend on optional codec implementations.
 */

export type ExportFormat = 'wav16' | 'wav32';

export interface ExportFormatDescriptor {
  readonly id: ExportFormat;
  readonly label: string;
  readonly extension: string;
  readonly mimeType: string;
  readonly description: string;
  /** True when the format needs no codec support beyond what is built in. */
  readonly alwaysAvailable: boolean;
}

/** Retained as a stable API; every listed format is browser-independent. */
export async function availableFormats(
  _sampleRate: number,
  _channels: number,
): Promise<ExportFormat[]> {
  return EXPORT_FORMATS.map((format) => format.id);
}

export const EXPORT_FORMATS: readonly ExportFormatDescriptor[] = [
  {
    id: 'wav16',
    label: 'WAV · 16-bit',
    extension: 'wav',
    mimeType: 'audio/wav',
    description: 'Universal and lossless. The safest choice for any other application.',
    alwaysAvailable: true,
  },
  {
    id: 'wav32',
    label: 'WAV · 32-bit float',
    extension: 'wav',
    mimeType: 'audio/wav',
    description:
      'Keeps everything above 0 dBFS intact, so separated stems that overshoot can still be recovered in a mix.',
    alwaysAvailable: true,
  },
];

/** Samples handed to the encoder at a time; large enough to keep it fed. */
const ENCODE_BLOCK = 65_536;

export function describeFormat(format: ExportFormat): ExportFormatDescriptor {
  const found = EXPORT_FORMATS.find((candidate) => candidate.id === format);
  if (!found) throw new Error(`Unknown export format "${format}".`);
  return found;
}

function buildOutput(format: ExportFormat): Output<WavOutputFormat, BufferTarget> {
  const target = new BufferTarget();
  switch (format) {
    case 'wav16':
    case 'wav32':
      return new Output({ format: new WavOutputFormat(), target });
  }
}

export interface EncodeOptions {
  readonly signal?: AbortSignal;
  /** Fraction from 0 to 1; called a handful of times per second. */
  readonly onProgress?: (fraction: number) => void;
}

/**
 * Encode one stereo stem into a downloadable file.
 *
 * Samples are fed in blocks rather than as one enormous buffer so that
 * back-pressure from the encoder is respected and progress can be reported —
 * a long WAV otherwise looks like a frozen tab for several seconds.
 */
export async function encodeStem(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  format: ExportFormat,
  options: EncodeOptions = {},
): Promise<Blob> {
  const { signal, onProgress } = options;
  const lengthSamples = Math.min(left.length, right.length);

  const output = buildOutput(format);
  const source = new AudioSampleSource({
    codec: format === 'wav16' ? 'pcm-s16' : 'pcm-f32',
  });
  output.addAudioTrack(source);
  await output.start();

  try {
    for (let offset = 0; offset < lengthSamples; offset += ENCODE_BLOCK) {
      if (signal?.aborted) throw new DOMException('Export was cancelled.', 'AbortError');

      const count = Math.min(ENCODE_BLOCK, lengthSamples - offset);
      // A fresh buffer per block: the encoder may hold the reference past the
      // await, and reusing one scratch array would corrupt already-queued audio.
      const block = new Float32Array(count * 2);
      // Planar layout: every left sample, then every right sample.
      block.set(left.subarray(offset, offset + count), 0);
      block.set(right.subarray(offset, offset + count), count);

      await source.add(
        new AudioSample({
          data: block,
          format: 'f32-planar',
          numberOfChannels: 2,
          sampleRate,
          timestamp: offset / sampleRate,
        }),
      );

      onProgress?.(Math.min(1, (offset + count) / lengthSamples));
    }

    await output.finalize();
  } catch (error) {
    await output.cancel().catch(() => undefined);
    throw error;
  }

  const buffer = output.target.buffer;
  if (!buffer) throw new Error('The encoder produced no output.');

  return new Blob([buffer], { type: describeFormat(format).mimeType });
}

/** Strip anything a desktop filesystem would reject, and keep the name short. */
export function safeBaseName(trackName: string): string {
  const base = trackName
    .replace(/\.[^.]+$/, '')
    // Control characters are stripped deliberately: they are legal in a JS
    // string but rejected by every desktop filesystem.
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .trim()
    .slice(0, 80);
  return base.length > 0 ? base : 'stemina';
}

/** A filename that is safe on every desktop platform. */
export function stemFileName(trackName: string, stemId: string, format: ExportFormat): string {
  return `${safeBaseName(trackName)} - ${stemId}.${describeFormat(format).extension}`;
}

/**
 * Sanitise a label a person typed.
 *
 * Unlike `safeBaseName` this keeps everything after the last dot, because
 * "Chorus v1.2" is a name, not a file with a `.2` extension.
 */
export function safeLabel(label: string, fallback: string): string {
  const cleaned = label
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .trim()
    .slice(0, 60);
  return cleaned.length > 0 ? cleaned : fallback;
}

/** A filename for one cut sample. */
export function sampleFileName(
  trackName: string,
  label: string,
  format: ExportFormat,
): string {
  return `${safeBaseName(trackName)} - ${safeLabel(label, 'sample')}.${describeFormat(format).extension}`;
}
