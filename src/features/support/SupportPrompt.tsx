import { useState } from 'react';
import {
  shouldShowSupportPrompt,
  snoozeSupportPrompt,
  supportLink,
  type SupportLink,
} from './support';
import styles from './SupportPrompt.module.css';

/** The configured support link, or null when VITE_SUPPORT_URL is unset. */
export const SUPPORT = supportLink({
  VITE_SUPPORT_URL: import.meta.env.VITE_SUPPORT_URL as string | undefined,
});

function localStore(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export interface SupportPromptProps {
  /** When the run finished in this page (null for a restored session). */
  readonly elapsedMs: number | null;
  readonly isSample: boolean;
  readonly stemCount: number;
  /** Injectable for tests and the dev preview; defaults to the build's link. */
  readonly link?: SupportLink | null;
}

/**
 * A one-line thank-you under a finished separation, with a plain link to the
 * support page. It is decided once, when the studio opens on a fresh result,
 * and then only goes away — it never reappears mid-session or blocks anything.
 */
export function SupportPrompt({
  elapsedMs,
  isSample,
  stemCount,
  link = SUPPORT,
}: SupportPromptProps) {
  const [visible, setVisible] = useState(
    () =>
      link !== null && shouldShowSupportPrompt({ elapsedMs, isSample, stemCount }, localStore()),
  );
  if (!visible || !link) return null;

  return (
    <aside className={styles.prompt} aria-label="Support Stemina">
      <p className={styles.text}>
        <strong>Stems ready.</strong> Stemina is free and runs entirely on your device: no account,
        no upload, no server bill for your audio. If it saved you some time, you can support it on{' '}
        {link.provider}.
      </p>
      <div className={styles.actions}>
        <a
          className={styles.support}
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => {
            snoozeSupportPrompt(localStore(), true);
            setVisible(false);
          }}
        >
          Support Stemina<span aria-hidden="true"> ↗</span>
        </a>
        <button
          type="button"
          className={styles.dismiss}
          onClick={() => {
            snoozeSupportPrompt(localStore(), false);
            setVisible(false);
          }}
        >
          Not now
        </button>
      </div>
    </aside>
  );
}
