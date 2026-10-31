import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelVariant } from '../src/contract';

/**
 * The one-time moves between Stemina's own downloader ("legacy",
 * `/stemina/models/`) and offlibrary: what happens to the old file in each
 * case. offlibrary itself is faked here (its adopt() is tested in its own
 * repository and in tests/e2e/store.spec.ts in real Chromium); this pins
 * Stemina's decisions around it.
 */

const adopt = vi.fn();
const get = vi.fn();
const del = vi.fn();

vi.mock('offlibrary', () => {
  class OfflibraryError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message);
    }
  }
  return {
    OfflibraryError,
    createOfflibrary: () => ({
      ready: Promise.resolve(),
      collection: () => ({ adopt, get, delete: del }),
      on: () => () => undefined,
    }),
  };
});

/* ------------------------------------------------ an in-memory OPFS tree */

type Node = { kind: 'dir'; children: Map<string, Node> } | { kind: 'file'; bytes: Uint8Array };

function dirHandle(node: Extract<Node, { kind: 'dir' }>): FileSystemDirectoryHandle {
  const self = {
    kind: 'directory',
    async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
      let child = node.children.get(name);
      if (!child && opts?.create)
        node.children.set(name, (child = { kind: 'dir', children: new Map() }));
      if (!child || child.kind !== 'dir') throw new DOMException('missing', 'NotFoundError');
      return dirHandle(child);
    },
    async getFileHandle(name: string, opts?: { create?: boolean }) {
      let child = node.children.get(name);
      if (!child && opts?.create)
        node.children.set(name, (child = { kind: 'file', bytes: new Uint8Array(0) }));
      if (!child || child.kind !== 'file') throw new DOMException('missing', 'NotFoundError');
      return fileHandle(node, name);
    },
    async removeEntry(name: string) {
      if (!node.children.delete(name)) throw new DOMException('missing', 'NotFoundError');
    },
    async *keys() {
      yield* [...node.children.keys()];
    },
  };
  return self as unknown as FileSystemDirectoryHandle;
}

function fileHandle(parent: Extract<Node, { kind: 'dir' }>, name: string): FileSystemFileHandle {
  return {
    kind: 'file',
    name,
    async getFile() {
      const node = parent.children.get(name);
      if (!node || node.kind !== 'file') throw new DOMException('missing', 'NotFoundError');
      return new File([node.bytes as BlobPart], name);
    },
    async move(dir: FileSystemDirectoryHandle, newName: string) {
      const node = parent.children.get(name)!;
      parent.children.delete(name);
      (dir as unknown as { __node: Extract<Node, { kind: 'dir' }> }).__node.children.set(
        newName,
        node,
      );
    },
  } as unknown as FileSystemFileHandle;
}

let root: Extract<Node, { kind: 'dir' }>;

function at(path: string[]): Extract<Node, { kind: 'dir' }> {
  let node = root;
  for (const name of path) {
    let child = node.children.get(name);
    if (!child) node.children.set(name, (child = { kind: 'dir', children: new Map() }));
    node = child as Extract<Node, { kind: 'dir' }>;
  }
  return node;
}

function put(path: string[], name: string, bytes: Uint8Array | string): void {
  at(path).children.set(name, {
    kind: 'file',
    bytes: typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes,
  });
}

const names = (path: string[]) => [...at(path).children.keys()].sort();

const LEGACY = ['stemina', 'models'];
const OFFLIB = ['offlibrary', 'stemina', 'models'];

const variant: ModelVariant = {
  dtype: 'fp16',
  fileName: 'model_fp16.onnx',
  url: 'https://huggingface.co/x/resolve/abc/model_fp16.onnx',
  byteLength: 16,
  integrity: 'sha256-AAAA',
  label: 'Half precision',
  description: '',
} as unknown as ModelVariant;

beforeEach(() => {
  vi.resetModules();
  adopt.mockReset();
  get.mockReset().mockResolvedValue(undefined);
  del.mockReset().mockResolvedValue(true);
  root = { kind: 'dir', children: new Map() };
  // Directory handles need to expose their node for the fake move().
  const wrap = (node: Extract<Node, { kind: 'dir' }>): FileSystemDirectoryHandle => {
    const handle = dirHandle(node) as unknown as Record<string, unknown>;
    const inner = handle.getDirectoryHandle as (
      n: string,
      o?: { create?: boolean },
    ) => Promise<unknown>;
    handle.getDirectoryHandle = async (n: string, o?: { create?: boolean }) => {
      await inner(n, o);
      return wrap(node.children.get(n) as Extract<Node, { kind: 'dir' }>);
    };
    handle.__node = node;
    return handle as unknown as FileSystemDirectoryHandle;
  };
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => wrap(root) } });
});

afterEach(() => vi.unstubAllGlobals());

async function store() {
  return import('../src/cache/offlibraryStore');
}

