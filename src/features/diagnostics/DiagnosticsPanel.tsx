import { useEffect, useMemo, useRef, useState } from 'react';
import { type DiagnosticEntry } from '@stemina/separator';
import { useDiagnostics } from '../../state/diagnosticsStore';
import { useSession } from '../../state/sessionStore';
import { Button } from '../../ui/Button';
import { download } from '../../ui/download';
import { formatElapsed } from '../../ui/format';
import styles from './DiagnosticsPanel.module.css';

/**
 * The record of what happened, on tape.
 *
 * There is no server to send a crash report to, so this panel *is* the
 * reporting channel: it has to be complete, legible without devtools, and one
 * button away from the clipboard.
 *
 * The one thing it draws that a console cannot: the silences. Compiling the
 * graph blocks the engine's worker, so the interesting evidence is not a line
 * in the log but the gap between two of them. Those gaps are measured and
 * marked, because a two-minute pause with no reply is the whole diagnosis.
 */

/** Below this, a gap is just the ordinary spacing between two events. */
const GAP_THRESHOLD_MS = 1500;

/**
 * Level → row class. A lookup rather than string concatenation, because CSS
 * modules hash their class names and only a literal property access is
 * checkable.
 */
const LEVEL_CLASS: Record<DiagnosticEntry['level'], string> = {
  debug: styles.levelDebug,
  info: styles.levelInfo,
  warn: styles.levelWarn,
  error: styles.levelError,
};

interface Row {
  readonly entry: DiagnosticEntry;
  readonly offsetMs: number;
  /** Silence before this entry, in milliseconds, when it is worth marking. */
  readonly gapMs: number | null;
}

function buildRows(entries: readonly DiagnosticEntry[]): Row[] {
  if (entries.length === 0) return [];
  const origin = entries[0].at;
  return entries.map((entry, index) => {
    const gap = index === 0 ? 0 : entry.at - entries[index - 1].at;
    return {
      entry,
      offsetMs: entry.at - origin,
      gapMs: gap >= GAP_THRESHOLD_MS ? gap : null,
    };
  });
}

function pad(value: number, width: number): string {
  return value.toString().padStart(width, '0');
}

function offsetLabel(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  return `${pad(Math.floor(total / 60_000), 2)}:${pad(Math.floor((total % 60_000) / 1000), 2)}.${pad(
    total % 1000,
    3,
  )}`;
}

export interface DiagnosticsPanelProps {
  /** Open on mount. Used on the failure screen, where the log is the point. */
  readonly defaultOpen?: boolean;
}

