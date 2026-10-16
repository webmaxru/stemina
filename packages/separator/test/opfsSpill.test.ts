import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelContract } from '../src/contract';

/**
 * Storage filling up when only writable streams are available.
 *
 * On the main thread, and in a worker whose sync-handle lock was refused, OPFS
 * offers only `createWritable()`. A writable stream stages into a swap file
 * and commits on `close()`; a quota rejection errors the stream and discards
 * everything staged. Recovery code that read the file back after that got an
 * empty or short file, and zero-filled the gap — a silently corrupted result.
 * These tests pin each consumer either recovering the real bytes or failing
 * loudly, never inventing silence.
 */

type Mode = 'sync' | 'stream';

/** An in-memory OPFS with a total byte allowance, modelled on Chromium. */
function fakeOpfs(limit: number, mode: Mode) {
  const files = new Map<string, Uint8Array>();
  // Swap files of open writable streams count against the allowance too.
  const swaps = new Map<object, number>();
  const used = () =>
    [...files.values()].reduce((sum, bytes) => sum + bytes.byteLength, 0) +
    [...swaps.values()].reduce((sum, size) => sum + size, 0);

  const fileHandle = (path: string) => ({
    kind: 'file' as const,
    async getFile() {
      return new File(
        [(files.get(path) ?? new Uint8Array(0)) as BlobPart],
        path.split('/').pop() ?? path,
      );
    },
    ...(mode === 'sync'
      ? {
          async createSyncAccessHandle() {
            return {
              truncate(size: number) {
                files.set(path, (files.get(path) ?? new Uint8Array(0)).slice(0, size));
              },
              write(chunk: Uint8Array, { at }: { at: number }) {
                if (used() + chunk.byteLength > limit) return 4294967288;
                const current = files.get(path) ?? new Uint8Array(0);
                const next = new Uint8Array(Math.max(current.byteLength, at + chunk.byteLength));
                next.set(current, 0);
                next.set(chunk, at);
                files.set(path, next);
                return chunk.byteLength;
              },
              flush() {},
              close() {},
            };
          },
        }
      : {}),
    async createWritable(options?: { keepExistingData?: boolean }) {
      // The swap file: a copy of the current contents, or nothing.
      let staged = options?.keepExistingData
        ? (files.get(path) ?? new Uint8Array(0)).slice()
        : new Uint8Array(0);
      let cursor = 0;
      let errored = false;
      const swap = {};
      swaps.set(swap, staged.byteLength);
      return {
        async seek(position: number) {
          cursor = position;
        },
        async write(data: string | Uint8Array) {
          if (errored) throw new TypeError('The stream is errored.');
          const chunk = typeof data === 'string' ? new TextEncoder().encode(data) : data;
          const growth = Math.max(0, cursor + chunk.byteLength - staged.byteLength);
          if (used() + growth > limit) {
            errored = true;
            staged = new Uint8Array(0);
            swaps.delete(swap);
            throw new DOMException('Quota exceeded.', 'QuotaExceededError');
          }
          const next = new Uint8Array(Math.max(staged.byteLength, cursor + chunk.byteLength));
          next.set(staged, 0);
          next.set(chunk, cursor);
          staged = next;
          swaps.set(swap, staged.byteLength);
          cursor += chunk.byteLength;
        },
        async close() {
          if (errored) throw new TypeError('Cannot close an errored stream.');
          swaps.delete(swap);
          files.set(path, staged);
        },
      };
    },
  });

  const dirHandle = (path: string): unknown => ({
    kind: 'directory' as const,
    async getDirectoryHandle(name: string) {
      return dirHandle(`${path}/${name}`);
    },
    async getFileHandle(name: string) {
      return fileHandle(`${path}/${name}`);
    },
    async removeEntry(name: string) {
      files.delete(`${path}/${name}`);
    },
  });

  return { files, root: dirHandle('') };
}

const TOTAL = 64 * 1024;
const CHUNK = 4096;

function payload(): Uint8Array {
  const bytes = new Uint8Array(TOTAL);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) & 0xff;
  return bytes;
}

function contract(): ModelContract {
  return {
    id: 'test/model',
    variants: {
      fp16: {
        dtype: 'fp16',
        fileName: 'model.onnx',
        url: 'https://example.test/model.onnx',
        byteLength: TOTAL,
      },
    },
  } as unknown as ModelContract;
}

/** A body that serves `bytes`, optionally erroring once `failAt` is reached. */
function streamedResponse(bytes: Uint8Array, failAt = Infinity): Response {
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= failAt) return controller.error(new TypeError('network error'));
      if (offset >= bytes.byteLength) return controller.close();
      controller.enqueue(bytes.slice(offset, offset + CHUNK));
      offset += CHUNK;
    },
  });
  return new Response(body, { status: 200, headers: { ETag: '"abc"' } });
}

