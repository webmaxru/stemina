import { useEffect, useMemo, useState } from 'react';
import { PEAK_BUCKET_SAMPLES, type StemResult } from '@stemina/separator';
import { useSession } from '../../state/sessionStore';
import { usePlayer, audible } from '../../state/playerStore';
import { Waveform } from '../../audio/Waveform';
import type { PeakData } from '../../audio/peaks';
import { Field, FieldGrid } from '../../ui/Panel';
import { Button } from '../../ui/Button';
import { describeStem, orderForDisplay, STEM_RGB } from '../../ui/stems';
import { formatDecibels, formatDuration, formatGain, formatTimecode } from '../../ui/format';
import { ExportPanel } from '../export/ExportPanel';
import { SliceStage } from '../slice/SliceStage';
import { SupportPrompt } from '../support/SupportPrompt';
import { SAMPLE_TRACK } from '../ingest/sample';
import styles from './Studio.module.css';

/**
 * The studio.
 *
 * Six lanes on one clock. Everything a person wants to do here — hear one part
 * alone, drop a part out, find the moment where the vocal comes in — is a
 * single click or a single key away, because that is the whole point of having
 * separated the track.
 *
 * It has two benches. Mix is the whole track at once; Slice is one stem up
 * close, where pieces get cut out of it. They share the stems and the header
 * but nothing else, and only one of them owns the keyboard at a time.
 */

function toPeakData(stem: StemResult): PeakData {
  const buckets = stem.peaks.min.length;
  const minMax = new Float32Array(buckets * 2);
  for (let b = 0; b < buckets; b++) {
    minMax[b * 2] = stem.peaks.min[b];
    minMax[b * 2 + 1] = stem.peaks.max[b];
  }
  return {
    minMax,
    bucketSamples: stem.peaks.bucketSamples || PEAK_BUCKET_SAMPLES,
    buckets,
    lengthSamples: stem.lengthSamples,
  };
}

