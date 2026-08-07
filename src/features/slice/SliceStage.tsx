import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PEAK_BUCKET_SAMPLES,
  regionLength,
  type Region,
  type StemResult,
} from '@stemina/separator';
import { useSession } from '../../state/sessionStore';
import { clipTime, MIN_REGION_SAMPLES, useSlice } from '../../state/sliceStore';
import { Button } from '../../ui/Button';
import { describeStem, STEM_RGB } from '../../ui/stems';
import { formatDecibels, formatFineTime } from '../../ui/format';
import { SliceLane, type LaneSamples } from './SliceLane';
import { Overview, TimeRuler } from './SliceScale';
import { SampleBin } from './SampleBin';
import styles from './SliceStage.module.css';

/**
 * The bench.
 *
 * Six lanes on one time axis, one of them armed. The armed lane is the one that
 * gets cut and the only one drawn at full height, with a level grid and the
 * fade curves on it; the other five stay small and quiet because their job is
 * to tell you *where* you are — the bar starts when the snare does, whichever
 * stem you are actually taking.
 *
 * A selection is a range in time rather than a range in a stem, so it survives
 * arming a different lane. That is what makes "take the bass under that vocal
 * line" a two-click operation.
 */

const ARMED_HEIGHT = 148;
const CONTEXT_HEIGHT = 40;

/** Pointer slop for grabbing an existing boundary rather than starting over. */
const GRAB_PIXELS = 7;

interface RawWindow {
  readonly view: Region;
  readonly lanes: readonly LaneSamples[];
}

