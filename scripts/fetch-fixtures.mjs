// Fetch the model's published PyTorch reference capture.
//
// 49 MB, so it is not committed. The parity tests skip without it, which keeps
// a fresh clone and CI green; run this when you want to check the DSP against
// the implementation the model was trained with.

import { createWriteStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const URL_ =
  'https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx/resolve/main/reference.npz';
const DIR = '.fixtures';
const PATH = `${DIR}/reference.npz`;
const EXPECTED_BYTES = 49_486_196;

if (existsSync(PATH) && statSync(PATH).size === EXPECTED_BYTES) {
  console.log(`${PATH} is already present.`);
  process.exit(0);
}

mkdirSync(DIR, { recursive: true });
console.log(`Fetching ${URL_}`);

const response = await fetch(URL_);
if (!response.ok || !response.body) {
  console.error(`Download failed: ${response.status} ${response.statusText}`);
  process.exit(1);
}

await pipeline(Readable.fromWeb(response.body), createWriteStream(PATH));

const size = statSync(PATH).size;
if (size !== EXPECTED_BYTES) {
  console.error(`Expected ${EXPECTED_BYTES} bytes but received ${size}.`);
  process.exit(1);
}

console.log(`Saved ${PATH} (${size} bytes).`);
