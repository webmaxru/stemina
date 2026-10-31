import { createOfflibrary, OfflibraryError, type Collection, type Offlibrary } from 'offlibrary';
import type { ModelContract, ModelDtype, ModelVariant } from '../contract';
import {
  ModelDownloadError,
  type DownloadProgress,
  type LoadModelOptions,
  type ModelCacheEntry,
} from './modelCache';
import { fileSize, removeFile, resolveDirectory, resolveFile } from './opfs';

export { requestModelPersistence } from './persist';

/**
 * Model weights through `offlibrary`, plus the one-time moves between this
 * store and Stemina's own downloader (`modelCache.ts`, the "legacy" store).
 *
 * Layout on disk:
 * - offlibrary: `/offlibrary/stemina/models/<file>` + `<file>.meta.json`, with
 *   the item record in IndexedDB (`offlibrary`).
 * - legacy:     `/stemina/models/<fileName>` + `<fileName>.meta.json`.
 *
 * Moving between them is `FileSystemHandle.move()`: a rename inside OPFS, no
 * second copy of a 353 or 701 MB file and no download.
 */

export const OFFLIBRARY_NAMESPACE = 'stemina';
export const OFFLIBRARY_COLLECTION = 'models';

/** The legacy store's directory, relative to `/stemina/` (see opfs.ts). */
const LEGACY_DIR = ['models'] as const;

export type ModelDiagnostic = (
  level: 'debug' | 'info' | 'warn' | 'error',
  message: string,
  data?: Record<string, string | number | boolean | null>,
) => void;

let instance: Offlibrary | null = null;

/**
 * One library per context (the engine worker, and the page for the storage
 * panel). `resumeOnStart: false`, so merely opening the library on the page
 * never starts a 353 MB download there; the worker drives every download.
 * `persist: 'never'`: `navigator.storage.persist()` does not exist in a
 * dedicated worker, so the page asks for it (`requestModelPersistence`).
 */
export function modelLibrary(): Offlibrary {
  instance ??= createOfflibrary({
    namespace: OFFLIBRARY_NAMESPACE,
    serviceWorker: false,
    persist: 'never',
    resumeOnStart: false,
    progressInterval: 100,
    collections: {
      [OFFLIBRARY_COLLECTION]: {
        storage: 'opfs',
        // Private windows: OPFS is tiny and returns short writes; finish the
        // download in memory from the same byte instead of failing.
        onStorageRefused: 'memory',
        strategy: 'fetch',
        evict: 'none',
      },
    },
  });
  return instance;
}

function models(): Collection {
  return modelLibrary().collection(OFFLIBRARY_COLLECTION);
}

/** What offlibrary is asked to keep for one variant. */
export function itemFor(variant: ModelVariant) {
  return {
    id: variant.fileName,
    url: variant.url,
    size: variant.byteLength,
    title: variant.label,
    pinned: true,
    ...(variant.integrity ? { integrity: variant.integrity, version: variant.integrity } : {}),
  };
}

/* ------------------------------------------------------------ inspection */

/** What is on disk for one variant, in either store (a legacy copy is moved over on the next load). */
export async function inspectOfflibraryModel(
  contract: ModelContract,
  dtype: ModelDtype,
): Promise<ModelCacheEntry> {
  const variant = contract.variants[dtype];
  const base = { modelId: contract.id, dtype, totalBytes: variant.byteLength };
  const item = await models()
    .get(variant.fileName)
    .catch(() => undefined);
  if (item && item.urls[0] === variant.url) {
    if (item.status === 'completed' && item.storage === 'opfs') {
      return { ...base, bytesAvailable: item.bytes, complete: true };
    }
    if (item.status !== 'completed') {
      return {
        ...base,
        bytesAvailable: Math.min(item.downloaded, variant.byteLength),
        complete: false,
      };
    }
  }
  const legacy = await legacyFileSize(variant);
  if (legacy === variant.byteLength) return { ...base, bytesAvailable: legacy, complete: true };
  return { ...base, bytesAvailable: 0, complete: false };
}