export function SliceStage() {
  const stems = useSession((state) => state.stems);
  const sink = useSession((state) => state.sink);
  const bpm = useSession((state) => state.bpm);

  const syncTo = useSlice((state) => state.syncTo);
  const stemIndex = useSlice((state) => state.stemIndex);
  const view = useSlice((state) => state.view);
  const selection = useSlice((state) => state.selection);
  const fadeMs = useSlice((state) => state.fadeMs);
  const snap = useSlice((state) => state.snap);
  const snapToBeats = useSlice((state) => state.snapToBeats);
  const loop = useSlice((state) => state.loop);
  const previewing = useSlice((state) => state.previewing);
  const measured = useSlice((state) => state.measured);
  const busy = useSlice((state) => state.busy);
  const error = useSlice((state) => state.error);
  const samples = useSlice((state) => state.samples);

  const {
    chooseStem,
    zoom,
    zoomOut,
    zoomToSelection,
    select,
    commitSelection,
    setEdge,
    nudge,
    setFadeMs,
    setSnap,
    setSnapToBeats,
    setLoop,
    selectAll,
    cut,
    preview,
  } = useSlice.getState();

  const stackRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ readonly anchor: number } | null>(null);

  const [width, setWidth] = useState(0);
  const [raw, setRaw] = useState<RawWindow | null>(null);

  const sampleRate = stems[0]?.sampleRate ?? 44100;
  const lengthSamples = stems[0]?.lengthSamples ?? 0;
  const span = regionLength(view);
  const armed: StemResult | undefined = stems[stemIndex];
  const fadeSampleCount = Math.round((fadeMs / 1000) * sampleRate);

  useEffect(() => {
    if (stems.length > 0) syncTo(stems);
  }, [stems, syncTo]);

  useEffect(() => {
    const node = stackRef.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(node);
    setWidth(Math.round(node.getBoundingClientRect().width));
    return () => observer.disconnect();
  }, []);

  /**
   * Fetch the visible samples once the envelope stops being enough.
   *
   * Held back by a beat so that dragging the overview does not queue a read per
   * frame, and guarded so a read that lands after the view has moved on is
   * discarded rather than drawn.
   */
  useEffect(() => {
    if (!sink || width <= 0 || span <= 0) return;
    const detailed = span / width < PEAK_BUCKET_SAMPLES;

    let cancelled = false;
    const timer = setTimeout(() => {
      if (!detailed) {
        setRaw(null);
        return;
      }
      void (async () => {
        try {
          const lanes = await Promise.all(
            stems.map(async (stem) => {
              const [left, right] = await Promise.all([
                sink.readRange(stem.index, 0, view.start, view.end),
                sink.readRange(stem.index, 1, view.start, view.end),
              ]);
              return { left, right, start: view.start } satisfies LaneSamples;
            }),
          );
          if (!cancelled) setRaw({ view, lanes });
        } catch {
          // Falling back to the envelope is a visible loss of detail, not of
          // correctness, and the alternative is a blank lane.
          if (!cancelled) setRaw(null);
        }
      })();
    }, 70);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sink, stems, view, width, span]);

  const laneSamples = useMemo<readonly (LaneSamples | null)[]>(() => {
    if (!raw || raw.view.start !== view.start || raw.view.end !== view.end) {
      return stems.map(() => null);
    }
    return stems.map((_, index) => raw.lanes[index] ?? null);
  }, [raw, view, stems]);

  const sampleAt = useCallback(
    (clientX: number, rect: DOMRect): number =>
      Math.round(view.start + ((clientX - rect.left) / Math.max(1, rect.width)) * span),
    [view.start, span],
  );

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const point = sampleAt(event.clientX, rect);
    const grab = (GRAB_PIXELS / Math.max(1, rect.width)) * span;

    // Grabbing near a boundary drags that boundary and pivots on the other one,
    // which is the difference between adjusting a selection and redrawing it.
    let anchor = point;
    if (selection && regionLength(selection) > 0) {
      if (Math.abs(point - selection.start) <= grab) anchor = selection.end;
      else if (Math.abs(point - selection.end) <= grab) anchor = selection.start;
    }

    drag.current = { anchor };
    event.currentTarget.setPointerCapture(event.pointerId);
    select({ start: Math.min(anchor, point), end: Math.max(anchor, point) });
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const active = drag.current;
    if (!active) return;
    const point = sampleAt(event.clientX, event.currentTarget.getBoundingClientRect());
    select({ start: Math.min(active.anchor, point), end: Math.max(active.anchor, point) });
  };

  const endDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!drag.current) return;
    drag.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);

    const current = useSlice.getState().selection;
    // A click that never became a drag clears the selection, which is what a
    // click on empty space means everywhere else.
    if (!current || regionLength(current) < MIN_REGION_SAMPLES) select(null);
    else void commitSelection(current);
  };

  const onWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    zoom(event.deltaY > 0 ? 1.3 : 1 / 1.3, sampleAt(event.clientX, rect));
  };

  // The preview playhead, moved by hand rather than by re-rendering: it updates
  // sixty times a second and nothing else on this screen needs to.
  useEffect(() => {
    const node = playheadRef.current;
    if (!node) return;

    if (!previewing) {
      node.style.opacity = '0';
      return;
    }

    const region =
      previewing === 'selection'
        ? selection
        : (samples.find((sample) => sample.id === previewing)?.region ?? null);
    if (!region) {
      node.style.opacity = '0';
      return;
    }

    let frame = 0;
    const step = (): void => {
      const at = region.start + clipTime() * sampleRate;
      const fraction = (at - view.start) / span;
      if (fraction < 0 || fraction > 1) {
        node.style.opacity = '0';
      } else {
        node.style.opacity = '1';
        node.style.left = `${fraction * 100}%`;
      }
      frame = requestAnimationFrame(step);
    };

    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
      node.style.opacity = '0';
    };
  }, [previewing, selection, samples, view.start, span, sampleRate]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target && /input|textarea|select/i.test(target.tagName)) return;

      if (event.code === 'Space') {
        event.preventDefault();
        void preview('selection');
      } else if (event.code === 'Escape') {
        select(null);
      } else if (event.code === 'Enter' && useSlice.getState().selection) {
        event.preventDefault();
        void cut();
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [preview, select, cut]);

  if (stems.length === 0 || !armed || lengthSamples === 0) return null;

  const toPercent = (sample: number): number => ((sample - view.start) / span) * 100;
  const selectionBox = selection
    ? {
        left: toPercent(selection.start),
        width: toPercent(selection.end) - toPercent(selection.start),
      }
    : null;
  const selectionSamples = selection ? regionLength(selection) : 0;
  const usable = selectionSamples >= MIN_REGION_SAMPLES;

  return (
    <div className={styles.wrap}>
      <div className={styles.overview}>
        <Overview
          stem={armed}
          view={view}
          selection={selection}
          color={STEM_RGB[armed.id].join(',')}
        />
        <input
          type="range"
          className={styles.scrub}
          min={0}
          max={Math.max(1, lengthSamples - span)}
          step={Math.max(1, Math.round(span / 200))}
          value={Math.min(view.start, Math.max(0, lengthSamples - span))}
          aria-label="Scroll the visible window"
          onChange={(event) =>
            useSlice.getState().setView({
              start: Number(event.target.value),
              end: Number(event.target.value) + span,
            })
          }
        />
      </div>

      <div className={styles.tools}>
        <div className={styles.toolGroup} role="group" aria-label="Zoom">
          <button
            type="button"
            className={styles.tool}
            onClick={() => zoom(1.6)}
            aria-label="Zoom out"
          >
            −
          </button>
          <span className={`mono ${styles.zoomReadout}`}>
            {(span / sampleRate).toFixed(span / sampleRate < 1 ? 3 : 1)}s
          </span>
          <button
            type="button"
            className={styles.tool}
            onClick={() => zoom(1 / 1.6)}
            aria-label="Zoom in"
          >
            +
          </button>
          <button
            type="button"
            className={styles.tool}
            onClick={zoomToSelection}
            disabled={!usable}
          >
            Fit
          </button>
          <button type="button" className={styles.tool} onClick={zoomOut}>
            All
          </button>
        </div>

        <label className={styles.check}>
          <input
            type="checkbox"
            checked={snap}
            onChange={(event) => setSnap(event.target.checked)}
          />
          Snap to zero crossings
        </label>

        <label className={styles.check} title={bpm ? undefined : 'Detect BPM in the mix first'}>
          <input
            type="checkbox"
            checked={snapToBeats}
            disabled={!bpm}
            onChange={(event) => setSnapToBeats(event.target.checked)}
          />
          Snap to beats
          {bpm && <span className="mono">{Math.round(bpm.bpm)} BPM</span>}
        </label>

        <label className={styles.fade}>
          <span className={styles.fadeLabel}>Edge fade</span>
          <input
            type="range"
            min={0}
            max={50}
            step={1}
            value={fadeMs}
            aria-label="Edge fade in milliseconds"
            onChange={(event) => setFadeMs(Number(event.target.value))}
          />
          <span className={`mono ${styles.fadeValue}`}>{fadeMs} ms</span>
        </label>
      </div>

      <div className={styles.bench}>
        <div className={styles.row}>
          <div className={styles.rowHead} />
          <TimeRuler view={view} sampleRate={sampleRate} />
        </div>

        <div className={styles.stackWrap}>
          {stems.map((stem, index) => {
            const meta = describeStem(stem.id);
            const isArmed = index === stemIndex;
            return (
              <div key={stem.id} className={styles.row} data-armed={isArmed}>
                <button
                  type="button"
                  className={styles.rowHead}
                  data-armed={isArmed}
                  style={{ ['--stem' as string]: `rgb(${STEM_RGB[stem.id].join(',')})` }}
                  aria-pressed={isArmed}
                  onClick={() => chooseStem(index)}
                >
                  <span className={styles.rowSwatch} aria-hidden="true" />
                  <span className={styles.rowName}>{meta.label}</span>
                  {isArmed && <span className={styles.armedTag}>cut</span>}
                </button>
                <SliceLane
                  stem={stem}
                  view={view}
                  samples={laneSamples[index] ?? null}
                  color={STEM_RGB[stem.id].join(',')}
                  height={isArmed ? ARMED_HEIGHT : CONTEXT_HEIGHT}
                  armed={isArmed}
                  selection={selection}
                  fadeSamples={fadeSampleCount}
                  label={`${meta.label} — peak ${formatDecibels(stem.peakAmplitude)}`}
                />
              </div>
            );
          })}

          {bpm && (
            <div className={styles.beatGuides} aria-hidden="true">
              {bpm.beatSamples.map((sample, index) => {
                if (index % bpm.markerStride !== 0 || sample < view.start || sample > view.end) {
                  return null;
                }
                return (
                  <span
                    key={sample}
                    className={styles.beatGuide}
                    style={{ left: `${((sample - view.start) / span) * 100}%` }}
                  />
                );
              })}
            </div>
          )}

          <div
            ref={stackRef}
            className={styles.overlay}
            data-overlay=""
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onWheel={onWheel}
            role="presentation"
          >
            {selectionBox && (
              <>
                <div
                  className={styles.shade}
                  style={{ left: 0, width: `${Math.max(0, selectionBox.left)}%` }}
                />
                <div
                  className={styles.shade}
                  style={{
                    left: `${selectionBox.left + selectionBox.width}%`,
                    right: 0,
                  }}
                />
                <div
                  className={styles.marquee}
                  style={{ left: `${selectionBox.left}%`, width: `${selectionBox.width}%` }}
                />
              </>
            )}
            <div ref={playheadRef} className={styles.playhead} />
          </div>
        </div>
      </div>

      <div className={styles.cutBar}>
        <div className={styles.edges}>
          <Edge
            label="In"
            seconds={selection ? selection.start / sampleRate : 0}
            disabled={!selection}
            max={lengthSamples / sampleRate}
            onCommit={(seconds) => setEdge('start', seconds * sampleRate)}
            onNudge={(ms) => nudge('start', Math.round((ms / 1000) * sampleRate))}
          />
          <Edge
            label="Out"
            seconds={selection ? selection.end / sampleRate : 0}
            disabled={!selection}
            max={lengthSamples / sampleRate}
            onCommit={(seconds) => setEdge('end', seconds * sampleRate)}
            onNudge={(ms) => nudge('end', Math.round((ms / 1000) * sampleRate))}
          />
        </div>

        <dl className={styles.readouts}>
          <div>
            <dt>Length</dt>
            <dd className="mono">
              {usable ? `${(selectionSamples / sampleRate).toFixed(3)}s` : '—'}
            </dd>
          </div>
          <div>
            <dt>Peak</dt>
            <dd className="mono">{measured ? formatDecibels(measured.peakAmplitude) : '—'}</dd>
          </div>
          <div>
            <dt>RMS</dt>
            <dd className="mono">{measured ? formatDecibels(measured.rms) : '—'}</dd>
          </div>
          <div>
            <dt>Samples</dt>
            <dd className="mono">{usable ? selectionSamples.toLocaleString() : '—'}</dd>
          </div>
        </dl>

        <div className={styles.cutActions}>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={loop}
              onChange={(event) => setLoop(event.target.checked)}
            />
            Loop
          </label>
          <Button
            size="sm"
            variant="quiet"
            disabled={!usable}
            onClick={() => void preview('selection')}
          >
            {previewing === 'selection' ? 'Stop' : 'Audition'}
          </Button>
          <Button variant="primary" size="sm" disabled={!usable || busy} onClick={() => void cut()}>
            Cut sample
          </Button>
        </div>
      </div>

      <p className={styles.hint}>
        {usable ? (
          <>
            Cutting <strong>{describeStem(armed.id).label}</strong> from{' '}
            <span className="mono">
              {formatFineTime(selection ? selection.start / sampleRate : 0)}
            </span>{' '}
            to{' '}
            <span className="mono">
              {formatFineTime(selection ? selection.end / sampleRate : 0)}
            </span>
            . Space auditions · Enter cuts · Escape clears · ⌘/Ctrl + wheel zooms.
          </>
        ) : (
          <>
            Drag across the lanes to mark a piece, then cut it. Click a lane name to choose which
            stem the cut comes from — the marked range stays where it is.{' '}
            <button type="button" className={styles.linkish} onClick={selectAll}>
              Or take the whole track.
            </button>
          </>
        )}
      </p>

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}

      <SampleBin />
    </div>
  );
}

