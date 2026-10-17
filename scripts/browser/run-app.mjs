// Drives the REAL Stemina build in REAL Chrome on the REAL GPU.
//
// This is not a test runner. It is the instrument that found the pthread
// deadlock described in `.github/copilot-instructions.md`, after three
// sessions of theorising failed to. Reach for it whenever a question involves
// the GPU, web workers or cross-origin isolation, because jsdom models none of
// those and the failure modes there are silent.
//
// It uploads an MP3, then records console, ONNX Runtime's verbose log, network
// per worker target, GPU adapter details and the DOM once a second, until the
// studio appears or patience runs out. A stall report dumps in-flight
// requests, per-worker resource timing and a live GPU acquisition test — which
// is what showed the engine worker fetching its own script once per thread.
//
//   node scripts/browser/run-app.mjs        against a warm local build
//   FRESH=1 ...                             wipe origin storage first
//   ORIGIN=https://…azurestaticapps.net ... against the deployed site
//   FILE=track.mp3 PORT=8100 HASH='#' PATIENCE_MS=900000 ...
//
// Serve the build first: `node scripts/browser/serve.mjs dist 8100`.
// The Chrome profile is persistent, so the 336 MB model is downloaded once.
import { launchChrome, Cdp, openPage, pipeConsole, evaluate } from './cdp.mjs';
import { resolve } from 'node:path';
import { statSync } from 'node:fs';

const PORT = Number(process.env.PORT ?? 8100);
const ORIGIN = process.env.ORIGIN ?? `http://localhost:${PORT}`;
const FILE = resolve(
  process.env.FILE ?? './public/samples/start-again-alex-beroza-excerpt.mp3',
);
if (!statSync(FILE, { throwIfNoEntry: false })?.size) {
  console.error(`FILE not found or empty: ${FILE}`);
  process.exit(1);
}
const FRESH = process.env.FRESH === '1';
const PATIENCE_MS = Number(process.env.PATIENCE_MS ?? 1_200_000);

const t0 = Date.now();
const at = () => `[${((Date.now() - t0) / 1000).toFixed(1).padStart(7)}s]`;
const log = (...a) => console.log(at(), ...a);

const chrome = await launchChrome({
  port: 9224,
  profileDir: resolve(process.env.PROFILE_DIR ?? './.browser-profile'),
});
log('chrome', chrome.version.Browser);

const cdp = await Cdp.attach(chrome.version.webSocketDebuggerUrl);

