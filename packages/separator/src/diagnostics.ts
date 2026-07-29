/**
 * The engine's flight recorder.
 *
 * Loading this model involves three opaque operations in a row — a 336 MB
 * download, a graph compile that can occupy the worker for minutes, and a
 * first inference that compiles whatever shaders the compile deferred. When
 * any of them takes longer than a user expects, the only honest answer to
 * "is it working?" is a timestamped record of what happened and when.
 *
 * Entries cross a `postMessage` boundary, so `data` is restricted to
 * primitives: everything here has to survive structured cloning, and a nested
 * object would be a silent invitation to try to send a `GPUAdapter`.
 */

export type DiagnosticLevel = 'debug' | 'info' | 'warn' | 'error';

/** Which part of the system spoke. Kept coarse so the log stays scannable. */
export type DiagnosticSource = 'app' | 'engine' | 'runtime' | 'gpu' | 'cache' | 'ort';

export type DiagnosticValue = string | number | boolean | null;

export type DiagnosticData = Readonly<Record<string, DiagnosticValue>>;

export interface DiagnosticEntry {
  /** Wall-clock milliseconds. The one clock a worker and a page agree on. */
  readonly at: number;
  readonly source: DiagnosticSource;
  readonly level: DiagnosticLevel;
  readonly message: string;
  readonly data?: DiagnosticData;
}

export type DiagnosticSink = (entry: DiagnosticEntry) => void;

/**
 * Build an entry, dropping empty data so the formatter has nothing to skip.
 */
export function diagnostic(
  source: DiagnosticSource,
  level: DiagnosticLevel,
  message: string,
  data?: DiagnosticData,
): DiagnosticEntry {
  const hasData = data !== undefined && Object.keys(data).length > 0;
  return hasData
    ? { at: Date.now(), source, level, message, data }
    : { at: Date.now(), source, level, message };
}

/**
 * A bounded, append-only log.
 *
 * Capped because a long run emits an entry per segment and an unbounded array
 * would grow for as long as the tab is open. The oldest entries are the least
 * useful once a run is minutes old, so dropping from the front is right —
 * except for the first few, which record the device and the model and are what
 * every bug report needs. Hence the preserved head.
 */
export class DiagnosticLog {
  private readonly head: DiagnosticEntry[] = [];
  private tail: DiagnosticEntry[] = [];

  constructor(
    private readonly limit = 500,
    private readonly headLimit = 40,
  ) {}

  push(entry: DiagnosticEntry): void {
    if (this.head.length < this.headLimit) {
      this.head.push(entry);
      return;
    }
    this.tail.push(entry);
    const overflow = this.tail.length - (this.limit - this.headLimit);
    if (overflow > 0) this.tail = this.tail.slice(overflow);
  }

  entries(): readonly DiagnosticEntry[] {
    return this.tail.length === 0 ? this.head.slice() : [...this.head, ...this.tail];
  }

  get size(): number {
    return this.head.length + this.tail.length;
  }

  /** True when entries have been dropped from the middle of the record. */
  get truncated(): boolean {
    return this.tail.length >= this.limit - this.headLimit;
  }

  clear(): void {
    this.head.length = 0;
    this.tail = [];
  }
}

function pad(value: number, width: number): string {
  return value.toString().padStart(width, '0');
}

/** `+01:23.456` — offset from the first entry, which is what a reader wants. */
export function formatOffset(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const minutes = Math.floor(clamped / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1000);
  return `+${pad(minutes, 2)}:${pad(seconds, 2)}.${pad(clamped % 1000, 3)}`;
}

function formatData(data: DiagnosticData): string {
  return Object.entries(data)
    .map(([key, value]) => `${key}=${value === null ? '—' : String(value)}`)
    .join(' ');
}

/** One log line, as shown in the panel and written to the clipboard. */
export function formatEntry(entry: DiagnosticEntry, origin: number): string {
  const level = entry.level === 'info' ? '' : ` ${entry.level.toUpperCase()}`;
  const data = entry.data ? `  ${formatData(entry.data)}` : '';
  return `${formatOffset(entry.at - origin)} [${entry.source}]${level} ${entry.message}${data}`;
}

/**
 * The whole record as plain text, ready to paste into a bug report.
 *
 * There is no server to send this to and there never will be, so the clipboard
 * is the entire reporting channel. It has to be complete on its own.
 */
export function formatDiagnostics(
  entries: readonly DiagnosticEntry[],
  header: readonly string[] = [],
): string {
  if (entries.length === 0) return [...header, '(no diagnostics recorded)'].join('\n');
  const origin = entries[0].at;
  const started = new Date(origin).toISOString();
  return [
    ...header,
    `first entry ${started}`,
    `${entries.length} entries`,
    '',
    ...entries.map((entry) => formatEntry(entry, origin)),
  ].join('\n');
}
