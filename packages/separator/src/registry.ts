import type { ModelContract, ModelDtype } from './contract';

/**
 * Pinned to a commit of the Hugging Face repo, not `main`: the SHA-256 values
 * below describe exactly these files, so a later push to the model repo can
 * never turn into a failed integrity check for every visitor. To move to a new
 * revision, update the commit, both sizes and both hashes together (Hugging
 * Face lists them under "Files", or `/api/models/<repo>/tree/<commit>`).
 */
export const MODEL_REVISION = 'a744f80957374e1735ad70fa122670b7961da8cc';

export const DEFAULT_MODEL_BASE_URL = `https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx/resolve/${MODEL_REVISION}`;

export function resolveModelBaseUrl(value?: string): string {
  return (value?.trim() || DEFAULT_MODEL_BASE_URL).replace(/\/+$/, '');
}

const MODEL_BASE_URL = resolveModelBaseUrl(import.meta.env.VITE_MODEL_BASE_URL);

/**
 * BS-RoFormer-SW, six-stem, ONNX export.
 *
 * The graph takes pre-computed STFT coefficients and returns post-masking
 * coefficients; the forward and inverse transforms run in JavaScript. That is
 * why this descriptor carries full STFT parameters — they are part of the
 * calling convention, not an implementation detail.
 */
export const BS_ROFORMER_SW_6STEM: ModelContract = {
  id: 'elicwhite/bs-roformer-sw-6stem-onnx',
  displayName: 'BS-RoFormer-SW · 6 stems',

  sampleRate: 44100,
  channels: 2,
  // 4.0 s at 44.1 kHz. Fixed by the trace: rotary embeddings cache by sequence
  // length, so a different chunk size silently produces wrong output.
  chunkSamples: 176400,

  stems: ['bass', 'drums', 'other', 'vocals', 'guitar', 'piano'],

  stft: {
    nFft: 2048,
    hopLength: 512,
    winLength: 2048,
    window: 'hann',
    center: true,
    normalized: false,
  },

  io: {
    specReal: 'spec_real',
    specImag: 'spec_imag',
    outSpecReal: 'out_spec_real',
    outSpecImag: 'out_spec_imag',
  },

  variants: {
    fp16: {
      dtype: 'fp16',
      fileName: 'bs_roformer_sw_6stem_fp16.onnx',
      url: `${MODEL_BASE_URL}/bs_roformer_sw_6stem_fp16.onnx`,
      byteLength: 352_778_874,
      // sha256 d3d2bac77a7023282cb5f35a5807179e34076b60589867b572275f1a8ec36444 (Hugging Face LFS oid)
      integrity: 'sha256-09K6x3pwIygstfNaWAcXnjQHa2BYmGe1cidfGo7DZEQ=',
      label: 'Balanced',
      description:
        'Half-precision weights with casts back to fp32 for compute. Same audio quality as full precision in practice, half the download.',
    },
    fp32: {
      dtype: 'fp32',
      fileName: 'bs_roformer_sw_6stem_fp32.onnx',
      url: `${MODEL_BASE_URL}/bs_roformer_sw_6stem_fp32.onnx`,
      byteLength: 701_010_313,
      // sha256 224f5f54a7ff9ff0e487aabca0a365d94513d51a6cdb7778152f2371716f2b68 (Hugging Face LFS oid)
      integrity: 'sha256-Ik9fVKf/n/Dkh6q8oKNl2UUT1Rps23d4FS8jcXFvK2g=',
      label: 'Full precision',
      description:
        'Full-precision weights. Twice the download for a difference below the threshold of hearing on most material.',
    },
  },

  attribution: {
    modelCard: 'https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx',
    architecture: {
      name: 'lucidrains/BS-RoFormer',
      url: 'https://github.com/lucidrains/BS-RoFormer',
    },
    trainingFramework: {
      name: 'ZFTurbo/Music-Source-Separation-Training',
      url: 'https://github.com/ZFTurbo/Music-Source-Separation-Training',
    },
    checkpoint: {
      name: 'BS-RoFormer checkpoint config',
      url: 'https://huggingface.co/ChanTrail/BS-RoFormer/blob/main/BS-Rofo-SW-Fixed.yaml',
      note: 'Rehosted without a stated licence; the rehoster was not involved in training and has no provenance information.',
    },
    onnxExport: {
      name: 'elicwhite/bs-roformer-sw-6stem-onnx',
      url: 'https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx',
    },
    license: 'MIT (architecture and inference-framework lineage)',
  },
};

const MODELS: readonly ModelContract[] = [BS_ROFORMER_SW_6STEM];

export const DEFAULT_MODEL_ID = BS_ROFORMER_SW_6STEM.id;
export const DEFAULT_DTYPE: ModelDtype = 'fp16';

/** Every model this build knows how to run. */
export function listModels(): readonly ModelContract[] {
  return MODELS;
}

/**
 * Resolve a model contract by Hugging Face repo id.
 *
 * @throws if the id is unknown — an unrecognised model cannot be run safely,
 *   because the STFT parameters and chunk size are not discoverable at runtime.
 */
export function getModel(id: string): ModelContract {
  const found = MODELS.find((m) => m.id === id);
  if (!found) {
    const known = MODELS.map((m) => m.id).join(', ');
    throw new Error(`Unknown model "${id}". This build supports: ${known}.`);
  }
  return found;
}
