import type { AiLayerProbe } from './types';

/**
 * Thrown by `pipeline()` when the selected layer cannot run a separation.
 *
 * Carries the probe, so the caller can show the library's own answer instead
 * of a generic failure — the difference between "it did not work" and
 * "diffusers.js has no source-separation pipeline".
 */
export class AiLayerUnavailableError extends Error {
  readonly probe: AiLayerProbe;

  constructor(probe: AiLayerProbe) {
    super(probe.summary);
    this.name = 'AiLayerUnavailableError';
    this.probe = probe;
  }
}
