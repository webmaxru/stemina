import { OpfsWriter, isOpfsWriteError, resolveFile } from './opfs';

/**
 * OPFS writers owned by a worker, driven from the main thread.
 *
 * Synchronous access handles exist only in dedicated workers, and they are the
 * one writer whose acknowledged bytes are already in the file. A writable
 * stream stages into a swap file that a quota error throws away, so a stem
 * sink writing through streams on the main thread had nothing to recover when
 * a private window's storage filled up. Hosting the writers here gives the
 * sink a prefix it can always read back.
 */

export type WriterRequest =
  | {
      readonly kind: 'open';
      readonly segments: readonly string[];
      readonly name: string;
      readonly startAt: number;
    }
  | { readonly kind: 'write'; readonly id: number; readonly bytes: Uint8Array }
  | { readonly kind: 'close'; readonly id: number }
  | { readonly kind: 'abandon'; readonly id: number };

export interface WriterState {
  readonly id: number;
  readonly position: number;
  readonly durable: number;
  /** Present when storage refused the write; `written` bytes of it landed. */
  readonly error?: { readonly message: string; readonly written: number };
}

export function createWriterHost(): (request: WriterRequest) => Promise<WriterState> {
  const writers = new Map<number, OpfsWriter>();
  let nextId = 1;

  const state = (id: number, writer: OpfsWriter): WriterState => ({
    id,
    position: writer.position,
    durable: writer.durablePosition,
  });

  const lookup = (id: number): OpfsWriter => {
    const writer = writers.get(id);
    if (!writer) throw new Error(`No open OPFS writer with id ${id}.`);
    return writer;
  };

  return async (request) => {
    switch (request.kind) {
      case 'open': {
        const handle = await resolveFile(request.segments, request.name, true);
        if (!handle) throw new Error('Could not open the origin private file system.');
        const writer = await OpfsWriter.open(handle, request.startAt);
        const id = nextId++;
        writers.set(id, writer);
        return state(id, writer);
      }
      case 'write': {
        const writer = lookup(request.id);
        try {
          await writer.write(request.bytes);
        } catch (error) {
          if (!isOpfsWriteError(error)) throw error;
          return {
            ...state(request.id, writer),
            error: { message: error.message, written: error.written },
          };
        }
        return state(request.id, writer);
      }
      case 'close':
      case 'abandon': {
        const writer = lookup(request.id);
        writers.delete(request.id);
        if (request.kind === 'close') await writer.close();
        else await writer.abandon();
        return state(request.id, writer);
      }
    }
  };
}
