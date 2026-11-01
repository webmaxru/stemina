import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/**
 * The update flow, across two deployments of the production build
 * (tests/e2e/fixtures/build-server.mjs serves "build A", then "build B").
 *
 * - A new version installs and waits; the page shows the prompt; Reload
 *   applies it and reloads exactly once.
 * - Update on reload: reloading the only tab applies a waiting version.
 * - It never hands a tab that loaded the old version to the new worker:
 *   not with two tabs open, not when a new tab opens next to an old one.
 */

const BASE = 'http://127.0.0.1:4174';

async function deploy(page: Page, which: 'a' | 'b'): Promise<void> {
  const res = await page.request.get(`${BASE}/__build?set=${which}`);
  expect(await res.text()).toBe(which);
}

/** Which build the page shows; null while it is between documents. */
const buildOf = (page: Page) =>
  page
    .evaluate(() => document.querySelector('meta[name="stemina-build"]')?.getAttribute('content'))
    .catch(() => null);

/** Every document load in this page (initial, reloads, the update's own refresh). */
function countLoads(page: Page): { readonly count: number } {
  const counter = { count: 0 };
  page.on('load', () => {
    counter.count += 1;
  });
  return counter;
}

async function onBuildA(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await deploy(page, 'a');
  await page.goto(`${BASE}/`);
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, {
    timeout: 20_000,
  });
  expect(await buildOf(page)).toBe('A');
  return page;
}

/** Deploy B and let this page find it (as the hourly / on-focus check would). */
const waitingWorker = (page: Page) =>
  page
    .evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting != null)
    .catch(() => null);

async function findUpdate(page: Page): Promise<void> {
  await deploy(page, 'b');
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration?.update();
  });
  // Installed and waiting (precaching B's changed files has finished).
  await expect.poll(() => waitingWorker(page), { timeout: 20_000 }).toBe(true);
}

test.afterEach(async ({ request }) => {
  await request.get(`${BASE}/__build?set=a`);
});

test('a new version waits; the prompt appears; Reload applies it and reloads once', async ({
  context,
}) => {
  const page = await onBuildA(context);
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await findUpdate(page);

  // It waits: the page still runs A, and nothing reloaded on its own.
  const loads = countLoads(page);
  const prompt = page.getByTestId('update-prompt');
  await expect(prompt).toBeVisible();
  await expect(prompt).toContainText('A new version of Stemina is available');
  await page.waitForTimeout(1500);
  expect(loads.count).toBe(0);
  expect(await buildOf(page)).toBe('A');

  await page.getByTestId('update-reload').click();
  await expect.poll(() => buildOf(page), { timeout: 20_000 }).toBe('B');
  await page.waitForLoadState('load');
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  expect(await waitingWorker(page)).toBe(false);
  await expect(prompt).toBeHidden();

  // No reload loop: exactly one reload, and it stays put.
  await page.waitForTimeout(3000);
  expect(loads.count).toBe(1);
  expect(await buildOf(page)).toBe('B');
  expect(errors).toEqual([]);
});

test('update on reload: reloading the only tab applies the waiting version', async ({
  context,
}) => {
  const page = await onBuildA(context);
  await findUpdate(page);
  await expect(page.getByTestId('update-prompt')).toBeVisible();

  const loads = countLoads(page);
  await page.reload();
  await expect.poll(() => buildOf(page), { timeout: 20_000 }).toBe('B');
  await page.waitForLoadState('load');
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  expect(await waitingWorker(page)).toBe(false);
  await expect(page.getByTestId('update-prompt')).toBeHidden();
  // The reload itself plus the one refresh that hands the page to the new worker.
  await page.waitForTimeout(3000);
  expect(loads.count).toBeLessThanOrEqual(2);
  expect(await buildOf(page)).toBe('B');

  // And it works offline from the new version.
  await context.setOffline(true);
  await page.goto(`${BASE}/faq/`);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await page.goto(`${BASE}/`);
  expect(await buildOf(page)).toBe('B');
  await context.setOffline(false);
});

test('update on reload works from a guide page too', async ({ context }) => {
  const page = await onBuildA(context);
  await page.goto(`${BASE}/faq/`);
  await findUpdate(page);
  await page.reload();
  // The guide page itself is unchanged; the worker that served it is the new one.
  await expect.poll(() => waitingWorker(page), { timeout: 20_000 }).toBe(false);
  await page.goto(`${BASE}/`);
  expect(await buildOf(page)).toBe('B');
});

test('two tabs: reloading one keeps both on the old version until Reload is clicked', async ({
  context,
}) => {
  const first = await onBuildA(context);
  const second = await context.newPage();
  await second.goto(`${BASE}/`);
  await findUpdate(first);

  await first.reload();
  await first.waitForLoadState('load');
  await first.waitForTimeout(1000);
  expect(await buildOf(first)).toBe('A');
  expect(await waitingWorker(first)).toBe(true);
  await expect(first.getByTestId('update-prompt')).toBeVisible();

  // Reload in one tab: that tab reloads into B; the other keeps running A
  // (no surprise reload) and its own Reload button takes it to B.
  const secondLoads = countLoads(second);
  await first.getByTestId('update-reload').click();
  await expect.poll(() => buildOf(first), { timeout: 20_000 }).toBe('B');
  await second.waitForTimeout(1500);
  expect(secondLoads.count).toBe(0);
  expect(await buildOf(second)).toBe('A');
  await second.getByTestId('update-reload').click();
  await expect.poll(() => buildOf(second), { timeout: 20_000 }).toBe('B');
});

test('a new tab next to an old one never moves the old tab to the new worker', async ({
  context,
}) => {
  const first = await onBuildA(context);
  await findUpdate(first);
  const scriptOf = (page: Page) =>
    page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null);
  const before = await first.evaluate(async () => {
    const r = await navigator.serviceWorker.getRegistration();
    return r?.active?.scriptURL;
  });

  const second = await context.newPage();
  await second.goto(`${BASE}/`);
  await second.waitForTimeout(1000);
  expect(await buildOf(second)).toBe('A');
  expect(await waitingWorker(first)).toBe(true);
  expect(await scriptOf(first)).toBe(before);
});
