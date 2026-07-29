import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BS_ROFORMER_SW_6STEM,
  pipeline,
  runParity,
  type AudioToAudioPipeline,
  type CheckResult,
  type ParityProgress,
  type ParityReport,
} from '@stemina/separator';
import { Button } from '../../ui/Button';
import { Field, FieldGrid, Note, Panel } from '../../ui/Panel';
import styles from './ParityStage.module.css';

/**
 * The page that answers "is this machine getting the right answer?"
 *
 * A separation that is subtly wrong looks exactly like one that is right — six
 * files appear and they play. The failure modes that matter on WebGPU are
 * quiet ones: an operator a driver implements incorrectly, half precision
 * overflowing, a backend that returns zeros without raising anything. None of
 * them announce themselves.
 *
 * So this runs the model's own published reference chunk and compares the
 * result, stage by stage, against the original PyTorch run. It lives at `#qa`,
 * reachable from one quiet link in the footer: it downloads 49 MB and means
 * nothing to someone who just wants their stems, but the person who suspects
 * their output is wrong needs to be able to find it.
 */

const REFERENCE_MB = (49_486_196 / 1_048_576).toFixed(0);

export function ParityStage() {
  const [report, setReport] = useState<ParityReport | null>(null);
  const [progress, setProgress] = useState<ParityProgress | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [withModel, setWithModel] = useState(true);
  const [running, setRunning] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const loaded = useRef<AudioToAudioPipeline | null>(null);

  useEffect(
    () => () => {
      abort.current?.abort();
      void loaded.current?.dispose();
    },
    [],
  );

  const start = useCallback(async () => {
    setRunning(true);
    setFailure(null);
    setReport(null);

    const controller = new AbortController();
    abort.current = controller;

    try {
      if (withModel && !loaded.current) {
        setProgress({ stage: 'fetching', message: 'Loading the model…' });
        loaded.current = await pipeline('audio-to-audio', undefined, {
          signal: controller.signal,
          progress_callback: (load) =>
            setProgress({
              stage: 'fetching',
              message: load.message,
              ...(load.download ? { fraction: load.download.fraction } : {}),
            }),
        });
      }

      const result = await runParity(
        BS_ROFORMER_SW_6STEM,
        withModel ? loaded.current : null,
        setProgress,
        controller.signal,
      );
      setReport(result);
    } catch (error) {
      if (!controller.signal.aborted) {
        setFailure(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setRunning(false);
      setProgress(null);
      abort.current = null;
    }
  }, [withModel]);

  const cancel = useCallback(() => abort.current?.abort(), []);

  return (
    <div className={styles.stage}>
      <header className={styles.head}>
        <span className="eyebrow">Verification</span>
        <h1 className={styles.title}>
          Is this machine getting
          <br />
          the right answer?
        </h1>
        <p className={styles.lede}>
          The model ships with a reference capture: four seconds of audio recorded at every stage of
          the original PyTorch run. Running it here compares your browser, your graphics driver and
          your precision against that original, one stage at a time.
        </p>
      </header>

      <Panel
        title="Run the comparison"
        aside={
          <span className={styles.aside}>
            {REFERENCE_MB} MB reference{withModel ? ' · plus the model' : ''}
          </span>
        }
      >
        <label className={styles.toggle}>
          <input
            type="checkbox"
            checked={withModel}
            disabled={running}
            onChange={(event) => setWithModel(event.target.checked)}
          />
          <span>
            <strong>Include the model.</strong> Without it only the transforms are checked, which
            still works on a machine that cannot load 350 MB — but the graph is the part most likely
            to be wrong, and the only part that depends on your hardware.
          </span>
        </label>

        <div className={styles.actions}>
          {running ? (
            <Button variant="quiet" onClick={cancel}>
              Cancel
            </Button>
          ) : (
            <Button variant="primary" onClick={() => void start()}>
              {report ? 'Run again' : 'Run comparison'}
            </Button>
          )}
        </div>

        {progress && (
          <div className={styles.progress} role="status" aria-live="polite">
            <span className={styles.progressLabel}>{progress.message}</span>
            <div className={styles.track}>
              <div
                className={styles.fill}
                style={{ width: `${Math.round((progress.fraction ?? 0) * 100)}%` }}
              />
            </div>
          </div>
        )}

        {failure && (
          <p className={styles.failure} role="alert">
            {failure}
          </p>
        )}
      </Panel>

      {report && (
        <>
          <Panel title="Environment">
            <FieldGrid>
              <Field label="Backend">{report.device}</Field>
              <Field label="Precision">{report.dtype}</Field>
              <Field label="Inference">
                {report.graphMs === null ? '—' : `${report.graphMs.toFixed(0)} ms / 4 s`}
              </Field>
              <Field label="Realtime">
                {report.graphMs === null ? '—' : `${(4000 / report.graphMs).toFixed(1)}×`}
              </Field>
            </FieldGrid>
          </Panel>

          <div className={styles.checks}>
            {report.checks.map((check) => (
              <Check key={check.id} check={check} />
            ))}
          </div>

          <Note>
            A correlation of 1 means the two runs agree exactly. Differences are measured against
            one 16-bit quantisation step, {(1 / 32768).toExponential(2)}, because that is the point
            below which nothing could be heard.
          </Note>
        </>
      )}
    </div>
  );
}

const VERDICT_TEXT = {
  pass: 'Matches',
  warn: 'Close',
  fail: 'Wrong',
} as const;

function Check({ check }: { readonly check: CheckResult }) {
  return (
    <section className={styles.check} data-verdict={check.verdict}>
      <header className={styles.checkHead}>
        <h2 className={styles.checkTitle}>{check.label}</h2>
        <span className={styles.verdict}>{VERDICT_TEXT[check.verdict]}</span>
      </header>
      <p className={styles.checkText}>{check.description}</p>
      <dl className={styles.metrics}>
        {check.metrics.map((metric) => (
          <div key={metric.name} className={styles.metric}>
            <dt>{metric.name}</dt>
            <dd>{metric.value}</dd>
          </div>
        ))}
      </dl>
      {check.note && <p className={styles.checkNote}>{check.note}</p>}
    </section>
  );
}
