import type { StemId } from '../contract';
import { OpfsWriter, removeDirectory, resolveFile } from '../cache/opfs';
import { StemStatistics, type StemResult, type StemSink } from './stemSink';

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
  private stems: readonly StemId[] = [];
  private writers: OpfsWriter[][] = [];
  private stats: StemStatistics[] = [];
  private lengthSamples = 0;
  private sampleRate = 44100;
  private finished = false;

  /**
   * @param sessionId a stable identifier for this job, so a reload can find
   *   the same files and so two tabs never write over one another.
   */
  constructor(sessionId: string) {
    this.directory = ['sessions', sessionId];
  }

  private fileName(stemIndex: number, channel: 0 | 1): string {
    return `${this.stems[stemIndex]}-${channel === 0 ? 'l' : 'r'}.f32`;
  }

  async begin(stems: readonly StemId[], lengthSamples: number, sampleRate: number): Promise<void> {
    this.stems = stems;
    this.lengthSamples = lengthSamples;
    this.sampleRate = sampleRate;
    this.stats = stems.map(() => new StemStatistics(lengthSamples));

    // Start from a clean directory: a half-written previous attempt with the
    // same id would otherwise leave stale audio past the new track's end.
    await removeDirectory(this.directory);

    this.writers = [];
    for (let index = 0; index < stems.length; index++) {
      const channels: OpfsWriter[] = [];
      for (const channel of [0, 1] as const) {
        const handle = await resolveFile(this.directory, this.fileName(index, channel), true);
        if (!handle) {
          throw new Error('Could not open the origin private file system for stem storage.');
        }
        channels.push(await OpfsWriter.open(handle, 0));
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
    const target = this.writers[stemIndex];
    if (!target) throw new Error(`No such stem index: ${stemIndex}.`);

    const usable = Math.min(left.length, this.lengthSamples - offset);
    if (usable <= 0) return;

    const l = usable === left.length ? left : left.subarray(0, usable);
    const r = usable === right.length ? right : right.subarray(0, usable);

    await target[0].write(new Uint8Array(l.buffer, l.byteOffset, l.byteLength));
    await target[1].write(new Uint8Array(r.buffer, r.byteOffset, r.byteLength));
    this.stats[stemIndex].observe(offset, left, right, usable);
  }

  async finish(): Promise<readonly StemResult[]> {
    if (!this.finished) {
      for (const channels of this.writers) {
        for (const writer of channels) await writer.close();
      }
      this.finished = true;
    }

    return this.stems.map((id, index) =>
      this.stats[index].summarise(id, index, this.lengthSamples, this.sampleRate),
    );
  }

  async read(stemIndex: number, channel: 0 | 1): Promise<Float32Array> {
    const handle = await resolveFile(this.directory, this.fileName(stemIndex, channel), false);
    if (!handle) throw new Error(`Stem ${stemIndex} is no longer available in storage.`);

    const buffer = await (await handle.getFile()).arrayBuffer();
    return new Float32Array(buffer);
  }

  async dispose(): Promise<void> {
    if (!this.finished) {
      for (const channels of this.writers) {
        for (const writer of channels) await writer.abandon().catch(() => undefined);
      }
      this.finished = true;
    }
    this.writers = [];
    await removeDirectory(this.directory);
  }
}
