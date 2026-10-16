// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpfsStemSink, type StemSink } from '@stemina/separator';
import { useQueue } from '../../src/state/queueStore';
import { isResultSaved, useSession, type Phase } from '../../src/state/sessionStore';

function audioFile(name: string): File {
  return new File(['audio'], name, { type: 'audio/mpeg' });
}

/** A sink that reports whether its result reached OPFS, and nothing else. */
function opfsSink(persisted: boolean): StemSink {
  const sink = Object.create(OpfsStemSink.prototype) as OpfsStemSink;
  Object.defineProperty(sink, 'persisted', { value: persisted });
  Object.defineProperty(sink, 'dispose', { value: vi.fn(async () => undefined) });
  return sink;
}

const originalSession = useSession.getState();

beforeEach(() => {
  useQueue.getState().resetQueue();
  useSession.setState({
    phase: 'idle',
    failure: null,
    sink: opfsSink(true),
    savedSessionId: null,
    selectFile: originalSession.selectFile,
    start: originalSession.start,
    cancel: originalSession.cancel,
    restoreSession: originalSession.restoreSession,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  useQueue.getState().resetQueue();
});

describe('processing queue', () => {
  it('prepares the first file and then processes every item in order', async () => {
    const calls: string[] = [];

    useSession.setState({
      selectFile: vi.fn(async (file: File) => {
        calls.push(`decode:${file.name}`);
        useSession.setState({
          phase: 'configuring',
          savedSessionId: `run-${file.name}`,
          failure: null,
        });
      }),
      start: vi.fn(async () => {
        const active = useQueue
          .getState()
          .items.find((item) => item.id === useQueue.getState().activeId);
        calls.push(`separate:${active?.file.name}`);
        useSession.setState({ phase: 'complete', failure: null });
      }),
    });

    await useQueue.getState().addFiles([audioFile('one.mp3'), audioFile('two.mp3')]);

    expect(useQueue.getState().items.map((item) => item.status)).toEqual(['ready', 'queued']);

    await useQueue.getState().start();

    expect(calls).toEqual([
      'decode:one.mp3',
      'separate:one.mp3',
      'decode:two.mp3',
      'separate:two.mp3',
    ]);
    expect(useQueue.getState().items.map((item) => item.status)).toEqual(['complete', 'complete']);
    expect(useQueue.getState().running).toBe(false);
  });

  it('records a failure and continues with the next file', async () => {
    useSession.setState({
      selectFile: vi.fn(async (file: File) => {
        const failed = file.name === 'broken.mp3';
        useSession.setState({
          phase: failed ? 'failed' : 'configuring',
          savedSessionId: `run-${file.name}`,
          failure: failed ? { message: 'That file is damaged.', hint: 'Try another copy.' } : null,
        });
      }),
      start: vi.fn(async () => {
        useSession.setState({ phase: 'complete', failure: null });
      }),
    });

    await useQueue.getState().addFiles([audioFile('broken.mp3'), audioFile('good.mp3')]);
    await useQueue.getState().start();

    const [broken, good] = useQueue.getState().items;
    expect(broken?.status).toBe('failed');
    expect(broken?.error?.message).toBe('That file is damaged.');
    expect(good?.status).toBe('complete');
  });

  it('allows queued files to be reordered and removed', async () => {
    useSession.setState({
      selectFile: vi.fn(async () => {
        useSession.setState({ phase: 'configuring', failure: null });
      }),
    });

    await useQueue
      .getState()
      .addFiles([audioFile('one.mp3'), audioFile('two.mp3'), audioFile('three.mp3')]);

    const [, two, three] = useQueue.getState().items;
    expect(two).toBeDefined();
    expect(three).toBeDefined();

    useQueue.getState().move(three.id, -1);
    useQueue.getState().remove(two.id);

    expect(useQueue.getState().items.map((item) => item.file.name)).toEqual([
      'one.mp3',
      'three.mp3',
    ]);
  });

  it('retries a failed item immediately', async () => {
    let attempts = 0;
    useSession.setState({
      selectFile: vi.fn(async () => {
        attempts += 1;
        useSession.setState({
          phase: attempts === 1 ? 'failed' : 'configuring',
          failure: attempts === 1 ? { message: 'Decode failed.', hint: 'Retry.' } : null,
        });
      }),
    });

    await useQueue.getState().addFiles([audioFile('broken.mp3')]);
    expect(useQueue.getState().items[0]?.status).toBe('failed');

    useQueue.getState().retry(useQueue.getState().items[0]?.id ?? '');

    await vi.waitFor(() => expect(useQueue.getState().items[0]?.status).toBe('ready'));
    expect(useQueue.getState().items[0]?.error).toBeNull();
  });

  it('pauses without discarding the active or pending work', async () => {
    let finishStart: (() => void) | undefined;
    useSession.setState({
      selectFile: vi.fn(async () => {
        useSession.setState({ phase: 'configuring', failure: null });
      }),
      start: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishStart = () => {
              useSession.setState({ phase: 'configuring' as Phase });
              resolve();
            };
          }),
      ),
      cancel: vi.fn(() => {
        finishStart?.();
      }),
    });

    await useQueue.getState().addFiles([audioFile('one.mp3'), audioFile('two.mp3')]);
    const running = useQueue.getState().start();
    await vi.waitFor(() => expect(useQueue.getState().running).toBe(true));

    useQueue.getState().pause();
    await running;

    expect(useQueue.getState().running).toBe(false);
    expect(useQueue.getState().items.map((item) => item.status)).toEqual(['ready', 'queued']);
  });

  it('does not replace a prepared track by opening an older result', async () => {
    const restoreSession = vi.fn(async () => undefined);
    useSession.setState({
      selectFile: vi.fn(async () => {
        useSession.setState({ phase: 'configuring', failure: null });
      }),
      restoreSession,
    });

    await useQueue.getState().addFiles([audioFile('ready.mp3')]);
    useQueue.setState((state) => ({
      items: [
        {
          id: 'done',
          file: audioFile('done.mp3'),
          status: 'complete',
          error: null,
          savedSessionId: 'run-done',
          unsaved: false,
        },
        ...state.items,
      ],
    }));

    await useQueue.getState().open('done');

    expect(restoreSession).not.toHaveBeenCalled();
    expect(useQueue.getState().items.find((item) => item.file.name === 'ready.mp3')?.status).toBe(
      'ready',
    );
  });
});

