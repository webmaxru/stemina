import type { StemId } from '../contract';
import {
  OpfsWriteError,
  OpfsWriter,
  isOpfsWriteError,
  readPrefix,
  removeDirectory,
  resolveFile,
  writeJson,
  type ByteWriter,
} from '../cache/opfs';
import { MemoryStemSink } from './memoryStemSink';
import { StemStatistics, type StemResult, type StemSink } from './stemSink';
import { WriterPool } from './writerPool';

/**
 * What a finished session records about itself, so a later visit can reopen it.
 *
 * Everything here is small and JSON-safe. The peak envelopes are not — they
 * are float arrays sized by track length — so they live beside it as raw
 * binary, one file per stem, and are read back by `restore`.
 */
export interface SessionManifest {
  readonly version: 1;
  readonly sessionId: string;
  readonly stems: readonly StemId[];
  readonly lengthSamples: number;
  readonly sampleRate: number;
  readonly createdAt: number;
  /** The file the stems came from, for naming exports and jogging memory. */
  readonly sourceName: string;
  readonly sourceAudio?: SourceAudio;
  readonly summaries: readonly SerialisedSummary[];
}

export interface SourceAudio {
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

interface SerialisedSummary {
  readonly id: StemId;
  readonly index: number;
  readonly peakAmplitude: number;
  readonly rms: number;
  readonly silent: boolean;
}

export const MANIFEST_NAME = 'manifest.json';

/**
 * Written when a run starts and never removed.
 *
 * Its purpose is to date a directory that has no manifest. Without it, sweeping
 * up after an interrupted run cannot be told apart from deleting a separation
 * that a second tab is in the middle of writing — the two look identical on
 * disk, and getting it wrong destroys live output.
 */
export const START_MARKER = 'started.json';
export const SOURCE_AUDIO_NAME = 'source.audio';

/** Bytes per stored sample; the files are flat little-endian float32. */
const BYTES_PER_SAMPLE = Float32Array.BYTES_PER_ELEMENT;

export const UNRECOVERABLE_MESSAGE =
  'Storage filled up and the audio already separated could not be read back from it. ' +
  'Free some space, or use a normal rather than a private window, then try again.';

/**
 * Streams stems to the origin private file system as they are produced.
 *
 * Two properties make this worth the extra machinery. Memory stays flat
 * regardless of track length, so a fifteen-minute mix costs no more resident
 * memory than a thirty-second one. And the result survives a reload, which
 * turns "I closed the tab by accident" from a lost half-hour into a resumable
 * session — and hands Wave 2 a durable place to slice samples from.
 *
 * Each stem channel is a flat little-endian float32 file, which is both what
 * the transforms produce and what Web Audio and every encoder want back.
 */
export class OpfsStemSink implements StemSink {
  private readonly directory: readonly string[];
  private readonly sessionId: string;
  private readonly sourceName: string;
  private readonly sourceFile: Blob | null;
  private stems: readonly StemId[] = [];
  private writers: ByteWriter[][] = [];
  private pool: WriterPool | null = null;
  private stats: StemStatistics[] = [];
  private lengthSamples = 0;
  private sampleRate = 44100;
  private finished = false;
  private restored: readonly StemResult[] | null = null;
  /**
   * Set when storage refused a write mid-run (a private window's small OPFS
   * allowance). Everything already written is moved here and the run carries
   * on in memory, so the user gets complete stems instead of silent tails.
   */
  private memory: MemoryStemSink | null = null;
  /** Samples of each stem known to be fully on disk (both channels). */
  private written: number[] = [];

  /**
   * @param sessionId a stable identifier for this job, so a reload can find
   *   the same files and so two tabs never write over one another.
   * @param sourceName the name of the file being separated, kept in the
   *   manifest so a restored session can say which track it is.
   */
  constructor(sessionId: string, sourceName = '', sourceFile: Blob | null = null) {
    this.directory = ['sessions', sessionId];
    this.sessionId = sessionId;
    this.sourceName = sourceName;
    this.sourceFile = sourceFile;
  }

  private peaksName(stem: StemId): string {
    return `${stem}-peaks.f32`;
  }

  private fileName(stemIndex: number, channel: 0 | 1): string {
    return `${this.stems[stemIndex]}-${channel === 0 ? 'l' : 'r'}.f32`;
  }