describe('adoptFromLegacy', () => {
  it('does nothing when there is no old folder', async () => {
    const { adoptFromLegacy } = await store();
    expect(await adoptFromLegacy(variant)).toBe('none');
    expect(adopt).not.toHaveBeenCalled();
  });

  it('does nothing when offlibrary already holds the model', async () => {
    get.mockResolvedValue({ status: 'completed', storage: 'opfs', urls: [variant.url] });
    put(LEGACY, variant.fileName, new Uint8Array(16));
    const { adoptFromLegacy } = await store();
    expect(await adoptFromLegacy(variant)).toBe('already');
    expect(adopt).not.toHaveBeenCalled();
  });

  it('leaves a partial download alone (it is cleaned up after the new download verifies)', async () => {
    put(LEGACY, variant.fileName, new Uint8Array(5));
    const { adoptFromLegacy } = await store();
    expect(await adoptFromLegacy(variant)).toBe('partial');
    expect(adopt).not.toHaveBeenCalled();
    expect(names(LEGACY)).toContain(variant.fileName);
  });

  it('hands a complete file to offlibrary with its hash, then drops the old sidecar', async () => {
    put(LEGACY, variant.fileName, new Uint8Array(16));
    put(LEGACY, `${variant.fileName}.meta.json`, '{}');
    adopt.mockResolvedValue({ status: 'completed' });
    const { adoptFromLegacy } = await store();
    expect(await adoptFromLegacy(variant)).toBe('adopted');
    const [item, source] = adopt.mock.calls[0]!;
    expect(item).toMatchObject({
      id: variant.fileName,
      url: variant.url,
      size: 16,
      integrity: 'sha256-AAAA',
    });
    expect((source as FileSystemFileHandle).kind).toBe('file');
    expect(names(LEGACY)).not.toContain(`${variant.fileName}.meta.json`);
  });

  it('deletes an old file that fails the hash, so nothing can load it', async () => {
    put(LEGACY, variant.fileName, new Uint8Array(16));
    put(LEGACY, `${variant.fileName}.meta.json`, '{}');
    const { OfflibraryError } = await import('offlibrary');
    adopt.mockRejectedValue(
      new (OfflibraryError as unknown as new (c: string, m: string) => Error)(
        'integrity',
        'bad hash',
      ),
    );
    const { adoptFromLegacy } = await store();
    expect(await adoptFromLegacy(variant)).toBe('corrupt');
    expect(names(LEGACY)).toEqual([]);
  });

  it('keeps the old file when the move fails for any other reason', async () => {
    put(LEGACY, variant.fileName, new Uint8Array(16));
    adopt.mockRejectedValue(new Error('QuotaExceededError'));
    const { adoptFromLegacy } = await store();
    expect(await adoptFromLegacy(variant)).toBe('failed');
    expect(names(LEGACY)).toContain(variant.fileName);
  });
});

describe('restoreToLegacy (the rollback switch)', () => {
  it('moves offlibrary’s verified file back into the old folder and forgets the record', async () => {
    put(OFFLIB, 'f-123', new Uint8Array(16));
    put(OFFLIB, 'f-123.meta.json', JSON.stringify({ url: variant.url, complete: true }));
    const { restoreToLegacy } = await store();
    expect(await restoreToLegacy(variant)).toBe('restored');
    expect(names(LEGACY)).toEqual([variant.fileName]);
    expect(names(OFFLIB)).toEqual([]);
    expect(del).toHaveBeenCalledWith(variant.fileName);
  });

  it('replaces a partial legacy copy with the complete one', async () => {
    put(LEGACY, variant.fileName, new Uint8Array(3));
    put(OFFLIB, 'f-123', new Uint8Array(16));
    put(OFFLIB, 'f-123.meta.json', JSON.stringify({ url: variant.url, complete: true }));
    const { restoreToLegacy } = await store();
    expect(await restoreToLegacy(variant)).toBe('restored');
    const legacy = at(LEGACY).children.get(variant.fileName) as { bytes: Uint8Array };
    expect(legacy.bytes.byteLength).toBe(16);
  });

  it('ignores an incomplete or foreign offlibrary file', async () => {
    put(OFFLIB, 'a', new Uint8Array(16));
    put(OFFLIB, 'a.meta.json', JSON.stringify({ url: variant.url, complete: false }));
    put(OFFLIB, 'b', new Uint8Array(16));
    put(OFFLIB, 'b.meta.json', JSON.stringify({ url: 'https://elsewhere/x', complete: true }));
    const { restoreToLegacy } = await store();
    expect(await restoreToLegacy(variant)).toBe('none');
    expect(names(LEGACY)).toEqual([]);
  });

  it('does nothing when the old folder already has the complete file', async () => {
    put(LEGACY, variant.fileName, new Uint8Array(16));
    put(OFFLIB, 'f', new Uint8Array(16));
    put(OFFLIB, 'f.meta.json', JSON.stringify({ url: variant.url, complete: true }));
    const { restoreToLegacy } = await store();
    expect(await restoreToLegacy(variant)).toBe('none');
    expect(names(OFFLIB)).toContain('f');
  });
});
