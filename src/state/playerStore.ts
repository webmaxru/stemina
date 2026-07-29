import { create } from 'zustand';
import type { StemId, StemResult, StemSink } from '@stemina/separator';
import { StemPlayer } from '../audio/player';

/**
 * Transport and mix state for the studio.
 *
 * Solo and mute are kept as separate sets rather than one tri-state per lane,
 * because that is how they behave on a desk: soloing something does not clear
 * the mutes, and dropping the solo restores exactly what was there before.
 */

interface PlayerState {
  readonly ready: boolean;
  readonly playing: boolean;
  readonly currentTime: number;
  readonly duration: number;
  readonly soloed: ReadonlySet<StemId>;
  readonly muted: ReadonlySet<StemId>;
  readonly gains: Readonly<Record<string, number>>;
  readonly masterGain: number;
  readonly loading: boolean;

  attach(stems: readonly StemResult[], sink: StemSink): void;
  detach(): void;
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
      if (!player) return;
      set({ currentTime: player.currentTime, playing: player.isPlaying });
      if (player.isPlaying) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  };

  return {
    ready: false,
    playing: false,
    currentTime: 0,
    duration: 0,
    soloed: new Set<StemId>(),
    muted: new Set<StemId>(),
    gains: {},
    masterGain: 1,
    loading: false,

    attach(stems, sink) {
      void player?.dispose();
      player = new StemPlayer(stems, sink);
      player.onEnded = () => set({ playing: false, currentTime: player?.duration ?? 0 });

      set({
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
      player = null;
      set({ ready: false, playing: false, currentTime: 0, duration: 0, loading: false });
    },

    async toggle() {
      if (!player) return;
      if (player.isPlaying) {
        player.pause();
        cancelAnimationFrame(raf);
        set({ playing: false, currentTime: player.currentTime });
        return;
      }

      // The first play reads every stem back from storage, which for a long
      // track is not instant. Say so rather than appearing to ignore the click.
      set({ loading: true });
      try {
        await player.play();
        applyMix(get().soloed, get().muted);
        player.setMasterGain(get().masterGain);
        set({ playing: true });
        startClock();
      } finally {
        set({ loading: false });
      }
    },

    async seek(seconds) {
      if (!player) return;
      await player.seek(seconds);
      set({ currentTime: player.currentTime, playing: player.isPlaying });
      if (player.isPlaying) startClock();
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
    },

    tick() {
      if (player) set({ currentTime: player.currentTime });
    },
  };
});

export { audible };
