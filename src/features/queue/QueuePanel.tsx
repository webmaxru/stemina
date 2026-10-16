import { useRef } from 'react';
import { useQueue, type QueueItem, type QueueStatus } from '../../state/queueStore';
import { useSession } from '../../state/sessionStore';
import { Button } from '../../ui/Button';
import { formatBytes, formatPercent } from '../../ui/format';
import styles from './QueuePanel.module.css';

const ACCEPT = 'audio/*,.mp3,.wav,.flac,.m4a,.ogg,.opus,.webm,.aac';

const STATUS_LABEL: Record<QueueStatus, string> = {
  queued: 'Waiting',
  decoding: 'Reading file',
  ready: 'Ready',
  processing: 'Processing',
  complete: 'Complete',
  failed: 'Needs attention',
};

function activeFraction(
  item: QueueItem,
  activeId: string | null,
  decodeProgress: number,
  loadFraction: number,
  runFraction: number,
): number {
  if (item.id !== activeId) return 0;
  if (item.status === 'decoding') return decodeProgress;
  if (item.status === 'processing') return Math.max(loadFraction, runFraction);
  return 0;
}

export function QueuePanel() {
  const items = useQueue((state) => state.items);
  const activeId = useQueue((state) => state.activeId);
  const running = useQueue((state) => state.running);
  const addFiles = useQueue((state) => state.addFiles);
  const move = useQueue((state) => state.move);
  const remove = useQueue((state) => state.remove);
  const retry = useQueue((state) => state.retry);
  const clearFinished = useQueue((state) => state.clearFinished);
  const open = useQueue((state) => state.open);
  const heldId = useQueue((state) => state.heldId);
  const start = useQueue((state) => state.start);
  const decodeProgress = useSession((state) => state.decodeProgress);
  const loadFraction = useSession((state) => state.load?.download?.fraction ?? 0);
  const runFraction = useSession((state) => state.progress?.fraction ?? 0);
  const inputRef = useRef<HTMLInputElement>(null);

  if (items.length === 0) return null;

  const complete = items.filter((item) => item.status === 'complete').length;
  const failed = items.filter((item) => item.status === 'failed').length;
  const settled = complete + failed;
  const active = items.find((item) => item.id === activeId);
  const fraction =
    (settled +
      (active ? activeFraction(active, activeId, decodeProgress, loadFraction, runFraction) : 0)) /
    items.length;
  const queued = items.filter((item) => item.status === 'queued');

  return (
    <section className={styles.panel} aria-labelledby="queue-title">
      <div className={styles.head}>
        <div>
          <span className="eyebrow">Batch</span>
          <h2 id="queue-title" className={styles.title}>
            Processing queue
          </h2>
        </div>
        <div className={styles.headActions}>
          {settled > 0 && (
            <Button variant="quiet" size="sm" onClick={clearFinished} disabled={running}>
              Clear finished
            </Button>
          )}
          {heldId !== null && queued.length > 0 && (
            <Button variant="default" size="sm" onClick={() => void start()}>
              Continue queue
            </Button>
          )}
          <Button variant="default" size="sm" onClick={() => inputRef.current?.click()}>
            Add tracks
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPT}
            multiple
            className="visually-hidden"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              if (event.target.files) void addFiles(event.target.files);
              event.target.value = '';
            }}
          />
        </div>
      </div>

      <div className={styles.summary}>
        <span className="mono">
          {complete} of {items.length} finished
          {failed > 0 ? ` · ${failed} failed` : ''}
        </span>
        <span>
          {running
            ? 'Queue running'
            : heldId !== null
              ? 'Held for export'
              : active?.status === 'ready'
                ? 'Ready to start'
                : 'Paused'}
        </span>
      </div>

      <div
        className={styles.progress}
        role="progressbar"
        aria-label="Overall queue progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fraction * 100)}
        aria-valuetext={`${formatPercent(fraction)} across ${items.length} tracks`}
      >
        <div className={styles.progressFill} style={{ width: `${fraction * 100}%` }} />
      </div>

      <ol className={styles.list}>
        {items.map((item, index) => {
          const queuedIndex = queued.findIndex((candidate) => candidate.id === item.id);
          const isActive = item.id === activeId;
          return (
            <li key={item.id} className={styles.item} data-status={item.status}>
              <span className={styles.position} aria-hidden="true">
                {String(index + 1).padStart(2, '0')}
              </span>
              <span className={styles.itemBody}>
                <span className={styles.name}>{item.file.name}</span>
                <span className={styles.meta}>
                  {STATUS_LABEL[item.status]} · {formatBytes(item.file.size)}
                  {isActive &&
                  (item.status === 'decoding' || item.status === 'processing') &&
                  activeFraction(item, activeId, decodeProgress, loadFraction, runFraction) > 0
                    ? ` · ${formatPercent(
                        activeFraction(item, activeId, decodeProgress, loadFraction, runFraction),
                      )}`
                    : ''}
                </span>
                {item.error && (
                  <span className={styles.error} role="alert">
                    {item.error.message} {item.error.hint}
                  </span>
                )}
                {item.unsaved && (
                  <span className={styles.error} role="status">
                    Kept in this tab only — storage was full, so it was not saved. Export it now;
                    {item.id === heldId && queued.length > 0
                      ? ' continuing the queue replaces it.'
                      : ' opening another track replaces it.'}
                  </span>
                )}
              </span>
              <span className={styles.itemActions}>
                {item.status === 'queued' && (
                  <>
                    <button
                      type="button"
                      className={styles.iconButton}
                      aria-label={`Move ${item.file.name} up`}
                      disabled={queuedIndex <= 0}
                      onClick={() => move(item.id, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className={styles.iconButton}
                      aria-label={`Move ${item.file.name} down`}
                      disabled={queuedIndex < 0 || queuedIndex === queued.length - 1}
                      onClick={() => move(item.id, 1)}
                    >
                      ↓
                    </button>
                  </>
                )}
                {item.status === 'complete' && item.savedSessionId !== null && (
                  <Button
                    variant="quiet"
                    size="sm"
                    disabled={running || activeId !== null || heldId !== null}
                    onClick={() => void open(item.id)}
                  >
                    Open
                  </Button>
                )}
                {item.status === 'failed' && (
                  <Button variant="quiet" size="sm" onClick={() => retry(item.id)}>
                    Retry
                  </Button>
                )}
                {(item.status === 'queued' ||
                  item.status === 'ready' ||
                  item.status === 'complete' ||
                  item.status === 'failed') && (
                  <button
                    type="button"
                    className={styles.iconButton}
                    aria-label={`Remove ${item.file.name} from queue`}
                    disabled={running && item.status !== 'queued'}
                    onClick={() => remove(item.id)}
                  >
                    ×
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
