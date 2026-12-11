import { useEffect, useSyncExternalStore } from 'react';
import { useSession } from './state/sessionStore';
import { usePlayer } from './state/playerStore';
import { disposeClipPlayer } from './state/sliceStore';
import { DeviceRail } from './features/capability/DeviceRail';
import { DiagnosticsPanel } from './features/diagnostics/DiagnosticsPanel';
import { DropStage } from './features/ingest/DropStage';
import { ConfigureStage } from './features/configure/ConfigureStage';
import { RunStage } from './features/run/RunStage';
import { Studio } from './features/studio/Studio';
import { ParityStage } from './features/qa/ParityStage';
import { AboutPage } from './features/about/AboutPage';
import { QueuePanel } from './features/queue/QueuePanel';
import { Button } from './ui/Button';
import { useTheme } from './state/themeStore';
import { productHuntBadge } from './features/launch/launch';
import { SUPPORT } from './features/support/SupportPrompt';
import { PwaStatus } from './pwa/PwaStatus';
import { bindUsagePreference, usageConfigured } from './posthog';
import { USAGE_DETAILS_HREF, USAGE_LABEL, USAGE_NOTICE } from './usageNotice';
import styles from './App.module.css';

const PRODUCT_HUNT = productHuntBadge({
  VITE_PRODUCT_HUNT_URL: import.meta.env.VITE_PRODUCT_HUNT_URL as string | undefined,
  VITE_PRODUCT_HUNT_BADGE: import.meta.env.VITE_PRODUCT_HUNT_BADGE as string | undefined,
});

/**
 * One work surface, four states.
 *
 * The frame stays put — the rail on top, the same margins, the same rhythm —
 * and only the surface changes, so moving from dropping a file to hearing the
 * stems never feels like arriving at a different website.
 */

/**
 * Routing is one hash, because there is one hidden page and no server.
 *
 * A router would add a dependency and a build concern to express `#qa`, and
 * SPA fallback rewriting is the kind of hosting configuration that breaks
 * quietly. The hash never reaches the network at all.
 */
function subscribeToLocation(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange);
  window.addEventListener('popstate', onChange);
  return () => {
    window.removeEventListener('hashchange', onChange);
    window.removeEventListener('popstate', onChange);
  };
}

function useLocationKey(): string {
  return useSyncExternalStore(
    subscribeToLocation,
    () => `${window.location.pathname}${window.location.hash}`,
    () => '/',
  );
}

export function App() {
  return (
    <>
      <ThemeController />
      <AppSurface />
    </>
  );
}

function ThemeController() {
  const preference = useTheme((state) => state.preference);
  const resolved = useTheme((state) => state.resolved);
  const syncSystem = useTheme((state) => state.syncSystem);

  useEffect(() => {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute(
        'content',
        resolved === 'light' ? '#f4f1eb' : resolved === 'synthwave' ? '#100b1d' : '#0c0a09',
      );
  }, [resolved]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (): void => syncSystem();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [syncSystem, preference]);

  return null;
}

function AppSurface() {
  const locationKey = useLocationKey();
  const [pathname, hash = ''] = locationKey.split('#');
  const phase = useSession((state) => state.phase);
  const failure = useSession((state) => state.failure);
  const stems = useSession((state) => state.stems);
  const sink = useSession((state) => state.sink);
  const reset = useSession((state) => state.reset);
  const attach = usePlayer((state) => state.attach);
  const detach = usePlayer((state) => state.detach);

  useEffect(() => {
    if (phase === 'complete' && sink && stems.length > 0)
      attach(stems, sink, useSession.getState().audio);
    else if (phase !== 'complete') {
      detach();
      disposeClipPlayer();
    }
  }, [phase, sink, stems, attach, detach]);

  return (
    <div className={styles.shell}>
      <DeviceRail />

      <main className={styles.main}>
        {pathname !== '/about' && pathname !== '/about/' && hash !== 'qa' && <QueuePanel />}
        {pathname === '/about' || pathname === '/about/' ? (
          <AboutPage />
        ) : hash === 'qa' ? (
          <ParityStage />
        ) : phase === 'failed' && failure ? (
          <div className={styles.failure} role="alert">
            <span className="eyebrow">Stopped</span>
            <h1 className={styles.failureTitle}>{failure.message}</h1>
            <p className={styles.failureHint}>{failure.hint}</p>
            <div>
              <Button variant="primary" onClick={reset}>
                Start again
              </Button>
            </div>
            <DiagnosticsPanel defaultOpen />
          </div>
        ) : phase === 'complete' ? (
          <Studio />
        ) : phase === 'loading' || phase === 'running' ? (
          <RunStage />
        ) : phase === 'configuring' ? (
          <ConfigureStage />
        ) : (
          <DropStage />
        )}
      </main>

      <Footer />
      <PwaStatus />
    </div>
  );
}

function Footer() {
  return (
    <footer className={styles.about}>
      <p className={styles.colophon}>
        Stemina · <a href="/about">about</a> ·{' '}
        {/* A new tab: following a guide mid-run would otherwise unload the separation. */}
        <a href="/how-to-separate-vocals/" target="_blank" rel="noopener">
          guide
        </a>{' '}
        ·{' '}
        <a href="/faq/" target="_blank" rel="noopener">
          FAQ
        </a>{' '}
        · <a href="#qa">verify this machine</a> ·{' '}
        <a href="https://github.com/webmaxru/stemina" target="_blank" rel="noreferrer noopener">
          GitHub
        </a>{' '}
        · Made in Norway by{' '}
        <a href="https://www.linkedin.com/in/webmax/" target="_blank" rel="noreferrer noopener">
          Maxim Salnikov
        </a>
        {SUPPORT && (
          <>
            {' · '}
            {/* Off until VITE_SUPPORT_URL is set at build time; a plain link, no script. */}
            <a href={SUPPORT.url} target="_blank" rel="noopener noreferrer">
              Support Stemina
            </a>
          </>
        )}
        {PRODUCT_HUNT && (
          <>
            {' · '}
            {/* Off until VITE_PRODUCT_HUNT_URL is set at build time; see docs/producthunt. */}
            <a href={PRODUCT_HUNT.url} target="_blank" rel="noreferrer noopener">
              {PRODUCT_HUNT.image ? (
                <img
                  src={PRODUCT_HUNT.image}
                  alt="Stemina on Product Hunt"
                  width={250}
                  height={54}
                  className={styles.phBadge}
                />
              ) : (
                'Featured on Product Hunt'
              )}
            </a>
          </>
        )}
      </p>
      {usageConfigured && (
        <>
          <label className={styles.colophon}>
            <input type="checkbox" ref={bindUsagePreference} aria-describedby="usage-notice" />{' '}
            {USAGE_LABEL}
          </label>
          <p id="usage-notice" className={styles.usageNotice}>
            {USAGE_NOTICE}{' '}
            <a href={USAGE_DETAILS_HREF} target="_blank" rel="noreferrer noopener">
              Privacy details
            </a>
          </p>
        </>
      )}
    </footer>
  );
}
