import type { StemId, StemResult, StemSink } from '@stemina/separator';

/**
 * Synchronised playback of separated stems.
 *
 * Six stems share one clock. Rather than start six sources and hope they stay
 * aligned, every stem is scheduled against the same `AudioContext` start time,
 * so the mix is sample-accurate however many times it is paused and resumed.
 *
 * Buffers are pulled from the sink lazily and only once. A stem nobody unmutes
 * is never read off disk, which matters when a long track's stems live in the
 * origin private file system and each one is tens of megabytes.
 */

export interface StemChannel {
  readonly id: StemId;
  readonly index: number;
  gain: GainNode;
  buffer: AudioBuffer | null;
  source: AudioBufferSourceNode | null;
  loading: boolean;
}

export class StemPlayer {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly channels = new Map<StemId, StemChannel>();
  private readonly sink: StemSink;
  private readonly stems: readonly StemResult[];

  private startedAt = 0;
  private offset = 0;
  private playing = false;

  readonly duration: number;
  readonly sampleRate: number;

  /** Called when playback reaches the end on its own. */
  onEnded: (() => void) | null = null;

  constructor(stems: readonly StemResult[], sink: StemSink) {
    this.stems = stems;
    this.sink = sink;
    const first = stems[0];
    this.sampleRate = first?.sampleRate ?? 44100;
    this.duration = first ? first.lengthSamples / first.sampleRate : 0;
  }

  /**
   * Create the audio graph.
   *
   * Deferred until the first play, because browsers only allow an
   * `AudioContext` to start inside a gesture and creating one earlier just
   * produces a suspended context and a console warning.
   */
  private ensureContext(): AudioContext {
    if (this.context) return this.context;

    const context = new AudioContext({ sampleRate: this.sampleRate });
    const master = context.createGain();
    master.gain.value = 1;
    master.connect(context.destination);

    for (const stem of this.stems) {
      const gain = context.createGain();
      gain.gain.value = 1;
      gain.connect(master);
      this.channels.set(stem.id, {
        id: stem.id,
        index: stem.index,
        gain,
        buffer: null,
        source: null,
        loading: false,
      });
    }

    this.context = context;
    this.master = master;
    return context;
  }

  /** Pull one stem's audio into memory. Safe to call repeatedly. */
  async load(id: StemId): Promise<void> {
    const context = this.ensureContext();
    const channel = this.channels.get(id);
    if (!channel || channel.buffer || channel.loading) return;

    channel.loading = true;
    try {
      const [left, right] = await Promise.all([
        this.sink.read(channel.index, 0),
        this.sink.read(channel.index, 1),
      ]);

      const buffer = context.createBuffer(2, left.length, this.sampleRate);
      // `set` rather than `copyToChannel`, which insists on a buffer backed by
      // a plain ArrayBuffer; the sink makes no such promise in its type.
      buffer.getChannelData(0).set(left);
      buffer.getChannelData(1).set(right);
      channel.buffer = buffer;
    } finally {
      channel.loading = false;
    }
  }

  async loadAll(): Promise<void> {
    await Promise.all(this.stems.map((stem) => this.load(stem.id)));
  }

