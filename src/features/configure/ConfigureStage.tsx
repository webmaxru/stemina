import { useEffect, useState } from 'react';
import {
  BS_ROFORMER_SW_6STEM,
  getAiLayer,
  type ModelCacheEntry,
  type ModelDtype,
  type StemId,
} from '@stemina/separator';
import { useCapability, suggestedDtype } from '../../state/capabilityStore';
import { useLayer } from '../../state/layerStore';
import { useSession } from '../../state/sessionStore';
import { useQueue } from '../../state/queueStore';
import { Waveform } from '../../audio/Waveform';
import { Button } from '../../ui/Button';
import { Field, FieldGrid, Panel } from '../../ui/Panel';
import { STEMS, STEM_RGB } from '../../ui/stems';
import { formatBytes, formatChannels, formatDuration, formatSampleRate } from '../../ui/format';
import { useOnline } from '../../pwa/useOnline';
import { LayerPanel } from './LayerPanel';
import type * as storageApi from './modelStorage';
import styles from './ConfigureStage.module.css';

/**
 * What the track is, and how it should be pulled apart.
 *
 * The waveform sits at the top because it is the proof that the file was read
 * correctly — more convincing than any "loaded successfully" message — and
 * because it is the same lane shape the studio will use afterwards.
 */

const OVERLAP_NOTES: readonly { readonly max: number; readonly text: string }[] = [
  { max: 0.1, text: 'Fastest. Every moment is separated once, with nothing to average against.' },
  { max: 0.3, text: 'Recommended. A third of the track is separated twice and averaged.' },
  {
    max: 0.51,
    text: 'Slowest, and about half as fast again as the default. Every moment is separated twice, which takes about a decibel off the hiss a sparse stem can pick up. It does not remove ticks — those come from the model, not from the seams.',
  },
];

function overlapNote(overlap: number): string {
  return OVERLAP_NOTES.find((note) => overlap < note.max)?.text ?? '';
}

