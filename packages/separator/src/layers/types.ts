import type { ModelContract } from '../contract';
import type { DiagnosticData } from '../diagnostics';

/**
 * Which library runs the model.
 *
 * The engine's boundary with the model is spectra in, spectra out: the DSP
 * either side of the graph is Stemina's own and is checked against the model
 * author's PyTorch capture. Whatever produces that boundary is a layer. Today
 * it is ONNX Runtime Web inside the engine worker; this branch adds a second
 * candidate, `@huggingface/diffusers`, which is probed on the actual device
 * rather than assumed to work (ADR-0012).
 */
export type AiLayerId = 'onnx-web' | 'diffusers';

export type AiLayerStatus = 'ready' | 'unavailable';

/**
 * What a layer found when it was asked.
 *
 * `summary` is the sentence the interface shows. It is written to be true
 * whether the answer is yes or no — the point of a probe is that the unhappy
 * answer is as useful as the happy one.
 */
export interface AiLayerProbe {
  readonly id: AiLayerId;
  readonly label: string;
  readonly status: AiLayerStatus;
  /** The backend this layer would use, when the probe got far enough to know. */
  readonly device: 'webgpu' | 'wasm' | null;
  /** One plain sentence for the person reading the panel. */
  readonly summary: string;
  /** What the probe actually found, for the diagnostics log. */
  readonly detail: DiagnosticData;
}

export interface AiLayer {
  readonly id: AiLayerId;
  readonly label: string;
  /** One line for the interface, saying what this layer is. */
  readonly description: string;
  /**
   * Whether a separation can run on this layer at all.
   *
   * A declaration, not a failure. `diffusers.js` loads, runs on WebGPU and can
   * say what it supports, but it has no source-separation pipeline — so
   * `false` is the truth about it rather than a bug (ADR-0012).
   */
  readonly separates: boolean;
  /** Ask the device and the library what they can do. Never throws. */
  probe(contract: ModelContract): Promise<AiLayerProbe>;
}
