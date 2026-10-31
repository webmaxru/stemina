/**
 * Which code keeps the model weights on this device, and the switch that
 * picks it.
 *
 * Two stores ship in this release:
 *
 * - `offlibrary` (the default): the `offlibrary` package downloads, resumes,
 *   SHA-256-verifies and pins the weights in OPFS (`/offlibrary/stemina/models/`).
 * - `legacy`: Stemina's own downloader (`modelCache.ts`), unchanged, reading
 *   and writing `/stemina/models/`. Kept for one release as the rollback path.
 *
 * Each store moves a finished file over from the other one before it would
 * download anything (`migrate.ts`), so switching in either direction costs a
 * rename, not another 353 or 701 MB.
 *
 * The switch, strongest first:
 *
 * 1. `?model-store=legacy` / `?model-store=offlibrary` in the page URL. It is
 *    remembered in localStorage, so one visit flips this browser for good;
 *    `?model-store=default` forgets it.
 * 2. That remembered localStorage value (`stemina:model-store`).
 * 3. The build: `VITE_MODEL_STORE=legacy` at build time (a GitHub Actions
 *    repository variable in the deploy workflow) flips every visitor.
 *
 * See ROLLBACK.md.
 */

export type ModelStoreKind = 'offlibrary' | 'legacy';

export const MODEL_STORE_PARAM = 'model-store';
export const MODEL_STORE_STORAGE_KEY = 'stemina:model-store';

export interface ModelStoreChoice {
  readonly kind: ModelStoreKind;
  /** Where the choice came from, for diagnostics. */
  readonly source: 'build' | 'query' | 'localStorage';
}

function parseKind(value: string | null | undefined): ModelStoreKind | null {
  const v = value?.trim().toLowerCase();
  return v === 'legacy' || v === 'offlibrary' ? v : null;
}

/** The build's default: `offlibrary` unless `VITE_MODEL_STORE=legacy`. */
export function buildDefaultModelStore(): ModelStoreKind {
  return parseKind(import.meta.env.VITE_MODEL_STORE as string | undefined) ?? 'offlibrary';
}

/**
 * Resolve the store for this page. Pure apart from writing the remembered
 * value, so it is testable with a fake `search` and `storage`.
 */
export function resolveModelStore(
  options: {
    readonly search?: string;
    readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
    readonly buildDefault?: ModelStoreKind;
  } = {},
): ModelStoreChoice {
  const search = options.search ?? (typeof location === 'undefined' ? '' : location.search);
  const storage = options.storage !== undefined ? options.storage : safeLocalStorage();
  const buildDefault = options.buildDefault ?? buildDefaultModelStore();

  const param = new URLSearchParams(search).get(MODEL_STORE_PARAM);
  if (param !== null) {
    const kind = parseKind(param);
    try {
      if (kind) storage?.setItem(MODEL_STORE_STORAGE_KEY, kind);
      else storage?.removeItem(MODEL_STORE_STORAGE_KEY); // "default" or anything else
    } catch {
      /* storage blocked: the query parameter still applies to this page */
    }
    if (kind) return { kind, source: 'query' };
    return { kind: buildDefault, source: 'build' };
  }

  let remembered: ModelStoreKind | null = null;
  try {
    remembered = parseKind(storage?.getItem(MODEL_STORE_STORAGE_KEY));
  } catch {
    remembered = null;
  }
  if (remembered) return { kind: remembered, source: 'localStorage' };
  return { kind: buildDefault, source: 'build' };
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
