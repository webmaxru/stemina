import { useEffect, useRef } from 'react';
import { regionLength, type Region, type StemResult } from '@stemina/separator';
import { formatDuration, formatFineTime } from '../../ui/format';

/**
 * The scale above the lanes.
 *
 * Its job is to answer "where am I" at every magnification, so the tick
 * interval is chosen from a fixed ladder of musically and clock-legible steps —
 * never a raw division of the view, which produces labels like 0:03.847.
 */

const STEPS = [
  0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600,
];

/** Minimum pixels between labels, so they never collide. */
const LABEL_SPACING = 78;

const BONE_FAINT = '117, 108, 98';
const RULE_BRIGHT = '61, 51, 42';

export interface TimeRulerProps {
  readonly view: Region;
  readonly sampleRate: number;
  readonly height?: number;
}

export function TimeRuler({ view, sampleRate, height = 22 }: TimeRulerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;

    const paint = (): void => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));

      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, w, h);

      const spanSamples = regionLength(view);
      if (spanSamples <= 0 || w <= 0) return;

      const spanSeconds = spanSamples / sampleRate;
      const pixelsPerSecond = w / spanSeconds;
      const step = STEPS.find((candidate) => candidate * pixelsPerSecond >= LABEL_SPACING) ?? 600;

      const fromSeconds = view.start / sampleRate;
      const first = Math.ceil(fromSeconds / step) * step;

      context.font = '10px ui-monospace, monospace';
      context.textBaseline = 'alphabetic';

      for (let t = first; t <= fromSeconds + spanSeconds; t += step) {
        const x = Math.round((t - fromSeconds) * pixelsPerSecond) + 0.5;
        context.fillStyle = `rgba(${RULE_BRIGHT}, 1)`;
        context.fillRect(x, h - 7, 1, 7);
        context.fillStyle = `rgba(${BONE_FAINT}, 1)`;
        // Sub-second steps need the milliseconds; whole seconds do not, and
        // printing 0:04.000 everywhere just makes the scale harder to read.
        context.fillText(step < 1 ? formatFineTime(t) : formatDuration(t), x + 4, h - 10);
      }

      context.fillStyle = `rgba(${RULE_BRIGHT}, 1)`;
      context.fillRect(0, h - 1, w, 1);
    };

    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [view, sampleRate, height]);

  return (
    <canvas
      ref={canvasRef}
      style={{ display: 'block', width: '100%', height }}
      aria-hidden="true"
    />
  );
}

export interface OverviewProps {
  readonly stem: StemResult;
  readonly view: Region;
  readonly selection: Region | null;
  readonly color: string;
  readonly height?: number;
}

/**
 * The whole track, with the bench window marked on it.
 *
 * Without this, zooming in is a trapdoor: the lanes show a second and a half of
 * audio and nothing says where that second and a half sits.
 */
export function Overview({ stem, view, selection, color, height = 34 }: OverviewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;

    const paint = (): void => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));

      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, w, h);

      const buckets = stem.peaks.min.length;
      const mid = h / 2;
      const scale = h / 2 - 1;

      context.fillStyle = `rgba(${color}, 0.45)`;
      for (let c = 0; c < w; c++) {
        const from = Math.floor((c * buckets) / w);
        const to = Math.max(from + 1, Math.floor(((c + 1) * buckets) / w));
        let min = 0;
        let max = 0;
        for (let b = from; b < to && b < buckets; b++) {
          if (stem.peaks.min[b] < min) min = stem.peaks.min[b];
          if (stem.peaks.max[b] > max) max = stem.peaks.max[b];
        }
        const top = mid - max * scale;
        context.fillRect(c, top, 1, Math.max(1, mid - min * scale - top));
      }

      const toX = (sample: number): number => (sample / Math.max(1, stem.lengthSamples)) * w;

      if (selection) {
        context.fillStyle = 'rgba(255, 77, 20, 0.5)';
        const from = toX(selection.start);
        context.fillRect(from, 0, Math.max(1, toX(selection.end) - from), h);
      }

      const windowFrom = toX(view.start);
      const windowWidth = Math.max(2, toX(view.end) - windowFrom);
      context.fillStyle = 'rgba(12, 10, 9, 0.55)';
      context.fillRect(0, 0, windowFrom, h);
      context.fillRect(windowFrom + windowWidth, 0, w - windowFrom - windowWidth, h);
      context.strokeStyle = 'rgba(237, 230, 218, 0.75)';
      context.lineWidth = 1;
      context.strokeRect(Math.round(windowFrom) + 0.5, 0.5, Math.round(windowWidth) - 1, h - 1);
    };

    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [stem, view, selection, color, height]);

  return (
    <canvas
      ref={canvasRef}
      style={{ display: 'block', width: '100%', height }}
      aria-hidden="true"
    />
  );
}
