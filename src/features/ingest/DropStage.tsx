import { useCallback, useRef, useState } from 'react';
import { handheldAdvisory } from '@stemina/separator';
import { useSession } from '../../state/sessionStore';
import { useQueue } from '../../state/queueStore';
import { useCapability } from '../../state/capabilityStore';
import { posthog, isPostHogConfigured } from '../../posthog';
import { BandLadder } from '../../ui/BandLadder';
import { SavedSessions } from './SavedSessions';
import { SAMPLE_TRACK, loadSampleFile } from './sample';
import { LaunchBanner } from '../launch/LaunchBanner';
import styles from './DropStage.module.css';

/**
 * The opening screen.
 *
 * The hero is the band ladder — twenty-eight rungs of spectrum standing beside
 * the headline — because the band split is what the model actually does, and
 * because it is the same object that will show progress a moment later. The
 * page opens on its own mechanism rather than on a stock waveform.
 */

const ACCEPT = 'audio/*,.mp3,.wav,.flac,.m4a,.ogg,.opus,.webm,.aac';

export function DropStage() {
  const phase = useSession((state) => state.phase);
  const addFiles = useQueue((state) => state.addFiles);
  const report = useCapability((state) => state.report);
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [sampleState, setSampleState] = useState<'idle' | 'loading' | 'failed'>('idle');

  const accept = useCallback(
    (files: FileList | null, source: 'drop' | 'file_picker') => {
      if (!files?.length) return;
      if (isPostHogConfigured) {
        posthog.capture('audio_file_selected', { source, file_count: files.length });
      }
      void addFiles(files);
    },
    [addFiles],
  );

  const sampleInFlight = useRef(false);

  const trySample = useCallback(async () => {
    // The banner and the drop zone both offer the sample, and the banner's
    // button is never disabled, so a double click would queue it twice.
    if (sampleInFlight.current) return;
    sampleInFlight.current = true;
    setSampleState('loading');
    try {
      await addFiles([await loadSampleFile()]);
      if (isPostHogConfigured) posthog.capture('sample_track_selected');
      setSampleState('idle');
    } catch {
      setSampleState('failed');
    } finally {
      sampleInFlight.current = false;
    }
  }, [addFiles]);

  const decoding = phase === 'decoding';
  const advisory = report ? handheldAdvisory(report) : null;

  return (
    <div className={styles.stage}>
      <div className={styles.copy}>
        <span className={`eyebrow ${styles.kicker}`}>
          Six stems · in your browser · nothing uploaded
        </span>

        <h1 className={styles.headline}>
          Take the record
          <span className={styles.headlineDim}>apart.</span>
        </h1>

        <p className={styles.lede}>
          Stemina pulls a track into bass, drums, vocals, guitar, piano and everything else, using a
          transformer that runs on your own graphics card. The audio never leaves this tab.
        </p>

        <LaunchBanner onTrySample={() => void trySample()} />

        {decoding ? (
          <div className={styles.decoding} role="status" aria-live="polite">
            <span className="eyebrow">Reading the file</span>
            <div className={styles.decodingBar}>
              <div className={styles.decodingFill} />
            </div>
          </div>
        ) : (
          <>
            <button
              type="button"
              className={styles.dropZone}
              data-over={over}
              onClick={() => inputRef.current?.click()}
              onDragOver={(event) => {
                event.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(event) => {
                event.preventDefault();
                setOver(false);
                accept(event.dataTransfer.files, 'drop');
              }}
            >
              <span className={styles.dropTitle}>Drop a track here—or a batch</span>
              <span className={styles.dropHint}>
                Add one or many · MP3 · WAV · FLAC · M4A · OGG
              </span>
            </button>

            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT}
              multiple
              className="visually-hidden"
              // The drop zone above is the real control. Leaving this focusable
              // gives keyboard users a second, invisible tab stop that appears
              // to do nothing.
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                accept(event.target.files, 'file_picker');
                event.target.value = '';
              }}
            />

            <div className={styles.sample}>
              <button
                type="button"
                className={styles.sampleButton}
                onClick={() => void trySample()}
                disabled={sampleState === 'loading'}
              >
                {sampleState === 'loading'
                  ? 'Loading the sample…'
                  : `No track handy? Try a ${SAMPLE_TRACK.seconds}-second sample`}
              </button>
              <span className={styles.sampleCredit}>
                “{SAMPLE_TRACK.title}” by {SAMPLE_TRACK.artist},{' '}
                <a href={SAMPLE_TRACK.sourceUrl} target="_blank" rel="noreferrer noopener">
                  ccMixter
                </a>
                ,{' '}
                <a href={SAMPLE_TRACK.licenseUrl} target="_blank" rel="noreferrer noopener">
                  {SAMPLE_TRACK.license}
                </a>
              </span>
              {sampleState === 'failed' && (
                <span className={styles.sampleError} role="alert">
                  The sample did not load. Check the connection, or drop a file of your own.
                </span>
              )}
            </div>

            <p className={styles.privacy}>
              Separation runs entirely on this device. The model is fetched once from Hugging Face
              and cached; your music is only ever read by code running in this tab.
            </p>

            {advisory && (
              <aside className={styles.advisory}>
                <span className="eyebrow">On a handheld</span>
                <p>{advisory}</p>
              </aside>
            )}

            <SavedSessions />
          </>
        )}
      </div>

      <div className={styles.ladderColumn}>
        <BandLadder bands={null} state="idle" />
      </div>
    </div>
  );
}
