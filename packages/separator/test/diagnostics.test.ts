import { describe, expect, it } from 'vitest';
import {
  DiagnosticLog,
  diagnostic,
  formatDiagnostics,
  formatEntry,
  formatOffset,
  type DiagnosticEntry,
} from '../src/diagnostics';

/**
 * The log is the only channel a bug report has. These tests hold it to the two
 * promises the panel makes on its behalf: that the opening entries — device,
 * model, settings — survive a long run, and that the text form is complete
 * enough to paste somewhere with no other context.
 */

function entry(at: number, message: string, over: Partial<DiagnosticEntry> = {}): DiagnosticEntry {
  return { at, source: 'engine', level: 'info', message, ...over };
}

describe('diagnostic', () => {
  it('drops empty data so the formatter has nothing to skip', () => {
    expect(diagnostic('app', 'info', 'Hello', {})).not.toHaveProperty('data');
    expect(diagnostic('app', 'info', 'Hello')).not.toHaveProperty('data');
  });

  it('keeps data when there is any', () => {
    expect(diagnostic('gpu', 'warn', 'Slow', { ms: 1200 })).toMatchObject({
      source: 'gpu',
      level: 'warn',
      message: 'Slow',
      data: { ms: 1200 },
    });
  });

  it('stamps wall-clock time, the one clock a worker and a page agree on', () => {
    const before = Date.now();
    const stamped = diagnostic('app', 'info', 'Now');
    expect(stamped.at).toBeGreaterThanOrEqual(before);
    expect(stamped.at).toBeLessThanOrEqual(Date.now());
  });
});

describe('DiagnosticLog', () => {
  it('keeps everything while under the limit, in order', () => {
    const log = new DiagnosticLog(10, 3);
    log.push(entry(1, 'one'));
    log.push(entry(2, 'two'));
    expect(log.entries().map((e) => e.message)).toEqual(['one', 'two']);
    expect(log.size).toBe(2);
    expect(log.truncated).toBe(false);
  });

  it('preserves the head and slides a window over the rest', () => {
    const log = new DiagnosticLog(10, 3);
    for (let i = 0; i < 40; i += 1) log.push(entry(i, `e${i}`));

    const messages = log.entries().map((e) => e.message);
    expect(messages).toHaveLength(10);
    // The opening three — the device, the model, the settings — are still there.
    expect(messages.slice(0, 3)).toEqual(['e0', 'e1', 'e2']);
    // And the most recent seven, which is what was happening when it broke.
    expect(messages.slice(3)).toEqual(['e33', 'e34', 'e35', 'e36', 'e37', 'e38', 'e39']);
  });

  it('never grows past the limit however much is pushed', () => {
    const log = new DiagnosticLog(20, 5);
    for (let i = 0; i < 5000; i += 1) log.push(entry(i, `e${i}`));
    expect(log.size).toBe(20);
    expect(log.entries()).toHaveLength(20);
  });

  it('reports truncation only once entries have actually been dropped', () => {
    const log = new DiagnosticLog(6, 2);
    for (let i = 0; i < 5; i += 1) log.push(entry(i, `e${i}`));
    expect(log.truncated).toBe(false);
    log.push(entry(5, 'e5'));
    expect(log.truncated).toBe(true);
  });

  it('empties on clear', () => {
    const log = new DiagnosticLog(10, 3);
    for (let i = 0; i < 30; i += 1) log.push(entry(i, `e${i}`));
    log.clear();
    expect(log.size).toBe(0);
    expect(log.entries()).toEqual([]);
    log.push(entry(99, 'after'));
    expect(log.entries().map((e) => e.message)).toEqual(['after']);
  });

  it('hands out a copy, so a reader cannot edit the record', () => {
    const log = new DiagnosticLog(10, 3);
    log.push(entry(1, 'one'));
    (log.entries() as DiagnosticEntry[]).push(entry(2, 'forged'));
    expect(log.size).toBe(1);
  });
});

describe('formatOffset', () => {
  it('reads as an offset from the start, to the millisecond', () => {
    expect(formatOffset(0)).toBe('+00:00.000');
    expect(formatOffset(1234)).toBe('+00:01.234');
    expect(formatOffset(83_456)).toBe('+01:23.456');
    expect(formatOffset(600_000)).toBe('+10:00.000');
  });

  it('clamps backwards clocks rather than printing a negative time', () => {
    expect(formatOffset(-50)).toBe('+00:00.000');
  });
});

describe('formatEntry', () => {
  it('leaves info unlabelled and labels everything else', () => {
    const origin = 1000;
    expect(formatEntry(entry(1000, 'Ready'), origin)).toBe('+00:00.000 [engine] Ready');
    expect(formatEntry(entry(2500, 'Slow', { level: 'warn' }), origin)).toBe(
      '+00:01.500 [engine] WARN Slow',
    );
  });

  it('writes data as key=value pairs, with a dash for nothing', () => {
    const line = formatEntry(entry(0, 'Adapter', { data: { vendor: 'intel', arch: null } }), 0);
    expect(line).toBe('+00:00.000 [engine] Adapter  vendor=intel arch=—');
  });
});

describe('formatDiagnostics', () => {
  it('says so plainly when there is nothing to report', () => {
    expect(formatDiagnostics([])).toContain('(no diagnostics recorded)');
    expect(formatDiagnostics([], ['device: webgpu'])).toContain('device: webgpu');
  });

  it('is complete on its own: header, count, and every line offset from the first', () => {
    const text = formatDiagnostics(
      [entry(5000, 'Engine starting'), entry(65_000, 'Graph compiled', { data: { ms: 60_000 } })],
      ['url: https://example.test/'],
    );

    expect(text).toContain('url: https://example.test/');
    expect(text).toContain('2 entries');
    expect(text).toContain(new Date(5000).toISOString());
    expect(text).toContain('+00:00.000 [engine] Engine starting');
    expect(text).toContain('+01:00.000 [engine] Graph compiled  ms=60000');
  });
});
