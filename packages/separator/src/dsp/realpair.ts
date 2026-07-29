/**
 * Two real signals per complex transform.
 *
 * A real-valued FFT wastes half of a complex transform on a zero imaginary
 * part. Because every frame here is inherently stereo — and every model output
 * frame is a stereo pair per stem — the two channels can ride in one transform
 * instead: pack left into the real part and right into the imaginary part,
 * transform once, then separate the two spectra using the Hermitian symmetry
 * that real inputs guarantee. That halves the number of transforms in both
 * directions, exactly, with no approximation.
 *
 *   forward   z[n] = a[n] + i·b[n],  Z = FFT(z)
 *             A[k] = ( Z[k] + conj(Z[N−k]) ) / 2
 *             B[k] = ( Z[k] − conj(Z[N−k]) ) / 2i
 *
 *   inverse   C[k] = A[k] + i·B[k],  c = IFFT(C)
 *             a[n] = Re c[n],  b[n] = Im c[n]
 */

/**
 * Split the transform of a packed pair back into two half-spectra.
 *
 * Results are written as separate real and imaginary planes at
 * `offsetA + k·stride` and `offsetB + k·stride`, so the caller can scatter
 * straight into a `[channel][bin][frame]` tensor without an intermediate copy.
 *
 * Bin 0 and the Nyquist bin are their own mirrors; the general expression
 * already collapses to the correct purely-real result for both, so they need
 * no special case.
 */
export function unpackPairSpectra(
  spectrum: Float32Array,
  n: number,
  bins: number,
  outReal: Float32Array,
  outImag: Float32Array,
  offsetA: number,
  offsetB: number,
  stride: number,
): void {
  const mask = n - 1;
  for (let k = 0; k < bins; k++) {
    const m = (n - k) & mask;

    const zr = spectrum[k << 1];
    const zi = spectrum[(k << 1) + 1];
    const mr = spectrum[m << 1];
    const mi = spectrum[(m << 1) + 1];

    const at = k * stride;
    outReal[offsetA + at] = 0.5 * (zr + mr);
    outImag[offsetA + at] = 0.5 * (zi - mi);
    outReal[offsetB + at] = 0.5 * (zi + mi);
    outImag[offsetB + at] = 0.5 * (mr - zr);
  }
}

/**
 * Combine two Hermitian half-spectra into one full complex spectrum.
 *
 * The upper half is reconstructed from the conjugate symmetry of real signals,
 * so callers only ever store `n / 2 + 1` bins — which is also all the model
 * emits.
 */
export function packHermitianPair(
  inReal: Float32Array,
  inImag: Float32Array,
  offsetA: number,
  offsetB: number,
  stride: number,
  n: number,
  bins: number,
  out: Float32Array,
): void {
  for (let k = 0; k < bins; k++) {
    const at = k * stride;
    const ar = inReal[offsetA + at];
    const ai = inImag[offsetA + at];
    const br = inReal[offsetB + at];
    const bi = inImag[offsetB + at];

    out[k << 1] = ar - bi;
    out[(k << 1) + 1] = ai + br;
  }

  for (let k = bins; k < n; k++) {
    const at = (n - k) * stride;
    const ar = inReal[offsetA + at];
    const ai = inImag[offsetA + at];
    const br = inReal[offsetB + at];
    const bi = inImag[offsetB + at];

    out[k << 1] = ar + bi;
    out[(k << 1) + 1] = br - ai;
  }
}