export function Studio() {
  const stems = useSession((state) => state.stems);
  const track = useSession((state) => state.track);
  const resultDevice = useSession((state) => state.resultDevice);
  const elapsedMs = useSession((state) => state.elapsedMs);
  const reset = useSession((state) => state.reset);
  const audio = useSession((state) => state.audio);
  const bpm = useSession((state) => state.bpm);
  const bpmStatus = useSession((state) => state.bpmStatus);
  const bpmError = useSession((state) => state.bpmError);
  const detectBpm = useSession((state) => state.detectBpm);

  const player = usePlayer();
  const {
    currentTime,
    duration,
    playing,
    loading,
    soloed,
    muted,
    gains,
    masterGain,
    mode,
    originalAvailable,
  } = player;

  const [view, setView] = useState<'mix' | 'slice'>('mix');

  const peakData = useMemo(
    () => new Map(stems.map((stem) => [stem.id, toPeakData(stem)])),
    [stems],
  );

  // Lanes read vocals-first; the engine's own order stays untouched because
  // every stem carries the sink index the player and exporter rely on.
  const laneStems = useMemo(() => orderForDisplay(stems), [stems]);

  useEffect(() => {
    // The slice bench runs its own transport and binds the same keys, so the
    // mix transport hands both back rather than fighting it.
    if (view !== 'mix') return;

    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target && /input|textarea|select/i.test(target.tagName)) return;

      if (event.code === 'Space') {
        event.preventDefault();
        void player.toggle();
      } else if (event.code === 'ArrowLeft') {
        event.preventDefault();
        void player.skip(event.shiftKey ? -30 : -5);
      } else if (event.code === 'ArrowRight') {
        event.preventDefault();
        void player.skip(event.shiftKey ? 30 : 5);
      } else if (event.code === 'Home') {
        event.preventDefault();
        void player.seek(0);
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [player, view]);

  const show = (next: 'mix' | 'slice'): void => {
    // Two transports playing at once is never what anyone means.
    if (next !== view && playing) void player.toggle();
    setView(next);
  };

  if (stems.length === 0) return null;

  const playhead = duration > 0 ? currentTime / duration : 0;

  return (
    <div className={styles.wrap}>
      <div className={styles.head}>
        <div>
          <span className="eyebrow">Separated · {stems.length} stems</span>
          <h1 className={styles.title}>{track?.name ?? 'Your track'}</h1>
        </div>
        <div className={styles.headActions}>
          <Button
            variant="quiet"
            size="sm"
            onClick={() => void detectBpm()}
            disabled={!audio || bpmStatus === 'running'}
          >
            {bpmStatus === 'running'
              ? 'Detecting BPM…'
              : bpm
                ? `BPM ${Math.round(bpm.bpm)}`
                : 'Detect BPM'}
          </Button>
          <Button variant="quiet" size="sm" onClick={reset}>
            Separate another track
          </Button>
        </div>
      </div>

      {bpmError && (
        <p className={styles.bpmError} role="alert">
          {bpmError}
        </p>
      )}

      <FieldGrid>
        <Field label="Length">{formatDuration(duration)}</Field>
        <Field label="Ran on">
          {resultDevice === null ? '—' : resultDevice === 'webgpu' ? 'WebGPU' : 'WebAssembly'}
        </Field>
        <Field label="Took">{elapsedMs === null ? '—' : formatDuration(elapsedMs / 1000)}</Field>
        <Field label="Speed">
          {elapsedMs && duration ? `${(duration / (elapsedMs / 1000)).toFixed(1)}× realtime` : '—'}
        </Field>
      </FieldGrid>

      <SupportPrompt
        elapsedMs={elapsedMs}
        isSample={track?.name === SAMPLE_TRACK.fileName}
        stemCount={stems.length}
      />

      <div className={styles.views} role="group" aria-label="Bench">
        <button
          type="button"
          className={styles.view}
          data-on={view === 'mix'}
          aria-pressed={view === 'mix'}
          onClick={() => show('mix')}
        >
          Mix
        </button>
        <button
          type="button"
          className={styles.view}
          data-on={view === 'slice'}
          aria-pressed={view === 'slice'}
          onClick={() => show('slice')}
        >
          Slice
        </button>
        <span className={styles.viewNote}>
          {view === 'mix'
            ? 'All six stems on one clock.'
            : 'One stem up close. Drag to select, cut to keep.'}
        </span>
      </div>

      {view === 'mix' && (
        <div className={styles.sourceSwitch} role="group" aria-label="Playback source">
          <span className={styles.sourceLabel}>Listen to</span>
          <button
            type="button"
            className={styles.view}
            aria-pressed={mode === 'mix'}
            data-on={mode === 'mix'}
            onClick={() => void player.setMode('mix')}
          >
            Separated mix
          </button>
          <button
            type="button"
            className={styles.view}
            aria-pressed={mode === 'original'}
            data-on={mode === 'original'}
            disabled={!originalAvailable}
            title={
              originalAvailable ? undefined : 'Original audio is not available for this session'
            }
            onClick={() => void player.setMode('original')}
          >
            Original reference
          </button>
          {!originalAvailable && (
            <span className={styles.viewNote}>Original audio was not saved with this session.</span>
          )}
        </div>
      )}

      {view === 'slice' ? (
        <SliceStage />
      ) : (
        <>
          <div className={styles.lanes}>
            {laneStems.map((stem) => {
              const meta = describeStem(stem.id);
              const rgb = STEM_RGB[stem.id].join(',');
              const on = audible(stem.id, soloed, muted);
              const peaks = peakData.get(stem.id);
              if (!peaks) return null;
              const gain = gains[stem.id] ?? 1;

              return (
                <div
                  key={stem.id}
                  className={styles.lane}
                  style={{ ['--stem' as string]: `rgb(${rgb})` }}
                >
                  <div className={styles.laneHead}>
                    <span className={styles.laneSwatch} aria-hidden="true" />
                    <div className={styles.laneBody}>
                      <div className={styles.laneTop}>
                        <span className={styles.laneName}>
                          {meta.label}
                          {stem.silent && <span className={styles.laneSilent}> · empty</span>}
                        </span>
                        <button
                          type="button"
                          className={styles.toggle}
                          data-on={soloed.has(stem.id)}
                          aria-pressed={soloed.has(stem.id)}
                          aria-label={`Solo ${meta.label}`}
                          title={`Solo ${meta.label}`}
                          onClick={() => player.toggleSolo(stem.id)}
                          disabled={mode !== 'mix'}
                        >
                          S
                        </button>
                        <button
                          type="button"
                          className={`${styles.toggle} ${styles.toggleMute}`}
                          data-on={muted.has(stem.id)}
                          aria-pressed={muted.has(stem.id)}
                          aria-label={`Mute ${meta.label}`}
                          title={`Mute ${meta.label}`}
                          onClick={() => player.toggleMute(stem.id)}
                          disabled={mode !== 'mix'}
                        >
                          M
                        </button>
                      </div>

                      <div className={styles.laneGain}>
                        <input
                          type="range"
                          className={`${styles.slider} ${styles.laneFader}`}
                          min={0}
                          max={1.5}
                          step={0.01}
                          value={gain}
                          aria-label={`${meta.label} level`}
                          title="Double-click to reset to unity"
                          disabled={mode !== 'mix'}
                          onChange={(event) => player.setGain(stem.id, Number(event.target.value))}
                          onDoubleClick={() => player.setGain(stem.id, 1)}
                        />
                        <span className={styles.laneGainValue}>{formatGain(gain)}</span>
                      </div>
                    </div>
                  </div>

                  <div className={styles.laneWave}>
                    <Waveform
                      peaks={peaks}
                      color={rgb}
                      height={54}
                      playhead={playhead}
                      dimmed={!on}
                      {...(bpm
                        ? { beatSamples: bpm.beatSamples, markerStride: bpm.markerStride }
                        : {})}
                      onScrub={(fraction) => void player.seek(fraction * duration)}
                      label={`${meta.label} — peak ${formatDecibels(stem.peakAmplitude)}. Click to move the playhead.`}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className={styles.transport}>
            <button
              type="button"
              className={styles.playButton}
              onClick={() => void player.toggle()}
              disabled={loading}
              aria-label={playing ? 'Pause' : 'Play'}
            >
              {loading ? (
                <span className={styles.hint}>…</span>
              ) : playing ? (
                <svg width="14" height="16" viewBox="0 0 14 16" aria-hidden="true">
                  <rect x="0" y="0" width="5" height="16" fill="currentColor" />
                  <rect x="9" y="0" width="5" height="16" fill="currentColor" />
                </svg>
              ) : (
                <svg width="14" height="16" viewBox="0 0 14 16" aria-hidden="true">
                  <path d="M0 0 L14 8 L0 16 Z" fill="currentColor" />
                </svg>
              )}
            </button>

            <span className={styles.timecode}>
              {formatTimecode(currentTime)}{' '}
              <span className={styles.timecodeTotal}>/ {formatDuration(duration)}</span>
            </span>

            <input
              type="range"
              className={`${styles.slider} ${styles.scrub}`}
              min={0}
              max={Math.max(0.01, duration)}
              step={0.01}
              value={currentTime}
              aria-label="Playback position"
              onChange={(event) => void player.seek(Number(event.target.value))}
            />

            <div className={styles.masterRow}>
              <span className={styles.masterLabel}>Master</span>
              <input
                type="range"
                className={styles.slider}
                min={0}
                max={1.5}
                step={0.01}
                value={masterGain}
                aria-label="Master level"
                onChange={(event) => player.setMasterGain(Number(event.target.value))}
              />
            </div>

            <span className={styles.hint}>Space · ←→ 5s · ⇧←→ 30s</span>
          </div>

          <ExportPanel stems={stems} gains={gains} />
        </>
      )}
    </div>
  );
}