/** Bytes this origin keeps for the model, in both stores, and whether the browser promised to keep them. */
export async function modelStorageUsage(contract: ModelContract): Promise<{
  readonly variants: readonly { readonly dtype: ModelDtype; readonly bytes: number }[];
  readonly totalBytes: number;
  readonly persisted: boolean;
  readonly usageBytes: number | null;
  readonly quotaBytes: number | null;
}> {
  const variants: { dtype: ModelDtype; bytes: number }[] = [];
  for (const dtype of Object.keys(contract.variants) as ModelDtype[]) {
    const entry = await inspectOfflibraryModel(contract, dtype);
    if (entry.bytesAvailable > 0) variants.push({ dtype, bytes: entry.bytesAvailable });
  }
  const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
  const estimate = await storage?.estimate?.().catch(() => undefined);
  const persisted = (await storage?.persisted?.().catch(() => false)) ?? false;
  return {
    variants,
    totalBytes: variants.reduce((sum, v) => sum + v.bytes, 0),
    persisted,
    usageBytes: estimate?.usage ?? null,
    quotaBytes: estimate?.quota ?? null,
  };
}

/** Delete one variant from both stores (and any partial download of it). */
export async function deleteOfflibraryModel(
  contract: ModelContract,
  dtype: ModelDtype,
): Promise<void> {
  const variant = contract.variants[dtype];
  await models()
    .delete(variant.fileName)
    .catch(() => false);
  await removeFile(LEGACY_DIR, variant.fileName).catch(() => undefined);
  await removeFile(LEGACY_DIR, `${variant.fileName}.meta.json`).catch(() => undefined);
}

/* --------------------------------------------------------------- loading */

export async function loadWithOfflibrary(
  contract: ModelContract,
  dtype: ModelDtype,
  options: LoadModelOptions & { readonly log?: ModelDiagnostic } = {},
): Promise<Uint8Array> {
  const variant = contract.variants[dtype];
  const { signal, onProgress, onCacheUnavailable, forceRefresh, log } = options;
  const lib = modelLibrary();
  await lib.ready;
  const collection = models();
  const input = itemFor(variant);

  if (forceRefresh) await deleteOfflibraryModel(contract, dtype);
  else await adoptFromLegacy(variant, log);

  const offProgress = lib.on('progress', ({ item, loaded, total, rate, eta, resumed }) => {
    if (item.id !== input.id) return;
    const totalBytes = total || variant.byteLength;
    onProgress?.({
      bytesLoaded: loaded,
      totalBytes,
      fraction: totalBytes > 0 ? Math.min(1, loaded / totalBytes) : 0,
      bytesPerSecond: rate,
      secondsRemaining: eta,
      resumed,
    } satisfies DownloadProgress);
  });
  const offRefused = lib.on('storage-refused', ({ item, reason }) => {
    if (item.id === input.id) onCacheUnavailable?.(reason);
  });
  // Cancel = pause: the bytes stored so far stay, and the next load resumes
  // from them with Range + If-Range.
  const onAbort = (): void => void collection.pause(input.id).catch(() => undefined);
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    signal?.throwIfAborted();
    const started = await collection.download(input);
    const done = started.status === 'completed' ? started : await collection.done(input.id);
    let bytes = await collection.bytes(input.id);
    if (!bytes) {
      // The record says completed but the file is gone (site data partly
      // cleared, or a move back to the legacy store was interrupted).
      log?.('warn', 'The model record had no file behind it; downloading again');
      await collection.delete(input.id);
      await collection.download(input);
      await collection.done(input.id);
      bytes = await collection.bytes(input.id);
      if (!bytes)
        throw new ModelDownloadError('The model could not be read back after downloading.', {
          retryable: true,
        });
    }
    if (started.status === 'completed') {
      onProgress?.({
        bytesLoaded: bytes.byteLength,
        totalBytes: bytes.byteLength,
        fraction: 1,
        bytesPerSecond: null,
        secondsRemaining: 0,
        resumed: true,
      });
    }
    if (done.storage === 'opfs') await removeLegacyLeftovers(variant, log);
    return bytes;
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Loading was cancelled.', 'AbortError');
    throw toModelDownloadError(error);
  } finally {
    offProgress();
    offRefused();
    signal?.removeEventListener('abort', onAbort);
  }
}

