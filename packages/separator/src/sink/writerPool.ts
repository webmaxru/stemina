import { OpfsWriteError, OpfsWriter, resolveFile, type ByteWriter } from '../cache/opfs';
import type { WriterRequest, WriterState } from '../cache/writerHost';
import { createWorkerClient, type WorkerClient } from '../workers/rpc';

type WriterClient = WorkerClient<WriterRequest, WriterState, never>;

/**
 * Opens OPFS writers for code running on the main thread.
 *
 * In a window, the writers live in a small dedicated worker so they can use
 * synchronous access handles, whose bytes are in the file as soon as a write
 * returns. That is what lets the stem sink recover everything written so far
 * when storage fills up. Where no worker can be started (tests, or an already
 * worker-hosted caller) the writers are opened in place.
 */
export class WriterPool {
  private client: WriterClient | null = null;
  private failed = false;

  async open(segments: readonly string[], name: string, startAt = 0): Promise<ByteWriter> {
    const client = this.connect();
    if (client) {
      try {
        const state = await client.request({ kind: 'open', segments, name, startAt });
        return new RemoteOpfsWriter(client, state);
      } catch {
        // A worker that cannot start (blocked by policy, or missing from a
        // build) is not a reason to fail the run; stream from here instead.
        this.failed = true;
        this.terminate();
      }
    }
    const handle = await resolveFile(segments, name, true);
    if (!handle) throw new Error('Could not open the origin private file system for stem storage.');
    return OpfsWriter.open(handle, startAt);
  }

  terminate(): void {
    this.client?.terminate();
    this.client = null;
  }

  private connect(): WriterClient | null {
    if (this.client) return this.client;
    if (this.failed || !canHostWriterWorker()) return null;
    try {
      this.client = createWorkerClient<WriterRequest, WriterState>(
        new Worker(new URL('../workers/opfsWriter.worker.ts', import.meta.url), {
          type: 'module',
          name: 'stemina-opfs',
        }),
      );
    } catch {
      this.failed = true;
    }
    return this.client;
  }
}

function canHostWriterWorker(): boolean {
  return typeof window !== 'undefined' && typeof Worker === 'function';
}

class RemoteOpfsWriter implements ByteWriter {
  private readonly client: WriterClient;
  private readonly id: number;
  private cursor: number;
  private durable: number;

  constructor(client: WriterClient, state: WriterState) {
    this.client = client;
    this.id = state.id;
    this.cursor = state.position;
    this.durable = state.durable;
  }

  get position(): number {
    return this.cursor;
  }

  get durablePosition(): number {
    return this.durable;
  }

  async write(chunk: Uint8Array): Promise<void> {
    // Copied so the caller keeps its buffer, then transferred to avoid a
    // second copy on the way into the worker.
    const bytes = chunk.slice();
    const state = await this.client.request({ kind: 'write', id: this.id, bytes }, [bytes.buffer]);
    this.apply(state);
    if (state.error) throw new OpfsWriteError(state.error.message, state.error.written);
  }

  async close(): Promise<void> {
    this.apply(await this.client.request({ kind: 'close', id: this.id }));
  }

  async abandon(): Promise<void> {
    this.apply(await this.client.request({ kind: 'abandon', id: this.id }));
  }

  private apply(state: WriterState): void {
    this.cursor = state.position;
    this.durable = state.durable;
  }
}
