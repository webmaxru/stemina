import { create } from 'zustand';
import { useSession, type FailureInfo } from './sessionStore';

export type QueueStatus = 'queued' | 'decoding' | 'ready' | 'processing' | 'complete' | 'failed';

export interface QueueItem {
  readonly id: string;
  readonly file: File;
  readonly status: QueueStatus;
  readonly error: FailureInfo | null;
  readonly savedSessionId: string | null;
}

interface QueueState {
  readonly items: readonly QueueItem[];
  readonly activeId: string | null;
  readonly running: boolean;

  addFiles(files: Iterable<File>): Promise<void>;
  start(): Promise<void>;
  pause(): void;
  move(id: string, direction: -1 | 1): void;
  remove(id: string): void;
  retry(id: string): void;
  clearFinished(): void;
  open(id: string): Promise<void>;
  resetQueue(): void;
}

let nextId = 0;
let generation = 0;

function updateItem(
  items: readonly QueueItem[],
  id: string,
  patch: Partial<Omit<QueueItem, 'id' | 'file'>>,
): readonly QueueItem[] {
  return items.map((item) => (item.id === id ? { ...item, ...patch } : item));
}

function queueItem(file: File): QueueItem {
  nextId += 1;
  return {
    id: `queue-${Date.now().toString(36)}-${nextId.toString(36)}`,
    file,
    status: 'queued',
    error: null,
    savedSessionId: null,
  };
}

function nextQueued(items: readonly QueueItem[]): QueueItem | undefined {
  return items.find((item) => item.status === 'queued');
}

async function prepare(id: string, run: number): Promise<boolean> {
  const item = useQueue.getState().items.find((candidate) => candidate.id === id);
  if (!item || item.status !== 'queued' || run !== generation) return false;

  useQueue.setState((state) => ({
    activeId: id,
    items: updateItem(state.items, id, { status: 'decoding', error: null }),
  }));

  await useSession.getState().selectFile(item.file);
  if (run !== generation) return false;

  const session = useSession.getState();
  if (session.phase === 'configuring') {
    useQueue.setState((state) => ({
      items: updateItem(state.items, id, {
        status: 'ready',
        savedSessionId: session.savedSessionId,
      }),
    }));
    return true;
  }

  useQueue.setState((state) => ({
    activeId: null,
    items: updateItem(state.items, id, {
      status: 'failed',
      error: session.failure ?? {
        message: 'This file could not be prepared.',
        hint: 'Try another copy or a different audio format.',
      },
      savedSessionId: session.savedSessionId,
    }),
  }));
  return false;
}

async function prepareNext(run: number): Promise<boolean> {
  while (run === generation) {
    const queued = nextQueued(useQueue.getState().items);
    if (!queued) return false;
    if (await prepare(queued.id, run)) return true;
  }
  return false;
}

export const useQueue = create<QueueState>((set, get) => ({
  items: [],
  activeId: null,
  running: false,

  async addFiles(files) {
    const additions = Array.from(files, queueItem);
    if (additions.length === 0) return;

    set((state) => ({ items: [...state.items, ...additions] }));

    if (get().activeId === null && !get().running) {
      const run = generation;
      await prepareNext(run);
    }
  },

  async start() {
    if (get().running) return;

    const run = ++generation;
    set({ running: true });

    while (run === generation) {
      let active = get().items.find((item) => item.id === get().activeId);

      if (!active || (active.status !== 'ready' && active.status !== 'processing')) {
        const prepared = await prepareNext(run);
        if (!prepared) {
          if (run !== generation) return;
          break;
        }
        active = get().items.find((item) => item.id === get().activeId);
      }

      if (!active || active.status !== 'ready') continue;

      set((state) => ({
        items: updateItem(state.items, active.id, { status: 'processing', error: null }),
      }));

      await useSession.getState().start();
      if (run !== generation) return;

      const session = useSession.getState();
      if (session.phase === 'complete') {
        set((state) => ({
          activeId: null,
          items: updateItem(state.items, active.id, {
            status: 'complete',
            savedSessionId: session.savedSessionId,
          }),
        }));
      } else {
        set((state) => ({
          activeId: null,
          items: updateItem(state.items, active.id, {
            status: 'failed',
            error: session.failure ?? {
              message: 'Processing stopped before this track finished.',
              hint: 'Retry the track when you are ready.',
            },
            savedSessionId: session.savedSessionId,
          }),
        }));
      }
    }

    if (run === generation) set({ running: false });
  },

  pause() {
    generation += 1;
    const activeId = get().activeId;
    set((state) => ({
      running: false,
      items: state.items.map((item) =>
        item.id === activeId && item.status === 'processing' ? { ...item, status: 'ready' } : item,
      ),
    }));
    useSession.getState().cancel();
  },

  move(id, direction) {
    set((state) => {
      const index = state.items.findIndex((item) => item.id === id);
      if (index < 0 || state.items[index]?.status !== 'queued') return state;

      const target = index + direction;
      if (target < 0 || target >= state.items.length || state.items[target]?.status !== 'queued') {
        return state;
      }

      const items = [...state.items];
      [items[index], items[target]] = [items[target] as QueueItem, items[index] as QueueItem];
      return { items };
    });
  },

  remove(id) {
    const removingActive = get().activeId === id;
    set((state) => {
      const item = state.items.find((candidate) => candidate.id === id);
      if (!item || item.status === 'decoding' || item.status === 'processing') return state;
      return {
        items: state.items.filter((candidate) => candidate.id !== id),
        activeId: state.activeId === id ? null : state.activeId,
      };
    });
    if (removingActive && !get().running) {
      useSession.getState().reset();
      void prepareNext(generation);
    }
  },

  retry(id) {
    set((state) => ({
      items: updateItem(state.items, id, { status: 'queued', error: null, savedSessionId: null }),
    }));
    if (!get().running && get().activeId === null) void prepareNext(generation);
  },

  clearFinished() {
    set((state) => ({
      items: state.items.filter((item) => item.status !== 'complete' && item.status !== 'failed'),
    }));
  },

  async open(id) {
    const item = get().items.find((candidate) => candidate.id === id);
    if (
      get().running ||
      get().activeId !== null ||
      item?.status !== 'complete' ||
      !item.savedSessionId
    ) {
      return;
    }

    set({ activeId: id });
    try {
      await useSession.getState().restoreSession(item.savedSessionId);
    } finally {
      set({ activeId: null });
      if (nextQueued(get().items)) void prepareNext(generation);
    }
  },

  resetQueue() {
    generation += 1;
    set({ items: [], activeId: null, running: false });
  },
}));
