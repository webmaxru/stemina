import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  deleteSavedSession,
  listSavedSessions,
  openSavedSession,
  pruneSavedSessions,
  writeSavedBpm,
} from '../src/sink/archive';
import { OpfsStemSink } from '../src/sink/opfsStemSink';
import { removeDirectory, writeJson } from '../src/cache/opfs';
import type { StemId } from '../src/contract';

/**
 * Session restore, exercised against an in-memory stand-in for the origin
 * private file system.
 *
 * Faking the storage rather than the sink is deliberate: the thing worth
 * testing is the round trip through bytes on disk, because that is where the
 * mistakes live — a peak envelope written as `min` then `max` and read back
 * the other way round would produce a plausible-looking waveform that is
 * quietly wrong, and no amount of mocking `OpfsStemSink` would catch it.
 */

class FakeFile {
  readonly kind = 'file';
  bytes = new Uint8Array(0);

  async getFile(): Promise<File> {
    const bytes = this.bytes;
    return {
      size: bytes.byteLength,
      async arrayBuffer() {
        return bytes.slice().buffer;
      },
      async text() {
        return new TextDecoder().decode(bytes);
      },
    } as unknown as File;
  }

  async createWritable(options?: { keepExistingData?: boolean }): Promise<unknown> {
    if (!options?.keepExistingData) this.bytes = new Uint8Array(0);
    let cursor = 0;

    // The real stream takes strings as well as buffers, and `writeJson` relies
    // on that.
    const write = (chunk: Uint8Array | string): void => {
      const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
      const end = cursor + bytes.byteLength;
      if (end > this.bytes.byteLength) {
        const grown = new Uint8Array(end);
        grown.set(this.bytes);
        this.bytes = grown;
      }
      this.bytes.set(bytes, cursor);
      cursor = end;
    };

    return {
      write: async (chunk: Uint8Array | string) => write(chunk),
      seek: async (offset: number) => {
        cursor = offset;
      },
      close: async () => undefined,
      abort: async () => undefined,
    };
  }
}

class FakeDir {
  readonly kind = 'directory';
  readonly files = new Map<string, FakeFile>();
  readonly dirs = new Map<string, FakeDir>();

  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FakeDir> {
    const existing = this.dirs.get(name);
    if (existing) return existing;
    if (!options?.create) throw new Error('NotFoundError');
    const created = new FakeDir();
    this.dirs.set(name, created);
    return created;
  }

  async getFileHandle(name: string, options?: { create?: boolean }): Promise<FakeFile> {
    const existing = this.files.get(name);
    if (existing) return existing;
    if (!options?.create) throw new Error('NotFoundError');
    const created = new FakeFile();
    this.files.set(name, created);
    return created;
  }

  async removeEntry(name: string, options?: { recursive?: boolean }): Promise<void> {
    void options;
    if (!this.files.delete(name) && !this.dirs.delete(name)) throw new Error('NotFoundError');
  }

  async *entries(): AsyncGenerator<[string, { kind: 'file' | 'directory' }]> {
    for (const [name, handle] of this.files) yield [name, handle];
    for (const [name, handle] of this.dirs) yield [name, handle];
  }
}

let root: FakeDir;
const originalNavigator = globalThis.navigator;

beforeEach(() => {
  root = new FakeDir();
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { storage: { getDirectory: async () => root } },
  });
});

afterEach(() => {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: originalNavigator,
  });
});

const STEMS: readonly StemId[] = ['bass', 'vocals'];
const LENGTH = 4096;

async function writeSession(id: string, name: string): Promise<void> {
  const sink = new OpfsStemSink(id, name);
  await sink.begin(STEMS, LENGTH, 44100);

  for (let index = 0; index < STEMS.length; index++) {
    const left = new Float32Array(LENGTH);
    const right = new Float32Array(LENGTH);
    for (let i = 0; i < LENGTH; i++) {
      // Distinct, index-dependent content so a swapped stem or channel shows up.
      left[i] = Math.sin((i / LENGTH) * Math.PI * 2 * (index + 1)) * 0.5;
      right[i] = -left[i] * 0.5;
    }
    await sink.write(index, 0, left, right);
  }

  await sink.finish();
}

