import { describe, expect, it } from 'vitest';
import { resolveModelStore, MODEL_STORE_STORAGE_KEY } from '@stemina/separator';
import { serviceWorkerWanted, SW_STORAGE_KEY } from '../../src/pwa/serviceWorker';
import { GUIDE_PATHS, withIsolationHeaders } from '../../src/pwa/swShared';
import { CONTENT_PAGES } from '../../src/content/pages';

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    map,
  };
}

describe('model store switch (rollback for the offlibrary migration)', () => {
  it('defaults to offlibrary', () => {
    expect(
      resolveModelStore({ search: '', storage: memoryStorage(), buildDefault: 'offlibrary' }),
    ).toEqual({
      kind: 'offlibrary',
      source: 'build',
    });
  });

  it('follows the build flag', () => {
    expect(
      resolveModelStore({ search: '', storage: memoryStorage(), buildDefault: 'legacy' }).kind,
    ).toBe('legacy');
  });

  it('?model-store=legacy wins over the build and is remembered', () => {
    const storage = memoryStorage();
    expect(
      resolveModelStore({ search: '?model-store=legacy', storage, buildDefault: 'offlibrary' }),
    ).toEqual({
      kind: 'legacy',
      source: 'query',
    });
    expect(storage.map.get(MODEL_STORE_STORAGE_KEY)).toBe('legacy');
    expect(resolveModelStore({ search: '', storage, buildDefault: 'offlibrary' })).toEqual({
      kind: 'legacy',
      source: 'localStorage',
    });
  });

  it('?model-store=offlibrary overrides a legacy build', () => {
    expect(
      resolveModelStore({
        search: '?model-store=offlibrary',
        storage: memoryStorage(),
        buildDefault: 'legacy',
      }).kind,
    ).toBe('offlibrary');
  });

  it('?model-store=default forgets the choice', () => {
    const storage = memoryStorage({ [MODEL_STORE_STORAGE_KEY]: 'legacy' });
    expect(
      resolveModelStore({ search: '?model-store=default', storage, buildDefault: 'offlibrary' })
        .kind,
    ).toBe('offlibrary');
    expect(storage.map.has(MODEL_STORE_STORAGE_KEY)).toBe(false);
  });

  it('ignores junk in storage and works with storage blocked', () => {
    expect(
      resolveModelStore({
        search: '',
        storage: memoryStorage({ [MODEL_STORE_STORAGE_KEY]: 'zzz' }),
        buildDefault: 'offlibrary',
      }).kind,
    ).toBe('offlibrary');
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(
      resolveModelStore({
        search: '?model-store=legacy',
        storage: blocked,
        buildDefault: 'offlibrary',
      }).kind,
    ).toBe('legacy');
    expect(
      resolveModelStore({ search: '', storage: blocked, buildDefault: 'offlibrary' }).kind,
    ).toBe('offlibrary');
  });
});

describe('service worker switch', () => {
  it('is on by default', () => {
    expect(serviceWorkerWanted('', memoryStorage(), undefined)).toBe(true);
  });
  it('VITE_SW=off turns it off whatever the URL says', () => {
    expect(serviceWorkerWanted('?sw=on', memoryStorage(), 'off')).toBe(false);
  });
  it('?sw=off is remembered until ?sw=on', () => {
    const storage = memoryStorage();
    expect(serviceWorkerWanted('?sw=off', storage, undefined)).toBe(false);
    expect(storage.map.get(SW_STORAGE_KEY)).toBe('off');
    expect(serviceWorkerWanted('', storage, undefined)).toBe(false);
    expect(serviceWorkerWanted('?sw=on', storage, undefined)).toBe(true);
    expect(serviceWorkerWanted('', storage, undefined)).toBe(true);
  });
});

describe('service worker helpers', () => {
  it('knows every guide page (its navigation fallback must skip them)', () => {
    expect([...GUIDE_PATHS].sort()).toEqual(CONTENT_PAGES.map((p) => p.path).sort());
  });

  it('adds COOP/COEP to a cached response that lost them', () => {
    const out = withIsolationHeaders(
      new Response('x', { headers: { 'Content-Type': 'text/html' } }),
    );
    expect(out.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(out.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(out.headers.get('Content-Type')).toBe('text/html');
  });

  it('returns a response that already has them unchanged', () => {
    const res = new Response('x', {
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
    });
    expect(withIsolationHeaders(res)).toBe(res);
  });
});
