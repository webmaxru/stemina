/**
 * Auditioning a cut.
 *
 * Deliberately separate from the studio's six-lane transport. That player
 * exists to keep stems locked to one clock; this one plays a single short
 * buffer, loops it, and gets out of the way. Sharing them would mean teaching
 * the transport about regions it has no other reason to know about.
 *
 * What plays here is the tapered slice itself, not a window onto the stem, so
 * the preview and the exported file are the same audio.
 */
export class ClipPlayer {
  private context: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private gain: GainNode | null = null;
  private buffer: AudioBuffer | null = null;
  private startedAt = 0;
  private playing = false;
  private looping = false;

  /** Fired when a non-looping clip reaches its end on its own. */
  onEnded: (() => void) | null = null;

  private ensureContext(sampleRate: number): AudioContext {
    if (this.context && this.context.sampleRate === sampleRate) return this.context;

    // A context locked to the stem's rate keeps the browser from resampling
    // every preview, which on a short percussive sample is audible.
    void this.context?.close();
    const context = new AudioContext({ sampleRate });
    const gain = context.createGain();
    gain.gain.value = 1;
    gain.connect(context.destination);

    this.context = context;
    this.gain = gain;
    return context;
  }

  async play(
    left: Float32Array,
    right: Float32Array,
    sampleRate: number,
    options: { readonly loop?: boolean; readonly gain?: number } = {},
  ): Promise<void> {
    const length = Math.min(left.length, right.length);
    if (length === 0) return;

    const context = this.ensureContext(sampleRate);
    if (context.state === 'suspended') await context.resume();

    this.stop();

    const buffer = context.createBuffer(2, length, sampleRate);
    buffer.getChannelData(0).set(left.subarray(0, length));
    buffer.getChannelData(1).set(right.subarray(0, length));

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = options.loop ?? false;
    if (this.gain) {
      this.gain.gain.value = options.gain ?? 1;
      source.connect(this.gain);
    }

    source.onended = () => {
      if (this.source !== source) return;
      this.playing = false;
      this.source = null;
      this.onEnded?.();
    };

    this.buffer = buffer;
    this.source = source;
    this.looping = source.loop;
    this.startedAt = context.currentTime;
    this.playing = true;
    source.start();
  }

  stop(): void {
    const source = this.source;
    this.source = null;
    this.playing = false;

    if (source) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already finished; nothing to undo.
      }
      source.disconnect();
    }
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get duration(): number {
    return this.buffer?.duration ?? 0;
  }

  /** Position inside the clip, wrapped when looping. */
  get currentTime(): number {
    if (!this.playing || !this.context || !this.buffer) return 0;
    const elapsed = this.context.currentTime - this.startedAt;
    if (this.looping && this.buffer.duration > 0) return elapsed % this.buffer.duration;
    return Math.min(this.buffer.duration, elapsed);
  }

  async dispose(): Promise<void> {
    this.stop();
    this.buffer = null;
    await this.context?.close();
    this.context = null;
    this.gain = null;
  }
}
