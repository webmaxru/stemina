import { useEffect, useState } from 'react';
import {
  availableFormats,
  createZip,
  describeFormat,
  encodeStem,
  EXPORT_FORMATS,
  stemFileName,
  zipFileName,
  type ExportFormat,
  type StemId,
  type StemResult,
} from '@stemina/separator';
import { useSession } from '../../state/sessionStore';
import { Button } from '../../ui/Button';
import { Panel } from '../../ui/Panel';
import { describeStem, STEM_RGB } from '../../ui/stems';
import { formatDecibels, formatPercent } from '../../ui/format';
import styles from './ExportPanel.module.css';

/**
 * Taking the stems away.
 *
 * Formats are probed rather than assumed: a browser without an MP3 encoder is
 * told so here, once, instead of throwing when the button is pressed. Stems are
 * read back from storage one at a time and released immediately, so exporting
 * six long stems never needs all six resident at once.
 */

interface ExportPanelProps {
  readonly stems: readonly StemResult[];
  readonly gains: Readonly<Record<string, number>>;
}

type Job = { readonly what: string; readonly fraction: number } | null;

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  // Revoked on the next turn so the navigation has taken the URL first.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportPanel({ stems }: ExportPanelProps) {
  const sink = useSession((state) => state.sink);
  const track = useSession((state) => state.track);
  const [format, setFormat] = useState<ExportFormat>('wav16');
  const [supported, setSupported] = useState<readonly ExportFormat[]>(['wav16', 'wav32']);
  const [job, setJob] = useState<Job>(null);
  const [error, setError] = useState<string | null>(null);

  const sampleRate = stems[0]?.sampleRate ?? 44100;

  useEffect(() => {
    void availableFormats(sampleRate, 2).then(setSupported);
  }, [sampleRate]);

  if (!sink || stems.length === 0) return null;

  const trackName = track?.name ?? 'stemina';

  const encodeOne = async (
    stem: StemResult,
    onProgress: (fraction: number) => void,
  ): Promise<Blob> => {
    const [left, right] = await Promise.all([sink.read(stem.index, 0), sink.read(stem.index, 1)]);
    return encodeStem(left, right, stem.sampleRate, format, { onProgress });
  };

  const exportOne = async (stem: StemResult): Promise<void> => {
    setError(null);
    const label = describeStem(stem.id).label;
    setJob({ what: label, fraction: 0 });
    try {
      const blob = await encodeOne(stem, (fraction) => setJob({ what: label, fraction }));
      download(blob, stemFileName(trackName, stem.id, format));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The export failed.');
    } finally {
      setJob(null);
    }
  };

  const exportAll = async (): Promise<void> => {
    setError(null);
    const steps = stems.length + 1;
    try {
      // A generator, not an array: each stem is encoded only when the archive
      // is ready for it and is released before the next one starts. Building
      // the whole list first peaks at gigabytes on a long track.
      async function* encoded(): AsyncGenerator<{ name: string; data: Uint8Array }> {
        for (let i = 0; i < stems.length; i++) {
          const stem = stems[i];
          const label = describeStem(stem.id).label;
          const blob = await encodeOne(stem, (fraction) =>
            setJob({ what: label, fraction: (i + fraction) / steps }),
          );
          yield {
            name: stemFileName(trackName, stem.id, format),
            data: new Uint8Array(await blob.arrayBuffer()),
          };
        }
      }

      const zip = await createZip(encoded(), {
        onProgress: (count) => setJob({ what: 'archive', fraction: count / steps }),
      });
      download(zip, zipFileName(trackName));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The export failed.');
    } finally {
      setJob(null);
    }
  };

  const busy = job !== null;
  const missing = EXPORT_FORMATS.filter((entry) => !supported.includes(entry.id));

  return (
    <Panel title="Export" aside={<span className="eyebrow">{stems.length} stems</span>}>
      <div className={styles.grid}>
        <div className={styles.formats}>
          {EXPORT_FORMATS.map((entry) => {
            const usable = supported.includes(entry.id);
            return (
              <button
                key={entry.id}
                type="button"
                className={styles.format}
                data-on={format === entry.id}
                aria-pressed={format === entry.id}
                disabled={!usable || busy}
                onClick={() => setFormat(entry.id)}
              >
                <span className={styles.formatName}>{entry.label}</span>
                <span className={styles.formatNote}>{entry.description}</span>
              </button>
            );
          })}
        </div>

        {missing.length > 0 && (
          <p className={styles.unavailable}>
            This browser has no encoder for {missing.map((entry) => entry.label).join(' or ')}. The
            lossless WAV options always work; convert afterwards if you need something smaller.
          </p>
        )}

        <div className={styles.rows}>
          {stems.map((stem) => {
            const meta = describeStem(stem.id);
            return (
              <div
                key={stem.id}
                className={styles.row}
                style={{ ['--stem' as string]: `rgb(${STEM_RGB[stem.id as StemId].join(',')})` }}
              >
                <span className={styles.rowSwatch} aria-hidden="true" />
                <span className={styles.rowName}>{meta.label}</span>
                <span className={styles.rowMeta}>
                  peak {formatDecibels(stem.peakAmplitude)}
                  {stem.silent ? ' · empty' : ''}
                </span>
                <Button size="sm" variant="quiet" disabled={busy} onClick={() => void exportOne(stem)}>
                  Save
                </Button>
              </div>
            );
          })}
        </div>

        <div className={styles.actions}>
          <Button variant="primary" disabled={busy} onClick={() => void exportAll()}>
            Save all as ZIP
          </Button>

          {busy && (
            <>
              <span className={styles.status}>
                {job.what} · {formatPercent(job.fraction)}
              </span>
              <div className={styles.bar}>
                <div className={styles.fill} style={{ width: `${job.fraction * 100}%` }} />
              </div>
            </>
          )}

          {!busy && (
            <span className={styles.status}>
              Files are written straight to your downloads · {describeFormat(format).label}
            </span>
          )}
        </div>

        {error && <p className={styles.unavailable}>{error}</p>}
      </div>
    </Panel>
  );
}