describe('a result that storage refused', () => {
  function sessionWithSpill(spilled: string) {
    const calls: string[] = [];
    useSession.setState({
      selectFile: vi.fn(async (file: File) => {
        calls.push(`decode:${file.name}`);
        useSession.setState({
          phase: 'configuring',
          savedSessionId: `run-${file.name}`,
          failure: null,
          sink: null,
        });
      }),
      start: vi.fn(async () => {
        const active = useQueue
          .getState()
          .items.find((item) => item.id === useQueue.getState().activeId);
        calls.push(`separate:${active?.file.name}`);
        useSession.setState({
          phase: 'complete',
          failure: null,
          sink: opfsSink(active?.file.name !== spilled),
        });
      }),
    });
    return calls;
  }

  it('recognises only a persisted OPFS sink as saved', () => {
    expect(isResultSaved(opfsSink(true))).toBe(true);
    expect(isResultSaved(opfsSink(false))).toBe(false);
    expect(isResultSaved(null)).toBe(false);
    expect(isResultSaved({} as StemSink)).toBe(false);
  });

  it('holds the queue instead of preparing the next track over it', async () => {
    const calls = sessionWithSpill('one.mp3');
    await useQueue.getState().addFiles([audioFile('one.mp3'), audioFile('two.mp3')]);
    await useQueue.getState().start();

    expect(calls).toEqual(['decode:one.mp3', 'separate:one.mp3']);
    const [one, two] = useQueue.getState().items;
    expect(one).toMatchObject({ status: 'complete', unsaved: true, savedSessionId: null });
    expect(two?.status).toBe('queued');
    expect(useQueue.getState().heldId).toBe(one?.id);
    expect(useQueue.getState().running).toBe(false);
  });

  it('does not auto-prepare files added while held', async () => {
    const calls = sessionWithSpill('one.mp3');
    await useQueue.getState().addFiles([audioFile('one.mp3')]);
    await useQueue.getState().start();
    await useQueue.getState().addFiles([audioFile('two.mp3')]);

    expect(calls).toEqual(['decode:one.mp3', 'separate:one.mp3']);
    expect(useQueue.getState().items[1]?.status).toBe('queued');
  });

  it('refuses to open anything while held', async () => {
    const restoreSession = vi.fn(async () => undefined);
    sessionWithSpill('one.mp3');
    useSession.setState({ restoreSession });
    await useQueue.getState().addFiles([audioFile('one.mp3')]);
    await useQueue.getState().start();
    useQueue.setState((state) => ({
      items: [
        ...state.items,
        {
          id: 'old',
          file: audioFile('old.mp3'),
          status: 'complete',
          error: null,
          savedSessionId: 'run-old',
          unsaved: false,
        },
      ],
    }));

    await useQueue.getState().open('old');
    expect(restoreSession).not.toHaveBeenCalled();
  });

  it('continues with the next track only when asked', async () => {
    const calls = sessionWithSpill('one.mp3');
    await useQueue.getState().addFiles([audioFile('one.mp3'), audioFile('two.mp3')]);
    await useQueue.getState().start();
    await useQueue.getState().start();

    expect(calls).toEqual([
      'decode:one.mp3',
      'separate:one.mp3',
      'decode:two.mp3',
      'separate:two.mp3',
    ]);
    expect(useQueue.getState().heldId).toBeNull();
    expect(useQueue.getState().items.map((item) => item.unsaved)).toEqual([true, false]);
    expect(useQueue.getState().items[1]?.savedSessionId).toBe('run-two.mp3');
  });

  it('prepares the next track when the held result is removed', async () => {
    const calls = sessionWithSpill('one.mp3');
    await useQueue.getState().addFiles([audioFile('one.mp3'), audioFile('two.mp3')]);
    await useQueue.getState().start();
    useQueue.getState().remove(useQueue.getState().heldId ?? '');

    await vi.waitFor(() => expect(useQueue.getState().items[0]?.status).toBe('ready'));
    expect(useQueue.getState().heldId).toBeNull();
    expect(calls.at(-1)).toBe('decode:two.mp3');
  });
});
