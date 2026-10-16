/**
 * Thin, typed helpers over the Origin Private File System.
 *
 * OPFS is the only storage in a browser that can hold a 700 MB file without
 * either buffering it in memory first or asking the user for permission, which
 * makes it the natural home for both the model weights and the streamed stem
 * output. The API is awkward in places — no recursive create, two completely
 * different writer types depending on thread — so it is wrapped once here
 * rather than in every call site.
 */

/** Root directory for everything this app stores, so nothing else is touched. */
const ROOT = 'stemina';

export function isOpfsAvailable(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function';
}

/**
 * Resolve a directory path, optionally creating it.
 *
 * Returns `null` instead of throwing when a read-only lookup misses, because
 * "not cached yet" is an ordinary state, not an error.
 */
export async function resolveDirectory(
  segments: readonly string[],
  create: boolean,
): Promise<FileSystemDirectoryHandle | null> {
  if (!isOpfsAvailable()) return null;

  let dir: FileSystemDirectoryHandle;
  try {
    dir = await navigator.storage.getDirectory();
  } catch {
    return null;
  }

  for (const segment of [ROOT, ...segments]) {
    try {
      dir = await dir.getDirectoryHandle(segment, { create });
    } catch {
      return null;
    }
  }
  return dir;
}

export async function resolveFile(
  segments: readonly string[],
  name: string,
  create: boolean,
): Promise<FileSystemFileHandle | null> {
  const dir = await resolveDirectory(segments, create);
  if (!dir) return null;
  try {
    return await dir.getFileHandle(name, { create });
  } catch {
    return null;
  }
}

/** Size of a stored file in bytes, or 0 when it does not exist. */
export async function fileSize(handle: FileSystemFileHandle): Promise<number> {
  try {
    return (await handle.getFile()).size;
  } catch {
    return 0;
  }
}

export async function readJson<T>(segments: readonly string[], name: string): Promise<T | null> {
  const handle = await resolveFile(segments, name, false);
  if (!handle) return null;
  try {
    const text = await (await handle.getFile()).text();
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}

export async function writeJson(
  segments: readonly string[],
  name: string,
  value: unknown,
): Promise<void> {
  const handle = await resolveFile(segments, name, true);
  if (!handle) return;
  const writable = await handle.createWritable();
  await writable.write(JSON.stringify(value));
  await writable.close();
}

export async function removeFile(segments: readonly string[], name: string): Promise<void> {
  const dir = await resolveDirectory(segments, false);
  if (!dir) return;
  try {
    await dir.removeEntry(name);
  } catch {
    // Already gone, which is the desired end state either way.
  }
}

/** Recursively delete a directory and everything under it. */
export async function removeDirectory(segments: readonly string[]): Promise<void> {
  if (segments.length === 0) return;
  const parent = await resolveDirectory(segments.slice(0, -1), false);
  if (!parent) return;
  try {
    await parent.removeEntry(segments[segments.length - 1], { recursive: true });
  } catch {
    // Nothing to remove.
  }
}

export async function listFiles(segments: readonly string[]): Promise<string[]> {
  const dir = await resolveDirectory(segments, false);
  if (!dir) return [];
  const names: string[] = [];
  try {
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === 'file') names.push(name);
    }
  } catch {
    return names;
  }
  return names;
}

export async function listDirectories(segments: readonly string[]): Promise<string[]> {
  const dir = await resolveDirectory(segments, false);
  if (!dir) return [];
  const names: string[] = [];
  try {
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === 'directory') names.push(name);
    }
  } catch {
    return names;
  }
  return names;
}

/**
 * An append-oriented writer that can resume at an arbitrary offset.
 *
 * Two OPFS writing APIs exist and neither is universally usable: synchronous
 * access handles are worker-only but markedly faster and hold an exclusive
 * lock, while writable streams work anywhere but copy through a queue. This
 * picks the better one available and hides the difference, which matters
 * because the same code path writes both model weights (in a worker) and
 * user-triggered files (sometimes on the main thread).
 */
/**
 * The browser accepted fewer bytes than it was given.
 *
 * Chromium's private (incognito) profiles keep OPFS in memory and stop
 * accepting writes after roughly 520 MiB, whatever `navigator.storage.estimate()`
 * reports. The sync access handle does not throw when that happens: `write()`
 * returns a short count (measured in Chrome 156: 4294967288, an error code cast
 * to an unsigned integer). Treating that as success silently truncates the file,
 * so every short write is surfaced as this error instead.
 */
export class OpfsWriteError extends Error {
  /** Bytes of the failing chunk that did reach storage before it stopped. */
  readonly written: number;

  constructor(message: string, written: number, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'OpfsWriteError';
    this.written = written;
  }
}

export function isOpfsWriteError(error: unknown): error is OpfsWriteError {
  return error instanceof OpfsWriteError;
}

/** The message used whenever storage stops accepting writes. */
export const STORAGE_FULL_MESSAGE =
  'This browser stopped accepting writes to its local storage (private windows have a small limit).';

/**
 * What every OPFS byte writer offers, whether it runs here or in a worker.
 *
 * `durablePosition` is the contract recovery depends on: after `abandon()`,
 * reading the file back is guaranteed to yield at least that many of the bytes
 * written, intact. A writable stream stages into a swap file that a quota
 * error discards, so for it this is only what was there before it opened.
 */
export interface ByteWriter {
  readonly position: number;
  readonly durablePosition: number;
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abandon(): Promise<void>;
}

/**
 * Read back the first `length` bytes of a file, or throw if storage cannot
 * vouch for all of them.
 */
