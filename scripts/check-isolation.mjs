import { readFile, stat } from 'node:fs/promises';

/**
 * Guard the two things a build can lose without failing.
 *
 * Cross-origin isolation is what lets ONNX Runtime use more than one core, and
 * it is configured in a JSON file that no compiler reads. Losing a key there
 * halves throughput on every visitor's machine and produces no error anywhere.
 *
 * The WASM binary is emitted by the bundler from a `new URL` reference inside
 * a dependency. If that reference ever stops being statically analysable the
 * build still succeeds and the app 404s at runtime.
 */

const REQUIRED_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

const failures = [];

const config = JSON.parse(await readFile('dist/staticwebapp.config.json', 'utf8'));
const headers = config.globalHeaders ?? {};

for (const [key, value] of Object.entries(REQUIRED_HEADERS)) {
  if (headers[key] !== value) {
    failures.push(`staticwebapp.config.json: expected ${key}: ${value}, found ${headers[key]}`);
  }
}

const assets = await readFile('dist/index.html', 'utf8');
if (!assets.includes('/assets/')) {
  failures.push('index.html does not reference any hashed asset');
}

const { globSync } = await import('node:fs');
const wasm = globSync('dist/assets/*.wasm');
if (wasm.length === 0) {
  failures.push('no ONNX Runtime .wasm emitted into dist/assets');
} else {
  const { size } = await stat(wasm[0]);
  if (size < 5_000_000) {
    failures.push(`${wasm[0]} is ${size} bytes, far smaller than an ORT build`);
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`✗ ${failure}`);
  process.exit(1);
}

console.log('✓ cross-origin isolation headers present');
console.log(`✓ runtime binary emitted (${wasm[0]})`);
