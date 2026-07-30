#!/usr/bin/env node
/**
 * Attach a custom domain to the Static Web App, once its DNS record exists.
 *
 * Azure validates a subdomain by resolving it, so the CNAME has to be in place
 * *before* the domain is registered — `hostname set` fails outright with
 * "CNAME Record is invalid" if it is not. That ordering is the whole reason
 * this script exists: it waits for the record, registers, waits for the
 * certificate, and only then declares success.
 *
 * The Cloudflare-specific trap it detects: a proxied record ("orange cloud")
 * answers with Cloudflare's own A records and hides the CNAME entirely, so
 * Azure cannot see what the domain points at and validation never passes. The
 * symptom is a domain stuck in `Validating` with no error message, which is
 * indistinguishable from slow propagation unless you look at the answer type.
 *
 * Finally it checks the live origin, because a custom domain is only useful
 * here if it still carries COOP/COEP — without them the runtime drops to a
 * single WASM thread and every separation takes several times longer, with no
 * error anywhere. Assets are checked by content type and length, never by
 * status: Static Web Apps answers unknown paths with index.html and a 200.
 *
 *   node scripts/add-domain.mjs [hostname]
 *
 * SWA_NAME and SWA_GROUP override the app and resource group.
 */

import { Resolver } from 'node:dns/promises';
import { spawnSync } from 'node:child_process';

const hostname = process.argv[2] ?? 'stemina.bpmtech.no';
const app = process.env.SWA_NAME ?? 'stemina';
const group = process.env.SWA_GROUP ?? 'rg-stemina';

/**
 * Several independent resolvers, asked separately and believed if *any* of
 * them returns a CNAME.
 *
 * This is not belt and braces. Cloudflare's own 1.1.1.1 answers `ENOTFOUND` to
 * a CNAME-type query for a name in a Cloudflare-hosted zone, even when the
 * record plainly exists and every other resolver returns it. Node does not fail
 * over on NXDOMAIN either — it is a valid answer, not an error — so listing a
 * second server in `setServers` does not help. An earlier version of this
 * script asked 1.1.1.1, got nothing, fell through to the address lookup, saw
 * the A record at the end of the CNAME chain, and told the operator to delete a
 * record that was already correct. Wrong instructions are worse than no
 * instructions, hence the quorum.
 */
const RESOLVERS = [['8.8.8.8'], ['9.9.9.9'], ['1.1.1.1']];

const resolvers = RESOLVERS.map((servers) => {
  const resolver = new Resolver();
  resolver.setServers(servers);
  return { name: servers[0], resolver };
});

const az = (...args) => {
  const result = spawnSync('az', args, { encoding: 'utf8', shell: true });
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || 'az failed').trim());
  }
  return result.stdout.trim();
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const target = az(
  'staticwebapp',
  'show',
  '-n',
  app,
  '-g',
  group,
  '--query',
  'defaultHostname',
  '-o',
  'tsv',
);
console.log(`app        ${app} (${group})`);
console.log(`default    ${target}`);
console.log(`custom     ${hostname}\n`);

/**
 * Cloudflare's published proxy ranges. A record answered from one of these is
 * being proxied regardless of what it was configured as, which is the
 * difference between "fix the proxy toggle" and "you created the wrong record".
 */
const CLOUDFLARE_V4 = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
];

const toInt = (address) =>
  address.split('.').reduce((total, part) => total * 256 + Number(part), 0);

const isCloudflare = (address) =>
  CLOUDFLARE_V4.some((cidr) => {
    const [network, bits] = cidr.split('/');
    const mask = bits === '0' ? 0 : (-1 << (32 - Number(bits))) >>> 0;
    return (toInt(address) & mask) >>> 0 === (toInt(network) & mask) >>> 0;
  });

/**
 * Resolve the record and say what kind of answer came back. A CNAME pointing
 * at the app is the only state Azure can validate.
 */
async function inspectDns() {
  const cnames = new Set();
  const dissenters = [];

  for (const { name, resolver } of resolvers) {
    try {
      for (const cname of await resolver.resolveCname(hostname)) cnames.add(cname);
    } catch {
      dissenters.push(name);
    }
  }

  if (cnames.size > 0) {
    const detail = [...cnames].join(', ');
    if (dissenters.length > 0) {
      console.log(`· ${dissenters.join(', ')} returned no CNAME; ignoring, others answered`);
    }
    return { kind: cnames.has(target) ? 'ready' : 'wrong-target', detail };
  }

  // No resolver saw a CNAME. Addresses instead means either Cloudflare is
  // proxying the record and hiding it, or an A record was created by mistake;
  // nothing at all means it is not published yet.
  for (const { resolver } of resolvers) {
    try {
      const addresses = await resolver.resolve4(hostname);
      return {
        kind: addresses.some(isCloudflare) ? 'proxied' : 'address-record',
        detail: addresses.join(', '),
      };
    } catch {
      // try the next resolver
    }
  }

  return { kind: 'missing', detail: '' };
}