describe('session archive', () => {
  it('lists a finished session with its own metadata', async () => {
    await writeSession('run-a', 'Take Five.mp3');

    const sessions = await listSavedSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].id).toBe('run-a');
    expect(sessions[0].sourceName).toBe('Take Five.mp3');
    expect(sessions[0].stemCount).toBe(2);
    expect(sessions[0].durationSeconds).toBeCloseTo(LENGTH / 44100, 6);
  });

  it('restores stems whose audio and peaks match what was written', async () => {
    await writeSession('run-a', 'Take Five.mp3');

    const live = new OpfsStemSink('run-a');
    const restored = await openSavedSession('run-a');
    expect(restored).not.toBeNull();
    if (!restored) return;
    void live;

    expect(restored.sourceName).toBe('Take Five.mp3');
    expect(restored.stems.map((stem) => stem.id)).toEqual([...STEMS]);

    for (const stem of restored.stems) {
      expect(stem.lengthSamples).toBe(LENGTH);
      expect(stem.peakAmplitude).toBeGreaterThan(0.4);
      expect(stem.silent).toBe(false);

      // The envelope must come back the right way round: every bucket's
      // minimum below its maximum, and at least one bucket genuinely negative.
      const { min, max } = stem.peaks;
      expect(min.length).toBe(max.length);
      for (let i = 0; i < min.length; i++) expect(min[i]).toBeLessThanOrEqual(max[i]);
      expect(Math.min(...min)).toBeLessThan(0);
      expect(Math.max(...max)).toBeGreaterThan(0);
    }

    // And the audio itself, read back through the restored sink.
    const left = await restored.sink.read(0, 0);
    const right = await restored.sink.read(0, 1);
    expect(left.length).toBe(LENGTH);
    for (let i = 0; i < LENGTH; i += 97) {
      expect(left[i]).toBeCloseTo(Math.sin((i / LENGTH) * Math.PI * 2) * 0.5, 6);
      expect(right[i]).toBeCloseTo(-left[i] * 0.5, 6);
    }
  });

  it('restores the original source audio and detected BPM metadata', async () => {
    const source = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/mpeg' });
    const sink = new OpfsStemSink('run-a', 'Take Five.mp3', source);
    await sink.begin(STEMS, LENGTH, 44100);
    for (let index = 0; index < STEMS.length; index++) {
      await sink.write(index, 0, new Float32Array(LENGTH), new Float32Array(LENGTH));
    }
    await sink.finish();
    await writeSavedBpm('run-a', {
      bpm: 120,
      confidence: 0.9,
      durationSeconds: 1,
      sampleRate: 44100,
      beatSamples: [0, 22050],
      markerStride: 4,
    });

    const restored = await openSavedSession('run-a');
    expect(restored?.sourceFile).not.toBeNull();
    expect(restored?.sourceFile?.type).toBe('audio/mpeg');
    expect(await restored?.sourceFile?.arrayBuffer()).toEqual(
      new Uint8Array([1, 2, 3, 4]).buffer,
    );
    expect(restored?.bpm?.bpm).toBe(120);
    expect(restored?.bpm?.beatSamples).toEqual([0, 22050]);
  });

  it('ignores a directory with no manifest, so an interrupted run is never offered', async () => {
    const sink = new OpfsStemSink('run-broken', 'Half a track.mp3');
    await sink.begin(STEMS, LENGTH, 44100);
    await sink.write(0, 0, new Float32Array(64), new Float32Array(64));
    // No finish(): the manifest is never written.

    expect(await listSavedSessions()).toHaveLength(0);
    expect(await openSavedSession('run-broken')).toBeNull();
  });

  it('prunes to the newest sessions but leaves a run that may still be in flight', async () => {
    await writeSession('run-1', 'One.mp3');
    await writeSession('run-2', 'Two.mp3');
    await writeSession('run-3', 'Three.mp3');
    await writeSession('run-4', 'Four.mp3');

    // Just started — indistinguishable on disk from a second tab mid-run.
    const live = new OpfsStemSink('run-live');
    await live.begin(STEMS, LENGTH, 44100);

    // Started long ago and never finished: debris.
    const dead = new OpfsStemSink('run-dead');
    await dead.begin(STEMS, LENGTH, 44100);
    await writeJson(['sessions', 'run-dead'], 'started.json', {
      startedAt: Date.now() - 7 * 60 * 60 * 1000,
    });

    // Timestamps come from Date.now() and four writes can land in the same
    // millisecond, so assert on the count rather than on which one survived.
    const removed = await pruneSavedSessions(2);
    expect(removed).toBe(2);

    const left = await listSavedSessions();
    expect(left).toHaveLength(2);

    const dirs = root.dirs.get('stemina')?.dirs.get('sessions')?.dirs;
    expect(dirs?.has('run-live')).toBe(true);
    expect(dirs?.has('run-dead')).toBe(false);
  });

  it('keeps every finished session during normal cleanup', async () => {
    await writeSession('run-1', 'One.mp3');
    await writeSession('run-2', 'Two.mp3');
    await writeSession('run-3', 'Three.mp3');
    await writeSession('run-4', 'Four.mp3');

    const removed = await pruneSavedSessions();

    expect(removed).toBe(0);
    expect(await listSavedSessions()).toHaveLength(4);
  });

  it('deletes a session on request', async () => {
    await writeSession('run-a', 'Take Five.mp3');
    await deleteSavedSession('run-a');

    expect(await listSavedSessions()).toHaveLength(0);
    expect(await openSavedSession('run-a')).toBeNull();
  });

  it('reports nothing when the sessions directory does not exist', async () => {
    await removeDirectory(['sessions']);
    expect(await listSavedSessions()).toEqual([]);
  });
});
