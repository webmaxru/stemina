import { create } from 'zustand';
import {
  probeAiLayer,
  rememberAiLayer,
  resolveAiLayer,
  type AiLayerChoice,
  type AiLayerId,
  type AiLayerProbe,
} from '@stemina/separator';
import { useDiagnostics } from './diagnosticsStore';

/**
 * Which AI layer runs the model, and what it said when asked.
 *
 * Probing is lazy on purpose. The ONNX layer is the engine the app already
 * ships, so its answer is the capability report. The diffusers.js layer is a
 * 1.3 MB chunk nobody should download by accident, so it is asked only when it
 * is selected — or when the page arrives with `?ai-layer=diffusers`.
 *
 * The answer is kept, not recomputed: it depends on the browser and the GPU,
 * neither of which changes under a running tab.
 */

interface LayerState {
  readonly choice: AiLayerChoice;
  readonly probes: Partial<Record<AiLayerId, AiLayerProbe>>;
  /** The layer being probed right now, for the panel's own state. */
  readonly probing: AiLayerId | null;
  select(id: AiLayerId): void;
  probe(id?: AiLayerId): Promise<void>;
}

export const useLayer = create<LayerState>((set, get) => ({
  choice: resolveAiLayer(),
  probes: {},
  probing: null,

  select(id) {
    if (get().choice.id === id) return;
    rememberAiLayer(id);
    set({ choice: { id, source: 'localStorage' } });
    useDiagnostics.getState().note('info', 'AI layer changed', { layer: id });
    if (id !== 'onnx-web') void get().probe(id);
  },

  async probe(id) {
    const layerId = id ?? get().choice.id;
    if (get().probing === layerId) return;
    if (get().probes[layerId]) return;

    set({ probing: layerId });
    try {
      // The layer's own probe does the dynamic import of the library, so
      // nothing here pulls diffusers.js into the main bundle.
      const probe = await probeAiLayer(layerId);
      set((state) => ({ probing: null, probes: { ...state.probes, [layerId]: probe } }));
      useDiagnostics
        .getState()
        .note(probe.status === 'ready' ? 'info' : 'warn', `${probe.label}: ${probe.summary}`, {
          layer: probe.id,
          device: probe.device,
          ...probe.detail,
        });
    } catch (error) {
      // A probe is not supposed to throw, but a store that keeps a spinner
      // running because one did is worse than one that says so.
      set({ probing: null });
      useDiagnostics.getState().note('error', 'The AI layer could not be probed', {
        layer: layerId,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  },
}));

/** The probe for the layer in use, once it has been asked. */
export function activeProbe(state: LayerState): AiLayerProbe | null {
  return state.probes[state.choice.id] ?? null;
}
