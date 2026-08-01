import { launchChrome, Cdp, openPage, evaluate } from './cdp.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';

/**
 * Render the app at phone and tablet viewports, and report what the layout
 * actually does there.
 *
 * This answers the half of "does it work on mobile" that can be answered from
 * a desktop: whether the interface fits, whether anything overflows
 * horizontally, and whether the controls are big enough to hit with a thumb.
 * It cannot answer the other half — a phone GPU's real limits, the memory
 * ceiling, or throughput — and does not pretend to. Those need a phone.
 *
 *   node scripts/browser/mobile-audit.mjs            # against the live site
 *   ORIGIN=http://localhost:8123 node …/mobile-audit.mjs
 *
 * The landing screen is the only one the live site will show without a GPU
 * and a 336 MB download, so the studio is audited through the dev harness
 * instead, which seeds synthetic stems:
 *
 *   npm run dev
 *   ORIGIN=http://localhost:5173 \
 *   PATHS=/dev-preview.html?view=mix,/dev-preview.html?view=slice&sel=1&cut=4 \
 *   node scripts/browser/mobile-audit.mjs
 */

const origin = process.env.ORIGIN ?? 'https://stemina.bpmtech.no';
const paths = (process.env.PATHS ?? '/').split(',');
const outDir = 'shots/mobile';

/** Real device metrics, not round numbers. */
const DEVICES = [
  { id: 'iphone-se', label: 'iPhone SE', width: 375, height: 667, dpr: 2, mobile: true },
  { id: 'iphone-15', label: 'iPhone 15', width: 393, height: 852, dpr: 3, mobile: true },
  { id: 'pixel-8', label: 'Pixel 8', width: 412, height: 915, dpr: 2.625, mobile: true },
  {
    id: 'iphone-15-land',
    label: 'iPhone 15 landscape',
    width: 852,
    height: 393,
    dpr: 3,
    mobile: true,
  },
  { id: 'ipad-mini', label: 'iPad mini', width: 744, height: 1133, dpr: 2, mobile: true },
];

const IOS_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';

mkdirSync(outDir, { recursive: true });

const { child, version } = await launchChrome({ headless: true, port: 9333 });
const cdp = await Cdp.attach(version.webSocketDebuggerUrl);
const { sessionId } = await openPage(cdp, origin);

/**
 * Measure the things that actually break on a phone.
 *
 * Horizontal overflow is the one users feel immediately, and it is invisible
 * in a screenshot that has already been scaled to fit. Touch targets below
 * about 44 px are the other: they look fine and cannot be hit.
 */
const AUDIT = `(() => {
  const doc = document.documentElement;
  const vw = doc.clientWidth;
  const overflowing = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right > vw + 1 || r.left < -1) {
      const style = getComputedStyle(el);
      if (style.overflowX === 'auto' || style.overflowX === 'scroll') continue;
      overflowing.push(el.tagName.toLowerCase() + '.' + (el.className || '').toString().split(' ')[0] +
        ' [' + Math.round(r.left) + '→' + Math.round(r.right) + ']');
    }
  }
  const small = [];
  for (const el of document.querySelectorAll('button, a, input, select, [role="button"], [tabindex]')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.height < 44 || r.width < 44) {
      small.push((el.innerText || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 28) +
        ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
    }
  }
  // A sticky or fixed strip that is fine on a desktop can eat a third of a
  // phone screen. Report anything pinned that covers more than a quarter.
  const pinned = [];
  for (const el of document.querySelectorAll('body *')) {
    const pos = getComputedStyle(el).position;
    if (pos !== 'sticky' && pos !== 'fixed') continue;
    const r = el.getBoundingClientRect();
    if (r.height <= 0) continue;
    const share = r.height / doc.clientHeight;
    if (share > 0.25) {
      pinned.push(el.tagName.toLowerCase() + '.' + (el.className || '').toString().split(' ')[0] +
        ' ' + Math.round(r.height) + 'px = ' + Math.round(share * 100) + '% of viewport');
    }
  }
  return JSON.stringify({
    scrollWidth: doc.scrollWidth,
    clientWidth: vw,
    horizontalScroll: doc.scrollWidth > vw + 1,
    overflowing: [...new Set(overflowing)].slice(0, 8),
    smallTargets: [...new Set(small)].slice(0, 8),
    pinned: [...new Set(pinned)].slice(0, 4),
    text: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 260),
  });
})()`;

const results = [];

for (const path of paths) {
  const url = origin.replace(/\/$/, '') + path;
  const slug = path === '/' ? '' : '-' + path.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
  if (paths.length > 1) console.log(`\n── ${path}`);

  for (const device of DEVICES) {
    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      {
        width: device.width,
        height: device.height,
        deviceScaleFactor: device.dpr,
        mobile: device.mobile,
        screenWidth: device.width,
        screenHeight: device.height,
      },
      sessionId,
    );
    await cdp.send(
      'Emulation.setTouchEmulationEnabled',
      { enabled: true, maxTouchPoints: 5 },
      sessionId,
    );
    // `userAgentMetadata` is what `navigator.userAgentData.mobile` reads, and
    // the capability probe trusts it over any heuristic. Without it Chrome
    // keeps the desktop client hints and the app correctly decides this is
    // not a phone — which makes the emulation useless for testing the phone
    // path. DevTools' own device mode sets this; raw CDP does not.
    await cdp.send(
      'Emulation.setUserAgentOverride',
      {
        userAgent: IOS_UA,
        userAgentMetadata: {
          brands: [{ brand: 'Chromium', version: '140' }],
          fullVersion: '140.0.0.0',
          platform: 'iOS',
          platformVersion: '26.0',
          architecture: '',
          model: 'iPhone',
          mobile: true,
        },
      },
      sessionId,
    );

    await cdp.send('Page.navigate', { url }, sessionId);

    // A fixed sleep races the navigation: `document.documentElement` is null
    // for a moment and the probe throws. Poll for a document, then give the
    // app time to finish its capability probe and render.
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 250));
      try {
        const ready = await evaluate(cdp, sessionId, `document.readyState`);
        if (ready === 'complete') break;
      } catch {
        /* still swapping documents */
      }
    }
    await new Promise((r) => setTimeout(r, 4000));

    const audit = JSON.parse(await evaluate(cdp, sessionId, AUDIT));
    results.push({ path, device, audit });

    const shot = await cdp.send(
      'Page.captureScreenshot',
      { format: 'png', captureBeyondViewport: true },
      sessionId,
    );
    writeFileSync(`${outDir}/${device.id}${slug}.png`, Buffer.from(shot.data, 'base64'));

    const verdict = audit.horizontalScroll ? '✗ overflows' : '✓ fits';
    console.log(`${device.label.padEnd(22)} ${String(device.width).padStart(4)}px  ${verdict}`);
    for (const item of audit.overflowing) console.log(`    overflow  ${item}`);
    for (const item of audit.pinned) console.log(`    pinned    ${item}`);
    for (const item of audit.smallTargets) console.log(`    small     ${item}`);
  }
}

child.kill();

const broken = results.filter((r) => r.audit.horizontalScroll);
console.log(
  broken.length === 0
    ? `\n✓ layout fits every tested viewport; screenshots in ${outDir}/`
    : `\n✗ ${broken.length} viewport(s) scroll horizontally:\n` +
        broken.map((r) => `    ${r.path} @ ${r.device.label}`).join('\n'),
);

// The open DevTools socket keeps the event loop alive after Chrome is gone.
process.exit(broken.length === 0 ? 0 : 1);