async function writeStems(
  sink: { write(stem: number, offset: number, l: Float32Array, r: Float32Array): Promise<void> },
  length: number,
) {
  const block = 500;
  for (let offset = 0; offset < length; offset += block) {
    for (const stem of [0, 1]) {
      const left = new Float32Array(block).map((_, i) => stem + 0.5 + (offset + i) / length);
      const right = new Float32Array(block).map((_, i) => -(stem + 0.5 + (offset + i) / length));
      await sink.write(stem, offset, left, right);
    }
  }
}

describe('storage filling up behind a writable stream', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it('the stream writer reports nothing durable until it closes', async () => {
    const opfs = fakeOpfs(10_000, 'stream');
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => opfs.root } });
    const { OpfsWriter, OpfsWriteError, resolveFile } = await import('../src/cache/opfs');

    const writer = await OpfsWriter.open((await resolveFile(['t'], 'f.bin', true))!, 0);
    expect(writer.mode).toBe('stream');
    await writer.write(new Uint8Array(CHUNK));
    expect(writer.position).toBe(CHUNK);
    expect(writer.durablePosition).toBe(0);
    await writer.write(new Uint8Array(CHUNK));
    await expect(writer.write(new Uint8Array(CHUNK))).rejects.toBeInstanceOf(OpfsWriteError);
    await writer.abandon();
    // The errored stream cannot commit, so nothing it staged can be vouched for.
    expect(writer.durablePosition).toBe(0);
    expect(opfs.files.get('/stemina/t/f.bin')?.byteLength ?? 0).toBe(0);
  });

  it('a stream writer that closes cleanly vouches for every byte', async () => {
    const opfs = fakeOpfs(TOTAL, 'stream');
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => opfs.root } });
    const { OpfsWriter, resolveFile } = await import('../src/cache/opfs');

    const writer = await OpfsWriter.open((await resolveFile(['t'], 'f.bin', true))!, 0);
    await writer.write(new Uint8Array(CHUNK));
    await writer.abandon();
    expect(writer.durablePosition).toBe(CHUNK);
  });

  it('a sync writer vouches for every acknowledged byte', async () => {
    const opfs = fakeOpfs(10_000, 'sync');
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => opfs.root } });
    const { OpfsWriter, resolveFile } = await import('../src/cache/opfs');

    const writer = await OpfsWriter.open((await resolveFile(['t'], 'f.bin', true))!, 0);
    expect(writer.mode).toBe('sync');
    await writer.write(new Uint8Array(CHUNK));
    expect(writer.durablePosition).toBe(CHUNK);
  });

  it('readPrefix refuses a file shorter than promised', async () => {
    const opfs = fakeOpfs(TOTAL, 'sync');
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => opfs.root } });
    const { OpfsWriter, OpfsWriteError, readPrefix, resolveFile } =
      await import('../src/cache/opfs');

    const handle = (await resolveFile(['t'], 'f.bin', true))!;
    const writer = await OpfsWriter.open(handle, 0);
    await writer.write(new Uint8Array([1, 2, 3, 4]));
    await writer.close();
    expect([...(await readPrefix(handle, 3))]).toEqual([1, 2, 3]);
    await expect(readPrefix(handle, 8)).rejects.toBeInstanceOf(OpfsWriteError);
  });

  it('stems fail loudly instead of returning zero-filled audio', async () => {
    const opfs = fakeOpfs(40_000, 'stream');
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => opfs.root } });
    const { OpfsStemSink, UNRECOVERABLE_MESSAGE } = await import('../src/sink/opfsStemSink');

    const sink = new OpfsStemSink('run-test', 'clip.wav');
    await sink.begin(['bass', 'drums'], 4000, 44100);
    await expect(writeStems(sink, 4000)).rejects.toThrow(UNRECOVERABLE_MESSAGE);
    await sink.dispose();
  });

  it('stems still recover through sync handles, with the real samples', async () => {
    const opfs = fakeOpfs(40_000, 'sync');
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => opfs.root } });
    const { OpfsStemSink } = await import('../src/sink/opfsStemSink');

    const length = 4000;
    const sink = new OpfsStemSink('run-test', 'clip.wav');
    await sink.begin(['bass', 'drums'], length, 44100);
    await writeStems(sink, length);
    await sink.finish();

    expect(sink.persisted).toBe(false);
    for (const stem of [0, 1]) {
      const left = await sink.read(stem, 0);
      const right = await sink.read(stem, 1);
      // Every sample is non-zero by construction, so a zero-filled gap shows.
      for (let i = 0; i < length; i++) {
        expect(left[i]).toBeCloseTo(stem + 0.5 + i / length, 5);
        expect(right[i]).toBeCloseTo(-(stem + 0.5 + i / length), 5);
      }
    }
    await sink.dispose();
  });

  it('a model downloaded through a stream still loads intact, from one fetch', async () => {
    const opfs = fakeOpfs(TOTAL / 2, 'stream');
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => opfs.root } });
    const bytes = payload();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => streamedResponse(bytes)),
    );
    const { loadModelWeights } = await import('../src/cache/modelCache');

    const notices: string[] = [];
    const result = await loadModelWeights(contract(), 'fp16', {
      onCacheUnavailable: (reason) => notices.push(reason),
    });

    expect(Buffer.compare(Buffer.from(result), Buffer.from(bytes))).toBe(0);
    expect(notices).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(opfs.files.has('/stemina/models/model.onnx')).toBe(false);
  });

  it('a model streamed with room to spare is cached and returned intact', async () => {
    const opfs = fakeOpfs(TOTAL * 4, 'stream');
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => opfs.root } });
    const bytes = payload();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => streamedResponse(bytes)),
    );
    const { loadModelWeights } = await import('../src/cache/modelCache');

    const result = await loadModelWeights(contract(), 'fp16');
    expect(Buffer.compare(Buffer.from(result), Buffer.from(bytes))).toBe(0);
    expect(opfs.files.get('/stemina/models/model.onnx')?.byteLength).toBe(TOTAL);
  });

  it('an interruption after the spill says the partial copy was discarded', async () => {
    const opfs = fakeOpfs(TOTAL / 2, 'sync');
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => opfs.root } });
    const bytes = payload();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => streamedResponse(bytes, (TOTAL * 3) / 4)),
    );
    const { loadModelWeights } = await import('../src/cache/modelCache');

    const error = await loadModelWeights(contract(), 'fp16').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/discarded/);
    expect((error as Error).message).not.toMatch(/resume/i);
    expect(opfs.files.has('/stemina/models/model.onnx')).toBe(false);
  });

  it('an interruption before any spill still offers to resume', async () => {
    const opfs = fakeOpfs(TOTAL * 4, 'sync');
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => opfs.root } });
    const bytes = payload();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => streamedResponse(bytes, TOTAL / 4)),
    );
    const { loadModelWeights } = await import('../src/cache/modelCache');

    const error = await loadModelWeights(contract(), 'fp16').catch((e: unknown) => e);
    expect((error as Error).message).not.toMatch(/discarded/);
    expect(opfs.files.get('/stemina/models/model.onnx')?.byteLength).toBe(TOTAL / 4);
  });
});

