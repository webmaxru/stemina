import { BS_ROFORMER_SW_6STEM } from '../registry';
import type { ModelContract } from '../contract';
import { diffusersLayer } from './diffusers';
import { onnxWebLayer } from './onnxWeb';
import type { AiLayer, AiLayerId, AiLayerProbe } from './types';

/**
 * Every layer this build knows about, in the order the interface shows them.
 *
 * The list is a registry rather than a switch so that a third candidate can be
 * added without touching the pipeline, the panel or the tests: implement
 * `AiLayer`, add it here, and the probe, the selection and the honest refusal
 * all follow.
 */
const LAYERS: readonly AiLayer[] = [onnxWebLayer, diffusersLayer];

export function listAiLayers(): readonly AiLayer[] {
  return LAYERS;
}

/**
 * Resolve a layer by id.
 *
 * @throws if the id is unknown: a layer that is not here has no probe, and
 *   running the model on a layer nobody described is not something to guess at.
 */
export function getAiLayer(id: AiLayerId): AiLayer {
  const found = LAYERS.find((layer) => layer.id === id);
  if (!found) {
    const known = LAYERS.map((layer) => layer.id).join(', ');
    throw new Error(`Unknown AI layer "${id}". This build has: ${known}.`);
  }
  return found;
}

/** Ask one layer what it can do with this model, on this device. */
export function probeAiLayer(
  id: AiLayerId,
  contract: ModelContract = BS_ROFORMER_SW_6STEM,
): Promise<AiLayerProbe> {
  return getAiLayer(id).probe(contract);
}
