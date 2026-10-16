import type { ModelContract, ModelDtype, ModelVariant } from '../contract';
import {
  OpfsWriter,
  fileSize,
  isOpfsWriteError,
  readJson,
  readPrefix,
  removeFile,
  resolveFile,
  writeJson,
} from './opfs';

/**
 * Cached, resumable delivery of model weights.
 *
 * The smaller of the two weight files is 336 MiB. On a domestic connection
 * that is minutes of downloading, and a dropped connection at 90 % is the
 * difference between a usable app and an abandoned tab. So the download is
 * written straight to OPFS as it arrives and every restart continues from the
 * byte it stopped at, validated against the origin with `If-Range` so a
 * changed remote file can never be silently stitched onto a stale prefix.
 */

const CACHE_DIR = ['models'] as const;

/** Progress updates are throttled to this interval to avoid flooding React. */
const PROGRESS_INTERVAL_MS = 100;

/** Rate is smoothed over roughly this window, so the ETA does not flicker. */
const RATE_SMOOTHING = 0.15;

export interface ModelCacheEntry {
  readonly modelId: string;
  readonly dtype: ModelDtype;
  /** Bytes present locally, which may be a partial prefix. */
  readonly bytesAvailable: number;
  readonly totalBytes: number;
  readonly complete: boolean;
}

export interface DownloadProgress {
  readonly bytesLoaded: number;
  readonly totalBytes: number;
  readonly fraction: number;
  /** Smoothed transfer rate in bytes per second, or null before a first estimate. */
  readonly bytesPerSecond: number | null;
  /** Seconds remaining, or null when the rate is not yet known. */
  readonly secondsRemaining: number | null;
  /** True when the transfer picked up from a previously cached prefix. */
  readonly resumed: boolean;
}

export interface LoadModelOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: DownloadProgress) => void;
  /** Skip the cache entirely; used by the "re-download" recovery action. */
  readonly forceRefresh?: boolean;
  /**
   * Told once when the weights cannot be kept on this device and the download
   * carries on in memory instead (for example in a private window).
   */
  readonly onCacheUnavailable?: (reason: string) => void;
}

/** Metadata stored alongside a partial download so it can be validated later. */
interface CacheMeta {
  readonly url: string;
  readonly totalBytes: number;
  /** Entity tag from the origin, used with `If-Range` to make resuming safe. */
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly updatedAt: number;
}

export class ModelDownloadError extends Error {
  readonly retryable: boolean;

  constructor(message: string, options: { retryable: boolean; cause?: unknown }) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ModelDownloadError';
    this.retryable = options.retryable;
  }
}

function metaFileName(variant: ModelVariant): string {
  return `${variant.fileName}.meta.json`;
}

/** What is currently on disk for one model variant. */
export async function inspectCache(
  contract: ModelContract,
  dtype: ModelDtype,
): Promise<ModelCacheEntry> {
  const variant = contract.variants[dtype];
  const handle = await resolveFile(CACHE_DIR, variant.fileName, false);
  const bytesAvailable = handle ? await fileSize(handle) : 0;

  return {
    modelId: contract.id,
    dtype,
    // A file larger than expected is corrupt, not partially complete; report
    // it as nothing so the UI never promises a resume that cannot happen.
    bytesAvailable: bytesAvailable > variant.byteLength ? 0 : bytesAvailable,
    totalBytes: variant.byteLength,
    complete: bytesAvailable === variant.byteLength,
  };
}

/** Remove one cached variant. */
export async function evictModel(contract: ModelContract, dtype: ModelDtype): Promise<void> {
  const variant = contract.variants[dtype];
  await removeFile(CACHE_DIR, variant.fileName);
  await removeFile(CACHE_DIR, metaFileName(variant));
}

/** Remove every cached variant of a model. */
export async function evictAll(contract: ModelContract): Promise<void> {
  for (const dtype of Object.keys(contract.variants) as ModelDtype[]) {
    await evictModel(contract, dtype);
  }
}

