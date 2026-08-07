import { describe, expect, it } from 'vitest';
import { resolveTheme, type ThemePreference } from '../../src/state/themeStore';

describe('theme preference', () => {
  it('uses the system preference when automatic mode is selected', () => {
    expect(resolveTheme('system', true)).toBe('light');
    expect(resolveTheme('system', false)).toBe('dark');
  });

  it('keeps an explicit theme independent from the system', () => {
    const themes: ThemePreference[] = ['light', 'dark', 'synthwave'];
    for (const theme of themes) {
      expect(resolveTheme(theme, true)).toBe(theme);
      expect(resolveTheme(theme, false)).toBe(theme);
    }
  });
});