describe('the worker-side writer host', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it('reports a quota failure as data, with the durable prefix', async () => {
    const opfs = fakeOpfs(10_000, 'sync');
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => opfs.root } });
    const { createWriterHost } = await import('../src/cache/writerHost');
    const host = createWriterHost();

    const opened = await host({ kind: 'open', segments: ['t'], name: 'f.bin', startAt: 0 });
    expect(opened).toMatchObject({ position: 0, durable: 0 });
    const first = await host({ kind: 'write', id: opened.id, bytes: new Uint8Array(CHUNK) });
    expect(first).toEqual({ id: opened.id, position: CHUNK, durable: CHUNK });
    await host({ kind: 'write', id: opened.id, bytes: new Uint8Array(CHUNK) });
    const failed = await host({ kind: 'write', id: opened.id, bytes: new Uint8Array(CHUNK) });
    expect(failed.error?.written).toBe(0);
    expect(failed.durable).toBe(2 * CHUNK);

    const abandoned = await host({ kind: 'abandon', id: opened.id });
    expect(abandoned.durable).toBe(2 * CHUNK);
    await expect(host({ kind: 'close', id: opened.id })).rejects.toThrow(/No open OPFS writer/);
  });

  it('keeps writers apart by id', async () => {
    const opfs = fakeOpfs(TOTAL, 'sync');
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => opfs.root } });
    const { createWriterHost } = await import('../src/cache/writerHost');
    const host = createWriterHost();

    const a = await host({ kind: 'open', segments: ['t'], name: 'a.bin', startAt: 0 });
    const b = await host({ kind: 'open', segments: ['t'], name: 'b.bin', startAt: 0 });
    expect(a.id).not.toBe(b.id);
    await host({ kind: 'write', id: a.id, bytes: new Uint8Array([1, 2]) });
    await host({ kind: 'write', id: b.id, bytes: new Uint8Array([3]) });
    await host({ kind: 'close', id: a.id });
    await host({ kind: 'close', id: b.id });
    expect([...(opfs.files.get('/stemina/t/a.bin') ?? [])]).toEqual([1, 2]);
    expect([...(opfs.files.get('/stemina/t/b.bin') ?? [])]).toEqual([3]);
  });
});