export function DiagnosticsPanel({ defaultOpen = false }: DiagnosticsPanelProps) {
  const entries = useDiagnostics((state) => state.entries);
  const truncated = useDiagnostics((state) => state.truncated);
  const debug = useDiagnostics((state) => state.debug);
  const setDebug = useDiagnostics((state) => state.setDebug);
  const asText = useDiagnostics((state) => state.asText);

  const [open, setOpen] = useState(defaultOpen);
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle');
  const tape = useRef<HTMLOListElement>(null);

  // A clock, so the open gap at the foot of the tape grows. Nothing else here
  // needs one: every other row is written when an entry arrives. The silence
  // is the only thing that has to be measured while nothing is happening, and
  // it is the row that matters most.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open]);

  const rows = useMemo(() => buildRows(entries), [entries]);
  const last = rows.length > 0 ? rows[rows.length - 1] : null;
  const openGapMs = last === null ? null : Math.max(0, now - last.entry.at);
  // A silence only means something while work is in flight; after a failure or
  // a finished run the clock would just count up forever.
  const busy = useSession(
    (state) => state.phase === 'decoding' || state.phase === 'loading' || state.phase === 'running',
  );
  const waiting = busy && openGapMs !== null && openGapMs >= GAP_THRESHOLD_MS;

  // Follow the tape while it is running, the way a scrolling log should.
  useEffect(() => {
    if (!open || !tape.current) return;
    tape.current.scrollTop = tape.current.scrollHeight;
  }, [open, rows.length, waiting]);

  useEffect(() => {
    if (copied === 'idle') return;
    const timer = setTimeout(() => setCopied('idle'), 2400);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(asText());
      setCopied('done');
    } catch {
      setCopied('failed');
    }
  };

  const save = (): void => {
    download(new Blob([asText()], { type: 'text/plain' }), 'stemina-diagnostics.txt');
  };

  return (
    <section className={styles.panel}>
      <div className={styles.head}>
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={open}
          aria-controls="diagnostics-tape"
          onClick={() => setOpen((value) => !value)}
        >
          <span className={styles.chevron} aria-hidden="true">
            {open ? '−' : '+'}
          </span>
          <span className={styles.toggleLabel}>What&apos;s happening</span>
          <span className={`mono ${styles.count}`}>
            {entries.length} {entries.length === 1 ? 'entry' : 'entries'}
          </span>
        </button>

        {last && !open && (
          <span className={`mono ${styles.preview}`} title={last.entry.message}>
            {last.entry.message}
          </span>
        )}
      </div>

      {open && (
        <>
          <ol id="diagnostics-tape" className={styles.tape} ref={tape}>
            {rows.length === 0 && <li className={styles.empty}>Nothing recorded yet.</li>}
            {rows.map((row, index) => (
              <li key={`${row.entry.at}-${index}`}>
                {row.gapMs !== null && (
                  <div className={styles.gap}>
                    <span className={`mono ${styles.gapTime}`}>{formatElapsed(row.gapMs)}</span>
                    <span className={styles.gapRule} aria-hidden="true" />
                    <span className={styles.gapLabel}>no reply</span>
                  </div>
                )}
                <div className={`${styles.row} ${LEVEL_CLASS[row.entry.level]}`}>
                  <span className={`mono ${styles.time}`}>{offsetLabel(row.offsetMs)}</span>
                  <span className={`mono ${styles.source}`}>{row.entry.source}</span>
                  <span className={styles.message}>
                    {row.entry.message}
                    {row.entry.data && (
                      <span className={`mono ${styles.data}`}>
                        {Object.entries(row.entry.data).map(([key, value]) => (
                          <span key={key} className={styles.pair}>
                            <span className={styles.key}>{key}</span>
                            {value === null ? '—' : String(value)}
                          </span>
                        ))}
                      </span>
                    )}
                  </span>
                </div>
              </li>
            ))}
            {waiting && (
              <li>
                <div className={`${styles.gap} ${styles.gapOpen}`} aria-live="off">
                  <span className={`mono ${styles.gapTime}`}>{formatElapsed(openGapMs)}</span>
                  <span className={styles.gapRule} aria-hidden="true" />
                  <span className={styles.gapLabel}>still waiting</span>
                </div>
              </li>
            )}
          </ol>

          {truncated && (
            <p className={styles.truncated}>
              The middle of this log has been trimmed to keep memory flat. The opening entries — the
              device, the model, the settings — are always kept.
            </p>
          )}

          <div className={styles.actions}>
            <Button size="sm" onClick={() => void copy()}>
              {copied === 'done' ? 'Copied' : copied === 'failed' ? 'Copy failed' : 'Copy log'}
            </Button>
            <Button size="sm" variant="quiet" onClick={save}>
              Save as file
            </Button>
            <label className={styles.debug}>
              <input
                type="checkbox"
                checked={debug}
                onChange={(event) => setDebug(event.target.checked)}
              />
              <span>Verbose runtime logging</span>
            </label>
            <span className={styles.debugNote}>
              {debug
                ? 'The runtime will report every operator it places. Slower to load, and it applies to the next run.'
                : 'Turn this on before starting a run to capture what the runtime itself is doing.'}
            </span>
          </div>
        </>
      )}
    </section>
  );
}
