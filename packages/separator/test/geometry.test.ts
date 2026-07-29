import { describe, expect, it } from 'vitest';
import { frameCount } from '../src/contract';
import { InverseStft } from '../src/dsp/istft';
import { ForwardStft } from '../src/dsp/stft';
import { BS_ROFORMER_SW_6STEM } from '../src/registry';

/**
 * The transform tests run on a small contract chosen to keep the suite fast,
 * and that contract happens to be benign: its chunk length is an exact
 * multiple of its hop, so every output sample sits under a full set of
 * overlapping windows.
 *
 * The real model is not benign. 176400 samples at a hop of 512 gives 344.5
 * hops, so the last 272 samples of every chunk lie past the centre of the
 * final analysis frame — the region `torch.istft` refuses to return at all.
 * Our inverse transform does return it, and it has to be right, because those
 * samples are real audio that ends up in the file.
 *
 * This came out of investigating clicks reported in exported stems. The clicks
 * turned out to be the model's own pre-echo rather than anything here, but the
 * question "is the chunk edge reconstructed correctly at the geometry we
 * actually ship?" had no test behind it either way.
 */
describe('production geometry', () => {
  const contract = BS_ROFORMER_SW_6STEM;
  const { chunkSamples, stft } = contract;
  const frames = frameCount(chunkSamples, stft);
  const wholeHops = (frames - 1) * stft.hopLength;

  it('is the awkward case the small test contract is not', () => {
    expect(chunkSamples % stft.hopLength).not.toBe(0);
    expect(wholeHops).toBeLessThan(chunkSamples);
  });

  it('round-trips every sample of a chunk, including the tail past the last hop', () => {
    const forward = new ForwardStft(stft, chunkSamples);
    const inverse = new InverseStft(stft, chunkSamples);

    const planar = new Float32Array(chunkSamples * 2);
    let state = 7 >>> 0;
    for (let i = 0; i < chunkSamples; i++) {
      state = (state * 1664525 + 1013904223) >>> 0;
      const noise = state / 0xffffffff - 0.5;
      planar[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / contract.sampleRate) + 0.2 * noise;
      planar[chunkSamples + i] = 0.5 * Math.sin((2 * Math.PI * 330 * i) / contract.sampleRate);
    }

    const { real, imag } = forward.transform(planar);
    const out = new Float32Array(chunkSamples * 2);
    inverse.render(real, imag, 0, chunkSamples, out, 0);

    let worstBody = 0;
    let worstTail = 0;
    for (let c = 0; c < 2; c++) {
      const base = c * chunkSamples;
      for (let i = 0; i < wholeHops; i++)
        worstBody = Math.max(worstBody, Math.abs(out[base + i] - planar[base + i]));
      for (let i = wholeHops; i < chunkSamples; i++)
        worstTail = Math.max(worstTail, Math.abs(out[base + i] - planar[base + i]));
    }

    // Both bounds are ~120 dB below full scale. The tail is asserted
    // separately so a regression that only damages it cannot hide behind the
    // 99.8 % of samples that are fine.
    expect(worstBody).toBeLessThan(1e-6);
    expect(worstTail).toBeLessThan(1e-6);
  });
});
