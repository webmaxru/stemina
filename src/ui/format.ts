/**
 * Formatters shared across the interface.
 *
 * Every number a person sees passes through here, so that a duration looks the
 * same in the ingest summary as it does on the transport, and a byte count
 * reads the same in the cache manager as in the download progress.
 */

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number): string => n.toString().padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Duration with centiseconds, for the transport where scrubbing needs precision. */
export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--.--';
  const centis = Math.floor((seconds % 1) * 100);
  return `${formatDuration(seconds)}.${centis.toString().padStart(2, '0')}`;
}

/**
 * Duration to the millisecond, for edit boundaries.
 *
 * A cut is placed to the sample, and centiseconds would round two audibly
 * different positions to the same reading — which makes the number look broken
 * when nudging by a hundred samples changes nothing on screen.
 */
export function formatFineTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--.---';
  const millis = Math.floor((seconds % 1) * 1000);
  return `${formatDuration(seconds)}.${millis.toString().padStart(3, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1000) return `${bytes} B`;
  const units = ['kB', 'MB', 'GB', 'TB'];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** A rate a person can judge: "12 MB/s" rather than a raw byte figure. */
export function formatRate(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '—';
  return `${formatBytes(bytesPerSecond)}/s`;
}

export function formatPercent(fraction: number): string {
  if (!Number.isFinite(fraction)) return '—';
  return `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;
}

/** Remaining time, phrased as an estimate because that is what it is. */
export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return 'estimating';
  if (seconds < 5) return 'a few seconds left';
  if (seconds < 90) return `about ${Math.round(seconds)}s left`;
  const minutes = Math.round(seconds / 60);
  return `about ${minutes} min left`;
}

/** How much faster than realtime the run is going. */
export function formatRealtimeFactor(factor: number | null): string {
  if (factor === null || !Number.isFinite(factor) || factor <= 0) return '—';
  return factor >= 1
    ? `${factor.toFixed(1)}× realtime`
    : `${(1 / factor).toFixed(1)}× slower than realtime`;
}

export function formatSampleRate(hz: number): string {
  return `${(hz / 1000).toFixed(1).replace(/\.0$/, '')} kHz`;
}

/**
 * A stopwatch reading, from milliseconds.
 *
 * Always shows minutes, even at four seconds, because the number people watch
 * during a long load is one that grows past a minute — and a display that
 * changes shape at 0:60 makes a slow operation feel like a broken one.
 */
export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, '0')}`;
}

/** "4s ago", for the age of the last heartbeat. */
export function formatAge(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1500) return 'just now';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  return `${formatElapsed(ms)} ago`;
}

/** The same span without the "ago", for use mid-sentence. */
export function formatSpan(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '—';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return formatElapsed(ms);
}

export function formatDecibels(amplitude: number): string {
  if (amplitude <= 0) return '−∞ dB';
  const db = 20 * Math.log10(amplitude);
  return `${db > 0 ? '+' : '−'}${Math.abs(db).toFixed(1)} dB`;
}

/**
 * A fader reading. Unity is written as a plain "0.0 dB": a "+0" or "−0" on a
 * fader at rest reads as a tiny offset rather than as neutral.
 */
export function formatGain(gain: number): string {
  if (!Number.isFinite(gain) || gain <= 0) return '−∞ dB';
  const db = 20 * Math.log10(gain);
  if (Math.abs(db) < 0.05) return '0.0 dB';
  return `${db > 0 ? '+' : '−'}${Math.abs(db).toFixed(1)} dB`;
}

export function formatChannels(count: number): string {
  if (count === 1) return 'mono';
  if (count === 2) return 'stereo';
  return `${count} channels`;
}
