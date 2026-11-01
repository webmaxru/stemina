import { useState } from 'react';
import { useSession } from '../state/sessionStore';
import { Button } from '../ui/Button';
import { applyUpdate, separationBusy, usePwa } from './serviceWorker';
import { useOnline } from './useOnline';
import styles from './PwaStatus.module.css';

/**
 * The two things the service worker can tell the person: there is no
 * network (and what still works), and a new version is ready.
 *
 * The update never applies itself. While a track is decoding, loading or
 * separating the prompt only says the update will wait, because reloading
 * would throw the run away; the Reload button comes back when it is done.
 * Reloading the tab (when it is the only one) applies it too (src/sw.ts).
 */
export function PwaStatus() {
  const online = useOnline();
  const updateReady = usePwa((state) => state.updateReady);
  const phase = useSession((state) => state.phase);
  const [dismissed, setDismissed] = useState(false);
  const busy = separationBusy(phase);

  return (
    <div className={styles.dock} aria-live="polite">
      {!online && (
        <div className={styles.note} data-testid="offline-indicator" role="status">
          <span>
            <span className={styles.dot} aria-hidden="true" />
            Offline. Stemina still works; a model you have not downloaded yet needs a connection.
          </span>
        </div>
      )}
      {updateReady && !dismissed && (
        <div className={styles.note} data-testid="update-prompt" role="status">
          {busy ? (
            <span>
              A new version of Stemina is available. It will wait until this separation is done.
            </span>
          ) : (
            <>
              <span>A new version of Stemina is available.</span>
              <span className={styles.actions}>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={applyUpdate}
                  data-testid="update-reload"
                >
                  Reload
                </Button>
                <Button variant="quiet" size="sm" onClick={() => setDismissed(true)}>
                  Later
                </Button>
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
