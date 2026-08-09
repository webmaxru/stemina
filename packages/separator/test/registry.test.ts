import { describe, expect, it } from 'vitest';
import { BS_ROFORMER_SW_6STEM, DEFAULT_MODEL_BASE_URL, resolveModelBaseUrl } from '../src/registry';

describe('model URL configuration', () => {
  it('keeps the current Hugging Face directory as the default', () => {
    expect(resolveModelBaseUrl()).toBe(DEFAULT_MODEL_BASE_URL);
    expect(BS_ROFORMER_SW_6STEM.variants.fp16.url).toBe(
      `${DEFAULT_MODEL_BASE_URL}/bs_roformer_sw_6stem_fp16.onnx`,
    );
    expect(BS_ROFORMER_SW_6STEM.variants.fp32.url).toBe(
      `${DEFAULT_MODEL_BASE_URL}/bs_roformer_sw_6stem_fp32.onnx`,
    );
  });

  it('normalizes a configured directory before model filenames are appended', () => {
    expect(resolveModelBaseUrl('https://models.example.test/stemina///')).toBe(
      'https://models.example.test/stemina',
    );
  });
});
