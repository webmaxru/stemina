import type { AiLayerId } from './types';

/**
 * Which AI layer this build runs, and the switch that picks it.
 *
 * The switch, strongest first:
 *
 * 1. `?ai-layer=diffusers` in the page URL. Remembered in localStorage, so one
 *    visit flips this browser for good; `?ai-layer=default` forgets it.
 * 2. That remembered value (`stemina:ai-layer`).
 * 3. The build: `VITE_AI_LAYER=diffusers` at build time, for a deployment whose
 *    whole purpose is to demonstrate the other layer.
 *
 * `onnx-web` is the default everywhere, and that is what keeps the app
 * working: the diffusers.js layer cannot separate (ADR-0012), so selecting it
 * is a deliberate experiment rather than a mode anyone lands in by accident.
 */

export type AiLayerSource = 'build' | 'option' | 'query' | 'localStorage';

export interface AiLayerChoice {
  readonly id: AiLayerId;
  /** Where the choice came from, for the diagnostics log. */
  readonly source: AiLayerSource;
}

export const AI_LAYER_PARAM = 'ai-layer';
export const AI_LAYER_STORAGE_KEY = 'stemina:ai-layer';
export const DEFAULT_AI_LAYER: AiLayerId = 'onnx-web';

function parseLayer(value: string | null | undefined): AiLayerId | null {
  const v = value?.trim().toLowerCase();
  return v === 'onnx-web' || v === 'diffusers' ? v : null;
}

/** The build's default: `onnx-web` unless `VITE_AI_LAYER` says otherwise. */
export function buildDefaultAiLayer(): AiLayerId {
  return parseLayer(import.meta.env.VITE_AI_LAYER as string | undefined) ?? DEFAULT_AI_LAYER;
}

/**
 * Resolve the layer for this page. Pure apart from writing the remembered
 * value, so it is testable with a fake `search` and `storage`.
 */
export function resolveAiLayer(
  options: {
    readonly search?: string;
    readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
    readonly buildDefault?: AiLayerId;
  } = {},
): AiLayerChoice {
  const search = options.search ?? (typeof location === 'undefined' ? '' : location.search);
  const storage = options.storage !== undefined ? options.storage : safeLocalStorage();
  const buildDefault = options.buildDefault ?? buildDefaultAiLayer();

  const param = new URLSearchParams(search).get(AI_LAYER_PARAM);
  if (param !== null) {
    const id = parseLayer(param);
    try {
      if (id) storage?.setItem(AI_LAYER_STORAGE_KEY, id);
      else storage?.removeItem(AI_LAYER_STORAGE_KEY); // "default" or anything else
    } catch {
      /* storage blocked: the query parameter still applies to this page */
    }
    if (id) return { id, source: 'query' };
    return { id: buildDefault, source: 'build' };
  }

  let remembered: AiLayerId | null = null;
  try {
    remembered = parseLayer(storage?.getItem(AI_LAYER_STORAGE_KEY));
  } catch {
    remembered = null;
  }
  if (remembered) return { id: remembered, source: 'localStorage' };
  return { id: buildDefault, source: 'build' };
}

/** Remember a choice made in the interface, so a reload keeps it. */
export function rememberAiLayer(
  id: AiLayerId,
  storage: Pick<Storage, 'setItem'> | null = safeLocalStorage(),
): void {
  try {
    storage?.setItem(AI_LAYER_STORAGE_KEY, id);
  } catch {
    /* storage blocked: the choice still applies to this page */
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