function toModelDownloadError(error: unknown): unknown {
  if (!(error instanceof OfflibraryError)) return error;
  switch (error.code) {
    case 'integrity':
      return new ModelDownloadError(
        'The downloaded model did not match its published SHA-256 hash, so it was discarded. Try again; if it keeps happening the file on the server has changed.',
        { retryable: true, cause: error },
      );
    case 'quota-exceeded':
      return new ModelDownloadError('There is not enough storage on this device for the model.', {
        retryable: false,
        cause: error,
      });
    case 'network-error':
      return new ModelDownloadError(
        'The connection dropped while downloading the model. Try again to resume.',
        {
          retryable: true,
          cause: error,
        },
      );
    case 'http-error':
      return new ModelDownloadError(`The model server answered ${error.status ?? 'an error'}.`, {
        retryable: error.retryable || (error.status ?? 0) >= 500,
        cause: error,
      });
    default:
      return new ModelDownloadError(error.message, { retryable: error.retryable, cause: error });
  }
}

/* ------------------------------------------------------------ migration */

export type AdoptOutcome = 'already' | 'none' | 'partial' | 'adopted' | 'corrupt' | 'failed';

async function legacyFileSize(variant: ModelVariant): Promise<number> {
  try {
    const handle = await resolveFile(LEGACY_DIR, variant.fileName, false);
    return handle ? await fileSize(handle) : 0;
  } catch {
    return 0;
  }
}

/**
 * Legacy → offlibrary, before any download: a complete file in
 * `/stemina/models/` is SHA-256-checked where it lies, then moved (renamed)
 * into offlibrary's folder. The old file is only touched after the hash
 * matched. A file that fails the hash is corrupt (the old downloader only
 * compared lengths) and is deleted, since no store could use it.
 */
export async function adoptFromLegacy(
  variant: ModelVariant,
  log?: ModelDiagnostic,
): Promise<AdoptOutcome> {
  const collection = models();
  const existing = await collection.get(variant.fileName).catch(() => undefined);
  if (
    existing?.status === 'completed' &&
    existing.storage === 'opfs' &&
    existing.urls[0] === variant.url
  ) {
    return 'already';
  }
  const handle = await resolveFile(LEGACY_DIR, variant.fileName, false).catch(() => null);
  if (!handle) return 'none';
  const size = await fileSize(handle);
  if (size !== variant.byteLength) return 'partial';

  log?.(
    'info',
    'Found the model in the previous store; checking its SHA-256 and moving it over (no download)',
    {
      file: variant.fileName,
      bytes: size,
    },
  );
  const startedAt = performance.now();
  try {
    await collection.adopt(itemFor(variant), handle);
    await removeFile(LEGACY_DIR, `${variant.fileName}.meta.json`).catch(() => undefined);
    log?.('info', 'Model moved to the new store', {
      file: variant.fileName,
      ms: Math.round(performance.now() - startedAt),
      verified: Boolean(variant.integrity),
    });
    return 'adopted';
  } catch (error) {
    if (error instanceof OfflibraryError && error.code === 'integrity') {
      log?.(
        'warn',
        'The copy in the previous store failed its SHA-256 check; deleting it and downloading a fresh one',
        {
          file: variant.fileName,
        },
      );
      await removeFile(LEGACY_DIR, variant.fileName).catch(() => undefined);
      await removeFile(LEGACY_DIR, `${variant.fileName}.meta.json`).catch(() => undefined);
      return 'corrupt';
    }
    log?.(
      'warn',
      `Could not move the model from the previous store: ${String((error as Error)?.message ?? error)}`,
      {
        file: variant.fileName,
        note: 'Left where it was; downloading instead.',
      },
    );
    return 'failed';
  }
}

