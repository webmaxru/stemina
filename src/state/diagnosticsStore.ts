import { create } from 'zustand';
import {
  diagnostic,
  DiagnosticLog,
  formatDiagnostics,
  type DiagnosticData,
  type DiagnosticEntry,
  type DiagnosticLevel,
} from '@stemina/separator';

/**
 * Everything the app knows about what just happened, in order.
 *
 * There is no server to send a crash report to — that is the whole premise —
 * so the record has to be complete on the device and legible without opening
 * devtools. This store is what the diagnostics panel reads and what the copy
 * button writes to the clipboard.
 *
 * Entries are held in a `DiagnosticLog`, which keeps the first forty (the
 * device and model description every report needs) and a sliding window of the
 * rest. The array in state is a snapshot of that log: React needs a new
 * reference to re-render, and a mutable buffer would never give it one.
 */

const log = new DiagnosticLog();

interface DiagnosticsState {
  readonly entries: readonly DiagnosticEntry[];
  readonly truncated: boolean;
  /** Verbose runtime logging, which survives reloads because a bug does too. */
  readonly debug: boolean;
  record(entry: DiagnosticEntry): void;
  note(level: DiagnosticLevel, message: string, data?: DiagnosticData): void;
  setDebug(debug: boolean): void;
  clear(): void;
  asText(): string;
}

const DEBUG_KEY = 'stemina.debug';

/**
 * Debug mode is on if it was left on, or if the URL says so.
 *
 * `#debug` in the address bar is the only instruction that can be given to
 * someone over a chat window without asking them to find a settings panel
 * first, so it is supported and it sticks.
 */
function initialDebug(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.location.hash.includes('debug')) {
      window.localStorage.setItem(DEBUG_KEY, 'on');
      return true;
    }
    return window.localStorage.getItem(DEBUG_KEY) === 'on';
  } catch {
    return false;
  }
}

/** Describe the machine once, at the top of every report. */
function environmentHeader(): string[] {
  if (typeof navigator === 'undefined') return [];
  const nav = navigator as Navigator & { deviceMemory?: number };
  return [
    'Stemina diagnostics',
    `page ${typeof location === 'undefined' ? '—' : location.href}`,
    `agent ${nav.userAgent}`,
    `cores ${nav.hardwareConcurrency ?? '—'} · memory ${nav.deviceMemory ?? '—'} GB · isolated ${
      typeof crossOriginIsolated === 'boolean' ? crossOriginIsolated : '—'
    }`,
    '',
  ];
}

export const useDiagnostics = create<DiagnosticsState>((set, get) => ({
  entries: [],
  truncated: false,
  debug: initialDebug(),

  record(entry) {
    log.push(entry);
    set({ entries: log.entries(), truncated: log.truncated });
  },

  note(level, message, data) {
    get().record(diagnostic('app', level, message, data));
  },

  setDebug(debug) {
    try {
      window.localStorage.setItem(DEBUG_KEY, debug ? 'on' : 'off');
    } catch {
      // Private windows refuse storage; the flag still applies to this tab.
    }
    set({ debug });
    get().note('info', debug ? 'Verbose logging on' : 'Verbose logging off');
  },

  clear() {
    log.clear();
    set({ entries: [], truncated: false });
  },

  asText() {
    return formatDiagnostics(get().entries, environmentHeader());
  },
}));

/** Non-reactive sink, for callers outside React. */
export function recordDiagnostic(entry: DiagnosticEntry): void {
  useDiagnostics.getState().record(entry);
}
