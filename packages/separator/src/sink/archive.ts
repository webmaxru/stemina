import { listDirectories, readJson, removeDirectory, resolveFile, writeJson } from '../cache/opfs';
import type { StemId } from '../contract';
import {
  MANIFEST_NAME,
  OpfsStemSink,
  SOURCE_AUDIO_NAME,
  START_MARKER,
  type SourceAudio,
  type SessionManifest,
} from './opfsStemSink';
import { PEAK_BUCKET_SAMPLES, type StemResult, type StemSink } from './stemSink';

/**
 * Finished separations, kept on disk so a reload is not a repeat.
 *
 * Separating a five-minute track costs minutes of GPU time and several hundred
 * megabytes of writing. Losing that to a refresh, a crashed tab, or a laptop
 * going to sleep is the difference between a tool and a demo — and the stems
 * are already sitting in the origin private file system, because that is where
 * they were streamed to in the first place. All that was missing was a record
 * of what they are.
 */

const SESSIONS = ['sessions'];
const BPM_NAME = 'bpm.json';

export interface SavedBpm {
  readonly bpm: number;
  readonly confidence: number;
  readonly durationSeconds: number;
  readonly sampleRate: number;
  readonly beatSamples: readonly number[];
  readonly markerStride: number;
}

function isSavedBpm(value: unknown): value is SavedBpm {
  if (typeof value !== 'object' || value === null) return false;
  const bpm = value as Partial<SavedBpm>;
  return (
    Number.isFinite(bpm.bpm) &&
    Number.isFinite(bpm.confidence) &&
    Number.isFinite(bpm.durationSeconds) &&
    Number.isFinite(bpm.sampleRate) &&
    Number.isFinite(bpm.markerStride) &&
    Array.isArray(bpm.beatSamples) &&
    bpm.beatSamples.every((sample) => Number.isFinite(sample))
  );
}

function isSourceAudio(value: unknown): value is SourceAudio {
  if (typeof value !== 'object' || value === null) return false;
  const source = value as Partial<SourceAudio>;
  const size = source.size;
  return (
    typeof source.name === 'string' &&
    typeof source.type === 'string' &&
    typeof size === 'number' &&
    Number.isFinite(size) &&
    size >= 0
  );
}

/** How many finished sessions to keep. Older ones are removed on startup. */
const KEEP_SESSIONS = 3;

/**
 * How long an unfinished directory is left alone before it counts as debris.
 *
 * Long enough that no plausible separation is still running — a WASM-only run
 * on a long track is minutes, not hours — and short enough that a crash does
 * not leave a gigabyte stranded for a week.
 */
const ABANDONED_AFTER_MS = 6 * 60 * 60 * 1000;

export interface SavedSession {
  readonly id: string;
  readonly sourceName: string;
  readonly createdAt: number;
  readonly lengthSamples: number;
  readonly sampleRate: number;
  readonly durationSeconds: number;
  readonly stemCount: number;
  /** Total bytes on disk, so the UI can offer an informed delete. */
  readonly byteLength: number;
}

async function readManifest(id: string): Promise<SessionManifest | null> {
  const manifest = await readJson<SessionManifest>([...SESSIONS, id], MANIFEST_NAME);
  if (!manifest || manifest.version !== 1) return null;
  if (!Array.isArray(manifest.stems) || manifest.stems.length === 0) return null;
  if (!(manifest.lengthSamples > 0)) return null;
  return manifest;
}

/** Every finished session on this device, newest first. */
export async function listSavedSessions(): Promise<SavedSession[]> {
  const ids = await listDirectories(SESSIONS);
  const sessions: SavedSession[] = [];

  for (const id of ids) {
    const manifest = await readManifest(id);
    // A directory without a valid manifest is an interrupted run, not a
    // session. Offering to restore one would restore truncated audio.
    if (!manifest) continue;

    sessions.push({
      id,
      sourceName: manifest.sourceName,
      createdAt: manifest.createdAt,
      lengthSamples: manifest.lengthSamples,
      sampleRate: manifest.sampleRate,
      durationSeconds: manifest.lengthSamples / manifest.sampleRate,
      stemCount: manifest.stems.length,
      // Two channels of float32 per stem, plus peaks, which round to nothing.
      byteLength:
        manifest.stems.length * 2 * manifest.lengthSamples * 4 +
        (isSourceAudio(manifest.sourceAudio) ? manifest.sourceAudio.size : 0),
    });
  }

  return sessions.sort((a, b) => b.createdAt - a.createdAt);
}

export interface RestoredSession {
  readonly sink: StemSink;
  readonly stems: readonly StemResult[];
  readonly sourceName: string;
  readonly lengthSamples: number;
  readonly sampleRate: number;
  readonly sourceFile: File | null;
  readonly bpm: SavedBpm | null;
}

/**
 * Reopen a finished session.
 *
 * Stems stay on disk until something asks to play or export them. The original
 * source file is read back so the session can decode it for BPM analysis.
 */
