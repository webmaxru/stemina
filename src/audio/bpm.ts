import { analyzeFullBuffer, type Tempo } from 'realtime-bpm-analyzer';
import type { DecodedAudio } from './decode';
import type { Region } from '@stemina/separator';

export interface BpmDetection {
  readonly bpm: number;
  readonly confidence: number;
  readonly durationSeconds: number;
  readonly sampleRate: number;
  readonly beatSamples: readonly number[];
  readonly markerStride: number;
}

/** Keep the ruler useful without turning a long track into a barcode. */
export function chooseBeatMarkerStride(durationSeconds: number, bpm: number): number {
  const beats = (durationSeconds * bpm) / 60;
  if (durationSeconds <= 120 || beats <= 180) return 4;
  if (durationSeconds <= 300 || beats <= 600) return 8;
  return 16;
}

export function createBeatGrid(
  bpm: number,
  durationSeconds: number,
  sampleRate: number,
  phaseSeconds = 0,
): readonly number[] {
  if (!Number.isFinite(bpm) || bpm <= 0 || durationSeconds <= 0) return [];
  const step = (60 * sampleRate) / bpm;
  const length = Math.ceil(durationSeconds * sampleRate);
  const first = Math.max(0, Math.round(phaseSeconds * sampleRate));
  const beats: number[] = [];
  for (let sample = first; sample < length; sample += step) {
    beats.push(Math.round(sample));
  }
  return beats;
}

export function nearestBeatSample(sample: number, detection: BpmDetection): number {
  const beats = detection.beatSamples;
  if (beats.length === 0) return Math.max(0, Math.round(sample));
  let best = beats[0];
  let bestDistance = Math.abs(sample - best);
  for (let index = 1; index < beats.length; index++) {
    const candidate = beats[index];
    const distance = Math.abs(sample - candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

export function snapRegionToBeats(
  region: Region,
  detection: BpmDetection,
  lengthSamples: number,
): Region {
  const start = Math.max(0, Math.min(lengthSamples, nearestBeatSample(region.start, detection)));
  const end = Math.max(start, Math.min(lengthSamples, nearestBeatSample(region.end, detection)));
  return { start, end };
}

const MAX_ANALYSIS_SECONDS = 5 * 60;

function createAudioBuffer(audio: DecodedAudio): AudioBuffer {
  const context = new OfflineAudioContext(1, 1, audio.sourceSampleRate);
  const length = Math.min(audio.lengthSamples, MAX_ANALYSIS_SECONDS * 44100);
  const buffer = context.createBuffer(2, length, 44100);
  buffer.getChannelData(0).set(audio.left.subarray(0, length));
  buffer.getChannelData(1).set(audio.right.subarray(0, length));
  return buffer;
}

function chooseTempo(tempos: readonly Tempo[]): Tempo | null {
  return tempos.find((tempo) => Number.isFinite(tempo.tempo) && tempo.tempo > 0) ?? null;
}

function estimateBeatPhaseSamples(audio: DecodedAudio, bpm: number): number {
  const step = (60 * 44100) / bpm;
  const observationLength = Math.min(audio.lengthSamples, 30 * 44100);
  const bucketSize = 256;
  const energies = new Float32Array(Math.ceil(observationLength / bucketSize));

  for (let start = 0; start < observationLength; start += bucketSize) {
    const end = Math.min(observationLength, start + bucketSize);
    let energy = 0;
    for (let sample = start; sample < end; sample++) {
      energy += Math.abs((audio.left[sample] + audio.right[sample]) * 0.5);
    }
    energies[Math.floor(start / bucketSize)] = energy / Math.max(1, end - start);
  }

  let bestPhase = 0;
  let bestScore = -Infinity;
  const searchStep = Math.max(32, Math.round(step / 128));
  for (let phase = 0; phase < step; phase += searchStep) {
    let score = 0;
    for (let beat = phase; beat < observationLength; beat += step) {
      score += energies[Math.min(energies.length - 1, Math.round(beat / bucketSize))] ?? 0;
    }
    if (score > bestScore) {
      bestScore = score;
      bestPhase = phase;
    }
  }
  return bestPhase;
}

/**
 * Analyze the decoded source without sending it anywhere. The analyzer exposes
 * a global tempo; beat positions use that tempo and an onset-derived phase.
 * Variable-tempo tracks remain intentionally unlabelled rather than showing a
 * misleading fixed grid.
 */
export async function detectBpm(audio: DecodedAudio): Promise<BpmDetection> {
  const tempos = await analyzeFullBuffer(createAudioBuffer(audio));
  const tempo = chooseTempo(tempos);
  if (!tempo) throw new Error('No stable beat pattern was found in this track.');

  const phaseSamples = estimateBeatPhaseSamples(audio, tempo.tempo);
  const beatSamples = createBeatGrid(
    tempo.tempo,
    audio.durationSeconds,
    44100,
    phaseSamples / 44100,
  );
  return {
    bpm: tempo.tempo,
    confidence: tempo.confidence,
    durationSeconds: audio.durationSeconds,
    sampleRate: 44100,
    beatSamples,
    markerStride: chooseBeatMarkerStride(audio.durationSeconds, tempo.tempo),
  };
}
