import type { StemId } from '../contract';
import { StemStatistics, type StemResult, type StemSink } from './stemSink';

/**
 * Holds every stem in memory.
 *
 * The straightforward choice, and the right one for short clips: no I/O, no
 * serialisation, and playback can hand the buffers to Web Audio directly. It
 * is chosen only when the whole result comfortably fits, because the cost
 * scales with track length at roughly 2 MB per stem per second.
 */
export class MemoryStemSink implements StemSink {
  private stems: readonly StemId[] = [];
  private channels: Float32Array[][] = [];
  private stats: StemStatistics[] = [];
  private lengthSamples = 0;
  private sampleRate = 44100;

  /** Bytes this sink would need for the given job. */
  static estimateBytes(stemCount: number, lengthSamples: number): number {
    return stemCount * 2 * lengthSamples * Float32Array.BYTES_PER_ELEMENT;
  }

  async begin(stems: readonly StemId[], lengthSamples: number, sampleRate: number): Promise<void> {
    this.stems = stems;
    this.lengthSamples = lengthSamples;
    this.sampleRate = sampleRate;
    this.channels = stems.map(() => [new Float32Array(lengthSamples), new Float32Array(lengthSamples)]);
    this.stats = stems.map(() => new StemStatistics(lengthSamples));
  }

  async write(
    stemIndex: number,
    offset: number,
    left: Float32Array,
    right: Float32Array,
  ): Promise<void> {
    const target = this.channels[stemIndex];
    if (!target) throw new Error(`No such stem index: ${stemIndex}.`);

    const usable = Math.min(left.length, this.lengthSamples - offset);
    if (usable <= 0) return;

    target[0].set(usable === left.length ? left : left.subarray(0, usable), offset);
    target[1].set(usable === right.length ? right : right.subarray(0, usable), offset);
    this.stats[stemIndex].observe(offset, left, right, usable);
  }

  async finish(): Promise<readonly StemResult[]> {
    return this.stems.map((id, index) =>
      this.stats[index].summarise(id, index, this.lengthSamples, this.sampleRate),
    );
  }

  async read(stemIndex: number, channel: 0 | 1): Promise<Float32Array> {
    const target = this.channels[stemIndex];
    if (!target) throw new Error(`No such stem index: ${stemIndex}.`);
    return target[channel];
  }

  async readRange(
    stemIndex: number,
    channel: 0 | 1,
    start: number,
    end: number,
  ): Promise<Float32Array> {
    const target = this.channels[stemIndex];
    if (!target) throw new Error(`No such stem index: ${stemIndex}.`);

    const from = Math.max(0, Math.min(Math.trunc(start), this.lengthSamples));
    const to = Math.max(from, Math.min(Math.trunc(end), this.lengthSamples));
    // A copy, not a subarray: the caller is allowed to fade its own edges, and
    // a view would apply that taper to the stem itself.
    return target[channel].slice(from, to);
  }

  async dispose(): Promise<void> {
    this.channels = [];
    this.stats = [];
  }
}
