import { describe, expect, it } from 'vitest';
import {
  dismissWelcome,
  productHuntBadge,
  referralFromSearch,
  welcomeDismissed,
} from '../../src/features/launch/launch';
import { describeFallback } from '../../src/state/sessionStore';

describe('Product Hunt referral', () => {
  it.each([
    ['?ref=producthunt', 'producthunt'],
    ['?utm_source=producthunt&utm_medium=launch', 'producthunt'],
    ['?ref=ProductHunt', 'producthunt'],
    ['?ref=twitter', null],
    ['', null],
  ])('%s → %s', (search, expected) => {
    expect(referralFromSearch(search)).toBe(expected);
  });

  it('remembers a dismissal for the session', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    expect(welcomeDismissed(storage)).toBe(false);
    dismissWelcome(storage);
    expect(welcomeDismissed(storage)).toBe(true);
    expect(welcomeDismissed(null)).toBe(false);
  });
});

describe('Product Hunt badge slot', () => {
  it('stays off until the post URL is configured', () => {
    expect(productHuntBadge({})).toBeNull();
    expect(productHuntBadge({ VITE_PRODUCT_HUNT_URL: '  ' })).toBeNull();
  });

  it('accepts only https producthunt.com links', () => {
    expect(
      productHuntBadge({ VITE_PRODUCT_HUNT_URL: 'http://www.producthunt.com/posts/x' }),
    ).toBeNull();
    expect(productHuntBadge({ VITE_PRODUCT_HUNT_URL: 'https://evil.example/posts/x' })).toBeNull();
    expect(
      productHuntBadge({
        VITE_PRODUCT_HUNT_URL: 'https://www.producthunt.com/posts/stemina',
        VITE_PRODUCT_HUNT_BADGE: '/badges/product-hunt.svg',
      }),
    ).toEqual({
      url: 'https://www.producthunt.com/posts/stemina',
      image: '/badges/product-hunt.svg',
    });
  });

  it('ignores a hotlinked badge image (blocked by COEP anyway)', () => {
    expect(
      productHuntBadge({
        VITE_PRODUCT_HUNT_URL: 'https://www.producthunt.com/posts/stemina',
        VITE_PRODUCT_HUNT_BADGE: 'https://api.producthunt.com/widgets/embed-image/v1/featured.svg',
      })?.image,
    ).toBeNull();
  });
});

describe('fallback notice', () => {
  it('speaks plainly when there is no adapter', () => {
    const text = describeFallback({
      to: 'wasm',
      reason: 'unsupported',
      detail: 'No WebGPU adapter is available on this device.',
    });
    expect(text).toContain('CPU (WebAssembly)');
    expect(text).not.toContain('enable-unsafe-webgpu');
  });

  it('keeps runtime errors out of the headline', () => {
    const text = describeFallback({
      to: 'wasm',
      reason: 'session-creation-failed',
      detail:
        'ERR: [webgpu] Error: Failed to get GPU adapter. You may need to enable flag "--enable-unsafe-webgpu"',
    });
    expect(text).not.toContain('ERR');
    expect(text).toContain('log');
  });
});
