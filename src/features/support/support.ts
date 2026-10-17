/**
 * The "Support Stemina" link: where it points, and when the thank-you prompt
 * may appear.
 *
 * Kept free of React so the rules are testable on their own, like launch.ts.
 *
 * Privacy is the product, so this is a plain link and nothing else: no widget,
 * no third-party script, no pixel. Nothing leaves the page until the visitor
 * clicks it, and the site-wide `Referrer-Policy: no-referrer` means even the
 * click does not tell the provider which page it came from.
 */

export type SupportProvider =
  'Ko-fi' | 'Buy Me a Coffee' | 'GitHub Sponsors' | 'Open Collective' | 'Liberapay';

export interface SupportLink {
  readonly url: string;
  readonly provider: SupportProvider;
}

/**
 * Hosts a support link may point at, and the name shown for each. Anything
 * else is ignored, so a typo in the build environment cannot turn the footer
 * into a link to somewhere unexpected.
 */
function providerFor(url: URL): SupportProvider | null {
  const host = url.hostname.replace(/^www\./, '');
  if (host === 'ko-fi.com') return 'Ko-fi';
  if (host === 'buymeacoffee.com') return 'Buy Me a Coffee';
  if (host === 'github.com' && /^\/sponsors\/[^/]+\/?$/.test(url.pathname))
    return 'GitHub Sponsors';
  if (host === 'opencollective.com') return 'Open Collective';
  if (host === 'liberapay.com') return 'Liberapay';
  return null;
}

/**
 * Read the support link from the build environment.
 *
 * Off until VITE_SUPPORT_URL is set — for example
 * `https://ko-fi.com/<name>`, `https://buymeacoffee.com/<name>` or
 * `https://github.com/sponsors/<name>`. Only https links on those hosts are
 * accepted; with nothing valid set, neither the footer link nor the prompt
 * renders.
 */
export function supportLink(env: {
  readonly VITE_SUPPORT_URL?: string | undefined;
}): SupportLink | null {
  const raw = env.VITE_SUPPORT_URL?.trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  const provider = providerFor(parsed);
  if (!provider) return null;
  return { url: parsed.toString(), provider };
}

const PROMPT_KEY = 'stemina-support-prompt';
const DAY_MS = 24 * 60 * 60 * 1000;

/** How long the prompt stays away after "Not now", and after a click-through. */
export const SNOOZE_AFTER_DISMISS_MS = 30 * DAY_MS;
export const SNOOZE_AFTER_SUPPORT_MS = 180 * DAY_MS;

export interface CompletedRun {
  /** Wall-clock time the separation took; `null` when the result was restored after a reload. */
  readonly elapsedMs: number | null;
  /** True when the separated track is the built-in demo sample. */
  readonly isSample: boolean;
  readonly stemCount: number;
}

/**
 * Whether to show the thank-you prompt under a finished separation.
 *
 * Only after a separation that actually ran and produced stems on the
 * visitor's own track: never on a restored session (nothing just happened),
 * never on the 15-second demo (they have not used it for anything yet), and
 * not again for a while once it has been answered either way.
 */
export function shouldShowSupportPrompt(
  run: CompletedRun,
  storage: Pick<Storage, 'getItem'> | null,
  now: number = Date.now(),
): boolean {
  if (run.elapsedMs === null || run.isSample || run.stemCount === 0) return false;
  return snoozedUntil(storage) <= now;
}

function snoozedUntil(storage: Pick<Storage, 'getItem'> | null): number {
  try {
    const value = Number(storage?.getItem(PROMPT_KEY) ?? 0);
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

/** Remember the answer. `supported` is true when the visitor followed the link. */
export function snoozeSupportPrompt(
  storage: Pick<Storage, 'setItem'> | null,
  supported: boolean,
  now: number = Date.now(),
): void {
  try {
    storage?.setItem(
      PROMPT_KEY,
      String(now + (supported ? SNOOZE_AFTER_SUPPORT_MS : SNOOZE_AFTER_DISMISS_MS)),
    );
  } catch {
    // Storage can be unavailable (private mode, blocked site data); the prompt
    // then simply shows again after the next finished separation.
  }
}