  async begin(stems: readonly StemId[], lengthSamples: number, sampleRate: number): Promise<void> {
    this.stems = stems;
    this.lengthSamples = lengthSamples;
    this.sampleRate = sampleRate;
    this.stats = stems.map(() => new StemStatistics(lengthSamples));
    this.written = stems.map(() => 0);
    this.memory = null;

    // Start from a clean directory: a half-written previous attempt with the
    // same id would otherwise leave stale audio past the new track's end.
    await removeDirectory(this.directory);
    await writeJson(this.directory, START_MARKER, { startedAt: Date.now() });

    this.writers = [];
    this.pool?.terminate();
    this.pool = new WriterPool();
    for (let index = 0; index < stems.length; index++) {
      const channels: ByteWriter[] = [];
      for (const channel of [0, 1] as const) {
        channels.push(await this.pool.open(this.directory, this.fileName(index, channel), 0));
      }
      this.writers.push(channels);
    }
  }

  async write(
    stemIndex: number,
    offset: number,
    left: Float32Array,
    right: Float32Array,
  ): Promise<void> {
    if (this.memory) return this.memory.write(stemIndex, offset, left, right);
    const target = this.writers[stemIndex];
    if (!target) throw new Error(`No such stem index: ${stemIndex}.`);

    const usable = Math.min(left.length, this.lengthSamples - offset);
    if (usable <= 0) return;

    const l = usable === left.length ? left : left.subarray(0, usable);
    const r = usable === right.length ? right : right.subarray(0, usable);

    try {
      await target[0].write(new Uint8Array(l.buffer, l.byteOffset, l.byteLength));
      await target[1].write(new Uint8Array(r.buffer, r.byteOffset, r.byteLength));
    } catch (error) {
      if (!isOpfsWriteError(error)) throw error;
      const memory = await this.spillToMemory();
      return memory.write(stemIndex, offset, left, right);
    }
    this.stats[stemIndex].observe(offset, left, right, usable);
    this.written[stemIndex] += usable;
  }

  /** False once the run had to move to memory; such a run is not saved. */
  get persisted(): boolean {
    return this.memory === null;
  }

  private async spillToMemory(): Promise<MemoryStemSink> {
    const durable: number[][] = [];
    for (const channels of this.writers) {
      const row: number[] = [];
      for (const writer of channels) {
        await writer.abandon().catch(() => undefined);
        row.push(writer.durablePosition);
      }
      durable.push(row);
    }
    this.writers = [];
    this.releasePool();

    const memory = new MemoryStemSink();
    await memory.begin(this.stems, this.lengthSamples, this.sampleRate);
    for (let index = 0; index < this.stems.length; index++) {
      const samples = this.written[index] ?? 0;
      if (samples === 0) continue;
      const left = await this.recover(index, 0, samples, durable[index]?.[0] ?? 0);
      const right = await this.recover(index, 1, samples, durable[index]?.[1] ?? 0);
      await memory.write(index, 0, left, right);
    }

    this.memory = memory;
    this.finished = true;
    await removeDirectory(this.directory);
    return memory;
  }

  /**
   * Read back what storage still vouches for, or refuse. Copying a short or
   * zero-filled prefix into memory would hand back stems whose openings had
   * silently turned to silence, which is worse than a clear failure.
   */
  private async recover(
    stemIndex: number,
    channel: 0 | 1,
    samples: number,
    durableBytes: number,
  ): Promise<Float32Array> {
    const bytes = samples * BYTES_PER_SAMPLE;
    const unrecoverable = (): OpfsWriteError =>
      new OpfsWriteError(UNRECOVERABLE_MESSAGE, Math.min(durableBytes, bytes));
    if (durableBytes < bytes) throw unrecoverable();
    const handle = await resolveFile(this.directory, this.fileName(stemIndex, channel), false);
    if (!handle) throw unrecoverable();
    const prefix = await readPrefix(handle, bytes).catch(() => {
      throw unrecoverable();
    });
    return new Float32Array(prefix.buffer, prefix.byteOffset, samples);
  }

  private releasePool(): void {
    this.pool?.terminate();
    this.pool = null;
  }

  async finish(): Promise<readonly StemResult[]> {
    if (this.memory) return this.memory.finish();
    if (this.restored) return this.restored;

    if (!this.finished) {
      for (const channels of this.writers) {
        for (const writer of channels) await writer.close();
      }
      this.writers = [];
      this.releasePool();
      this.finished = true;
    }

    const results = this.stems.map((id, index) =>
      this.stats[index].summarise(id, index, this.lengthSamples, this.sampleRate),
    );

    // Written last, and only once every stem file is closed. Its presence is
    // what makes a directory a *finished* session rather than the wreckage of
    // an interrupted one, so nothing offers to restore a half-written run.
    await this.persistManifest(results);

    return results;
  }