/**
 * Fetch model weights, using and updating the local cache.
 *
 * Resolves to the complete file as bytes. The buffer is large by design —
 * ONNX Runtime needs the whole graph — so callers should hand it straight to
 * the session factory and drop their reference.
 */
export async function loadModelWeights(
  contract: ModelContract,
  dtype: ModelDtype,
  options: LoadModelOptions = {},
): Promise<Uint8Array> {
  const variant = contract.variants[dtype];
  const { signal, onProgress, forceRefresh, onCacheUnavailable } = options;

  if (forceRefresh) await evictModel(contract, dtype);

  const handle = await resolveFile(CACHE_DIR, variant.fileName, true);
  if (!handle) {
    // No OPFS: fall back to a plain in-memory fetch. Slower on repeat visits
    // but functional, which matters for private windows and older browsers.
    return fetchWholeModel(variant, signal, onProgress);
  }

  let bytesOnDisk = await fileSize(handle);
  if (bytesOnDisk === variant.byteLength) {
    onProgress?.({
      bytesLoaded: bytesOnDisk,
      totalBytes: variant.byteLength,
      fraction: 1,
      bytesPerSecond: null,
      secondsRemaining: 0,
      resumed: true,
    });
    return readEntireFile(handle);
  }

  if (bytesOnDisk > variant.byteLength) bytesOnDisk = 0;

  const meta = await readJson<CacheMeta>(CACHE_DIR, metaFileName(variant));
  // A prefix is only resumable if it came from the same URL *and* the server
  // gave us something to validate it against. Without a validator the origin
  // would honour a bare Range against whatever the file is now, splicing a
  // stale prefix onto a fresh suffix — which passes the size check and only
  // surfaces later as an opaque graph-parse failure.
  const validator = meta?.etag ?? meta?.lastModified;
  const resumable = bytesOnDisk > 0 && meta?.url === variant.url && Boolean(validator);
  const resumeFrom = resumable ? bytesOnDisk : 0;

  const inMemory = await streamToCache(
    variant,
    handle,
    resumeFrom,
    meta,
    signal,
    onProgress,
    onCacheUnavailable,
  );
  return inMemory ?? readEntireFile(handle);
}

/**
 * Move a download that storage refused onto the heap, without fetching again.
 *
 * Everything already written is read back from the partial file, the file is
 * released and deleted (it can never be completed here), and the caller keeps
 * streaming into the returned buffer from `bytesWritten` onwards.
 */
async function spillToMemory(
  variant: ModelVariant,
  handle: FileSystemFileHandle,
  writer: OpfsWriter,
  bytesWritten: number,
  mirror: { readonly bytes: Uint8Array; readonly from: number } | null,
): Promise<Uint8Array> {
  await writer.abandon();
  // A sync handle leaves every acknowledged byte in the file. A writable
  // stream loses whatever it staged when quota rejects it, so the bytes this
  // attempt fetched come from the heap mirror kept for exactly that case and
  // only the resumed prefix before it has to come from disk.
  const needed = mirror ? Math.min(mirror.from, bytesWritten) : bytesWritten;
  const buffer = mirror ? mirror.bytes : new Uint8Array(variant.byteLength);
  if (needed > 0) {
    const prefix =
      writer.durablePosition >= needed ? await readPrefix(handle, needed).catch(() => null) : null;
    if (!prefix) {
      await removeFile(CACHE_DIR, variant.fileName);
      await removeFile(CACHE_DIR, metaFileName(variant));
      throw new ModelDownloadError(
        'Storage filled up and the partly downloaded model could not be read back, so it was discarded.',
        { retryable: true },
      );
    }
    buffer.set(prefix, 0);
  }
  await removeFile(CACHE_DIR, variant.fileName);
  await removeFile(CACHE_DIR, metaFileName(variant));
  return buffer;
}

async function readEntireFile(handle: FileSystemFileHandle): Promise<Uint8Array> {
  const file = await handle.getFile();
  return new Uint8Array(await file.arrayBuffer());
}

