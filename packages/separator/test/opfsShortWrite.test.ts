import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelContract } from '../src/contract';

/**
 * The failure this file exists for.
 *
 * In a Chromium private (incognito) window OPFS lives in memory and stops
 * accepting writes after roughly 520 MiB. `FileSystemSyncAccessHandle.write()`
 * does not throw when that happens — Chrome 156 returns 4294967288 — while
 * `navigator.storage.estimate()` still promises gigabytes. The writer used to
 * ignore the return value, so the 701 MB model streamed to the end and then
 * failed the size check ("542 MB of 701 MB"), every time, with a hint that the
 * download would resume. These tests pin the writer refusing to lose bytes,
 * and the model download finishing in memory instead of failing.
 */

/** A minimal in-memory OPFS whose sync handles stop writing past `limit`. */
function fakeOpfs(limit: number) {
  const files = new Map<string, Uint8Array>();

  const fileHandle = (path: string) => ({
    kind: 'file' as const,
    async getFile() {
      return new File(
        [(files.get(path) ?? new Uint8Array(0)) as BlobPart],
        path.split('/').pop() ?? path,
      );
    },
    async createSyncAccessHandle() {
      return {
        truncate(size: number) {
          files.set(path, (files.get(path) ?? new Uint8Array(0)).slice(0, size));
        },
        write(chunk: Uint8Array, { at }: { at: number }) {
          const used = [...files.values()].reduce((sum, bytes) => sum + bytes.byteLength, 0);
          if (used + chunk.byteLength > limit) return 4294967288;
          const current = files.get(path) ?? new Uint8Array(0);
          const next = new Uint8Array(Math.max(current.byteLength, at + chunk.byteLength));
          next.set(current, 0);
          next.set(chunk, at);
          files.set(path, next);
          return chunk.byteLength;
        },
        flush() {},
        close() {},
        getSize() {
          return files.get(path)?.byteLength ?? 0;
        },
      };
    },
    async createWritable() {
      const parts: Uint8Array[] = [];
      return {
        async write(data: string | Uint8Array) {
          parts.push(typeof data === 'string' ? new TextEncoder().encode(data) : data);
        },
        async seek() {},
        async close() {
          files.set(path, new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer()));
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

function streamedResponse(bytes: Uint8Array): Response {
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) return controller.close();
      controller.enqueue(bytes.slice(offset, offset + CHUNK));
      offset += CHUNK;
    },
  });
  return new Response(body, { status: 200, headers: { ETag: '"abc"' } });
}

describe('OPFS short writes', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it('the writer throws instead of silently dropping bytes', async () => {
    const opfs = fakeOpfs(10_000);
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => opfs.root } });
    const { OpfsWriter, OpfsWriteError, resolveFile } = await import('../src/cache/opfs');

    const handle = await resolveFile(['t'], 'f.bin', true);
    const writer = await OpfsWriter.open(handle!, 0);
    await writer.write(new Uint8Array(CHUNK));
    await writer.write(new Uint8Array(CHUNK));
    await expect(writer.write(new Uint8Array(CHUNK))).rejects.toBeInstanceOf(OpfsWriteError);
    expect(writer.position).toBe(2 * CHUNK);
  });

  it('a partial count is completed, not skipped', async () => {
    const written: number[] = [];
    const handle = {
      async createSyncAccessHandle() {
        return {
          truncate() {},
          write(chunk: Uint8Array) {
            const count = Math.min(chunk.byteLength, 1000);
            written.push(count);
            return count;
          },
          flush() {},
          close() {},
        };
      },
    } as unknown as FileSystemFileHandle;
    const { OpfsWriter } = await import('../src/cache/opfs');
    const writer = await OpfsWriter.open(handle, 0);
    await writer.write(new Uint8Array(2500));
    expect(written).toEqual([1000, 1000, 500]);
    expect(writer.position).toBe(2500);
  });

  it('a model larger than the private-window allowance still loads, in memory', async () => {
    const opfs = fakeOpfs(TOTAL / 2);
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

    expect(result.byteLength).toBe(TOTAL);
    expect(Buffer.compare(Buffer.from(result), Buffer.from(bytes))).toBe(0);
    expect(notices).toHaveLength(1);
    // Fetched once: the bytes already on disk were reused, not downloaded again.
    expect(fetch).toHaveBeenCalledTimes(1);
    // The partial copy that can never complete here is gone.
    expect(opfs.files.has('/stemina/models/model.onnx')).toBe(false);
  });

  it('stems that outgrow the allowance move to memory and stay complete', async () => {
    const opfs = fakeOpfs(40_000);
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => opfs.root } });
    const { OpfsStemSink } = await import('../src/sink/opfsStemSink');

    const length = 4000; // samples; 2 stems × 2 channels × 4 B × 4000 = 64 KB > 40 KB
    const sink = new OpfsStemSink('run-test', 'clip.wav');
    await sink.begin(['bass', 'drums'], length, 44100);
    const block = 500;
    for (let offset = 0; offset < length; offset += block) {
      for (const stem of [0, 1]) {
        const left = new Float32Array(block).map((_, i) => stem + (offset + i) / length);
        const right = new Float32Array(block).map((_, i) => -(stem + (offset + i) / length));
        await sink.write(stem, offset, left, right);
      }
    }
    const results = await sink.finish();

    expect(sink.persisted).toBe(false);
    expect(results.map((r) => r.lengthSamples)).toEqual([length, length]);
    const drumsRight = await sink.read(1, 1);
    expect(drumsRight.length).toBe(length);
    expect(drumsRight[0]).toBeCloseTo(-1, 5);
    expect(drumsRight[length - 1]).toBeCloseTo(-(1 + (length - 1) / length), 5);
    const bassLeft = await sink.readRange(0, 0, 1000, 1010);
    expect(bassLeft[0]).toBeCloseTo(1000 / length, 5);
    await sink.dispose();
  });

  it('with room to spare the model is cached as before', async () => {
    const opfs = fakeOpfs(TOTAL * 4);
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

    expect(result.byteLength).toBe(TOTAL);
    expect(notices).toHaveLength(0);
    expect(opfs.files.get('/stemina/models/model.onnx')?.byteLength).toBe(TOTAL);
  });
});
