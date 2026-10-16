/**
 * Launch-day plumbing: who sent this visitor, and what the footer may claim.
 *
 * Kept free of React so the rules are testable on their own.
 */

/** Values of `ref` / `utm_source` that mean "came from the Product Hunt post". */
const PRODUCT_HUNT_SOURCES = new Set(['producthunt', 'product-hunt', 'product_hunt', 'ph']);

export type Referral = 'producthunt' | null;

/** Read the visitor's source from a query string such as `?ref=producthunt`. */
export function referralFromSearch(search: string): Referral {
  const params = new URLSearchParams(search);
  for (const key of ['ref', 'utm_source']) {
    const value = params.get(key)?.trim().toLowerCase();
    if (value && PRODUCT_HUNT_SOURCES.has(value)) return 'producthunt';
  }
  return null;
}

export interface ProductHuntBadge {
  /** The launch's page on producthunt.com. */
  readonly url: string;
  /**
   * A self-hosted copy of the badge image. Product Hunt serves its badge from
   * another origin without a Cross-Origin-Resource-Policy header, and this
   * site is cross-origin isolated (COEP: require-corp), so a hotlinked badge
   * would be blocked. Download the SVG once and put it under public/.
   */
  readonly image: string | null;
}

/**
 * The "Featured on Product Hunt" slot is off until the post exists.
 *
 * Set VITE_PRODUCT_HUNT_URL (and optionally VITE_PRODUCT_HUNT_BADGE) at build
 * time to switch it on. Only https://www.producthunt.com links are accepted,
 * so a typo cannot turn the footer into a link to somewhere else.
 */
export function productHuntBadge(env: {
  readonly VITE_PRODUCT_HUNT_URL?: string | undefined;
  readonly VITE_PRODUCT_HUNT_BADGE?: string | undefined;
}): ProductHuntBadge | null {
  const url = env.VITE_PRODUCT_HUNT_URL?.trim();
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || !/(^|\.)producthunt\.com$/.test(parsed.hostname)) {
    return null;
  }
  const image = env.VITE_PRODUCT_HUNT_BADGE?.trim();
  return { url: parsed.toString(), image: image && image.startsWith('/') ? image : null };
}

const DISMISSED_KEY = 'stemina-ph-welcome-dismissed';

export function welcomeDismissed(storage: Pick<Storage, 'getItem'> | null): boolean {
  try {
    return storage?.getItem(DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissWelcome(storage: Pick<Storage, 'setItem'> | null): void {
  try {
    storage?.setItem(DISMISSED_KEY, '1');
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the banner
    // simply comes back on the next visit.
  }
}
