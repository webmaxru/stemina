import { useEffect, useRef } from 'react';
import { resamplePeaks, type PeakData } from './peaks';

/**
 * Waveform drawing.
 *
 * One column per device pixel, drawn from a precomputed min/max envelope, so a
 * five-minute track repaints in well under a millisecond and a resize costs a
 * single pass over a few thousand buckets rather than thirteen million samples.
 *
 * The shape is drawn as a solid body rather than a mirrored outline: at lane
 * height it reads more clearly, and it keeps six stacked lanes from turning
 * into a hedge of hairlines.
 */

export interface WaveformProps {
  readonly peaks: PeakData;
  readonly color: string;
  readonly height?: number;
  /** Playhead position, 0 to 1. Negative hides it. */
  readonly playhead?: number;
  readonly dimmed?: boolean;
  readonly beatSamples?: readonly number[];
  readonly markerStride?: number;
  readonly className?: string;
  readonly onScrub?: (fraction: number) => void;
  readonly label?: string;
}

export function Waveform({
  peaks,
  color,
  height = 64,
  playhead = -1,
  dimmed = false,
  beatSamples = [],
  markerStride = 4,
  className,
  onScrub,
  label,
}: WaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const state = useRef({ peaks, color, playhead, dimmed, beatSamples, markerStride });

  // Written in an effect, not during render: the draw loop reads this through a
  // ref so playhead updates never re-render the tree.
  useEffect(() => {
    state.current = { peaks, color, playhead, dimmed, beatSamples, markerStride };
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext('2d');
    if (!context) return;

    let frame = 0;
    let columns: Float32Array = new Float32Array(0);
    let lastWidth = -1;
    let lastPeaks: PeakData | null = null;

    const draw = (): void => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));

      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      context.setTransform(dpr, 0, 0, dpr, 0, 0);

      const current = state.current;
      // The envelope is only recomputed when the width or the data changes,
      // not on every animation frame that moves the playhead.
      if (w !== lastWidth || current.peaks !== lastPeaks) {
        columns = resamplePeaks(current.peaks, w);
        lastWidth = w;
        lastPeaks = current.peaks;
      }

      context.clearRect(0, 0, w, h);

      const mid = h / 2;
      const scale = h / 2;
      const alpha = current.dimmed ? 0.28 : 1;

      context.fillStyle = `rgba(${current.color}, ${0.9 * alpha})`;
      for (let c = 0; c < w; c++) {
        const min = columns[c * 2] ?? 0;
        const max = columns[c * 2 + 1] ?? 0;
        const top = mid - max * scale;
        const bottom = mid - min * scale;
        context.fillRect(c, top, 1, Math.max(1, bottom - top));
      }

      // A hairline at zero keeps quiet passages legible instead of blank.
      context.fillStyle = `rgba(${current.color}, ${0.3 * alpha})`;
      context.fillRect(0, mid, w, 1);

      const beatLine = getComputedStyle(document.documentElement)
        .getPropertyValue('--beat-line')
        .trim();
      const playhead = getComputedStyle(document.documentElement)
        .getPropertyValue('--playhead')
        .trim();
      for (let index = 0; index < current.beatSamples.length; index += current.markerStride) {
        const x = Math.round((current.beatSamples[index] / current.peaks.lengthSamples) * w) + 0.5;
        if (x >= 0 && x <= w) {
          context.globalAlpha = current.dimmed ? 0.5 : 1;
          context.fillStyle = beatLine || 'rgba(237, 230, 218, 0.16)';
          context.fillRect(x, 0, 1, h);
          context.globalAlpha = 1;
        }
      }

      if (current.playhead >= 0) {
        const x = Math.round(current.playhead * w) + 0.5;
        context.fillStyle = playhead || 'rgba(237, 230, 218, 0.9)';
        context.fillRect(x, 0, 1, h);
      }

      frame = requestAnimationFrame(draw);
    };

    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);

  const scrub = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!onScrub) return;
    const rect = event.currentTarget.getBoundingClientRect();
    onScrub(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)));
  };

  return (
    <canvas
      ref={canvasRef}
      className={className}
      style={{ display: 'block', width: '100%', height, cursor: onScrub ? 'pointer' : 'default' }}
      onPointerDown={onScrub ? scrub : undefined}
      role={onScrub ? 'slider' : 'img'}
      aria-label={label ?? 'Waveform'}
      aria-valuemin={onScrub ? 0 : undefined}
      aria-valuemax={onScrub ? 100 : undefined}
      aria-valuenow={onScrub ? Math.round(Math.max(0, playhead) * 100) : undefined}
      tabIndex={onScrub ? 0 : undefined}
    />
  );
}
