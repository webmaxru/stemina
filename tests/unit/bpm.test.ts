import { describe, expect, it } from 'vitest';
import {
  chooseBeatMarkerStride,
  createBeatGrid,
  nearestBeatSample,
  snapRegionToBeats,
  type BpmDetection,
} from '../../src/audio/bpm';

describe('BPM beat grid', () => {
  it('keeps short tracks readable with every fourth beat', () => {
    expect(chooseBeatMarkerStride(75, 120)).toBe(4);
  });

  it('reduces marker density for long tracks', () => {
    expect(chooseBeatMarkerStride(360, 120)).toBe(16);
  });

  it('creates beat positions from the detected tempo and phase', () => {
    expect(createBeatGrid(120, 10, 22050, 0.25).slice(0, 4)).toEqual([
      5513, 16538, 27563, 38588,
    ]);
  });

  it('snaps to the closest beat without leaving the track', () => {
    const detection = {
      bpm: 120,
      confidence: 0.9,
      durationSeconds: 10,
      sampleRate: 44100,
      beatSamples: createBeatGrid(120, 10, 44100, 0),
      markerStride: 4,
    } satisfies BpmDetection;

    expect(nearestBeatSample(23000, detection)).toBe(22050);
    expect(nearestBeatSample(999999, detection)).toBe(418950);
    expect(snapRegionToBeats({ start: 23000, end: 100000 }, detection, 441000)).toEqual({
      start: 22050,
      end: 110250,
    });
  });
});
