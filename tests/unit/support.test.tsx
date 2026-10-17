// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  SNOOZE_AFTER_DISMISS_MS,
  SNOOZE_AFTER_SUPPORT_MS,
  shouldShowSupportPrompt,
  snoozeSupportPrompt,
  supportLink,
} from '../../src/features/support/support';
import { SupportPrompt } from '../../src/features/support/SupportPrompt';

function memoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  };
}

describe('support link', () => {
  it('is off until VITE_SUPPORT_URL is set', () => {
    expect(supportLink({})).toBeNull();
    expect(supportLink({ VITE_SUPPORT_URL: '   ' })).toBeNull();
  });

  it.each([
    ['https://ko-fi.com/stemina', 'Ko-fi'],
    ['https://www.buymeacoffee.com/stemina', 'Buy Me a Coffee'],
    ['https://buymeacoffee.com/stemina', 'Buy Me a Coffee'],
    ['https://github.com/sponsors/webmaxru', 'GitHub Sponsors'],
    ['https://opencollective.com/stemina', 'Open Collective'],
    ['https://liberapay.com/stemina', 'Liberapay'],
  ])('names the provider for %s', (url, provider) => {
    expect(supportLink({ VITE_SUPPORT_URL: url })).toEqual({ url, provider });
  });

  it.each([
    'http://ko-fi.com/stemina',
    'https://ko-fi.com.evil.example/stemina',
    'https://github.com/webmaxru',
    'https://github.com/sponsors/webmaxru/extra',
    'https://user:pass@ko-fi.com/stemina',
    'javascript:alert(1)',
    'not a url',
  ])('rejects %s', (url) => {
    expect(supportLink({ VITE_SUPPORT_URL: url })).toBeNull();
  });
});

describe('support prompt rules', () => {
  const fresh = { elapsedMs: 90_000, isSample: false, stemCount: 6 };

  it('shows after a separation that just finished on the visitor’s own track', () => {
    expect(shouldShowSupportPrompt(fresh, memoryStorage())).toBe(true);
    expect(shouldShowSupportPrompt(fresh, null)).toBe(true);
  });

  it('stays away for restored sessions, the demo sample, and empty results', () => {
    expect(shouldShowSupportPrompt({ ...fresh, elapsedMs: null }, memoryStorage())).toBe(false);
    expect(shouldShowSupportPrompt({ ...fresh, isSample: true }, memoryStorage())).toBe(false);
    expect(shouldShowSupportPrompt({ ...fresh, stemCount: 0 }, memoryStorage())).toBe(false);
  });

  it('snoozes 30 days after "Not now" and 180 days after a click-through', () => {
    const now = 1_000_000;
    const dismissed = memoryStorage();
    snoozeSupportPrompt(dismissed, false, now);
    expect(shouldShowSupportPrompt(fresh, dismissed, now + SNOOZE_AFTER_DISMISS_MS - 1)).toBe(
      false,
    );
    expect(shouldShowSupportPrompt(fresh, dismissed, now + SNOOZE_AFTER_DISMISS_MS)).toBe(true);

    const supported = memoryStorage();
    snoozeSupportPrompt(supported, true, now);
    expect(shouldShowSupportPrompt(fresh, supported, now + SNOOZE_AFTER_DISMISS_MS)).toBe(false);
    expect(shouldShowSupportPrompt(fresh, supported, now + SNOOZE_AFTER_SUPPORT_MS)).toBe(true);
  });

  it('survives storage that throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(shouldShowSupportPrompt(fresh, broken)).toBe(true);
    expect(() => snoozeSupportPrompt(broken, false)).not.toThrow();
  });
});

describe('<SupportPrompt>', () => {
  const link = { url: 'https://ko-fi.com/stemina', provider: 'Ko-fi' as const };
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
  });

  function mount(props: Partial<Parameters<typeof SupportPrompt>[0]> = {}) {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() =>
      root.render(
        <SupportPrompt elapsedMs={60_000} isSample={false} stemCount={6} link={link} {...props} />,
      ),
    );
  }

  it('renders a plain, new-tab link after a successful separation', () => {
    mount();
    const anchor = container.querySelector('a');
    expect(anchor?.getAttribute('href')).toBe('https://ko-fi.com/stemina');
    expect(anchor?.getAttribute('target')).toBe('_blank');
    expect(anchor?.getAttribute('rel')).toContain('noopener');
    expect(container.textContent).toContain('support it on Ko-fi');
    // A plain link: nothing in the prompt loads from another origin.
    expect(container.querySelectorAll('script, iframe, img')).toHaveLength(0);
  });

  it('renders nothing without a configured link', () => {
    mount({ link: null });
    expect(container.innerHTML).toBe('');
  });

  it('renders nothing for a restored session or the sample', () => {
    mount({ elapsedMs: null });
    expect(container.innerHTML).toBe('');
    act(() => root.unmount());
    container.remove();
    mount({ isSample: true });
    expect(container.innerHTML).toBe('');
  });

  it('disappears when the session underneath becomes a restored one', () => {
    mount();
    expect(container.textContent).toContain('Stems ready.');
    act(() =>
      root.render(<SupportPrompt elapsedMs={null} isSample={false} stemCount={6} link={link} />),
    );
    expect(container.innerHTML).toBe('');
  });

  it('keeps its key presses away from the window-level bench shortcuts', () => {
    mount();
    const seen: string[] = [];
    const onKey = (event: KeyboardEvent) => seen.push(event.code);
    window.addEventListener('keydown', onKey);
    try {
      for (const control of container.querySelectorAll<HTMLElement>('a, button')) {
        for (const code of ['Space', 'Enter']) {
          act(() => {
            control.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
          });
        }
      }
      // Control: a key outside the prompt still reaches the window.
      act(() => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
      });
    } finally {
      window.removeEventListener('keydown', onKey);
    }
    expect(seen).toEqual(['Space']);
  });

  it('uses the readable dim foreground for "Not now"', () => {
    const css = readFileSync('src/features/support/SupportPrompt.module.css', 'utf8');
    expect(css).not.toContain('--bone-faint');
    expect(css).toMatch(/\.dismiss \{[^}]*color: var\(--bone-dim\)/);
  });

  it('"Not now" hides it and keeps it hidden on the next run', () => {
    mount();
    const button = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Not now',
    );
    act(() => button?.click());
    expect(container.innerHTML).toBe('');
    act(() => root.unmount());
    container.remove();
    mount();
    expect(container.innerHTML).toBe('');
  });
});
