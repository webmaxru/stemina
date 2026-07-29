import { useSession } from '../../state/sessionStore';
import { BandLadder } from '../../ui/BandLadder';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Panel';
import {
  formatBytes,
  formatDuration,
  formatEta,
  formatPercent,
  formatRate,
  formatRealtimeFactor,
} from '../../ui/format';
import styles from './RunStage.module.css';

/**
 * The run.
 *
 * The ladder is the progress display: each segment's real band energy lights
 * the rungs, and the lit portion climbs as the track is consumed. Watching the
 * spectrum march past is a truer picture of what is happening than a bar
 * filling up, and it is the same object the page opened on.
 *
 * Every number shown here is measured, not guessed. If the ETA is not known
 * yet it says so rather than inventing one.
 */

export function RunStage() {
  const phase = useSession((state) => state.phase);
  const load = useSession((state) => state.load);
  const progress = useSession((state) => state.progress);
  const notice = useSession((state) => state.fallbackNotice);
  const cancel = useSession((state) => state.cancel);
  const track = useSession((state) => state.track);

  const downloading = phase === 'loading';
  const fraction = downloading ? (load?.download?.fraction ?? 0) : (progress?.fraction ?? 0);
  const indeterminate = downloading && !load?.download;

  return (
    <div className={styles.wrap}>
      <div className={styles.ladder}>
        <BandLadder
          bands={progress?.bands ?? null}
          state="running"
          progress={fraction}
          accent="255, 77, 20"
          label={`Separating, ${formatPercent(fraction)} complete`}
        />
      </div>

      <div className={styles.body}>
        <span className="eyebrow">{downloading ? 'Preparing' : 'Separating'}</span>

        <h1 className={styles.stage}>
          {downloading
            ? (load?.message ?? 'Loading the model')
            : `Pulling ${track?.name ?? 'the track'} apart`}
        </h1>

        {!downloading && progress && (
          <div className={styles.counter}>
            <span className={styles.counterMain}>{formatDuration(progress.secondsProcessed)}</span>
            <span className={styles.counterTotal}>of {formatDuration(progress.secondsTotal)}</span>
          </div>
        )}

        <div
          className={styles.bar}
          role="progressbar"
          aria-valuenow={Math.round(fraction * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className={indeterminate ? `${styles.fill} ${styles.fillIndeterminate}` : styles.fill}
            style={indeterminate ? undefined : { width: `${fraction * 100}%` }}
          />
        </div>

        {downloading ? (
          <>
            <p className={styles.detail}>
              The model is fetched once and kept on this device. If the connection drops, the
              download picks up where it stopped rather than starting over.
            </p>
            {load?.download && (
              <div className={styles.readouts}>
                <Field label="Downloaded">
                  {formatBytes(load.download.bytesLoaded)} / {formatBytes(load.download.totalBytes)}
                </Field>
                <Field label="Speed">{formatRate(load.download.bytesPerSecond ?? 0)}</Field>
                <Field label="Remaining">{formatEta(load.download.secondsRemaining)}</Field>
              </div>
            )}
          </>
        ) : (
          <>
            <p className={styles.detail} aria-live="polite">
              Each rung is a frequency band, lit by what the model is looking at right now. Nothing
              is being uploaded — this is your own hardware doing the work.
            </p>
            {progress && (
              <div className={styles.readouts}>
                <Field label="Segment">
                  {progress.segmentsCompleted} / {progress.segmentsTotal}
                </Field>
                <Field label="Throughput">{formatRealtimeFactor(progress.realtimeFactor)}</Field>
                <Field label="Remaining">{formatEta(progress.secondsRemaining)}</Field>
                <Field label="Per segment">
                  {progress.msPerSegment === null ? '—' : `${Math.round(progress.msPerSegment)} ms`}
                </Field>
              </div>
            )}
          </>
        )}

        {notice && <p className={styles.notice}>{notice}</p>}

        <div className={styles.actions}>
          <Button variant="danger" onClick={cancel}>
            Stop
          </Button>
          <span className={styles.detail}>You can leave this tab open in the background.</span>
        </div>
      </div>
    </div>
  );
}