const { sessionId } = await openPage(cdp, null);
// Auto-attach to the app's own workers: everything interesting (ORT, the
// engine) runs there, and worker console output never reaches the page target.
await cdp.send(
  'Target.setAutoAttach',
  { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
  sessionId,
);
const workerSessions = new Set();
const workerUrls = new Map();
// Every request, on every target, with the ones that never finish kept.
const pending = new Map();
cdp.on((msg) => {
  const p = msg.params;
  if (msg.method === 'Network.requestWillBeSent') {
    pending.set(`${msg.sessionId}:${p.requestId}`, {
      url: p.request.url,
      method: p.request.method,
      at: Date.now(),
      where: workerSessions.has(msg.sessionId) ? 'worker' : 'page',
    });
  }
  if (
    msg.method === 'Network.loadingFinished' ||
    msg.method === 'Network.loadingFailed' ||
    msg.method === 'Network.requestServedFromCache'
  ) {
    pending.delete(`${msg.sessionId}:${p.requestId}`);
  }
});
cdp.on((msg) => {
  if (msg.method === 'Target.attachedToTarget') {
    const s = msg.params.sessionId;
    const type = msg.params.targetInfo.type;
    if (type !== 'worker' && type !== 'service_worker') return;
    workerSessions.add(s);
    workerUrls.set(s, msg.params.targetInfo.url);
    log('attached to', type, msg.params.targetInfo.url.split('/').pop());
    cdp.send('Runtime.enable', {}, s).catch(() => {});
    cdp.send('Log.enable', {}, s).catch(() => {});
    // The worker fetches its own ORT wasm; those requests never appear on the
    // page session, which is why the network picture looked complete and wasn't.
    cdp.send('Network.enable', {}, s).catch(() => {});
    cdp.send('Runtime.runIfWaitingForDebugger', {}, s).catch(() => {});
  }
  if (msg.method === 'Runtime.consoleAPICalled' && workerSessions.has(msg.sessionId)) {
    const text = (msg.params.args ?? [])
      .map((a) => (a.value !== undefined ? String(a.value) : (a.description ?? a.type)))
      .join(' ');
    if (text.trim()) console.log(at(), 'W>', text.slice(0, 300));
  }
  if (msg.method === 'Runtime.exceptionThrown' && workerSessions.has(msg.sessionId)) {
    const d = msg.params.exceptionDetails;
    console.log(at(), 'W-EXC>', String(d.exception?.description ?? d.text).slice(0, 500));
  }
});
pipeConsole(cdp, sessionId, (level, text) => {
  const t = String(text).trim();
  if (!t || /favicon/i.test(t)) return;
  console.log(at(), `${level}>`, t.slice(0, 400));
});

// Watch every request to huggingface.co so a "cached" claim can be checked
// against what actually went over the wire.
let hfBytes = 0;
let hfRequests = 0;
cdp.on((msg) => {
  if (msg.sessionId !== sessionId) return;
  if (
    msg.method === 'Network.requestWillBeSent' &&
    /huggingface|hf\.co|cdn-lfs/.test(msg.params.request.url)
  ) {
    hfRequests++;
    log(
      'NET >',
      msg.params.request.method,
      msg.params.request.url.slice(0, 110),
      msg.params.request.headers.Range ? `Range:${msg.params.request.headers.Range}` : '',
    );
  }
  if (msg.method === 'Network.loadingFinished' && msg.params.encodedDataLength > 1_000_000) {
    hfBytes += msg.params.encodedDataLength;
    log('NET <', `${(msg.params.encodedDataLength / 1048576).toFixed(1)} MB`);
  }
});

const HASH = process.env.HASH ?? '#debug';
log('navigating', `${ORIGIN}/${HASH}`);
await cdp.send('Page.navigate', { url: `${ORIGIN}/${HASH}` }, sessionId);
await new Promise((r) => setTimeout(r, 3000));

// The debug flag persists in localStorage, so "no #debug in the URL" is not the
// same as "debug off". Clear it explicitly, or the variable is not controlled.
if (HASH !== '#debug') {
  await evaluate(cdp, sessionId, `(() => { localStorage.clear(); return true; })()`);
  await cdp.send('Page.navigate', { url: `${ORIGIN}/` }, sessionId);
  await new Promise((r) => setTimeout(r, 3000));
  log('localStorage cleared; debug definitively off');
}

if (FRESH) {
  // Clearing has to happen with the origin loaded, and it has to be proved
  // rather than assumed: OPFS is the thing that matters and DevTools' own
  // "clear site data" is exactly what the user reported not working.
  const before = await evaluate(
    cdp,
    sessionId,
    `(async () => {
    const root = await navigator.storage.getDirectory();
    const names = []; for await (const [n] of root.entries()) names.push(n);
    return JSON.stringify(names);
  })()`,
  );
  log('OPFS before clear:', before);
  await cdp
    .send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' }, sessionId)
    .catch((e) => log('clearDataForOrigin failed:', String(e).slice(0, 120)));
  await cdp.send('Network.clearBrowserCache', {}, sessionId).catch(() => {});
  await cdp.send('Page.reload', { ignoreCache: true }, sessionId);
  await new Promise((r) => setTimeout(r, 3000));
  const after = await evaluate(
    cdp,
    sessionId,
    `(async () => {
    const root = await navigator.storage.getDirectory();
    const names = []; for await (const [n] of root.entries()) names.push(n);
    return JSON.stringify(names);
  })()`,
  );
  log('!! cleared. OPFS after clear:', after);
}

const evalIn = (expr) => evaluate(cdp, sessionId, expr, { timeout: 120_000 });

// ---- hand over the file --------------------------------------------------
await cdp.send('DOM.enable', {}, sessionId);
const stage0 = await evalIn(
  'document.body.innerText.split("\\n").map(s=>s.trim()).filter(Boolean).slice(0,10).join(" | ")',
);
log('stage:', stage0.slice(0, 300));
const doc = await cdp.send('DOM.getDocument', { depth: -1 }, sessionId);
const found = await cdp.send(
  'DOM.querySelector',
  { nodeId: doc.root.nodeId, selector: 'input[type=file]' },
  sessionId,
);
if (!found.nodeId) throw new Error('no file input in the DOM');
await cdp.send('DOM.setFileInputFiles', { nodeId: found.nodeId, files: [FILE] }, sessionId);
log('handed over', FILE);

// ---- press Separate ------------------------------------------------------
// With the batch queue the same button reads "Process queue" once a track is
// queued, so accept either label.
const clickByText = (text) =>
  evalIn(`(() => {
    const b = [...document.querySelectorAll('button')].find(
      (x) => x.textContent.trim().toLowerCase() === ${JSON.stringify(text.toLowerCase())});
    if (!b) return false; b.click(); return true;
  })()`);

let clicked = false;
for (let i = 0; i < 45 && !clicked; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  clicked =
    (await clickByText('Separate').catch(() => false)) ||
    (await clickByText('Process queue').catch(() => false));
}
if (!clicked) {
  log('!! no Separate button. Page says:');
  console.log(await evalIn('document.body.innerText'));
  process.exit(1);
}
log('>>> clicked Separate');

// ---- watch ---------------------------------------------------------------
// When nothing changes, say what the machine is actually doing rather than
// waiting quietly — a silent stall is exactly the bug being chased.
async function stallReport() {
  const now = Date.now();
  const stuck = [...pending.values()].filter((r) => now - r.at > 5000);
  if (stuck.length) {
    log(`!! ${stuck.length} request(s) still in flight:`);
    for (const r of stuck.slice(0, 12)) {
      log(
        `     ${r.where} ${r.method} ${((now - r.at) / 1000).toFixed(0)}s ${r.url.slice(0, 120)}`,
      );
    }
  } else {
    log('   (no request in flight on any target)');
  }
  for (const s of workerSessions) {
    const url = String(workerUrls.get(s) ?? '')
      .split('/')
      .pop();
    try {
      const info = await evaluate(
        cdp,
        s,
        `(() => JSON.stringify({
           coi: self.crossOriginIsolated,
           res: performance.getEntriesByType('resource')
             .map(e => [e.name.split('/').pop().slice(0,44), Math.round(e.duration), e.transferSize])
             .filter(r => r[2] > 100000 || /wasm|mjs/.test(r[0])),
         }))()`,
        { timeout: 8000 },
      );
      log(`   worker ${url}: ${String(info).slice(0, 700)}`);
    } catch (e) {
      log(`   worker ${url}: UNRESPONSIVE (${String(e).slice(0, 80)})`);
      continue;
    }
    // The decisive question: with create() still pending, can this very worker
    // still get a device? If yes, ORT is not blocked on the GPU.
    try {
      const gpu = await evaluate(
        cdp,
        s,
        `(async () => {
           if (!navigator.gpu) return 'no navigator.gpu';
           const t = performance.now();
           const a = await navigator.gpu.requestAdapter();
           const ta = performance.now();
           const d = await a.requestDevice();
           const td = performance.now();
           d.destroy();
           return 'adapter ' + Math.round(ta-t) + 'ms, device ' + Math.round(td-ta) + 'ms';
         })()`,
        { timeout: 20000 },
      );
      log(`   worker ${url}: live GPU -> ${gpu}`);
    } catch (e) {
      log(`   worker ${url}: live GPU HUNG (${String(e).slice(0, 80)})`);
    }
  }
}

let last = '';
let lastShape = '';
let lastChangeAt = Date.now();
let reportedAt = 0;
const deadline = Date.now() + PATIENCE_MS;
let done = false;
while (Date.now() < deadline && !done) {
  await new Promise((r) => setTimeout(r, 4000));
  let text;
  try {
    text = await evalIn('document.body.innerText');
  } catch (e) {
    log('(main thread busy - eval failed)', String(e).slice(0, 100));
    continue;
  }
  const lines = text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const head = lines.slice(0, 22).join(' | ');
  // The elapsed clock ticks every second, so raw text always differs; compare
  // with digits removed or "changed" means nothing.
  const shape = head.replace(/\d+/g, '#');
  if (head !== last) {
    log('UI>', head.slice(0, 300));
    if (shape !== lastShape) {
      lastShape = shape;
      lastChangeAt = Date.now();
    }
    last = head;
  }
  if (Date.now() - lastChangeAt > 30_000 && Date.now() - reportedAt > 30_000) {
    reportedAt = Date.now();
    log(`--- stalled ${((Date.now() - lastChangeAt) / 1000).toFixed(0)}s ---`);
    await stallReport();
  }
  // Case-insensitive: `innerText` reflects CSS `text-transform`, so the
  // studio's uppercase styling changes the text this sees.
  if (/Separate another track/i.test(text)) {
    log('*** REACHED THE STUDIO ***');
    done = true;
  }
}

log(`huggingface: ${hfRequests} requests, ${(hfBytes / 1048576).toFixed(1)} MB over the wire`);
if (process.env.EXIT === '1') {
  log('final page:', (await evalIn('document.body.innerText')).replace(/\s+/g, ' ').slice(0, 1200));
  cdp.close();
  chrome.child.kill();
  process.exit(done ? 0 : 1);
}
log('leaving chrome open; ctrl-c to stop');
await new Promise(() => {});
