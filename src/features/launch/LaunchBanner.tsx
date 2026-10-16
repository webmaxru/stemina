import { useState } from 'react';
import { dismissWelcome, referralFromSearch, welcomeDismissed } from './launch';
import styles from './LaunchBanner.module.css';

function sessionStore(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/**
 * A short hello for visitors arriving from the Product Hunt post
 * (`?ref=producthunt` or `utm_source=producthunt`). It says what to expect —
 * the one-time model download — and offers the sample track, because a
 * visitor from a launch page rarely has a song file to hand.
 */
export function LaunchBanner({ onTrySample }: { readonly onTrySample?: () => void }) {
  const [hidden, setHidden] = useState(
    () =>
      typeof location === 'undefined' ||
      referralFromSearch(location.search) !== 'producthunt' ||
      welcomeDismissed(sessionStore()),
  );
  if (hidden) return null;

  return (
    <aside className={styles.banner} aria-label="Welcome from Product Hunt">
      <p className={styles.text}>
        <strong>Hello, Product Hunt.</strong> Everything runs in this tab: the first run downloads
        the model once (353 MB on most machines), then it is cached.
        {onTrySample && (
          <>
            {' '}
            No track handy?{' '}
            <button type="button" className={styles.link} onClick={onTrySample}>
              Try the 15-second sample
            </button>
            .
          </>
        )}
      </p>
      <button
        type="button"
        className={styles.close}
        aria-label="Dismiss"
        onClick={() => {
          dismissWelcome(sessionStore());
          setHidden(true);
        }}
      >
        ×
      </button>
    </aside>
  );
}
