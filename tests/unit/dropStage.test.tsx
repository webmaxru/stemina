// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type * as SampleModule from '../../src/features/ingest/sample';

/**
 * The sample is offered from the launch banner and from the drop zone, and a
 * banner link cannot be disabled while it loads. Without a guard a double
 * click fetched the sample twice and queued two copies of it.
 */

let resolveSample: ((file: File) => void) | null = null;
const loadSampleFile = vi.fn(
  () =>
    new Promise<File>((resolve) => {
      resolveSample = resolve;
    }),
);

vi.mock('../../src/features/ingest/sample', async (importOriginal) => ({
  ...(await importOriginal<typeof SampleModule>()),
  loadSampleFile: () => loadSampleFile(),
}));

const { DropStage } = await import('../../src/features/ingest/DropStage');
const { useQueue } = await import('../../src/state/queueStore');
const captureUsage = vi.hoisted(() => vi.fn());
vi.mock('../../src/posthog', () => ({ track: captureUsage }));

beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  HTMLCanvasElement.prototype.getContext = (() =>
    null) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  resolveSample = null;
  loadSampleFile.mockClear();
  captureUsage.mockClear();
});

function sampleButtons(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('button')].filter((button) =>
    /sample/i.test(button.textContent ?? ''),
  );
}

describe('DropStage sample', () => {
  it('queues the sample once however many times it is clicked', async () => {
    const addFiles = vi.fn(async () => undefined);
    useQueue.setState({ addFiles });

    host = document.createElement('div');
    document.body.append(host);
    const created = createRoot(host);
    root = created;
    await act(async () => created.render(<DropStage />));

    const buttons = sampleButtons();
    expect(buttons.length).toBeGreaterThan(0);
    await act(async () => {
      for (const button of buttons) {
        button.click();
        button.click();
      }
    });
    expect(loadSampleFile).toHaveBeenCalledTimes(1);

    await act(async () => resolveSample?.(new File(['x'], 'sample.mp3')));
    expect(addFiles).toHaveBeenCalledTimes(1);
    expect(captureUsage.mock.calls).toEqual([['sample_track_selected']]);

    // Once it has landed, the sample can be asked for again.
    await act(async () => sampleButtons()[0]?.click());
    expect(loadSampleFile).toHaveBeenCalledTimes(2);
  });

  it('counts a handled sample failure without forwarding the exception or filename', async () => {
    loadSampleFile.mockRejectedValueOnce(new Error('Cannot read private-session.wav'));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root?.render(<DropStage />));
    await act(async () => sampleButtons()[0]?.click());
    expect(captureUsage.mock.calls).toEqual([['operation_failed', { operation: 'demo' }]]);
  });
});