/**
 * Build the request init, honouring a resume point.
 *
 * `If-Range` is the important part: if the origin's copy has changed since the
 * partial download began, the server answers 200 with the whole file instead
 * of 206, and the writer restarts at zero automatically. A resume is therefore
 * only ever attempted when a validator exists — the caller enforces that, and
 * this asserts it rather than quietly sending a bare `Range`.
 */
function buildRequestInit(
  resumeFrom: number,
  meta: CacheMeta | null,
  signal: AbortSignal | undefined,
): RequestInit {
  const init: RequestInit = {
    mode: 'cors',
    credentials: 'omit',
    redirect: 'follow',
  };
  if (signal) init.signal = signal;

  const validator = meta?.etag ?? meta?.lastModified;
  if (resumeFrom > 0 && validator) {
    init.headers = { Range: `bytes=${resumeFrom}-`, 'If-Range': validator };
  }

  return init;
}

async function streamToCache(
  variant: ModelVariant,
  handle: FileSystemFileHandle,
  requestedResume: number,
  meta: CacheMeta | null,
  signal: AbortSignal | undefined,
  onProgress: ((progress: DownloadProgress) => void) | undefined,
  onCacheUnavailable?: (reason: string) => void,
): Promise<Uint8Array | null> {
  let response: Response;
  try {
    response = await fetch(variant.url, buildRequestInit(requestedResume, meta, signal));
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new ModelDownloadError(
      'Could not reach the model host. Check your connection and try again.',
      { retryable: true, cause: error },
    );
  }

  if (!response.ok) {
    throw new ModelDownloadError(
      `The model host responded with ${response.status} ${response.statusText}.`,
      // 4xx other than 408/429 means the request itself is wrong; retrying
      // would just fail the same way.
      { retryable: response.status >= 500 || response.status === 408 || response.status === 429 },
    );
  }

  // 206 means the range was honoured. Anything else means we are receiving the
  // whole file, so the previous prefix must be discarded.
  const resumed = response.status === 206 && requestedResume > 0;
  const startAt = resumed ? requestedResume : 0;

  await writeJson(CACHE_DIR, metaFileName(variant), {
    url: variant.url,
    totalBytes: variant.byteLength,
    etag: response.headers.get('ETag'),
    lastModified: response.headers.get('Last-Modified'),
    updatedAt: Date.now(),
  } satisfies CacheMeta);

  if (!response.body) {
    throw new ModelDownloadError('The model host returned an empty response.', {
      retryable: true,
    });
  }

  const writer = await OpfsWriter.open(handle, startAt);
  const reader = response.body.getReader();

  let bytesLoaded = startAt;
  let rate: number | null = null;
  let lastTick = performance.now();
  let lastBytes = bytesLoaded;
  let lastReport = 0;

  const report = (force: boolean): void => {
    if (!onProgress) return;
    const now = performance.now();
    if (!force && now - lastReport < PROGRESS_INTERVAL_MS) return;
    lastReport = now;

    const elapsed = (now - lastTick) / 1000;
    if (elapsed > 0.2) {
      const instant = (bytesLoaded - lastBytes) / elapsed;
      rate = rate === null ? instant : rate + RATE_SMOOTHING * (instant - rate);
      lastTick = now;
      lastBytes = bytesLoaded;
    }

    const remaining = variant.byteLength - bytesLoaded;
    onProgress({
      bytesLoaded,
      totalBytes: variant.byteLength,
      fraction: Math.min(1, bytesLoaded / variant.byteLength),
      bytesPerSecond: rate,
      secondsRemaining: rate && rate > 0 ? Math.max(0, remaining / rate) : null,
      resumed,
    });
  };

  report(true);

  // Set once storage refuses a write: from then on the bytes go to the heap.
  let memory: Uint8Array | null = null;
  // A writable stream commits nothing until it closes, and a quota rejection
  // throws away everything it staged. Mirroring this attempt's bytes on the
  // heap is the only way to spill without fetching them again; the model is
  // read fully into memory once downloaded anyway, so the mirror is returned
  // in place of that read and costs no extra peak memory.
  const mirror =
    writer.mode === 'stream' ? { bytes: new Uint8Array(variant.byteLength), from: startAt } : null;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (signal?.aborted) throw abortError();
      if ((memory !== null || mirror) && bytesLoaded + value.byteLength > variant.byteLength) {
        throw new ModelDownloadError('The model host returned more data than expected.', {
          retryable: false,
        });
      }
      if (memory === null) {
        mirror?.bytes.set(value, bytesLoaded);
        try {
          await writer.write(value);
        } catch (error) {
          if (!isOpfsWriteError(error)) throw error;
          memory = await spillToMemory(variant, handle, writer, bytesLoaded, mirror);
          onCacheUnavailable?.(error.message);
        }
      }
      if (memory !== null) memory.set(value, bytesLoaded);
      bytesLoaded += value.byteLength;
      report(false);
    }
    if (memory === null) await writer.close();
  } catch (error) {
    // Keep the partial file: it is precisely what the next attempt resumes
    // from — unless it was already moved to memory and deleted, in which case
    // nothing is left to resume and saying otherwise would mislead.
    await writer.abandon();
    await reader.cancel().catch(() => undefined);
    if (isAbort(error) || error instanceof ModelDownloadError) throw error;
    throw new ModelDownloadError(
      memory === null
        ? 'The model download was interrupted. It will resume where it stopped.'
        : 'The model download was interrupted. The partial copy was discarded because this browser could not store it.',
      {
        retryable: true,
        cause: error,
      },
    );
  }

  if (memory !== null) {
    if (bytesLoaded !== variant.byteLength) {
      throw new ModelDownloadError(
        `The download ended at ${bytesLoaded} bytes; the model is ${variant.byteLength}. The partial copy was discarded because this browser could not store it.`,
        { retryable: true },
      );
    }
    report(true);
    return memory;
  }

  const finalSize = await fileSize(handle);
  if (finalSize !== variant.byteLength) {
    await removeFile(CACHE_DIR, variant.fileName);
    await removeFile(CACHE_DIR, metaFileName(variant));
    throw new ModelDownloadError(
      `The downloaded model is ${finalSize} bytes but should be ${variant.byteLength}. The partial copy has been discarded.`,
      { retryable: true },
    );
  }

  report(true);
  if (mirror) {
    if (mirror.from > 0) mirror.bytes.set(await readPrefix(handle, mirror.from), 0);
    return mirror.bytes;
  }
  return null;
}

