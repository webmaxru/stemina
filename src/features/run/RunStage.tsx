import { useSession } from '../../state/sessionStore';
import { useQueue } from '../../state/queueStore';
import { DiagnosticsPanel } from '../diagnostics/DiagnosticsPanel';
import { BandLadder } from '../../ui/BandLadder';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Panel';
import {
  formatAge,
  formatBytes,
  formatDuration,
  formatElapsed,
  formatEta,
  formatPercent,
  formatRate,
  formatRealtimeFactor,
  formatSpan,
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
 *
 * Loading is the harder half. Building the model into shaders occupies the
 * engine's worker completely, so during it there is genuinely no progress to
 * report — only elapsed time, and how long the engine has been silent. Both
 * are shown, because the alternative is a bar that sweeps forever and gives a
 * user no way to tell a slow machine from a broken one.
 */

/** After this long starting up, offer a way out rather than only reassurance. */
const PATIENCE_MS = 90_000;

/** Beyond this, silence from the worker is worth naming as a warning. */
const SILENCE_MS = 6_000;

export function RunStage() {
  const phase = useSession((state) => state.phase);
  const load = useSession((state) => state.load);
  const progress = useSession((state) => state.progress);
  const notice = useSession((state) => state.fallbackNotice);
  const cancel = useSession((state) => state.cancel);
  const pauseQueue = useQueue((state) => state.pause);
  const queueRunning = useQueue((state) => state.running);
  const retryOn = useSession((state) => state.retryOn);
  const device = useSession((state) => state.settings.device);
  const track = useSession((state) => state.track);

  const loading = phase === 'loading';
  const fraction = loading ? (load?.download?.fraction ?? 0) : (progress?.fraction ?? 0);
  const indeterminate = loading && !load?.download;

  const stage = load?.stage ?? 'probing';
  const building = loading && (stage === 'compiling' || stage === 'warming');
  const silent = load?.sinceUpdateMs !== null && (load?.sinceUpdateMs ?? 0) > SILENCE_MS;
  const patienceSpent = building && (load?.stageElapsedMs ?? 0) > PATIENCE_MS;
  const canFallBack = patienceSpent && device !== 'wasm';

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
        <span className="eyebrow">{loading ? 'Preparing' : 'Separating'}</span>

        <h1 className={styles.stage}>
          {loading
            ? (load?.message ?? 'Loading the model')
            : `Pulling ${track?.name ?? 'the track'} apart`}
        </h1>

        {!loading && progress && (
          <div className={styles.counter}>
            <span className={styles.counterMain}>{formatDuration(progress.secondsProcessed)}</span>
            <span className={styles.counterTotal}>of {formatDuration(progress.secondsTotal)}</span>
          </div>
        )}

        {/* During the compile there is no fraction to show, so the elapsed
            clock takes the counter's place. It is the only honest number
            available and it is the one being asked about. */}
        {loading && building && (
          <div className={styles.counter}>
            <span className={styles.counterMain}>{formatElapsed(load?.stageElapsedMs ?? 0)}</span>
            <span className={styles.counterTotal}>
              in this step · {formatElapsed(load?.elapsedMs ?? 0)} total
            </span>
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

        {loading ? (
          <>
            <p className={styles.detail} aria-live="polite">
              {building
                ? 'The runtime is reading the graph and handing it to your GPU. It usually takes ten to forty seconds, and the engine cannot answer while it does — this step ends by itself.'
                : 'The model is fetched once and kept on this device. If the connection drops, the download picks up where it stopped rather than starting over.'}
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

            {building && (
              <div className={styles.readouts}>
                <Field label="Step">
                  {stage === 'warming' ? 'First pass' : 'Starting the model'}
                </Field>
                <Field label="Elapsed">{formatElapsed(load?.stageElapsedMs ?? 0)}</Field>
                <Field
                  label="Engine replied"
                  title="The engine beats once a second while it is free. A long gap means it is inside a single call, not that it has stopped."
                >
                  {formatAge(load?.sinceUpdateMs ?? null)}
                </Field>
              </div>
            )}

            {building && silent && (
              <p className={styles.working} role="status">
                The engine has been inside a single call for{' '}
                {formatSpan(load?.sinceUpdateMs ?? null)}. Loading the graph is one uninterruptible
                call, so a gap here is expected — it is working, not frozen.
              </p>
            )}

            {canFallBack && (
              <div className={styles.escape}>
                <p className={styles.detail}>
                  Still starting after {formatElapsed(load?.stageElapsedMs ?? 0)}. Some drivers
                  never get there. WebAssembly runs on the CPU instead — much slower, but it starts.
                  The engine also gives up on its own after three minutes.
                </p>
                <Button variant="primary" size="sm" onClick={() => void retryOn('wasm')}>
                  Switch to WebAssembly
                </Button>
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
          <Button variant="danger" onClick={queueRunning ? pauseQueue : cancel}>
            {queueRunning ? 'Pause queue' : 'Stop'}
          </Button>
          <span className={styles.detail}>You can leave this tab open in the background.</span>
        </div>

        <DiagnosticsPanel />
      </div>
    </div>
  );
}