export async function openSavedSession(id: string): Promise<RestoredSession | null> {
  const manifest = await readManifest(id);
  if (!manifest) return null;

  const buckets = Math.max(1, Math.ceil(manifest.lengthSamples / PEAK_BUCKET_SAMPLES));
  const sink = OpfsStemSink.restore(manifest);
  const stems: StemResult[] = [];

  for (const summary of manifest.summaries) {
    const handle = await resolveFile([...SESSIONS, id], `${summary.id}-peaks.f32`, false);
    if (!handle) return null;

    const buffer = await (await handle.getFile()).arrayBuffer();
    const all = new Float32Array(buffer);
    if (all.length !== buckets * 2) return null;

    stems.push({
      id: summary.id,
      index: summary.index,
      sampleRate: manifest.sampleRate,
      channels: 2,
      lengthSamples: manifest.lengthSamples,
      peakAmplitude: summary.peakAmplitude,
      rms: summary.rms,
      silent: summary.silent,
      peaks: {
        min: all.subarray(0, buckets),
        max: all.subarray(buckets),
        bucketSamples: PEAK_BUCKET_SAMPLES,
      },
    });
  }

  if (stems.length === 0) return null;
  sink.applyRestoredResults(stems);

  let sourceFile: File | null = null;
  const source = isSourceAudio(manifest.sourceAudio) ? manifest.sourceAudio : null;
  if (source) {
    const handle = await resolveFile([...SESSIONS, id], SOURCE_AUDIO_NAME, false);
    if (handle) {
      const file = await handle.getFile();
      if (file.size === source.size) {
        sourceFile = new File([await file.arrayBuffer()], source.name, { type: source.type });
      }
    }
  }
  const savedBpm = await readJson<unknown>([...SESSIONS, id], BPM_NAME);

  return {
    sink,
    stems,
    sourceName: manifest.sourceName,
    lengthSamples: manifest.lengthSamples,
    sampleRate: manifest.sampleRate,
    sourceFile,
    bpm: isSavedBpm(savedBpm) ? savedBpm : null,
  };
}

export async function writeSavedBpm(id: string, bpm: SavedBpm): Promise<boolean> {
  try {
    await writeJson([...SESSIONS, id], BPM_NAME, bpm);
    return true;
  } catch {
    return false;
  }
}

export async function deleteSavedSession(id: string): Promise<void> {
  await removeDirectory([...SESSIONS, id]);
}

const SAMPLE_BIN_NAME = 'samples.json';

/**
 * One cut, as it survives a reload.
 *
 * A region and a name, never audio. The stems it points into are already on
 * disk, so storing the samples themselves would duplicate hundreds of megabytes
 * to record what two integers already say.
 */
export interface SavedSample {
  readonly name: string;
  readonly stemId: StemId;
  readonly stemIndex: number;
  readonly start: number;
  readonly end: number;
  readonly fadeMs: number;
  readonly peakAmplitude: number;
  readonly rms: number;
}

interface SampleBinFile {
  readonly version: 1;
  readonly samples: readonly SavedSample[];
}

function isUsableSample(value: unknown, lengthSamples: number): value is SavedSample {
  if (typeof value !== 'object' || value === null) return false;
  const sample = value as Partial<SavedSample>;
  return (
    typeof sample.name === 'string' &&
    typeof sample.stemId === 'string' &&
    Number.isFinite(sample.stemIndex) &&
    Number.isFinite(sample.start) &&
    Number.isFinite(sample.end) &&
    (sample.start as number) >= 0 &&
    (sample.end as number) > (sample.start as number) &&
    (sample.end as number) <= lengthSamples
  );
}

/**
 * Read back the cuts made against a session.
 *
 * Anything that no longer describes a range inside the stems is dropped rather
 * than repaired: a sample pointing past the end of the audio would export
 * silence, and silently exporting the wrong thing is worse than losing a cut.
 */
export async function readSampleBin(id: string): Promise<SavedSample[]> {
  const manifest = await readManifest(id);
  if (!manifest) return [];

  const file = await readJson<SampleBinFile>([...SESSIONS, id], SAMPLE_BIN_NAME);
  if (!file || file.version !== 1 || !Array.isArray(file.samples)) return [];

  return file.samples.filter((sample) => isUsableSample(sample, manifest.lengthSamples));
}

export async function writeSampleBin(
  id: string,
  samples: readonly SavedSample[],
): Promise<void> {
  try {
    await writeJson([...SESSIONS, id], SAMPLE_BIN_NAME, {
      version: 1,
      samples,
    } satisfies SampleBinFile);
  } catch {
    // The cuts are held in memory regardless; only the reload shortcut is lost.
  }
}

/**
 * Drop everything but the most recent sessions.
 *
 * Six stereo stems cost 48 bytes per input sample, so three five-minute tracks
 * is already about 1.9 GB. Keeping them indefinitely would fill the origin's
 * quota and start breaking the model cache, which is the one thing that must
 * survive.
 */
export async function pruneSavedSessions(keep = KEEP_SESSIONS): Promise<number> {
  const sessions = await listSavedSessions();
  const doomed = sessions.slice(keep);
  for (const session of doomed) await deleteSavedSession(session.id);

  const known = new Set(sessions.map((session) => session.id));
  const cutoff = Date.now() - ABANDONED_AFTER_MS;

  for (const id of await listDirectories(SESSIONS)) {
    if (known.has(id)) continue;

    // No manifest: either a run that died, or one happening right now in
    // another tab. Only the first is old enough to delete.
    const marker = await readJson<{ startedAt: number }>([...SESSIONS, id], START_MARKER);
    if (marker && marker.startedAt > cutoff) continue;

    await deleteSavedSession(id);
  }

  return doomed.length;
}
