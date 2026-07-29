import { unzipSync } from 'fflate';

/**
 * Just enough NumPy to read the reference fixture.
 *
 * The model publishes `reference.npz`, a PyTorch capture of one 4-second chunk
 * at every stage: the input audio, the spectra fed to the graph, the spectra
 * it returned, and the audio reconstructed from them. That makes it possible
 * to check our transforms against the implementation the model was trained
 * with, rather than against our own idea of what a STFT should do.
 *
 * A full NumPy reader is not the goal. This handles what the fixture actually
 * contains — little-endian float32 and int64, C order, uncompressed — and
 * refuses anything else loudly rather than returning plausible nonsense.
 */

export interface NpyArray {
  readonly dtype: 'float32' | 'int64';
  readonly shape: readonly number[];
  /** Flat data in C order. `int64` values arrive as `BigInt64Array`. */
  readonly data: Float32Array | BigInt64Array;
}

const MAGIC = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]; // \x93NUMPY

/** Parse a single `.npy` buffer. */
export function readNpy(bytes: Uint8Array): NpyArray {
  for (let i = 0; i < MAGIC.length; i += 1) {
    if (bytes[i] !== MAGIC[i]) throw new Error('Not a .npy file: bad magic number.');
  }

  const major = bytes[6];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // v1 stores the header length as uint16, v2 and later as uint32.
  const headerLength = major === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
  const headerStart = major === 1 ? 10 : 12;
  const header = new TextDecoder('latin1').decode(
    bytes.subarray(headerStart, headerStart + headerLength),
  );

  const descr = /'descr':\s*'([^']+)'/.exec(header)?.[1];
  const fortran = /'fortran_order':\s*(True|False)/.exec(header)?.[1];
  const shapeText = /'shape':\s*\(([^)]*)\)/.exec(header)?.[1];

  if (!descr || !fortran || shapeText === undefined) {
    throw new Error(`Could not parse the .npy header: ${header}`);
  }
  if (fortran === 'True') {
    throw new Error('Fortran-ordered arrays are not supported.');
  }

  const shape = shapeText
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => Number.parseInt(part, 10));

  const dataStart = headerStart + headerLength;
  const count = shape.reduce((product, dimension) => product * dimension, 1);

  if (descr === '<f4') {
    // The slice is deliberate: the header length only has to be a multiple of
    // 16, so the data rarely starts on a 4-byte boundary of the parent buffer
    // and a zero-copy view would throw.
    const raw = bytes.slice(dataStart, dataStart + count * 4);
    return { dtype: 'float32', shape, data: new Float32Array(raw.buffer) };
  }

  if (descr === '<i8') {
    const raw = bytes.slice(dataStart, dataStart + count * 8);
    return { dtype: 'int64', shape, data: new BigInt64Array(raw.buffer) };
  }

  throw new Error(`Unsupported dtype "${descr}". Only <f4 and <i8 are handled.`);
}

/** Parse a `.npz` archive into its named arrays, dropping the `.npy` suffix. */
export function readNpz(bytes: Uint8Array): Map<string, NpyArray> {
  const files = unzipSync(bytes);
  const arrays = new Map<string, NpyArray>();
  for (const [name, content] of Object.entries(files)) {
    arrays.set(name.replace(/\.npy$/, ''), readNpy(content));
  }
  return arrays;
}

/** Fetch the named array, asserting its dtype and shape rather than trusting them. */
export function expectFloat32(
  arrays: Map<string, NpyArray>,
  name: string,
  shape: readonly number[],
): Float32Array {
  const array = arrays.get(name);
  if (!array) throw new Error(`The fixture has no array named "${name}".`);
  if (array.dtype !== 'float32') {
    throw new Error(`Expected "${name}" to be float32 but it is ${array.dtype}.`);
  }
  if (array.shape.length !== shape.length || array.shape.some((d, i) => d !== shape[i])) {
    throw new Error(
      `Expected "${name}" to have shape [${shape.join(', ')}] but it has [${array.shape.join(', ')}].`,
    );
  }
  return array.data as Float32Array;
}