interface EdgeProps {
  readonly label: string;
  readonly seconds: number;
  readonly disabled: boolean;
  readonly max: number;
  readonly onCommit: (seconds: number) => void;
  readonly onNudge: (milliseconds: number) => void;
}

/**
 * One boundary, typed or stepped.
 *
 * The canvas cannot be operated from a keyboard, so this is the accessible path
 * to the same result — and it is also the precise one, which is why it is not
 * hidden away behind a disclosure.
 */
function Edge({ label, seconds, disabled, max, onCommit, onNudge }: EdgeProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? seconds.toFixed(3);

  return (
    <div className={styles.edge}>
      <span className={styles.edgeLabel}>{label}</span>
      <button
        type="button"
        className={styles.tool}
        disabled={disabled}
        aria-label={`Move ${label} back 10 milliseconds`}
        onClick={() => onNudge(-10)}
      >
        ‹
      </button>
      <input
        type="number"
        className={`mono ${styles.edgeInput}`}
        value={shown}
        min={0}
        max={max}
        step={0.001}
        disabled={disabled}
        aria-label={`${label} point, in seconds`}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== null && draft !== '') onCommit(Number(draft));
          setDraft(null);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.currentTarget.blur();
        }}
      />
      <button
        type="button"
        className={styles.tool}
        disabled={disabled}
        aria-label={`Move ${label} forward 10 milliseconds`}
        onClick={() => onNudge(10)}
      >
        ›
      </button>
    </div>
  );
}
