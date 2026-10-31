/**
 * Page side of the model-store harness: starts the worker, relays code to it,
 * and exposes the page-only pieces (store selection, persistence).
 */
import { resolveModelStore } from '../../../packages/separator/src/cache/modelStore';

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, Pending>();

function startWorker(): true {
  worker = new Worker(new URL('./harness.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<{ id: number; value?: unknown; error?: string }>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.error) p.reject(new Error(e.data.error));
    else p.resolve(e.data.value);
  };
  return true;
}

function run(code: string, arg?: unknown): Promise<unknown> {
  if (!worker) startWorker();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker!.postMessage({ id, code, arg });
  });
}

function terminate(): void {
  worker?.terminate();
  worker = null;
  for (const p of pending.values()) p.reject(new Error('terminated'));
  pending.clear();
}

// As the app does at start-up (src/main.tsx): a ?model-store= parameter is applied on load.
resolveModelStore();

Object.assign(window, {
  harness: { startWorker, run, terminate, resolveModelStore },
  ready: true,
});
