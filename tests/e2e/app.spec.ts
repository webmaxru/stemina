import { expect, test, type Page } from '@playwright/test';

/**
 * The production build: service worker, offline, cross-origin isolation,
 * installability. Runs against `vite preview` of `dist/`, which sends the same
 * COOP/COEP headers as staticwebapp.config.json.
 */

const GUIDES = ['/how-to-separate-vocals/', '/stem-splitter-online-free/', '/faq/'];

async function controlled(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, {
    timeout: 20_000,
  });
}

test('the page is cross-origin isolated, online and from the service worker', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await controlled(page);
  await page.reload();
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  expect(await page.evaluate(() => typeof SharedArrayBuffer)).toBe('function');
});

test('cold offline open: the app and every guide page load with no network', async ({
  page,
  context,
}) => {
  await controlled(page);
  await context.setOffline(true);
  for (const path of ['/', '/about', ...GUIDES, '/faq', '/?model-store=legacy']) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(200);
    expect(await page.evaluate(() => crossOriginIsolated), path).toBe(true);
    if (path.startsWith('/faq')) await expect(page.locator('h1')).toContainText(/FAQ|question/i);
  }
  await page.goto('/');
  await expect(page.getByTestId('offline-indicator')).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByTestId('offline-indicator')).toBeHidden();
});

test('navigating inside the app offline keeps working', async ({ page, context }) => {
  await controlled(page);
  await context.setOffline(true);
  await page.goto('/');
  await page.getByRole('link', { name: 'about' }).click();
  await expect(page).toHaveURL(/\/about$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
});

test('the model never enters Cache Storage; ORT is cached on use, not at install', async ({
  page,
}) => {
  await controlled(page);
  const cached = await page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) {
      for (const req of await (await caches.open(name)).keys()) urls.push(req.url);
    }
    return urls;
  });
  expect(cached.some((u) => /huggingface|\.onnx/.test(u))).toBe(false);
  expect(cached.some((u) => /\/ort\//.test(u))).toBe(false);
  expect(cached.some((u) => /\/faq\/index\.html/.test(u))).toBe(true);
});

test('?sw=off unregisters the worker and deletes its caches; ?sw=on brings it back', async ({
  page,
}) => {
  await controlled(page);
  await page.goto('/?sw=off');
  await expect
    .poll(() =>
      page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length),
    )
    .toBe(0);
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await caches.keys()).filter((n) => /workbox|stemina-/.test(n)).length,
      ),
    )
    .toBe(0);
  // Remembered for this browser.
  await page.goto('/');
  await page.waitForTimeout(1000);
  expect(
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length),
  ).toBe(0);
  await page.goto('/?sw=on');
  await expect
    .poll(
      () => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length),
      {
        timeout: 20_000,
      },
    )
    .toBe(1);
});

test('?model-store=legacy is remembered for the next visit', async ({ page }) => {
  await page.goto('/?model-store=legacy');
  expect(await page.evaluate(() => localStorage.getItem('stemina:model-store'))).toBe('legacy');
  await page.goto('/?model-store=default');
  expect(await page.evaluate(() => localStorage.getItem('stemina:model-store'))).toBeNull();
});

test('the web app manifest is complete enough to install', async ({ page, request }) => {
  await page.goto('/');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  const manifest = await (await request.get(href!)).json();
  expect(manifest).toMatchObject({
    id: expect.any(String),
    start_url: expect.any(String),
    display: 'standalone',
  });
  expect(manifest.name && manifest.short_name).toBeTruthy();
  const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes);
  expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
  expect(manifest.icons.some((i: { purpose?: string }) => /maskable/.test(i.purpose ?? ''))).toBe(
    true,
  );
  expect(
    manifest.screenshots?.some((s: { form_factor?: string }) => s.form_factor === 'wide'),
  ).toBe(true);
  expect(
    manifest.screenshots?.some((s: { form_factor?: string }) => s.form_factor !== 'wide'),
  ).toBe(true);
  expect(manifest.shortcuts?.length).toBeGreaterThan(0);
  for (const asset of [
    ...manifest.icons,
    ...manifest.screenshots,
    ...manifest.shortcuts.flatMap((s: { icons?: unknown[] }) => s.icons ?? []),
  ]) {
    const res = await request.get((asset as { src: string }).src);
    expect(res.status(), (asset as { src: string }).src).toBe(200);
    expect(res.headers()['content-type']).toMatch(/image\//);
  }
  // Chromium's own installability verdict.
  const cdp = await page.context().newCDPSession(page);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  expect(installabilityErrors).toEqual([]);
});

test('the configure screen shows the stored model and deletes it', async ({ page }) => {
  await page.goto('/');
  // A complete-size file in the old folder (sparse: truncate, no 353 MB write).
  await page.evaluate(async () => {
    let dir = await navigator.storage.getDirectory();
    for (const n of ['stemina', 'models']) dir = await dir.getDirectoryHandle(n, { create: true });
    const file = await dir.getFileHandle('bs_roformer_sw_6stem_fp16.onnx', { create: true });
    const w = await file.createWritable();
    await w.truncate(352_778_874);
    await w.close();
  });
  await page.getByRole('button', { name: /try a 15-second sample/i }).click();
  const panel = page.getByTestId('model-storage');
  await expect(panel).toContainText(/On this device: .*353/);
  await page.screenshot({ path: test.info().outputPath('model-storage.png'), fullPage: true });
  await panel.getByRole('button', { name: /Delete .* model/i }).click();
  await expect(panel).toBeHidden();
  const left = await page.evaluate(async () => {
    const dir = await (
      await (await navigator.storage.getDirectory()).getDirectoryHandle('stemina')
    ).getDirectoryHandle('models');
    const names: string[] = [];
    for await (const n of (dir as unknown as { keys(): AsyncIterable<string> }).keys())
      names.push(n);
    return names;
  });
  expect(left).toEqual([]);
});
