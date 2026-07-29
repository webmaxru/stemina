import { useEffect } from 'react';
import type { SavedSession } from '@stemina/separator';
import { useSession } from '../../state/sessionStore';
import { formatBytes, formatDuration } from '../../ui/format';
import styles from './SavedSessions.module.css';

/**
 * Separations still sitting on this device.
 *
 * The stems were streamed to the origin private file system while they were
 * being made, so reopening one costs a manifest and a few peak envelopes
 * rather than another several minutes of GPU time. Without this the files are
 * invisible: taking up a gigabyte and doing nobody any good.
 *
 * Kept deliberately quiet, below the drop zone — this is a way back, not the
 * thing the page is for.
 */

function relative(timestamp: number): string {
  const minutes = Math.round((Date.now() - timestamp) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

function Row({ session }: { session: SavedSession }) {
  const restoreSession = useSession((state) => state.restoreSession);
  const forgetSession = useSession((state) => state.forgetSession);

  return (
    <li className={styles.row}>
      <button
        type="button"
        className={styles.open}
        onClick={() => void restoreSession(session.id)}
      >
        <span className={styles.name}>{session.sourceName || 'Untitled track'}</span>
        <span className={styles.meta}>
          {formatDuration(session.durationSeconds)} · {session.stemCount} stems ·{' '}
          {formatBytes(session.byteLength)} · {relative(session.createdAt)}
        </span>
      </button>
      <button
        type="button"
        className={styles.forget}
        onClick={() => void forgetSession(session.id)}
        aria-label={`Delete the saved stems for ${session.sourceName || 'this track'}`}
      >
        Delete
      </button>
    </li>
  );
}

export function SavedSessions() {
  const sessions = useSession((state) => state.savedSessions);
  const refreshSaved = useSession((state) => state.refreshSaved);

  useEffect(() => {
    void refreshSaved();
  }, [refreshSaved]);

  if (sessions.length === 0) return null;

  return (
    <section className={styles.panel} aria-labelledby="saved-heading">
      <h2 id="saved-heading" className={`eyebrow ${styles.heading}`}>
        Still on this device
      </h2>
      <ul className={styles.list}>
        {sessions.map((session) => (
          <Row key={session.id} session={session} />
        ))}
      </ul>
    </section>
  );
}
