import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const tokens = readFileSync(new URL('../../src/ui/tokens.css', import.meta.url), 'utf8');
const waveform = readFileSync(new URL('../../src/audio/Waveform.tsx', import.meta.url), 'utf8');
const sliceStyles = readFileSync(
  new URL('../../src/features/slice/SliceStage.module.css', import.meta.url),
  'utf8',
);
const ladder = readFileSync(new URL('../../src/ui/BandLadder.tsx', import.meta.url), 'utf8');

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(foreground: string, background: string): number {
  const luminances = [relativeLuminance(foreground), relativeLuminance(background)].sort(
    (a, b) => b - a,
  );
  return (luminances[0] + 0.05) / (luminances[1] + 0.05);
}

describe('theme contrast contracts', () => {
  it('defines a subtle beat-line color for every theme surface', () => {
    expect(tokens).toMatch(/--beat-line:\s*rgba\(237,\s*230,\s*218,\s*0\.16\)/);
    expect(tokens).toMatch(
      /:root\[data-theme='light'\][\s\S]*?--beat-line:\s*rgba\(33,\s*29,\s*25,\s*0\.2\)/,
    );
    expect(tokens).toMatch(
      /:root\[data-theme='synthwave'\][\s\S]*?--beat-line:\s*rgba\(245,\s*234,\s*255,\s*0\.16\)/,
    );
  });

  it('uses the shared beat-line token on both visualization screens', () => {
    expect(waveform).toContain("getPropertyValue('--beat-line')");
    expect(sliceStyles).toContain('background: var(--beat-line)');
  });

  it('derives the idle ladder color from the theme-aware bone token', () => {
    expect(ladder).toContain("getPropertyValue('--bone')");
    expect(ladder).toContain('cssColorToRgb');
  });

  it('uses a theme-aware playhead color on both visualization screens', () => {
    expect(tokens).toMatch(/--playhead:\s*rgba\(237,\s*230,\s*218,\s*0\.9\)/);
    expect(tokens).toMatch(
      /:root\[data-theme='light'\][\s\S]*?--playhead:\s*rgba\(33,\s*29,\s*25,\s*0\.9\)/,
    );
    expect(tokens).toMatch(
      /:root\[data-theme='synthwave'\][\s\S]*?--playhead:\s*rgba\(245,\s*234,\s*255,\s*0\.9\)/,
    );
    expect(waveform).toContain("getPropertyValue('--playhead')");
    expect(sliceStyles).toContain('background: var(--playhead)');
  });

  it('keeps primary button text readable in every state and theme', () => {
    const themes = [
      { name: 'dark', normalText: '#0c0a09', normalBackground: '#ede6da', hoverText: '#0c0a09' },
      { name: 'light', normalText: '#f4f1eb', normalBackground: '#211d19', hoverText: '#211d19' },
      {
        name: 'synthwave',
        normalText: '#100b1d',
        normalBackground: '#f5eaff',
        hoverText: '#100b1d',
      },
    ];

    for (const theme of themes) {
      expect(
        contrast(theme.normalText, theme.normalBackground),
        `${theme.name} primary`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(theme.hoverText, '#ffffff'),
        `${theme.name} primary hover`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps shared button variants readable in every theme', () => {
    const themes = [
      {
        name: 'dark',
        page: '#0c0a09',
        raised: '#1c1712',
        rule: '#2a231c',
        bone: '#ede6da',
        dim: '#a99f92',
        live: '#ff4d14',
        liveSunk: '#47170a',
        dangerHoverText: '#ede6da',
      },
      {
        name: 'light',
        page: '#f4f1eb',
        raised: '#ffffff',
        rule: '#d7d0c5',
        bone: '#211d19',
        dim: '#5f574e',
        live: '#b52b00',
        liveSunk: '#f2c8b9',
        dangerHoverText: '#211d19',
      },
      {
        name: 'synthwave',
        page: '#100b1d',
        raised: '#261845',
        rule: '#39245b',
        bone: '#f5eaff',
        dim: '#c5acd9',
        live: '#ff4da6',
        liveSunk: '#591343',
        dangerHoverText: '#f5eaff',
      },
    ];

    for (const theme of themes) {
      const checks = [
        ['default', theme.bone, theme.raised],
        ['default hover', theme.bone, theme.rule],
        ['quiet', theme.dim, theme.page],
        ['quiet hover', theme.bone, theme.raised],
        ['danger', theme.live, theme.page],
        ['danger hover', theme.dangerHoverText, theme.liveSunk],
      ] as const;
      for (const [state, text, background] of checks) {
        expect(contrast(text, background), `${theme.name} ${state}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
