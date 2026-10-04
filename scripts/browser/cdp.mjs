/**
 * A minimal Chrome DevTools Protocol client.
 *
 * No dependency: Node 22 ships a global WebSocket. Enough to launch a real
 * Chrome on real hardware, drive a page, and read back console output — which
 * is the only way to answer "how long does the compile actually take" without
 * guessing.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Where Chrome is. `CHROME=` overrides, because neither default survives a
 * machine that installed it somewhere else — and the Windows path used to be
 * hardcoded here, which made every harness script a no-op on macOS with an
 * ENOENT that named a path the operator had never seen.
 */
const CHROME_CANDIDATES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter((path) => typeof path === 'string' && path.length > 0);

const CHROME = CHROME_CANDIDATES.find((path) => existsSync(path)) ?? CHROME_CANDIDATES[0];

export async function launchChrome({
  port = 9222,
  headless = false,
  extraArgs = [],
  profileDir,
} = {}) {
  // A persistent dir keeps OPFS (and therefore the 336 MB model) across runs;
  // a temp dir gives a genuinely cold browser. Never the user's own profile.
  const profile = profileDir ?? mkdtempSync(join(tmpdir(), 'stemina-cdp-'));
  if (profileDir) mkdirSync(profileDir, { recursive: true });
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    // The whole point is to exercise the real GPU, so nothing here may disable it.
    '--enable-unsafe-webgpu',
    ...(headless ? ['--headless=new'] : []),
    ...extraArgs,
    'about:blank',
  ];
  const child = spawn(CHROME, args, { detached: false, stdio: 'ignore' });

  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return { child, profile, version: await res.json(), port };
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error('Chrome did not open a debugging port');
    await new Promise((r) => setTimeout(r, 200));
  }
}

export class Cdp {
  #ws;
  #next = 1;
  #pending = new Map();
  #listeners = new Set();

  static async attach(wsUrl) {
    const cdp = new Cdp();
    cdp.#ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      cdp.#ws.addEventListener('open', resolve, { once: true });
      cdp.#ws.addEventListener('error', reject, { once: true });
    });
    cdp.#ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && cdp.#pending.has(msg.id)) {
        const { resolve, reject } = cdp.#pending.get(msg.id);
        cdp.#pending.delete(msg.id);
        if (msg.error)
          reject(new Error(`${msg.error.message} (${JSON.stringify(msg.error.data ?? null)})`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of cdp.#listeners) fn(msg);
      }
    });
    return cdp;
  }

  on(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  send(method, params = {}, sessionId) {
    const id = this.#next++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    this.#ws.send(JSON.stringify(payload));
    return new Promise((resolve, reject) => this.#pending.set(id, { resolve, reject }));
  }

  close() {
    this.#ws.close();
  }
}

/** Open a tab and attach a flat session to it. */
export async function openPage(cdp, url) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Log.enable', {}, sessionId);
  await cdp.send('Network.enable', {}, sessionId);
  if (url) await cdp.send('Page.navigate', { url }, sessionId);
  return { targetId, sessionId };
}

/** Mirror console output from a session into a callback. */
export function pipeConsole(cdp, sessionId, onLine) {
  return cdp.on((msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = msg.params.args
        .map((a) => (a.value !== undefined ? String(a.value) : (a.description ?? a.type)))
        .join(' ');
      onLine(msg.params.type, text);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      onLine('exception', d.exception?.description ?? d.text);
    } else if (msg.method === 'Log.entryAdded') {
      onLine(msg.params.entry.level, `[${msg.params.entry.source}] ${msg.params.entry.text}`);
    }
  });
}

/** Evaluate an expression, awaiting a promise result, and return the value. */
export async function evaluate(cdp, sessionId, expression, { timeout = 600_000 } = {}) {
  const result = await Promise.race([
    cdp.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true, timeout },
      sessionId,
    ),
    new Promise((_, reject) => setTimeout(() => reject(new Error('evaluate timed out')), timeout)),
  ]);
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  }
  return result.result.value;
}
