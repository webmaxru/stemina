import { useEffect, useState } from 'react';
import {
  availableFormats,
  createZip,
  encodeStem,
  EXPORT_FORMATS,
  regionSeconds,
  safeBaseName,
  sampleFileName,
  type ExportFormat,
} from '@stemina/separator';
import { useSession } from '../../state/sessionStore';
import { useSlice, type Sample } from '../../state/sliceStore';
import { Button } from '../../ui/Button';
import { Panel } from '../../ui/Panel';
import { download } from '../../ui/download';
import { describeStem, STEM_RGB } from '../../ui/stems';
import { formatDecibels, formatPercent } from '../../ui/format';
import styles from './SampleBin.module.css';

/**
 * What has been cut so far.
 *
 * Every row holds a range, not audio, so the bin costs nothing to keep and the
 * file is built at the moment it is asked for. That also means a sample stays
 * correct if the fade is changed after it was cut — it is a description of a
 * cut, not a frozen copy of one.
 */

type Job = { readonly what: string; readonly fraction: number } | null;

export function SampleBin() {
  const track = useSession((state) => state.track);
  const stems = useSession((state) => state.stems);
  const samples = useSlice((state) => state.samples);
  const previewing = useSlice((state) => state.previewing);

  const { preview, renameSample, removeSample, materialise } = useSlice.getState();

  const [format, setFormat] = useState<ExportFormat>('wav16');
  const [supported, setSupported] = useState<readonly ExportFormat[]>(['wav16', 'wav32']);
  const [job, setJob] = useState<Job>(null);
  const [error, setError] = useState<string | null>(null);

  const sampleRate = stems[0]?.sampleRate ?? 44100;

  useEffect(() => {
    void availableFormats(sampleRate, 2).then(setSupported);
  }, [sampleRate]);

  const trackName = track?.name ?? 'stemina';

  const encodeOne = async (
    sample: Sample,
    onProgress: (fraction: number) => void,
  ): Promise<Blob> => {
    const slice = await materialise(sample);
    return encodeStem(slice.left, slice.right, slice.sampleRate, format, { onProgress });
  };

  const saveOne = async (sample: Sample): Promise<void> => {
    setError(null);
    setJob({ what: sample.name, fraction: 0 });
    try {
      const blob = await encodeOne(sample, (fraction) => setJob({ what: sample.name, fraction }));
      download(blob, sampleFileName(trackName, sample.name, format));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That sample could not be saved.');
    } finally {
      setJob(null);
    }
  };

  const saveAll = async (): Promise<void> => {
    setError(null);
    const steps = samples.length + 1;
    try {
      // Encoded one at a time and released as the archive takes them, so a bin
      // of thirty samples never has thirty encoded blobs alive at once.
      async function* encoded(): AsyncGenerator<{ name: string; data: Uint8Array }> {
        for (let i = 0; i < samples.length; i++) {
          const sample = samples[i];
          const blob = await encodeOne(sample, (fraction) =>
            setJob({ what: sample.name, fraction: (i + fraction) / steps }),
          );
          yield {
            name: sampleFileName(trackName, sample.name, format),
            data: new Uint8Array(await blob.arrayBuffer()),
          };
        }
      }

      const zip = await createZip(encoded(), {
        onProgress: (count) => setJob({ what: 'archive', fraction: count / steps }),
      });
      download(zip, `${safeBaseName(trackName)} - samples.zip`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The archive could not be built.');
    } finally {
      setJob(null);
    }
  };

  const busy = job !== null;

  return (
    <Panel
      title="Samples"
      aside={
        <span className="eyebrow">
          {samples.length === 0 ? 'nothing cut yet' : `${samples.length} cut`}
        </span>
      }
    >
      {samples.length === 0 ? (
        <p className={styles.empty}>
          Cuts land here. Each one keeps the stem, the in and out points and the fade, so you can
          rename it, audition it, and save it in any format the browser can write — the audio is
          built when you ask for the file, not when you make the cut.
        </p>
      ) : (
        <div className={styles.grid}>
          <div className={styles.rows}>
            {samples.map((sample) => {
              const meta = describeStem(sample.stemId);
              return (
                <div
                  key={sample.id}
                  className={styles.row}
                  style={{ ['--stem' as string]: `rgb(${STEM_RGB[sample.stemId].join(',')})` }}
                >
                  <span className={styles.swatch} aria-hidden="true" />
                  <input
                    className={styles.name}
                    value={sample.name}
                    aria-label={`Name of the ${meta.label} sample`}
                    maxLength={60}
                    onChange={(event) => renameSample(sample.id, event.target.value)}
                  />
                  <span className={`mono ${styles.meta}`}>
                    {regionSeconds(sample.region, sampleRate).toFixed(2)}s
                  </span>
                  <span className={`mono ${styles.meta}`}>
                    {formatDecibels(sample.peakAmplitude)}
                  </span>
                  <button
                    type="button"
                    className={styles.icon}
                    data-on={previewing === sample.id}
                    aria-label={
                      previewing === sample.id ? `Stop ${sample.name}` : `Play ${sample.name}`
                    }
                    onClick={() => void preview(sample.id)}
                  >
                    {previewing === sample.id ? '■' : '▶'}
                  </button>
                  <Button
                    size="sm"
                    variant="quiet"
                    disabled={busy}
                    onClick={() => void saveOne(sample)}
                  >
                    Save
                  </Button>
                  <button
                    type="button"
                    className={`${styles.icon} ${styles.remove}`}
                    aria-label={`Delete ${sample.name}`}
                    onClick={() => removeSample(sample.id)}
                  >
                    ✕
                  </button>
                </div>
              );
            })}
          </div>

          <div className={styles.actions}>
            <label className={styles.formatPick}>
              <span className="eyebrow">Format</span>
              <select
                value={format}
                disabled={busy}
                onChange={(event) => setFormat(event.target.value as ExportFormat)}
              >
                {EXPORT_FORMATS.filter((entry) => supported.includes(entry.id)).map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </label>

            <Button variant="primary" size="sm" disabled={busy} onClick={() => void saveAll()}>
              Save all as ZIP
            </Button>

            {busy && (
              <span className={`mono ${styles.status}`}>
                {job.what} · {formatPercent(job.fraction)}
              </span>
            )}
          </div>
        </div>
      )}

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </Panel>
  );
}