const DNS_ATTEMPTS = 40;
let dns = await inspectDns();

for (let attempt = 1; dns.kind !== 'ready' && attempt <= DNS_ATTEMPTS; attempt += 1) {
  if (dns.kind === 'proxied') {
    console.error(`✗ ${hostname} answers with Cloudflare proxy addresses (${dns.detail}).`);
    console.error('  The orange cloud is on. Set the record to DNS only (grey cloud):');
    console.error('  while it is proxied the CNAME is hidden, so Azure cannot validate it.');
    process.exit(1);
  }
  if (dns.kind === 'address-record') {
    console.error(`✗ ${hostname} is an A record (${dns.detail}), not a CNAME.`);
    console.error(`  Delete it and create: ${hostname.split('.')[0]} CNAME ${target}, DNS only.`);
    process.exit(1);
  }
  if (dns.kind === 'wrong-target') {
    console.error(`✗ ${hostname} is a CNAME to ${dns.detail}, expected ${target}.`);
    process.exit(1);
  }
  console.log(`… waiting for the CNAME to publish (${attempt}/${DNS_ATTEMPTS})`);
  await sleep(15_000);
  dns = await inspectDns();
}

if (dns.kind !== 'ready') {
  console.error(`✗ ${hostname} still has no CNAME after ${(DNS_ATTEMPTS * 15) / 60} minutes.`);
  console.error(`  Create it in Cloudflare: ${hostname.split('.')[0]} CNAME ${target}, DNS only.`);
  process.exit(1);
}

console.log(`✓ CNAME resolves to ${target}\n`);

const existing = JSON.parse(
  az('staticwebapp', 'hostname', 'list', '-n', app, '-g', group, '-o', 'json'),
);
if (existing.some((entry) => entry.domainName === hostname)) {
  console.log('· already registered, checking its state');
} else {
  az(
    'staticwebapp',
    'hostname',
    'set',
    '-n',
    app,
    '-g',
    group,
    '--hostname',
    hostname,
    '-m',
    'cname-delegation',
    '--no-wait',
  );
  console.log('✓ registered with Azure, waiting for the certificate');
}

const STATUS_ATTEMPTS = 40;
let status = '';

for (let attempt = 1; attempt <= STATUS_ATTEMPTS; attempt += 1) {
  const domain = JSON.parse(
    az(
      'staticwebapp',
      'hostname',
      'show',
      '-n',
      app,
      '-g',
      group,
      '--hostname',
      hostname,
      '-o',
      'json',
    ),
  );
  status = domain.status;
  if (status === 'Ready') break;
  if (domain.errorMessage) {
    console.error(`✗ ${status}: ${domain.errorMessage}`);
    process.exit(1);
  }
  console.log(`… ${status} (${attempt}/${STATUS_ATTEMPTS})`);
  await sleep(15_000);
}

if (status !== 'Ready') {
  console.error(`✗ still ${status} after ${(STATUS_ATTEMPTS * 15) / 60} minutes.`);
  process.exit(1);
}

console.log(`✓ ${hostname} is Ready, certificate issued\n`);

const origin = `https://${hostname}`;
const failures = [];

const index = await fetch(origin, { method: 'HEAD', redirect: 'manual' });
const coop = index.headers.get('cross-origin-opener-policy');
const coep = index.headers.get('cross-origin-embedder-policy');

if (index.status !== 200) failures.push(`GET ${origin} returned ${index.status}`);
if (coop !== 'same-origin')
  failures.push(`Cross-Origin-Opener-Policy is ${coop}, expected same-origin`);
if (coep !== 'require-corp')
  failures.push(`Cross-Origin-Embedder-Policy is ${coep}, expected require-corp`);

// A path outside the SPA fallback must return the file itself. Static Web Apps
// answers anything else with index.html and a 200, so only the content type
// distinguishes a served runtime from an HTML page the browser would execute.
const version = JSON.parse(
  spawnSync('node', ['-p', "JSON.stringify(require('onnxruntime-web/package.json').version)"], {
    encoding: 'utf8',
  }).stdout || '"1.27.0"',
);
const wasm = await fetch(`${origin}/ort/${version}/ort-wasm-simd-threaded.jsep.wasm`, {
  method: 'HEAD',
});
const type = wasm.headers.get('content-type');
const length = Number(wasm.headers.get('content-length') ?? 0);

if (type !== 'application/wasm')
  failures.push(`the ORT binary is served as ${type}, not application/wasm`);
if (length < 5_000_000)
  failures.push(`the ORT binary is ${length} bytes, far smaller than an ORT build`);

if (failures.length > 0) {
  for (const failure of failures) console.error(`✗ ${failure}`);
  process.exit(1);
}

console.log(`✓ ${origin} serves COOP: ${coop} and COEP: ${coep}`);
console.log(`✓ ORT binary served as ${type}, ${(length / 1e6).toFixed(1)} MB`);
console.log(`\n${origin} is live and cross-origin isolated.`);
