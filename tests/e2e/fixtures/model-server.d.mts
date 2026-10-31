export function fakeBytes(size: number, seed?: number): Uint8Array;
export function sriOf(buf: Uint8Array): string;
export function bytesFor(name: string): Uint8Array | null;
export function startModelServer(options?: {
  port?: number;
  chunk?: number;
  delayMs?: number;
}): Promise<{ origin: string; requests: unknown[]; close(): Promise<void> }>;
