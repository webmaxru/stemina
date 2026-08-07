import { useEffect, useRef } from 'react';
import { BAND_COUNT } from '@stemina/separator';
import styles from './BandLadder.module.css';

/**
 * The band ladder.
 *
 * BS-RoFormer works by splitting the spectrum into bands and reasoning across
 * them, so the ladder is the model's own view of the music rather than a
 * generic progress bar. Twenty-eight rungs, low frequency at the bottom, each
 * one lit by the energy the transform actually found in that band.
 *
 * It appears in three places and means something different in each: at rest it
 * is the mark on the front of the machine, during a run it is the progress
 * display, and in the studio it is the level meter. Same object throughout.
 *
 * Drawn on canvas and driven by a ref rather than React state, because a run
 * pushes a new frame several times a second for minutes at a time and none of
 * that should touch the reconciler.
 */

export type LadderState = 'idle' | 'running' | 'settled';

export interface BandLadderProps {
  /** Live band levels, 0 to 1, low frequency first. Null draws the resting profile. */
  readonly bands: Float32Array | null;
  readonly state?: LadderState;
  /** Fills the rungs from the bottom as a run proceeds, 0 to 1. */
  readonly progress?: number;
  readonly accent?: string;
  readonly height?: number | string;
  readonly label?: string;
}

/** A gentle shelf, so the mark at rest still reads as music rather than noise. */
const RESTING = Float32Array.from({ length: BAND_COUNT }, (_, i) => {
  const x = i / (BAND_COUNT - 1);
  return 0.24 + 0.5 * Math.exp(-6 * x) + 0.12 * Math.exp(-40 * (x - 0.45) ** 2);
});

/** How fast a rung falls back. Attack is instant; only the decay is smoothed. */
const DECAY = 0.14;

function cssColorToRgb(value: string): string {
  const hex = value.trim().replace(/^#/, '');
  if (/^[\da-f]{6}$/i.test(hex)) {
    return [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16)).join(', ');
  }
  return '237, 230, 218';
}

export function BandLadder({
  bands,
  state = 'idle',
  progress = 0,
  accent,
  height = '100%',
  label,
}: BandLadderProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const levels = useRef(new Float32Array(BAND_COUNT));
  const target = useRef<Float32Array>(RESTING);
  const frame = useRef(0);
  const view = useRef({ state, progress, accent: accent ?? '' });

  // Written in an effect, not during render: the animation loop reads these
  // through refs so a per-frame update never re-renders the tree.
  useEffect(() => {
    target.current = bands ?? RESTING;
    const resolvedAccent =
      accent ??
      cssColorToRgb(getComputedStyle(document.documentElement).getPropertyValue('--bone'));
    view.current = { state, progress, accent: resolvedAccent };
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const resize = (): void => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    const draw = (): void => {
      const rect = canvas.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      if (w <= 0 || h <= 0) {
        frame.current = requestAnimationFrame(draw);
        return;
      }

      const gap = Math.max(1, Math.min(3, h / BAND_COUNT / 4));
      const rung = (h - gap * (BAND_COUNT - 1)) / BAND_COUNT;
      const { state: s, progress: p, accent: rgb } = view.current;

      context.clearRect(0, 0, w, h);

      for (let i = 0; i < BAND_COUNT; i++) {
        const wanted = target.current[i] ?? 0;
        const current = levels.current[i] ?? 0;
        levels.current[i] = reduced
          ? wanted
          : wanted > current
            ? wanted
            : current + (wanted - current) * DECAY;

        // Low frequency at the bottom, the way every spectrum is drawn.
        const y = h - (i + 1) * rung - i * gap;
        const level = levels.current[i];

        // The unlit rung: a track the lit part runs along.
        context.fillStyle = `rgba(${rgb}, 0.07)`;
        context.fillRect(0, y, w, rung);

        // A run fills from the bottom, so the ladder doubles as the progress
        // readout without needing a separate bar next to it.
        const reached = s === 'running' ? i / BAND_COUNT <= p : true;
        const dim = s === 'idle' ? 0.34 : reached ? 1 : 0.18;
        const lit = Math.max(0.02, level) * w;

        context.fillStyle = `rgba(${rgb}, ${0.85 * dim})`;
        context.fillRect(0, y, lit, rung);

        if (s === 'running' && reached && level > 0.55) {
          context.fillStyle = `rgba(${rgb}, 0.35)`;
          context.fillRect(0, y, Math.min(w, lit * 1.12), rung);
        }
      }

      frame.current = requestAnimationFrame(draw);
    };

    frame.current = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(frame.current);
      observer.disconnect();
    };
  }, []);

  return (
    <div className={styles.wrap} style={{ height }}>
      <canvas ref={canvasRef} className={styles.ladder} aria-hidden="true" />
      {label !== undefined && <span className="visually-hidden">{label}</span>}
    </div>
  );
}
