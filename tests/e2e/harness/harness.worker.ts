/**
 * Worker side of the model-store harness: the same code the engine worker
 * runs (cache/models.ts), driven by test code sent from the page.
 */
import * as models from '../../../packages/separator/src/cache/models';
import * as store from '../../../packages/separator/src/cache/offlibraryStore';
import { BS_ROFORMER_SW_6STEM } from '../../../packages/separator/src/registry';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
  ...args: string[]
) => (...a: unknown[]) => Promise<unknown>;

const ctx = {
  models,
  store,
  /** The real contract with its fp16 variant pointed at the fake model server. */
  contract(origin: string, fileName: string, byteLength: number, integrity: string) {
    const real = BS_ROFORMER_SW_6STEM;
    return {
      ...real,
      variants: {
        ...real.variants,
        fp16: {
          ...real.variants.fp16,
          fileName,
          url: `${origin}/resolve/${fileName}`,
          byteLength,
          integrity,
        },
      },
    };
  },
  events: [] as unknown[],
  logs: [] as unknown[],
  async sha256(bytes: Uint8Array): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
    let s = '';
    for (const b of new Uint8Array(digest)) s += String.fromCharCode(b);
    return `sha256-${btoa(s)}`;
  },
  async list(path: string[]): Promise<string[] | null> {
    try {
      let dir = await navigator.storage.getDirectory();
      for (const name of path) dir = await dir.getDirectoryHandle(name);
      const out: string[] = [];
      for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys())
        out.push(name);
      return out.sort();
    } catch {
      return null;
    }
  },
  async writeLegacy(name: string, bytes: Uint8Array): Promise<void> {
    let dir = await navigator.storage.getDirectory();
    for (const n of ['stemina', 'models']) dir = await dir.getDirectoryHandle(n, { create: true });
    const handle = await dir.getFileHandle(name, { create: true });
    const w = await handle.createWritable();
    await w.write(bytes as unknown as ArrayBuffer);
    await w.close();
  },
  fakeBytes(size: number, seed = 7): Uint8Array {
    const out = new Uint8Array(size);
    let x = seed;
    for (let i = 0; i < size; i++) {
      x = (x * 1103515245 + 12345) & 0x7fffffff;
      out[i] = x & 0xff;
    }
    return out;
  },
};

self.onmessage = async (e: MessageEvent<{ id: number; code: string; arg: unknown }>) => {
  const { id, code, arg } = e.data;
  try {
    const value = await new AsyncFunction('ctx', 'arg', code)(ctx, arg);
    self.postMessage({ id, value });
  } catch (err) {
    self.postMessage({ id, error: String((err as Error)?.stack ?? err) });
  }
};
