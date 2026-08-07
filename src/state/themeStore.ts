import { create } from 'zustand';

export type ThemePreference = 'system' | 'light' | 'dark' | 'synthwave';
export type ResolvedTheme = Exclude<ThemePreference, 'system'>;

const STORAGE_KEY = 'stemina-theme';

export function resolveTheme(preference: ThemePreference, prefersLight: boolean): ResolvedTheme {
  if (preference !== 'system') return preference;
  return prefersLight ? 'light' : 'dark';
}

function storedPreference(): ThemePreference {
  if (typeof localStorage === 'undefined') return 'system';
  const value = localStorage.getItem(STORAGE_KEY);
  return value === 'light' || value === 'dark' || value === 'synthwave' ? value : 'system';
}

function systemPrefersLight(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: light)').matches
  );
}

interface ThemeState {
  readonly preference: ThemePreference;
  readonly resolved: ResolvedTheme;
  setPreference(preference: ThemePreference): void;
  syncSystem(): void;
}

export const useTheme = create<ThemeState>((set, get) => ({
  preference: storedPreference(),
  resolved: resolveTheme(storedPreference(), systemPrefersLight()),

  setPreference(preference) {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, preference);
    set({ preference, resolved: resolveTheme(preference, systemPrefersLight()) });
  },

  syncSystem() {
    const { preference } = get();
    if (preference === 'system') set({ resolved: resolveTheme(preference, systemPrefersLight()) });
  },
}));
