// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PwaStatus } from '../../src/pwa/PwaStatus';
import { BUSY_PHASES, separationBusy, usePwa } from '../../src/pwa/serviceWorker';
import {
  ISOLATION_HEADERS,
  UNLOADING_TTL_MS,
  reloadIntoNewVersion,
  shouldApplyOnNavigation,
  type ReloadDecision,
} from '../../src/pwa/swShared';
import { useSession } from '../../src/state/sessionStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = 1_000_000;
const base: ReloadDecision = {
  mode: 'navigate',
  method: 'GET',
  hasWaiting: true,
  windowClientIds: ['tab-1'],
  unloading: new Map([['tab-1', NOW - 50]]),
  now: NOW,
};

describe('update on reload (shouldApplyOnNavigation)', () => {
  it('applies when the only tab just said it is reloading', () => {
    expect(shouldApplyOnNavigation(base)).toBe(true);
  });

  it('applies when no window is open at all', () => {
    expect(shouldApplyOnNavigation({ ...base, windowClientIds: [], unloading: new Map() })).toBe(
      true,
    );
  });

  it('does nothing without a waiting version', () => {
    expect(shouldApplyOnNavigation({ ...base, hasWaiting: false })).toBe(false);
  });

  it('only for GET navigations', () => {
    expect(shouldApplyOnNavigation({ ...base, mode: 'cors' })).toBe(false);
    expect(shouldApplyOnNavigation({ ...base, mode: 'no-cors' })).toBe(false);
    expect(shouldApplyOnNavigation({ ...base, method: 'POST' })).toBe(false);
  });

  it('never with two tabs open, even if both said they are leaving', () => {
    expect(
      shouldApplyOnNavigation({
        ...base,
        windowClientIds: ['tab-1', 'tab-2'],
        unloading: new Map([
          ['tab-1', NOW],
          ['tab-2', NOW],
        ]),
      }),
    ).toBe(false);
  });

  it('never for a new tab opened next to an old one (the old one did not say it is leaving)', () => {
    expect(shouldApplyOnNavigation({ ...base, unloading: new Map() })).toBe(false);
    expect(shouldApplyOnNavigation({ ...base, unloading: new Map([['another-tab', NOW]]) })).toBe(
      false,
    );
  });

  it('ignores a stale note (a reload that was cancelled long ago)', () => {
    expect(
      shouldApplyOnNavigation({
        ...base,
        unloading: new Map([['tab-1', NOW - UNLOADING_TTL_MS - 1]]),
      }),
    ).toBe(false);
  });
});

describe('the refresh answer', () => {
  it('is an empty, uncached Refresh: 0 page that stays cross-origin isolated', async () => {
    const response = reloadIntoNewVersion();
    expect(response.status).toBe(200);
    expect(response.headers.get('Refresh')).toBe('0');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    for (const [name, value] of Object.entries(ISOLATION_HEADERS)) {
      expect(response.headers.get(name)).toBe(value);
    }
    expect(await response.text()).toBe('');
  });
});

describe('the update prompt', () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    usePwa.setState({ updateReady: false });
    useSession.setState({ phase: 'idle' });
  });

  function render() {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(<PwaStatus />));
    return host;
  }

  it('shows nothing until a new version is waiting', () => {
    const el = render();
    expect(el.querySelector('[data-testid="update-prompt"]')).toBeNull();
  });

  it('offers Reload when idle', () => {
    usePwa.setState({ updateReady: true });
    const el = render();
    const prompt = el.querySelector('[data-testid="update-prompt"]');
    expect(prompt?.textContent).toContain('A new version of Stemina is available');
    expect(el.querySelector('[data-testid="update-reload"]')).not.toBeNull();
  });

  it.each(BUSY_PHASES)('holds the Reload button back while %s', (phase) => {
    usePwa.setState({ updateReady: true });
    useSession.setState({ phase });
    const el = render();
    expect(separationBusy(phase)).toBe(true);
    expect(el.querySelector('[data-testid="update-reload"]')).toBeNull();
    expect(el.textContent).toContain('It will wait until this separation is done');
    // ...and offers it again when the run is over.
    act(() => useSession.setState({ phase: 'complete' }));
    expect(el.querySelector('[data-testid="update-reload"]')).not.toBeNull();
  });
});
