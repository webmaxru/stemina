import { useCallback, useRef, useState } from 'react';
import { handheldAdvisory } from '@stemina/separator';
import { useSession } from '../../state/sessionStore';
import { useCapability } from '../../state/capabilityStore';
import { BandLadder } from '../../ui/BandLadder';
import { formatPercent } from '../../ui/format';
import { SavedSessions } from './SavedSessions';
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
  const decodeProgress = useSession((state) => state.decodeProgress);
  const selectFile = useSession((state) => state.selectFile);
  const report = useCapability((state) => state.report);
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  const accept = useCallback(
    (files: FileList | null) => {
      const file = files?.[0];
      if (file) void selectFile(file);
    },
    [selectFile],
  );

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

        {decoding ? (
          <div className={styles.decoding} role="status" aria-live="polite">
            <span className="eyebrow">Reading the file · {formatPercent(decodeProgress)}</span>
            <div className={styles.decodingBar}>
              <div className={styles.decodingFill} style={{ width: `${decodeProgress * 100}%` }} />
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
                accept(event.dataTransfer.files);
              }}
            >
              <span className={styles.dropTitle}>Drop a track here</span>
              <span className={styles.dropHint}>
                MP3 · WAV · FLAC · M4A · OGG — or click to browse
              </span>
            </button>

            <input
              ref={inputRef}
              type="file"
              accept={ACCEPT}
              className="visually-hidden"
              // The drop zone above is the real control. Leaving this focusable
              // gives keyboard users a second, invisible tab stop that appears
              // to do nothing.
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                accept(event.target.files);
                event.target.value = '';
              }}
            />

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
