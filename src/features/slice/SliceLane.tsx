import { useEffect, useRef } from 'react';
import { regionLength, type Region, type StemResult } from '@stemina/separator';

/**
 * One stem, drawn at whatever magnification the bench is set to.
 *
 * Two sources of shape, chosen by how far in the view is zoomed. The envelope
 * computed during separation is a min/max pair every 512 samples, which is
 * plenty while a whole song fits on screen and useless once a single bar does —
 * at that point it draws a staircase. So past the crossover the lane is drawn
 * from the samples themselves, read back for the visible window only.
 *
 * Both paths take the minimum and maximum across the two channels rather than
 * their average, matching what the engine stored, so the shape does not change
 * character as the crossover is passed.
 */

export interface LaneSamples {
  readonly left: Float32Array;
  readonly right: Float32Array;
  /** Sample index that `left[0]` corresponds to. */
  readonly start: number;
}

export interface SliceLaneProps {
  readonly stem: StemResult;
  readonly view: Region;
  readonly samples: LaneSamples | null;
  /** Comma-separated RGB, for canvas fills. */
  readonly color: string;
  readonly height: number;
  readonly armed: boolean;
  /** Drawn only on the armed lane, because only that stem gets cut. */
  readonly selection: Region | null;
  readonly fadeSamples: number;
  readonly label: string;
}

/** Grid lines, in dBFS. Enough to judge level, few enough to stay quiet. */
const DB_LINES = [-6, -12, -24];

const BONE_FAINT = '117, 108, 98';
const LIVE = '255, 77, 20';

function columnsFromEnvelope(stem: StemResult, view: Region, width: number): Float32Array {
  const out = new Float32Array(width * 2);
  const bucketSamples = stem.peaks.bucketSamples || 512;
  const span = regionLength(view);
  if (span <= 0 || width <= 0) return out;

  const buckets = stem.peaks.min.length;

  for (let c = 0; c < width; c++) {
    const from = view.start + (c * span) / width;
    const to = view.start + ((c + 1) * span) / width;
    const firstBucket = Math.max(0, Math.floor(from / bucketSamples));
    const lastBucket = Math.min(buckets - 1, Math.floor((to - 1) / bucketSamples));

    let min = 0;
    let max = 0;
    for (let b = firstBucket; b <= lastBucket; b++) {
      const low = stem.peaks.min[b];
      const high = stem.peaks.max[b];
      if (low < min) min = low;
      if (high > max) max = high;
    }

    out[c * 2] = min;
    out[c * 2 + 1] = max;
  }

  return out;
}

function columnsFromSamples(data: LaneSamples, view: Region, width: number): Float32Array {
  const out = new Float32Array(width * 2);
  const length = Math.min(data.left.length, data.right.length);
  const span = regionLength(view);
  if (span <= 0 || width <= 0 || length === 0) return out;

  for (let c = 0; c < width; c++) {
    const from = Math.max(0, Math.floor(view.start + (c * span) / width) - data.start);
    const to = Math.min(
      length,
      Math.max(from + 1, Math.floor(view.start + ((c + 1) * span) / width) - data.start),
    );

    let min = 0;
    let max = 0;
    for (let i = from; i < to; i++) {
      const l = data.left[i];
      const r = data.right[i];
      const low = l < r ? l : r;
      const high = l < r ? r : l;
      if (low < min) min = low;
      if (high > max) max = high;
    }

    out[c * 2] = min;
    out[c * 2 + 1] = max;
  }

  return out;
}

export function SliceLane({
  stem,
  view,
  samples,
  color,
  height,
  armed,
  selection,
  fadeSamples,
  label,
}: SliceLaneProps) {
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
      // Height comes from the prop, not from layout. Arming a lane changes it,
      // and reading it back can catch the box mid-reflow — which leaves the
      // backing store at the old size and the drawing squashed inside it.
      const h = Math.max(1, Math.round(height));

      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, w, h);

      const mid = h / 2;
      const scale = h / 2 - 1;
      const span = regionLength(view);
      const toX = (sample: number): number => ((sample - view.start) / span) * w;

      // Level grid. Only on the lane being cut — six stems' worth of dB rules
      // would be a cage, and the other lanes are here for context, not measure.
      if (armed) {
        context.font = '9px ui-monospace, monospace';
        context.textBaseline = 'middle';
        for (const db of DB_LINES) {
          const amplitude = Math.pow(10, db / 20);
          for (const sign of [-1, 1]) {
            const y = Math.round(mid - sign * amplitude * scale) + 0.5;
            context.fillStyle = `rgba(${BONE_FAINT}, 0.18)`;
            context.fillRect(0, y, w, 1);
          }
          context.fillStyle = `rgba(${BONE_FAINT}, 0.55)`;
          context.fillText(`${db}`, 3, mid - amplitude * scale + 6);
        }
      }

      const columns =
        samples && samples.left.length > 0
          ? columnsFromSamples(samples, view, w)
          : columnsFromEnvelope(stem, view, w);

      const inside = selection ? { from: toX(selection.start), to: toX(selection.end) } : null;

      for (let c = 0; c < w; c++) {
        const lit = !inside || (c >= inside.from - 1 && c <= inside.to);
        context.fillStyle = `rgba(${color}, ${armed ? (lit ? 0.92 : 0.34) : lit ? 0.5 : 0.2})`;
        const min = columns[c * 2];
        const max = columns[c * 2 + 1];
        const top = mid - max * scale;
        const bottom = mid - min * scale;
        context.fillRect(c, top, 1, Math.max(1, bottom - top));
      }

      context.fillStyle = `rgba(${color}, ${armed ? 0.3 : 0.16})`;
      context.fillRect(0, Math.round(mid) + 0.5, w, 1);

      // The taper, drawn on the audio it applies to. This is the one thing on
      // screen that says what a cut will actually sound like: a boundary in the
      // middle of a waveform is a click, and the curve is what removes it.
      if (armed && selection && fadeSamples > 0) {
        const pxPerSample = w / span;
        const fadeWidth = fadeSamples * pxPerSample;
        if (fadeWidth >= 2.5) {
          context.strokeStyle = `rgba(${LIVE}, 0.85)`;
          context.lineWidth = 1;

          for (const edge of ['in', 'out'] as const) {
            const anchor = edge === 'in' ? toX(selection.start) : toX(selection.end);
            const direction = edge === 'in' ? 1 : -1;

            for (const sign of [-1, 1]) {
              context.beginPath();
              const steps = Math.max(8, Math.min(96, Math.round(fadeWidth)));
              for (let s = 0; s <= steps; s++) {
                const t = s / steps;
                const gain = 0.5 - 0.5 * Math.cos(Math.PI * t);
                const x = anchor + direction * t * fadeWidth;
                const y = mid - sign * gain * scale;
                if (s === 0) context.moveTo(x, y);
                else context.lineTo(x, y);
              }
              context.stroke();
            }
          }
        }
      }
    };

    paint();

    const observer = new ResizeObserver(paint);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [stem, view, samples, color, armed, selection, fadeSamples, height]);

  return (
    <canvas
      ref={canvasRef}
      style={{ display: 'block', width: '100%', height }}
      role="img"
      aria-label={label}
    />
  );
}