  private async persistManifest(results: readonly StemResult[]): Promise<void> {
    let sourceAudio: SourceAudio | undefined;
    try {
      sourceAudio = await this.persistSourceAudio();
    } catch {
      // A source copy is an enhancement; the completed stem archive remains valid.
    }

    try {
      for (const result of results) {
        const handle = await resolveFile(this.directory, this.peaksName(result.id), true);
        if (!handle) return;
        const writer = await OpfsWriter.open(handle, 0);
        const { min, max } = result.peaks;
        await writer.write(new Uint8Array(min.buffer, min.byteOffset, min.byteLength));
        await writer.write(new Uint8Array(max.buffer, max.byteOffset, max.byteLength));
        await writer.close();
      }

      await writeJson(this.directory, MANIFEST_NAME, {
        version: 1,
        sessionId: this.sessionId,
        stems: this.stems,
        lengthSamples: this.lengthSamples,
        sampleRate: this.sampleRate,
        createdAt: Date.now(),
        sourceName: this.sourceName,
        ...(sourceAudio ? { sourceAudio } : {}),
        summaries: results.map((result) => ({
          id: result.id,
          index: result.index,
          peakAmplitude: result.peakAmplitude,
          rms: result.rms,
          silent: result.silent,
        })),
      } satisfies SessionManifest);
    } catch {
      // Persistence is a convenience on top of a completed separation. If the
      // quota is exhausted or the directory vanishes, the stems the caller is
      // holding are still perfectly good; only the reload shortcut is lost.
    }
  }

  private async persistSourceAudio(): Promise<SourceAudio | undefined> {
    if (!this.sourceFile) return undefined;
    const handle = await resolveFile(this.directory, SOURCE_AUDIO_NAME, true);
    if (!handle) return undefined;

    const writer = await handle.createWritable();
    try {
      const reader = this.sourceFile.stream().getReader();
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        if (next.value) await writer.write(next.value);
      }
    } finally {
      await writer.close();
    }

    return {
      name: this.sourceName,
      type: this.sourceFile.type,
      size: this.sourceFile.size,
    };
  }

  /**
   * Reopen a finished session from its manifest.
   *
   * The returned sink can `read` and `dispose` but not `begin` or `write` —
   * the separation it describes already happened.
   */
  static restore(manifest: SessionManifest): OpfsStemSink {
    const sink = new OpfsStemSink(manifest.sessionId, manifest.sourceName);
    sink.stems = manifest.stems;
    sink.lengthSamples = manifest.lengthSamples;
    sink.sampleRate = manifest.sampleRate;
    sink.finished = true;
    return sink;
  }

  /** Attach peak envelopes read back from disk, completing the restore. */
  applyRestoredResults(results: readonly StemResult[]): void {
    this.restored = results;
  }

  get id(): string {
    return this.sessionId;
  }

  async read(stemIndex: number, channel: 0 | 1): Promise<Float32Array> {
    if (this.memory) return this.memory.read(stemIndex, channel);
    const handle = await resolveFile(this.directory, this.fileName(stemIndex, channel), false);
    if (!handle) throw new Error(`Stem ${stemIndex} is no longer available in storage.`);

    const buffer = await (await handle.getFile()).arrayBuffer();
    return new Float32Array(buffer);
  }

  async readRange(
    stemIndex: number,
    channel: 0 | 1,
    start: number,
    end: number,
  ): Promise<Float32Array> {
    if (this.memory) return this.memory.readRange(stemIndex, channel, start, end);
    const handle = await resolveFile(this.directory, this.fileName(stemIndex, channel), false);
    if (!handle) throw new Error(`Stem ${stemIndex} is no longer available in storage.`);

    const file = await handle.getFile();
    // Truncated to whole samples: a partially-written tail would otherwise make
    // the Float32Array constructor throw on a byte length it cannot divide.
    const available = file.size - (file.size % BYTES_PER_SAMPLE);
    const from = Math.min(Math.max(0, Math.trunc(start)) * BYTES_PER_SAMPLE, available);
    const to = Math.min(Math.max(from, Math.trunc(end) * BYTES_PER_SAMPLE), available);

    if (to <= from) return new Float32Array(0);
    return new Float32Array(await file.slice(from, to).arrayBuffer());
  }

  async dispose(): Promise<void> {
    if (this.memory) {
      await this.memory.dispose();
      this.memory = null;
    }
    if (!this.finished) {
      for (const channels of this.writers) {
        for (const writer of channels) await writer.abandon().catch(() => undefined);
      }
      this.finished = true;
    }
    this.writers = [];
    this.releasePool();
    await removeDirectory(this.directory);
  }
}
