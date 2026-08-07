import { useEffect, useSyncExternalStore } from 'react';
import { BS_ROFORMER_SW_6STEM } from '@stemina/separator';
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
import { Button } from './ui/Button';
import { useTheme } from './state/themeStore';
import styles from './App.module.css';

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
function subscribeToHash(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

function useRoute(): string {
  return useSyncExternalStore(
    subscribeToHash,
    () => window.location.hash.replace(/^#/, ''),
    () => '',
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
  const route = useRoute();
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
        {route === 'qa' ? (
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

      <About />
    </div>
  );
}

function About() {
  const { attribution, displayName, stems, chunkSamples, sampleRate } = BS_ROFORMER_SW_6STEM;

  return (
    <footer className={styles.about} id="about">
      <div className={styles.aboutInner}>
        <div className={styles.aboutBlock}>
          <h2 className={`eyebrow ${styles.aboutHeading}`}>How it works</h2>
          <p className={styles.aboutText}>
            Your track is resampled to {(sampleRate / 1000).toFixed(1)} kHz stereo and cut into{' '}
            {(chunkSamples / sampleRate).toFixed(0)}-second segments. Each segment is turned into a
            complex spectrogram in a worker, masked by the model on your graphics card, and turned
            back into audio. Segments are cross-faded so the joins are inaudible.
          </p>
        </div>

        <div className={styles.aboutBlock}>
          <h2 className={`eyebrow ${styles.aboutHeading}`}>Privacy</h2>
          <p className={styles.aboutText}>
            There is no server. Nothing you open is uploaded, and no audio leaves this tab. The only
            network request Stemina makes is fetching the model itself, once, and caching it on this
            device.
          </p>
        </div>

        <div className={styles.aboutBlock}>
          <h2 className={`eyebrow ${styles.aboutHeading}`}>Model</h2>
          <p className={styles.aboutText}>
            <a href={attribution.modelCard} target="_blank" rel="noreferrer noopener">
              {displayName}
            </a>{' '}
            — {stems.length} stems, run with ONNX Runtime Web.
          </p>
        </div>

        <div className={styles.aboutBlock}>
          <h2 className={`eyebrow ${styles.aboutHeading}`}>Credits</h2>
          <ul className={styles.aboutList}>
            <li>
              <a href={attribution.architecture.url} target="_blank" rel="noreferrer noopener">
                {attribution.architecture.name}
              </a>{' '}
              — architecture
            </li>
            <li>
              <a href={attribution.trainingFramework.url} target="_blank" rel="noreferrer noopener">
                {attribution.trainingFramework.name}
              </a>{' '}
              — training framework
            </li>
            <li>
              <a href={attribution.checkpoint.url} target="_blank" rel="noreferrer noopener">
                {attribution.checkpoint.name}
              </a>{' '}
              — checkpoint
            </li>
            <li>
              <a href={attribution.onnxExport.url} target="_blank" rel="noreferrer noopener">
                {attribution.onnxExport.name}
              </a>{' '}
              — ONNX export
            </li>
          </ul>
        </div>
      </div>

      <p className={styles.colophon}>
        Stemina · separation in the browser · nothing uploaded, nothing stored anywhere but here ·{' '}
        <a href="#qa">verify this machine</a>
      </p>
    </footer>
  );
}
