/**
 * A minimal request/response layer over `postMessage`.
 *
 * Workers here are long-lived and handle several concurrent in-flight calls,
 * so raw `onmessage` handling would mean hand-rolling correlation ids in three
 * places. This does it once. Two message shapes exist: replies, which carry
 * the id of the request that caused them, and events, which carry no id and
 * are broadcast to subscribers — that is what progress reporting needs.
 */

export interface RpcEnvelope<T> {
  /** Correlates a reply with its request; absent on broadcast events. */
  readonly requestId?: number;
  readonly payload: T;
}

export interface RpcErrorEnvelope {
  readonly requestId: number;
  readonly error: {
    readonly message: string;
    readonly name: string;
    /** Preserved so callers can distinguish a cancellation from a failure. */
    readonly retryable?: boolean;
  };
}

type AnyEnvelope<T> = RpcEnvelope<T> | RpcErrorEnvelope;

function isError<T>(message: AnyEnvelope<T>): message is RpcErrorEnvelope {
  return 'error' in message;
}

/** Error rethrown on the calling side, preserving the worker's error name. */
export class WorkerError extends Error {
  readonly retryable: boolean;

  constructor(name: string, message: string, retryable: boolean) {
    super(message);
    this.name = name;
    this.retryable = retryable;
  }
}

export interface WorkerClient<TRequest, TResponse, TEvent> {
  request(payload: TRequest, transfer?: Transferable[]): Promise<TResponse>;
  subscribe(listener: (event: TEvent) => void): () => void;
  terminate(): void;
}

export function createWorkerClient<TRequest, TResponse, TEvent = never>(
  worker: Worker,
): WorkerClient<TRequest, TResponse, TEvent> {
  const pending = new Map<
    number,
    { resolve: (value: TResponse) => void; reject: (reason: unknown) => void }
  >();
  const listeners = new Set<(event: TEvent) => void>();
  let nextId = 1;
  let terminated = false;

  worker.onmessage = (event: MessageEvent<AnyEnvelope<TResponse | TEvent>>) => {
    const message = event.data;

    if (message.requestId === undefined) {
      const payload = (message as RpcEnvelope<TEvent>).payload;
      for (const listener of listeners) listener(payload);
      return;
    }

    const entry = pending.get(message.requestId);
    if (!entry) return;
    pending.delete(message.requestId);

    if (isError(message)) {
      entry.reject(
        new WorkerError(message.error.name, message.error.message, message.error.retryable ?? false),
      );
    } else {
      entry.resolve(message.payload as TResponse);
    }
  };

  // An uncaught throw inside the worker never reaches a pending promise, so
  // failing every outstanding call is the only way to avoid hanging forever.
  worker.onerror = (event) => {
    const error = new WorkerError(
      'WorkerCrash',
      event.message || 'The background worker stopped unexpectedly.',
      false,
    );
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };

  return {
    request(payload, transfer) {
      if (terminated) {
        return Promise.reject(new WorkerError('WorkerTerminated', 'The worker was shut down.', false));
      }
      const requestId = nextId++;
      return new Promise<TResponse>((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
        worker.postMessage({ requestId, payload }, transfer ?? []);
      });
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    terminate() {
      terminated = true;
      for (const entry of pending.values()) {
        entry.reject(new WorkerError('WorkerTerminated', 'The worker was shut down.', false));
      }
      pending.clear();
      listeners.clear();
      worker.terminate();
    },
  };
}

export interface ServeResult<TResponse> {
  readonly payload: TResponse;
  readonly transfer?: Transferable[];
}

/**
 * Install a request handler inside a worker.
 *
 * Errors are serialised rather than allowed to escape, so a bad chunk rejects
 * one call instead of taking down the worker and every other call with it.
 */
export function serveWorker<TRequest, TResponse>(
  handler: (payload: TRequest) => Promise<ServeResult<TResponse>>,
): void {
  self.onmessage = async (event: MessageEvent<{ requestId: number; payload: TRequest }>) => {
    const { requestId, payload } = event.data;
    try {
      const result = await handler(payload);
      self.postMessage({ requestId, payload: result.payload }, result.transfer ?? []);
    } catch (error) {
      const retryable =
        typeof error === 'object' && error !== null && 'retryable' in error
          ? Boolean((error as { retryable: unknown }).retryable)
          : false;
      self.postMessage({
        requestId,
        error: {
          name: error instanceof Error ? error.name : 'Error',
          message: error instanceof Error ? error.message : String(error),
          retryable,
        },
      } satisfies RpcErrorEnvelope);
    }
  };
}

/** Broadcast an event from inside a worker, unattached to any request. */
export function emitWorkerEvent<T>(payload: T, transfer?: Transferable[]): void {
  self.postMessage({ payload } satisfies RpcEnvelope<T>, transfer ?? []);
}
