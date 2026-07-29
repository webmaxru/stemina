import { Zip, ZipPassThrough } from 'fflate';
import { safeBaseName } from './audioExport';

/**
 * Bundling several stems into a single download.
 *
 * The archive stores rather than deflates. Audio leaving this app is already
 * either compressed (MP3, FLAC) or incompressible noise-like PCM, so a second
 * compression pass would spend seconds of CPU on hundreds of megabytes to save
 * a fraction of a percent — and stall the tab while doing it.
 *
 * Memory is the real constraint here, not speed. Half an hour of six stems as
 * 32-bit WAV is close to four gigabytes; holding all of it as encoded bytes
 * *and* holding the finished archive is a reliable way to lose the tab. Two
 * things keep the JavaScript heap bounded regardless of track length: entries
 * arrive one at a time from an async source, so only the stem currently being
 * written is in memory, and archive output is handed off to `Blob`s as it is
 * produced, which the browser is free to page to disk.
 */

export interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
}

export interface ZipOptions {
  readonly signal?: AbortSignal;
  /** Called with the number of entries written so far. */
  readonly onProgress?: (entriesWritten: number) => void;
}

/**
 * How much archive output to hold as raw bytes before handing it to a `Blob`.
 *
 * Small enough that the heap stays flat, large enough that a long export does
 * not create thousands of tiny blobs.
 */
const FLUSH_BYTES = 8 * 1024 * 1024;

/**
 * Build a `.zip` from already-encoded files.
 *
 * `source` may be an array, but an async generator is the point: it lets the
 * caller encode each stem only when the archive is ready for it, and release
 * it immediately afterwards.
 */
export async function createZip(
  source: AsyncIterable<ZipEntry> | Iterable<ZipEntry>,
  options: ZipOptions = {},
): Promise<Blob> {
  const { signal, onProgress } = options;

  if (signal?.aborted) throw new DOMException('Export was cancelled.', 'AbortError');

  const parts: Blob[] = [];
  // `BlobPart[]` rather than `Uint8Array[]`: fflate types its chunks over the
  // wider `ArrayBufferLike`, which the DOM's Blob constructor rejects because
  // it might in principle be shared memory. fflate's never is.
  let pending: BlobPart[] = [];
  let pendingBytes = 0;

  const flush = (): void => {
    if (pending.length === 0) return;
    parts.push(new Blob(pending));
    pending = [];
    pendingBytes = 0;
  };

  let settle!: () => void;
  let abandon!: (reason: unknown) => void;
  const closed = new Promise<void>((resolve, reject) => {
    settle = resolve;
    abandon = reject;
  });
  // Nothing awaits `closed` until the source is exhausted, and a mid-stream
  // fflate error would otherwise be an unhandled rejection.
  closed.catch(() => undefined);

  const zip = new Zip((error, chunk, final) => {
    if (error) {
      abandon(error);
      return;
    }
    pending.push(chunk as BlobPart);
    pendingBytes += chunk.length;
    if (pendingBytes >= FLUSH_BYTES) flush();
    if (final) {
      flush();
      settle();
    }
  });

  let written = 0;

  try {
    for await (const entry of source) {
      if (signal?.aborted) throw new DOMException('Export was cancelled.', 'AbortError');
      const file = new ZipPassThrough(entry.name);
      zip.add(file);
      // `true` marks the entry final, so fflate emits it immediately and the
      // caller's copy of the bytes can be collected on the next iteration.
      file.push(entry.data, true);
      written += 1;
      onProgress?.(written);
    }

    if (written === 0) throw new Error('There is nothing to put in the archive.');

    zip.end();
    await closed;
  } catch (error) {
    zip.terminate();
    throw error;
  }

  return new Blob(parts, { type: 'application/zip' });
}

/** A filename that is safe on every desktop platform. */
export function zipFileName(trackName: string): string {
  return `${safeBaseName(trackName)} - stems.zip`;
}