/** After the new store holds a verified copy: drop what the old store still has (a partial download, a stale sidecar). */
async function removeLegacyLeftovers(variant: ModelVariant, log?: ModelDiagnostic): Promise<void> {
  const size = await legacyFileSize(variant);
  if (size > 0) {
    await removeFile(LEGACY_DIR, variant.fileName).catch(() => undefined);
    log?.('debug', 'Removed the previous store’s copy', { file: variant.fileName, bytes: size });
  }
  await removeFile(LEGACY_DIR, `${variant.fileName}.meta.json`).catch(() => undefined);
}

type MovableHandle = FileSystemFileHandle & {
  move?: (dir: FileSystemDirectoryHandle, name: string) => Promise<void>;
};

/** offlibrary's file for a variant, found through its sidecar (url + complete). */
async function findOfflibraryFile(
  variant: ModelVariant,
): Promise<{ dir: FileSystemDirectoryHandle; name: string; handle: FileSystemFileHandle } | null> {
  try {
    let dir = await navigator.storage.getDirectory();
    for (const name of ['offlibrary', OFFLIBRARY_NAMESPACE, OFFLIBRARY_COLLECTION]) {
      dir = await dir.getDirectoryHandle(name);
    }
    const entries = (dir as unknown as { keys(): AsyncIterable<string> }).keys();
    for await (const name of entries) {
      if (!name.endsWith('.meta.json')) continue;
      const meta = JSON.parse(await (await (await dir.getFileHandle(name)).getFile()).text()) as {
        url?: string;
        complete?: boolean;
      };
      if (meta.url !== variant.url || !meta.complete) continue;
      const fileName = name.slice(0, -'.meta.json'.length);
      const handle = await dir.getFileHandle(fileName);
      if ((await handle.getFile()).size !== variant.byteLength) continue;
      return { dir, name: fileName, handle };
    }
  } catch {
    /* no offlibrary folder */
  }
  return null;
}

/**
 * Offlibrary → legacy, for the rollback switch: when the legacy store is
 * selected and only offlibrary holds the model, move the file back into
 * `/stemina/models/` (a rename) and forget offlibrary's record. The legacy
 * downloader then finds a complete file and does not download.
 */
export async function restoreToLegacy(
  variant: ModelVariant,
  log?: ModelDiagnostic,
): Promise<'none' | 'restored' | 'failed'> {
  if ((await legacyFileSize(variant)) === variant.byteLength) return 'none';
  const found = await findOfflibraryFile(variant);
  if (!found) return 'none';
  try {
    const legacyDir = await resolveDirectory(LEGACY_DIR, true);
    if (!legacyDir) return 'failed';
    await removeFile(LEGACY_DIR, variant.fileName).catch(() => undefined); // a partial legacy copy
    await removeFile(LEGACY_DIR, `${variant.fileName}.meta.json`).catch(() => undefined);
    const handle = found.handle as MovableHandle;
    if (typeof handle.move === 'function') {
      await handle.move(legacyDir, variant.fileName);
    } else {
      const target = await legacyDir.getFileHandle(variant.fileName, { create: true });
      const writable = await target.createWritable();
      await (await found.handle.getFile()).stream().pipeTo(writable);
      await found.dir.removeEntry(found.name).catch(() => undefined);
    }
    await found.dir.removeEntry(`${found.name}.meta.json`).catch(() => undefined);
    await models()
      .delete(variant.fileName)
      .catch(() => false);
    log?.(
      'info',
      'Rollback switch is on: moved the model back to the previous store (no download)',
      {
        file: variant.fileName,
      },
    );
    return 'restored';
  } catch (error) {
    log?.(
      'warn',
      `Could not move the model back to the previous store: ${String((error as Error)?.message ?? error)}`,
    );
    return 'failed';
  }
}
