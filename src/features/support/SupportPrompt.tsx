import { useState } from 'react';
import {
  shouldShowSupportPrompt,
  snoozeSupportPrompt,
  supportLink,
  type SupportLink,
} from './support';
import { posthog, isPostHogConfigured } from '../../posthog';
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
 *
 * The run props are checked again on every render, not just at mount: opening
 * a stored project can keep the studio (and this note) mounted while the
 * session underneath becomes a restored one, and a restored result must not
 * carry a thank-you for a separation that did not just happen.
 *
 * Key presses inside the note stop here. The Mix and Slice benches listen on
 * `window`, so Space on "Not now" would otherwise also toggle playback, and
 * Enter on the link would cut a sample.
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
  if (elapsedMs === null || isSample || stemCount === 0) return null;

  return (
    <aside
      className={styles.prompt}
      aria-label="Support Stemina"
      onKeyDown={(event) => event.stopPropagation()}
    >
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
            if (isPostHogConfigured) {
              posthog.capture('support_prompt_clicked', { provider: link.provider });
            }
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