export function ConfigureStage() {
  const track = useSession((state) => state.track);
  const peaks = useSession((state) => state.inputPeaks);
  const settings = useSession((state) => state.settings);
  const updateSettings = useSession((state) => state.updateSettings);
  const startSession = useSession((state) => state.start);
  const startQueue = useQueue((state) => state.start);
  const queued = useQueue((state) => state.items.length > 0);
  const reset = useSession((state) => state.reset);
  const report = useCapability((state) => state.report);
  const online = useOnline();
  const layerId = useLayer((state) => state.choice.id);
  const layer = getAiLayer(layerId);

  const [cache, setCache] = useState<readonly ModelCacheEntry[]>([]);
  const [storage, setStorage] = useState<StorageState | null>(null);
  const [deleting, setDeleting] = useState<ModelDtype | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let live = true;
    void import('./modelStorage').then(({ inspectModel, modelStorageUsage }) => {
      void Promise.all(
        (['fp16', 'fp32'] as const).map((dtype) => inspectModel(BS_ROFORMER_SW_6STEM, dtype)),
      ).then((entries) => live && setCache(entries));
      void modelStorageUsage(BS_ROFORMER_SW_6STEM)
        .then((usage) => live && setStorage(usage))
        .catch(() => undefined);
    });
    return () => {
      live = false;
    };
  }, [refreshKey]);

  const removeModel = async (dtype: ModelDtype): Promise<void> => {
    setDeleting(dtype);
    try {
      const { deleteModel } = await import('./modelStorage');
      await deleteModel(BS_ROFORMER_SW_6STEM, dtype);
    } finally {
      setDeleting(null);
      setRefreshKey((key) => key + 1);
    }
  };

  // The device decides the sensible default, but the person keeps the choice.
  const [touchedDtype, setTouchedDtype] = useState(false);
  useEffect(() => {
    if (!touchedDtype && report) updateSettings({ dtype: suggestedDtype(report) });
  }, [report, touchedDtype, updateSettings]);

  if (!track || !peaks) return null;

  const cachedFor = (dtype: ModelDtype): ModelCacheEntry | undefined =>
    cache.find((entry) => entry.dtype === dtype && entry.complete);

  const toggleStem = (id: StemId): void => {
    const next = settings.stems.includes(id)
      ? settings.stems.filter((stem) => stem !== id)
      : [...settings.stems, id];
    if (next.length > 0) updateSettings({ stems: next });
  };

  const estimateSeconds = estimateRuntime(
    track.durationSeconds,
    report?.preferredDevice ?? null,
    report?.platform.handheld ?? false,
  );

  return (
    <div className={styles.wrap}>
      <div className={styles.trackHead}>
        <div>
          <span className="eyebrow">Loaded</span>
          <h1 className={styles.trackName}>{track.name}</h1>
        </div>
        <Button variant="quiet" size="sm" onClick={reset}>
          Choose a different track
        </Button>
      </div>

      <div className={styles.waveShell}>
        <Waveform
          peaks={peaks}
          color="237, 230, 218"
          height={92}
          label={`Waveform of ${track.name}`}
        />
      </div>

      <FieldGrid>
        <Field label="Duration">{formatDuration(track.durationSeconds)}</Field>
        <Field label="Source">
          {formatSampleRate(track.sourceSampleRate)} · {formatChannels(track.sourceChannels)}
        </Field>
        <Field label="Analysed at">44.1 kHz stereo{track.resampled ? ' · resampled' : ''}</Field>
        <Field label="File size">{formatBytes(track.sizeBytes)}</Field>
        <Field label="Estimated run">{estimateSeconds}</Field>
      </FieldGrid>

      <div className={styles.columns}>
        <Panel title="Stems to keep">
          <div className={styles.group}>
            <div className={styles.stemGrid}>
              {STEMS.map((stem) => {
                const on = settings.stems.includes(stem.id);
                return (
                  <button
                    key={stem.id}
                    type="button"
                    className={styles.stem}
                    data-on={on}
                    aria-pressed={on}
                    style={{ ['--stem' as string]: `rgb(${STEM_RGB[stem.id].join(',')})` }}
                    onClick={() => toggleStem(stem.id)}
                  >
                    <span className={styles.swatch} aria-hidden="true" />
                    <span className={styles.stemText}>
                      <span className={styles.stemName}>{stem.label}</span>
                      <span className={styles.stemHint}>{stem.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>

            <p className={styles.truth}>
              The model produces all six stems in one pass whatever you pick here, so leaving some
              out does not make the graphics card finish sooner. It does cut the reconstruction, the
              memory and the export time — which on a long track is most of the wait after the run.
            </p>
          </div>
        </Panel>

        <div className={styles.group}>
          <Panel title="Model">
            <div className={styles.variants}>
              {(['fp16', 'fp32'] as const).map((dtype) => {
                const variant = BS_ROFORMER_SW_6STEM.variants[dtype];
                const on = settings.dtype === dtype;
                const cached = cachedFor(dtype);
                return (
                  <button
                    key={dtype}
                    type="button"
                    className={styles.variant}
                    data-on={on}
                    aria-pressed={on}
                    onClick={() => {
                      setTouchedDtype(true);
                      updateSettings({ dtype });
                    }}
                  >
                    <span className={styles.variantRadio} aria-hidden="true" />
                    <span className={styles.variantBody}>
                      <span className={styles.variantName}>
                        {variant.label} · {formatBytes(variant.byteLength)}
                        {cached ? ' · cached' : ''}
                      </span>
                      <span className={styles.variantNote}>{variant.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            <ModelStorage
              storage={storage}
              deleting={deleting}
              onDelete={(dtype) => void removeModel(dtype)}
            />
          </Panel>

          <Panel title="Segment overlap">
            <div className={styles.group}>
              <div className={styles.sliderRow}>
                <input
                  type="range"
                  className={styles.slider}
                  min={0}
                  max={0.5}
                  step={0.05}
                  value={settings.overlap}
                  aria-label="Segment overlap"
                  onChange={(event) => updateSettings({ overlap: Number(event.target.value) })}
                />
                <span className={styles.sliderValue}>
                  {Math.round(settings.overlap * 100)}% overlap
                </span>
              </div>
              <p className={styles.variantNote}>
                Audio is separated in four-second segments and cross-faded back together. Where two
                segments overlap, the model has separated that moment twice and the two answers are
                averaged — which is the one control you have over the ticks and hiss a stem can pick
                up. More overlap means more segments, so a longer run.
              </p>
              <p className={styles.truth}>{overlapNote(settings.overlap)}</p>
            </div>
          </Panel>

          <LayerPanel report={report} />
        </div>
      </div>

      <div className={styles.actions}>
        <Button
          variant="primary"
          size="lg"
          disabled={!layer.separates}
          onClick={() => void (queued ? startQueue() : startSession())}
        >
          {queued ? 'Process queue' : 'Separate'}
        </Button>
        <span className={styles.variantNote}>
          {layer.separates
            ? null
            : `${layer.label} cannot run this model. Choose ONNX Runtime Web under AI layer to separate this track. `}
          {cachedFor(settings.dtype)
            ? 'The model is already on this device, so the run starts immediately.'
            : !online
              ? `You are offline. The first run downloads ${formatBytes(BS_ROFORMER_SW_6STEM.variants[settings.dtype].byteLength)}, so it needs a connection once.`
              : report && !report.storage.opfs
                ? `First run downloads ${formatBytes(BS_ROFORMER_SW_6STEM.variants[settings.dtype].byteLength)}. This browser cannot store it, so it downloads again next visit.`
                : `First run downloads ${formatBytes(BS_ROFORMER_SW_6STEM.variants[settings.dtype].byteLength)} once and keeps it.`}
        </span>
      </div>
    </div>
  );
}

type StorageState = Awaited<ReturnType<typeof storageApi.modelStorageUsage>>;

/**
 * What the model costs this device, and the way to give the space back.
 *
 * The weights are the one large thing Stemina keeps, so they get a plain
 * line: how much, whether the browser has promised to keep it, and a delete
 * button per stored variant.
 */
function ModelStorage({
  storage,
  deleting,
  onDelete,
}: {
  readonly storage: StorageState | null;
  readonly deleting: ModelDtype | null;
  readonly onDelete: (dtype: ModelDtype) => void;
}) {
  if (!storage || storage.variants.length === 0) return null;
  const stored = storage.variants
    .map((v) => `${BS_ROFORMER_SW_6STEM.variants[v.dtype].label} ${formatBytes(v.bytes)}`)
    .join(' + ');
  return (
    <div className={styles.storage} data-testid="model-storage">
      <p className={styles.variantNote}>
        On this device: {stored}.{' '}
        {storage.persisted
          ? 'The browser has agreed to keep it.'
          : 'The browser may clear it if the disk gets full.'}
        {storage.quotaBytes
          ? ` ${formatBytes(storage.quotaBytes - (storage.usageBytes ?? 0))} free for this site.`
          : ''}
      </p>
      <div className={styles.storageActions}>
        {storage.variants.map((v) => (
          <Button
            key={v.dtype}
            variant="quiet"
            size="sm"
            disabled={deleting !== null}
            onClick={() => onDelete(v.dtype)}
          >
            {deleting === v.dtype
              ? 'Deleting…'
              : `Delete ${BS_ROFORMER_SW_6STEM.variants[v.dtype].label.toLowerCase()} model`}
          </Button>
        ))}
      </div>
    </div>
  );
}

/**
 * A deliberately coarse estimate.
 *
 * Better to say "a few minutes" and be right than to show a precise figure
 * derived from a benchmark this device has never run.
 *
 * The handheld multiplier is a guess and is marked as one on screen. A phone
 * GPU has a fraction of a laptop's throughput and throttles once it is warm,
 * so quoting the desktop figure would be the one number here that is
 * confidently wrong.
 */
function estimateRuntime(
  durationSeconds: number,
  device: string | null,
  handheld: boolean,
): string {
  if (!device) return 'checking device';
  const factor = (device === 'webgpu' ? 0.4 : 4) * (handheld ? 6 : 1);
  // Building the graph on the CPU is a fixed cost before the first segment:
  // about 45 s on a 4-core desktop (Chrome 156, WebAssembly). Without it an
  // 8 s clip was quoted "well under a minute" and took 1:08.
  const setup = device === 'webgpu' ? 0 : 45 * (handheld ? 2 : 1);
  const seconds = durationSeconds * factor + setup;
  const hedge = handheld ? ', at a guess' : '';
  if (seconds < 60) return `well under a minute${hedge}`;
  if (seconds < 300) return `roughly ${Math.round(seconds / 60)} minutes${hedge}`;
  return `${Math.round(seconds / 60)} minutes or so${hedge}`;
}