export async function readPrefix(
  handle: FileSystemFileHandle,
  length: number,
): Promise<Uint8Array> {
  if (length === 0) return new Uint8Array(0);
  const file = await handle.getFile();
  const bytes = new Uint8Array(await file.slice(0, length).arrayBuffer());
  if (bytes.byteLength !== length) {
    throw new OpfsWriteError(
      `Only ${bytes.byteLength} of ${length} bytes could be read back from storage.`,
      bytes.byteLength,
    );
  }
  return bytes;
}

export class OpfsWriter implements ByteWriter {
  private sync: FileSystemSyncAccessHandle | null = null;
  private stream: FileSystemWritableFileStream | null = null;
  private cursor: number;
  private committed: number;
  private closed = false;

  private constructor(cursor: number) {
    this.cursor = cursor;
    this.committed = cursor;
  }

  /** Which OPFS API is in use; a stream cannot vouch for unclosed bytes. */
  get mode(): 'sync' | 'stream' | 'closed' {
    return this.sync ? 'sync' : this.stream ? 'stream' : 'closed';
  }

  /**
   * Bytes guaranteed to survive `abandon()`. A sync handle writes in place, so
   * every acknowledged byte counts. A writable stream only commits on
   * `close()`, and a quota error discards its swap file.
   */
  get durablePosition(): number {
    return this.sync ? this.cursor : this.committed;
  }

  /**
   * Open `handle` for writing at `startAt`.
   *
   * Bytes before `startAt` are preserved, which is what makes an interrupted
   * model download resumable rather than restartable.
   */
  static async open(handle: FileSystemFileHandle, startAt = 0): Promise<OpfsWriter> {
    const writer = new OpfsWriter(startAt);

    if (typeof handle.createSyncAccessHandle === 'function') {
      try {
        const sync = await handle.createSyncAccessHandle();
        sync.truncate(startAt);
        writer.sync = sync;
        return writer;
      } catch {
        // Falls through to the stream writer; a sync handle can be refused
        // when another tab holds the exclusive lock.
      }
    }

    const stream = await handle.createWritable({ keepExistingData: startAt > 0 });
    if (startAt > 0) await stream.seek(startAt);
    writer.stream = stream;
    return writer;
  }

  /** Bytes written so far, including the resume offset. */
  get position(): number {
    return this.cursor;
  }

  async write(chunk: Uint8Array): Promise<void> {
    if (this.closed) throw new Error('Cannot write to a closed OPFS writer.');
    if (this.sync) {
      this.writeSync(this.sync, chunk);
      return;
    } else if (this.stream) {
      // Chunks arriving from a fetch body are always backed by a plain
      // ArrayBuffer; the DOM types are merely wider than that guarantee, and
      // `FileSystemWritableFileStream` refuses the shared variant.
      try {
        await this.stream.write(chunk as ArrayBufferView<ArrayBuffer>);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'QuotaExceededError') {
          throw new OpfsWriteError(STORAGE_FULL_MESSAGE, 0, { cause: error });
        }
        throw error;
      }
    }
    this.cursor += chunk.byteLength;
  }

  /**
   * Write through the sync handle, insisting that every byte lands.
   *
   * The spec lets `write()` return fewer bytes than it was given, and Chromium
   * does exactly that when a private profile's in-memory storage fills up.
   */
  private writeSync(sync: FileSystemSyncAccessHandle, chunk: Uint8Array): void {
    let done = 0;
    while (done < chunk.byteLength) {
      const view = done === 0 ? chunk : chunk.subarray(done);
      let count: number;
      try {
        count = sync.write(view as ArrayBufferView<ArrayBuffer>, { at: this.cursor });
      } catch (error) {
        if (error instanceof DOMException && error.name === 'QuotaExceededError') {
          throw new OpfsWriteError(STORAGE_FULL_MESSAGE, done, { cause: error });
        }
        throw error;
      }
      // A count outside [1, remaining] is the browser's way of saying it wrote
      // nothing it is willing to vouch for.
      if (!Number.isInteger(count) || count <= 0 || count > view.byteLength) {
        throw new OpfsWriteError(STORAGE_FULL_MESSAGE, done);
      }
      done += count;
      this.cursor += count;
    }
  }

  /** Flush without releasing the handle, so a partial file survives a crash. */
  async flush(): Promise<void> {
    this.sync?.flush();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.sync) {
      this.sync.flush();
      this.sync.close();
      this.sync = null;
    } else if (this.stream) {
      await this.stream.close();
      this.stream = null;
    }
    this.committed = this.cursor;
  }

  /**
   * Release the handle while keeping whatever was written.
   *
   * Used when a download is cancelled: the partial file is exactly what a
   * later resume needs.
   */
  async abandon(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.sync) {
      this.sync.flush();
      this.sync.close();
      this.sync = null;
      this.committed = this.cursor;
    } else if (this.stream) {
      // `close()` commits the staged bytes; `abort()` would discard them and
      // throw away a resumable prefix. An errored stream (after a quota
      // rejection) refuses to close, and then nothing it staged survives.
      const committed = await this.stream.close().then(
        () => true,
        () => false,
      );
      if (committed) this.committed = this.cursor;
      this.stream = null;
    }
  }
}

/**
 * Ask the browser to exempt this origin from storage eviction.
 *
 * Without it a cached model can vanish under storage pressure. Chrome grants
 * this silently based on engagement; other browsers may prompt or refuse, so
 * the result is advisory and never gates anything.
 */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}
