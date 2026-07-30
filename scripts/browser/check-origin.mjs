import { launchChrome, Cdp, openPage, pipeConsole, evaluate } from './cdp.mjs';

/**
 * Prove the deployed origin is genuinely cross-origin isolated.
 *
 * Response headers are necessary but not sufficient: `crossOriginIsolated` is
 * the browser's own verdict, and it is what decides whether SharedArrayBuffer
 * exists and therefore whether ONNX Runtime gets more than one thread. Checking
 * it costs seconds and needs no model download.
 */
const origin = process.env.ORIGIN ?? 'https://stemina.bpmtech.no';
const { child, version } = await launchChrome({ headless: true });
const cdp = await Cdp.attach(version.webSocketDebuggerUrl);

const errors = [];
const { sessionId } = await openPage(cdp, origin);
pipeConsole(cdp, sessionId, (level, text) => {
  if (level === 'error' || level === 'exception') errors.push(`${level}: ${text}`);
});

await new Promise((r) => setTimeout(r, 6000));

const report = await evaluate(
  cdp,
  sessionId,
  `JSON.stringify({
     isolated: crossOriginIsolated,
     sab: typeof SharedArrayBuffer,
     webgpu: 'gpu' in navigator,
     title: document.title,
     rendered: document.body.innerText.trim().length,
     opfs: typeof navigator.storage?.getDirectory === 'function',
   })`,
);

const result = JSON.parse(report);
console.log(`origin      ${origin}`);
for (const [key, value] of Object.entries(result)) {
  console.log(`${key.padEnd(11)} ${value}`);
}
for (const error of errors) console.log(`console     ${error}`);

child.kill();

const ok = result.isolated === true && result.sab === 'function' && result.rendered > 50;
console.log(ok ? '\n✓ cross-origin isolated, app rendered' : '\n✗ not isolated or did not render');
process.exit(ok ? 0 : 1);
