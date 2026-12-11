import { useState } from 'react';
import {
  abletonProjectFileName,
  createAbletonProject,
  createZip,
  describeFormat,
  encodeStem,
  EXPORT_FORMATS,
  stemFileName,
  zipFileName,
  type AbletonProjectEntry,
  type ExportFormat,
  type StemId,
  type StemResult,
} from '@stemina/separator';
import { useSession } from '../../state/sessionStore';
import { track as captureUsage } from '../../posthog';
import { Button } from '../../ui/Button';
import { Panel } from '../../ui/Panel';
import { download } from '../../ui/download';
import { describeStem, orderForDisplay, STEM_RGB } from '../../ui/stems';
import { formatDecibels, formatPercent } from '../../ui/format';
import styles from './ExportPanel.module.css';

/**
 * Taking the stems away.
 *
 * Stems are read back from storage one at a time and released immediately, so
 * exporting six long stems never needs all six resident at once.
 */

interface ExportPanelProps {
  readonly stems: readonly StemResult[];
  readonly gains: Readonly<Record<string, number>>;
}

type Job = { readonly what: string; readonly fraction: number } | null;

export function ExportPanel({ stems }: ExportPanelProps) {
  const sink = useSession((state) => state.sink);
  const track = useSession((state) => state.track);
  const audio = useSession((state) => state.audio);
  const bpm = useSession((state) => state.bpm);
  const detectBpm = useSession((state) => state.detectBpm);
  const [format, setFormat] = useState<ExportFormat>('wav16');
  const [job, setJob] = useState<Job>(null);
  const [error, setError] = useState<string | null>(null);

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
      captureUsage('operation_failed', { operation: 'stem_export' });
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
      captureUsage('stems_zip_exported', { format, stem_count: stems.length });
    } catch (cause) {
      captureUsage('operation_failed', { operation: 'zip_export' });
      setError(cause instanceof Error ? cause.message : 'The export failed.');
    } finally {
      setJob(null);
    }
  };

  const exportAbleton = async (): Promise<void> => {
    setError(null);
    const steps = stems.length + 2;
    try {
      const detectedBpm = bpm ?? (await detectBpm());
      if (!detectedBpm) {
        throw new Error('BPM detection is required before creating the Ableton project.');
      }
      if (!audio) {
        throw new Error('The original audio is no longer available for the Ableton project.');
      }
      const originalAudio = audio;

      async function* encoded(): AsyncGenerator<AbletonProjectEntry> {
        for (let i = 0; i < stems.length; i++) {
          const stem = stems[i];
          const label = describeStem(stem.id).label;
          const blob = await encodeOne(stem, (fraction) =>
            setJob({ what: label, fraction: (i + fraction) / steps }),
          );
          yield {
            name: stemFileName(trackName, stem.id, format),
            label,
            data: new Uint8Array(await blob.arrayBuffer()),
            sampleRate: stem.sampleRate,
            lengthSamples: stem.lengthSamples,
          };
        }

        const originalBlob = await encodeStem(
          originalAudio.left,
          originalAudio.right,
          44100,
          format,
          {
            onProgress: (fraction) =>
              setJob({ what: 'Original track', fraction: (stems.length + fraction) / steps }),
          },
        );
        yield {
          name: `${trackName} - original.wav`,
          label: 'Original',
          data: new Uint8Array(await originalBlob.arrayBuffer()),
          sampleRate: 44100,
          lengthSamples: originalAudio.lengthSamples,
          original: true,
          muted: true,
        };
      }

      const ableton = await createAbletonProject(encoded(), track?.name ?? 'stemina', {
        tempo: detectedBpm.bpm,
        onProgress: (count) => setJob({ what: 'Ableton Live set', fraction: count / steps }),
      });
      download(ableton, abletonProjectFileName(trackName));
      captureUsage('ableton_project_exported', { format, stem_count: stems.length });
    } catch (cause) {
      captureUsage('operation_failed', { operation: 'ableton_export' });
      setError(cause instanceof Error ? cause.message : 'The Ableton export failed.');
    } finally {
      setJob(null);
    }
  };

  const busy = job !== null;
  return (
    <Panel title="Export" aside={<span className="eyebrow">{stems.length} stems</span>}>
      <div className={styles.grid}>
        <div className={styles.formats}>
          {EXPORT_FORMATS.map((entry) => {
            return (
              <button
                key={entry.id}
                type="button"
                className={styles.format}
                data-on={format === entry.id}
                aria-pressed={format === entry.id}
                disabled={busy}
                onClick={() => setFormat(entry.id)}
              >
                <span className={styles.formatName}>{entry.label}</span>
                <span className={styles.formatNote}>{entry.description}</span>
              </button>
            );
          })}
        </div>

        <div className={styles.rows}>
          {orderForDisplay(stems).map((stem) => {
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
                <Button
                  size="sm"
                  variant="quiet"
                  disabled={busy}
                  onClick={() => void exportOne(stem)}
                >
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
          <Button variant="quiet" disabled={busy} onClick={() => void exportAbleton()}>
            Download Ableton project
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
