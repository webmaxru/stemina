import { Zip, ZipPassThrough } from 'fflate';
import { safeBaseName } from './audioExport';

/**
 * Bundling several stems into a single download.
 *
 * The archive stores rather than deflates. Audio leaving this app is already
 * either compressed (MP3, FLAC) or incompressible noise-like PCM, so a second
 * compression pass would spend seconds of CPU on hundreds of megabytes to save
 * a fraction of a percent — and stall the tab while doing it.
 */

export interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
}

export interface ZipOptions {
  readonly signal?: AbortSignal;
  /** Fraction from 0 to 1, reported once per entry. */
  readonly onProgress?: (fraction: number) => void;
}

/**
 * Build a `.zip` from already-encoded files.
 *
 * Uses fflate's streaming writer so the archive is assembled incrementally
 * instead of requiring a second full copy of every stem in memory at once.
 */
export function createZip(entries: readonly ZipEntry[], options: ZipOptions = {}): Promise<Blob> {
  const { signal, onProgress } = options;

  return new Promise<Blob>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Export was cancelled.', 'AbortError'));
      return;
    }
    if (entries.length === 0) {
      reject(new Error('There is nothing to put in the archive.'));
      return;
    }

    const chunks: BlobPart[] = [];
    let settled = false;

    const cleanup = (): void => signal?.removeEventListener('abort', onAbort);

    const zip = new Zip((error, chunk, final) => {
      if (settled) return;
      if (error) {
        settled = true;
        cleanup();
        reject(error);
        return;
      }
      chunks.push(chunk);
      if (final) {
        settled = true;
        cleanup();
        resolve(new Blob(chunks, { type: 'application/zip' }));
      }
    });

    function onAbort(): void {
      if (settled) return;
      settled = true;
      cleanup();
      zip.terminate();
      reject(new DOMException('Export was cancelled.', 'AbortError'));
    }

    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      entries.forEach((entry, index) => {
        const file = new ZipPassThrough(entry.name);
        zip.add(file);
        file.push(entry.data, true);
        onProgress?.((index + 1) / entries.length);
      });
      zip.end();
    } catch (error) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(error);
      }
    }
  });
}

/** A filename that is safe on every desktop platform. */
export function zipFileName(trackName: string): string {
  return `${safeBaseName(trackName)} - stems.zip`;
}
