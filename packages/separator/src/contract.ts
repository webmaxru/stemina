/**
 * The immutable interface of a separation model.
 *
 * Everything in this file describes the *published contract* of an ONNX graph:
 * the tensor names and shapes it accepts, and the analysis parameters its
 * spectrograms must have been produced with. It is deliberately the single
 * source of truth — the DSP, the scheduler and the UI all read from here, so a
 * future model can be supported by adding a descriptor rather than by hunting
 * down hard-coded constants.
 */

/** Canonical stem identifiers, in the order the graph emits them. */
export type StemId = 'bass' | 'drums' | 'other' | 'vocals' | 'guitar' | 'piano';

/** Which weight precision to download. Both variants share one graph. */
export type ModelDtype = 'fp16' | 'fp32';

/** Execution backend selection. `auto` prefers WebGPU and falls back to WASM. */
export type Device = 'auto' | 'webgpu' | 'wasm';

/**
 * Short-time Fourier transform settings the graph was traced against.
 *
 * These mirror `torch.stft(..., center=True, normalized=False)`. `center`
 * means each frame is centred on `t * hopLength`, which requires reflect
 * padding of `nFft / 2` samples at both ends of the signal.
 */
export interface StftParams {
  readonly nFft: number;
  readonly hopLength: number;
  readonly winLength: number;
  readonly window: 'hann';
  readonly center: true;
  readonly normalized: false;
}

/** Names of the graph's input and output tensors. */
export interface GraphIoNames {
  readonly specReal: string;
  readonly specImag: string;
  readonly outSpecReal: string;
  readonly outSpecImag: string;
}

/** A downloadable weight file for one precision variant. */
export interface ModelVariant {
  readonly dtype: ModelDtype;
  readonly fileName: string;
  readonly url: string;
  /** Exact size in bytes, used to validate a cached copy and show real ETAs. */
  readonly byteLength: number;
  /**
   * Subresource-Integrity value of the file (`sha256-<base64>`), from the hash
   * the host publishes. Checked while the bytes stream in, and before a file
   * already on disk is taken over from another store.
   */
  readonly integrity?: string;
  readonly label: string;
  readonly description: string;
}

/**
 * Complete description of a separation model.
 *
 * `chunkSamples` is fixed rather than dynamic: BS-RoFormer's rotary embeddings
 * cache by sequence length, so the traced time dimension cannot flex even
 * though ONNX reports it as dynamic. Feeding a different `T` produces garbage
 * rather than an error, which is why this is a contract value and not an
 * option.
 */
export interface ModelContract {
  readonly id: string;
  readonly displayName: string;
  readonly sampleRate: number;
  readonly channels: 2;
  readonly chunkSamples: number;
  readonly stems: readonly StemId[];
  readonly stft: StftParams;
  readonly io: GraphIoNames;
  readonly variants: Readonly<Record<ModelDtype, ModelVariant>>;
  readonly attribution: ModelAttribution;
}

export interface ModelAttribution {
  readonly modelCard: string;
  readonly architecture: { readonly name: string; readonly url: string };
  readonly trainingFramework: { readonly name: string; readonly url: string };
  readonly checkpoint: { readonly name: string; readonly url: string; readonly note?: string };
  readonly onnxExport: { readonly name: string; readonly url: string };
  readonly license: string;
}

/** Number of frequency bins produced by a real STFT: `nFft / 2 + 1`. */
export function frequencyBins(stft: StftParams): number {
  return stft.nFft / 2 + 1;
}

/**
 * Number of STFT frames for a signal of `numSamples`, with `center: true`.
 *
 * Matches `torch.stft`: the reflect padding makes the frame count depend only
 * on the hop length, not on the window length.
 */
export function frameCount(numSamples: number, stft: StftParams): number {
  return Math.floor(numSamples / stft.hopLength) + 1;
}

/** Element count of one `[1, channels, F, T]` spectrogram tensor. */
export function specTensorLength(contract: ModelContract): number {
  return (
    contract.channels *
    frequencyBins(contract.stft) *
    frameCount(contract.chunkSamples, contract.stft)
  );
}

/** Shape of a single input spectrogram tensor: `[1, 2, F, T]`. */
export function inputSpecShape(contract: ModelContract): readonly number[] {
  return [
    1,
    contract.channels,
    frequencyBins(contract.stft),
    frameCount(contract.chunkSamples, contract.stft),
  ];
}

/** Shape of a single output spectrogram tensor: `[1, stems, 2, F, T]`. */
export function outputSpecShape(contract: ModelContract): readonly number[] {
  return [
    1,
    contract.stems.length,
    contract.channels,
    frequencyBins(contract.stft),
    frameCount(contract.chunkSamples, contract.stft),
  ];
}