/** Whole-file fetch for environments without OPFS. */
async function fetchWholeModel(
  variant: ModelVariant,
  signal: AbortSignal | undefined,
  onProgress: ((progress: DownloadProgress) => void) | undefined,
): Promise<Uint8Array> {
  const response = await fetch(variant.url, buildRequestInit(0, null, signal));

  if (!response.ok || !response.body) {
    throw new ModelDownloadError(
      `The model host responded with ${response.status} ${response.statusText}.`,
      { retryable: response.status >= 500 },
    );
  }

  const buffer = new Uint8Array(variant.byteLength);
  const reader = response.body.getReader();
  let offset = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.byteLength > buffer.byteLength) {
      throw new ModelDownloadError('The model host returned more data than expected.', {
        retryable: false,
      });
    }
    buffer.set(value, offset);
    offset += value.byteLength;
    onProgress?.({
      bytesLoaded: offset,
      totalBytes: variant.byteLength,
      fraction: offset / variant.byteLength,
      bytesPerSecond: null,
      secondsRemaining: null,
      resumed: false,
    });
  }

  if (offset !== variant.byteLength) {
    throw new ModelDownloadError(
      `The downloaded model is ${offset} bytes but should be ${variant.byteLength}.`,
      { retryable: true },
    );
  }

  return buffer;
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function abortError(): DOMException {
  return new DOMException('The model download was cancelled.', 'AbortError');
}
