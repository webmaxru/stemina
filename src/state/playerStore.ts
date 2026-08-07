import { create } from 'zustand';
import type { StemId, StemResult, StemSink } from '@stemina/separator';
import { ReferencePlayer, StemPlayer } from '../audio/player';
import type { DecodedAudio } from '../audio/decode';

/**
 * Transport and mix state for the studio.
 *
 * Solo and mute are kept as separate sets rather than one tri-state per lane,
 * because that is how they behave on a desk: soloing something does not clear
 * the mutes, and dropping the solo restores exactly what was there before.
 */

interface PlayerState {
  readonly mode: 'mix' | 'original';
  readonly originalAvailable: boolean;
  readonly ready: boolean;
  readonly playing: boolean;
  readonly currentTime: number;
  readonly duration: number;
  readonly soloed: ReadonlySet<StemId>;
  readonly muted: ReadonlySet<StemId>;
  readonly gains: Readonly<Record<string, number>>;
  readonly masterGain: number;
  readonly loading: boolean;

  attach(stems: readonly StemResult[], sink: StemSink, original: DecodedAudio | null): void;
  detach(): void;
  setMode(mode: 'mix' | 'original'): Promise<void>;
  toggle(): Promise<void>;
  seek(seconds: number): Promise<void>;
  skip(seconds: number): Promise<void>;
  toggleSolo(id: StemId): void;
  toggleMute(id: StemId): void;
  setGain(id: StemId, value: number): void;
  setMasterGain(value: number): void;
  tick(): void;
}

let player: StemPlayer | null = null;
let reference: ReferencePlayer | null = null;
let raf = 0;

/** A lane is audible when nothing is soloed and it is not muted. */
function audible(id: StemId, soloed: ReadonlySet<StemId>, muted: ReadonlySet<StemId>): boolean {
  if (soloed.size > 0) return soloed.has(id);
  return !muted.has(id);
}

export const usePlayer = create<PlayerState>((set, get) => {
  const applyMix = (soloed: ReadonlySet<StemId>, muted: ReadonlySet<StemId>): void => {
    if (!player) return;
    const { gains } = get();
    for (const id of Object.keys(gains) as StemId[]) {
      player.setStemGain(id, audible(id, soloed, muted) ? (gains[id] ?? 1) : 0);
    }
  };

  const startClock = (): void => {
    cancelAnimationFrame(raf);
    const step = (): void => {
      const active = get().mode === 'original' ? reference : player;
      if (!active) return;
      set({ currentTime: active.currentTime, playing: active.isPlaying });
      if (active.isPlaying) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  };

  return {
    mode: 'mix',
    originalAvailable: false,
    ready: false,
    playing: false,
    currentTime: 0,
    duration: 0,
    soloed: new Set<StemId>(),
    muted: new Set<StemId>(),
    gains: {},
    masterGain: 1,
    loading: false,

    attach(stems, sink, original) {
      void player?.dispose();
      void reference?.dispose();
      player = new StemPlayer(stems, sink);
      reference = original ? new ReferencePlayer(original.left, original.right, 44100) : null;
      player.onEnded = () => set({ playing: false, currentTime: player?.duration ?? 0 });
      if (reference)
        reference.onEnded = () => set({ playing: false, currentTime: reference?.duration ?? 0 });

      set({
        mode: 'mix',
        originalAvailable: reference !== null,
        ready: true,
        playing: false,
        currentTime: 0,
        duration: player.duration,
        soloed: new Set(),
        muted: new Set(),
        gains: Object.fromEntries(stems.map((stem) => [stem.id, 1])),
        masterGain: 1,
      });
    },

    detach() {
      cancelAnimationFrame(raf);
      void player?.dispose();
      void reference?.dispose();
      player = null;
      reference = null;
      set({
        ready: false,
        playing: false,
        currentTime: 0,
        duration: 0,
        loading: false,
        mode: 'mix',
        originalAvailable: false,
      });
    },

    async setMode(mode) {
      if (mode === get().mode || !reference || !player) return;
      const wasPlaying = get().playing;
      const position = get().currentTime;
      player.pause();
      reference.pause();
      set({
        mode,
        duration: mode === 'original' ? reference.duration : player.duration,
        currentTime: Math.min(position, mode === 'original' ? reference.duration : player.duration),
        playing: false,
      });
      if (wasPlaying) {
        set({ loading: true });
        try {
          await (mode === 'original' ? reference : player).play(get().currentTime);
          applyMix(get().soloed, get().muted);
          set({ playing: true });
          startClock();
        } finally {
          set({ loading: false });
        }
      }
    },

    async toggle() {
      const active = get().mode === 'original' ? reference : player;
      if (!active) return;
      if (active.isPlaying) {
        active.pause();
        cancelAnimationFrame(raf);
        set({ playing: false, currentTime: active.currentTime });
        return;
      }

      // The first play reads every stem back from storage, which for a long
      // track is not instant. Say so rather than appearing to ignore the click.
      set({ loading: true });
      try {
        await active.play();
        applyMix(get().soloed, get().muted);
        active.setMasterGain(get().masterGain);
        set({ playing: true });
        startClock();
      } finally {
        set({ loading: false });
      }
    },

    async seek(seconds) {
      const active = get().mode === 'original' ? reference : player;
      if (!active) return;
      await active.seek(seconds);
      set({ currentTime: active.currentTime, playing: active.isPlaying });
      if (active.isPlaying) startClock();
    },

    async skip(seconds) {
      await get().seek(get().currentTime + seconds);
    },

    toggleSolo(id) {
      const soloed = new Set(get().soloed);
      if (soloed.has(id)) soloed.delete(id);
      else soloed.add(id);
      set({ soloed });
      applyMix(soloed, get().muted);
    },

    toggleMute(id) {
      const muted = new Set(get().muted);
      if (muted.has(id)) muted.delete(id);
      else muted.add(id);
      set({ muted });
      applyMix(get().soloed, muted);
    },

    setGain(id, value) {
      const gains = { ...get().gains, [id]: value };
      set({ gains });
      if (audible(id, get().soloed, get().muted)) player?.setStemGain(id, value);
    },

    setMasterGain(value) {
      set({ masterGain: value });
      player?.setMasterGain(value);
      reference?.setMasterGain(value);
    },

    tick() {
      if (player) set({ currentTime: player.currentTime });
    },
  };
});

export { audible };