  get currentTime(): number {
    if (!this.playing || !this.context) return this.offset;
    return Math.min(this.duration, this.offset + (this.context.currentTime - this.startedAt));
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  async play(from?: number): Promise<void> {
    const context = this.ensureContext();
    if (context.state === 'suspended') await context.resume();

    this.stop(false);
    await this.loadAll();

    this.offset = Math.max(0, Math.min(this.duration, from ?? this.offset));
    if (this.offset >= this.duration) this.offset = 0;

    const startTime = context.currentTime + 0.02;
    this.startedAt = startTime;
    this.playing = true;

    let ender: AudioBufferSourceNode | null = null;
    for (const channel of this.channels.values()) {
      if (!channel.buffer) continue;
      const source = context.createBufferSource();
      source.buffer = channel.buffer;
      source.connect(channel.gain);
      source.start(startTime, this.offset);
      channel.source = source;
      ender ??= source;
    }

    // One source drives the end-of-playback callback; they all finish together.
    if (ender) {
      ender.onended = () => {
        if (this.playing) {
          this.playing = false;
          this.offset = this.duration;
          this.onEnded?.();
        }
      };
    }
  }

  pause(): void {
    if (!this.playing) return;
    this.offset = this.currentTime;
    this.stop(false);
  }

  /** Move the playhead, resuming if it was already running. */
  async seek(seconds: number): Promise<void> {
    const clamped = Math.max(0, Math.min(this.duration, seconds));
    if (this.playing) {
      await this.play(clamped);
    } else {
      this.offset = clamped;
    }
  }

  setStemGain(id: StemId, value: number): void {
    const channel = this.channels.get(id);
    if (!channel || !this.context) return;
    // A short ramp instead of a step, because an abrupt gain change on a live
    // signal is audible as a click.
    channel.gain.gain.setTargetAtTime(value, this.context.currentTime, 0.01);
  }

  setMasterGain(value: number): void {
    if (!this.master || !this.context) return;
    this.master.gain.setTargetAtTime(value, this.context.currentTime, 0.01);
  }

  private stop(resetOffset: boolean): void {
    for (const channel of this.channels.values()) {
      if (channel.source) {
        channel.source.onended = null;
        try {
          channel.source.stop();
        } catch {
          // Already stopped; nothing to undo.
        }
        channel.source.disconnect();
        channel.source = null;
      }
    }
    this.playing = false;
    if (resetOffset) this.offset = 0;
  }

  async dispose(): Promise<void> {
    this.stop(true);
    this.channels.clear();
    await this.context?.close();
    this.context = null;
    this.master = null;
  }
}

/** Playback of the decoded original track kept with a saved session. */
export class ReferencePlayer {
  private context: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private buffer: AudioBuffer | null = null;
  private master: GainNode | null = null;
  private startedAt = 0;
  private offset = 0;
  private playing = false;

  readonly duration: number;
  readonly sampleRate: number;
  onEnded: (() => void) | null = null;

  constructor(
    private readonly left: Float32Array,
    private readonly right: Float32Array,
    sampleRate: number,
  ) {
    this.sampleRate = sampleRate;
    this.duration = Math.min(left.length, right.length) / sampleRate;
  }

  private ensureContext(): AudioContext {
    if (this.context) return this.context;
    const context = new AudioContext({ sampleRate: this.sampleRate });
    const master = context.createGain();
    master.gain.value = 1;
    master.connect(context.destination);
    this.master = master;
    this.context = context;
    this.buffer = context.createBuffer(2, this.left.length, this.sampleRate);
    this.buffer.getChannelData(0).set(this.left);
    this.buffer.getChannelData(1).set(this.right);
    return context;
  }

  get currentTime(): number {
    if (!this.playing || !this.context) return this.offset;
    return Math.min(this.duration, this.offset + (this.context.currentTime - this.startedAt));
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  async play(from?: number): Promise<void> {
    const context = this.ensureContext();
    if (context.state === 'suspended') await context.resume();
    this.stop(false);
    this.offset = Math.max(0, Math.min(this.duration, from ?? this.offset));
    if (this.offset >= this.duration) this.offset = 0;

    const source = context.createBufferSource();
    source.buffer = this.buffer;
    const master = this.master;
    if (!master) return;
    source.connect(master);
    const startTime = context.currentTime + 0.02;
    this.startedAt = startTime;
    this.playing = true;
    this.source = source;
    source.onended = () => {
      if (this.source !== source) return;
      this.source = null;
      this.playing = false;
      this.offset = this.duration;
      this.onEnded?.();
    };
    source.start(startTime, this.offset);
  }

  pause(): void {
    if (!this.playing) return;
    this.offset = this.currentTime;
    this.stop(false);
  }

  async seek(seconds: number): Promise<void> {
    const clamped = Math.max(0, Math.min(this.duration, seconds));
    if (this.playing) await this.play(clamped);
    else this.offset = clamped;
  }

  setMasterGain(value: number): void {
    if (this.master && this.context) {
      this.master.gain.setTargetAtTime(value, this.context.currentTime, 0.01);
    }
  }

  private stop(resetOffset: boolean): void {
    const source = this.source;
    this.source = null;
    this.playing = false;
    if (source) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
      source.disconnect();
    }
    if (resetOffset) this.offset = 0;
  }

  async dispose(): Promise<void> {
    this.stop(true);
    this.buffer = null;
    await this.context?.close();
    this.context = null;
    this.master = null;
  }
}
