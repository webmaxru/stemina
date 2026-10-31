import { expect, test, type Page } from '@playwright/test';
import { bytesFor, sriOf } from './fixtures/model-server.mjs';

/**
 * The model stores in a real browser: offlibrary download, resume, integrity,
 * migration from the old `stemina/models/` folder, and the rollback switch.
 * Fake models (1–6 MB) from a local stand-in for Hugging Face.
 */

const MODELS = 'http://127.0.0.1:4180';
const HARNESS = '/tests/e2e/harness/index.html';

type Requests = { method: string; path: string; range: string | null; ifRange: string | null }[];

async function requests(): Promise<Requests> {
  return (await fetch(`${MODELS}/__requests`)).json();
}
async function resetRequests(): Promise<void> {
  await fetch(`${MODELS}/__reset`);
}
const downloads = (log: Requests, name: string) =>
  log.filter((r) => r.method === 'GET' && r.path === `/cdn/${name}`);

async function open(page: Page): Promise<void> {
  await page.goto(HARNESS);
  await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true);
}

/** Run code in the harness worker; `ctx` holds the store modules and helpers. */
function run<T = unknown>(page: Page, code: string, arg?: unknown): Promise<T> {
  return page.evaluate(
    ([c, a]) =>
      (
        window as unknown as { harness: { run(c: string, a: unknown): Promise<unknown> } }
      ).harness.run(c as string, a),
    [code, arg] as const,
  ) as Promise<T>;
}

function model(name: string) {
  const bytes = bytesFor(name)!;
  // A corrupt file is checked against the hash of the good bytes.
  const good = bytesFor(name.replace('corrupt', 'good'))!;
  return { name, size: bytes.length, integrity: sriOf(name.includes('corrupt') ? good : bytes) };
}

const LOAD = `
  const { origin, name, size, integrity, kind } = arg;
  const contract = ctx.contract(origin, name, size, integrity);
  const progress = [];
  const bytes = await ctx.models.loadModel(contract, 'fp16', kind ?? 'offlibrary', {
    onProgress: (p) => progress.push(p.bytesLoaded),
  });
  return { length: bytes.byteLength, hash: await ctx.sha256(bytes), progress: progress.length };
`;

test.beforeEach(async ({ page }) => {
  await resetRequests();
  await open(page);
});

test('downloads into offlibrary, verifies the hash, and serves the next load from disk', async ({
  page,
}) => {
  const m = model('fresh-2000000.onnx');
  const first = await run<{ length: number; hash: string; progress: number }>(page, LOAD, {
    origin: MODELS,
    ...m,
  });
  expect(first.length).toBe(m.size);
  expect(first.hash).toBe(m.integrity);
  expect(first.progress).toBeGreaterThan(0);
  expect(await run(page, `return ctx.list(['offlibrary','stemina','models'])`)).toEqual(
    expect.arrayContaining([expect.stringMatching(/\.bin$|onnx/)]),
  );
  await resetRequests();
  const second = await run<{ hash: string }>(page, LOAD, { origin: MODELS, ...m });
  expect(second.hash).toBe(m.integrity);
  expect(downloads(await requests(), m.name)).toHaveLength(0);
});

test('resumes an interrupted download with Range + If-Range', async ({ page }) => {
  const m = model('slow-resume-6000000.onnx');
  // Start, wait until some bytes are on disk, then kill the worker mid-download.
  void run(page, LOAD, { origin: MODELS, ...m }).catch(() => undefined);
  await expect
    .poll(async () => (await requests()).filter((r) => r.path.startsWith('/cdn/')).length, {
      timeout: 15_000,
    })
    .toBeGreaterThan(0);
  await page.waitForTimeout(1200);
  await page.evaluate(() =>
    (window as unknown as { harness: { terminate(): void } }).harness.terminate(),
  );
  await page.reload();
  await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true);
  const done = await run<{ hash: string; length: number }>(page, LOAD, { origin: MODELS, ...m });
  expect(done.length).toBe(m.size);
  expect(done.hash).toBe(m.integrity);
  const gets = downloads(await requests(), m.name);
  expect(gets.length).toBeGreaterThanOrEqual(2);
  const resumed = gets.slice(1).find((r) => r.range && /^bytes=[1-9]\d*-/.test(r.range));
  expect(resumed, JSON.stringify(gets)).toBeTruthy();
  expect(resumed!.ifRange).toBeTruthy();
});

test('rejects a file whose SHA-256 does not match and keeps nothing', async ({ page }) => {
  const m = model('corrupt-1500000.onnx');
  const error = await run(page, LOAD, { origin: MODELS, ...m }).then(
    () => null,
    (e: Error) => e.message,
  );
  expect(error).toMatch(/integrity|hash|SHA-256|did not match/i);
  const inspect = await run<{ complete: boolean }>(
    page,
    `return ctx.models.inspectModel(ctx.contract(arg.origin, arg.name, arg.size, arg.integrity), 'fp16', 'offlibrary')`,
    { origin: MODELS, ...m },
  );
  expect(inspect.complete).toBe(false);
});

test('adopts a model from the old stemina/models folder without downloading it', async ({
  page,
}) => {
  const m = model('legacy-3000000.onnx');
  await run(page, `await ctx.writeLegacy(arg.name, ctx.fakeBytes(arg.size)); return true`, m);
  expect(await run(page, `return ctx.list(['stemina','models'])`)).toContain(m.name);
  const t0 = Date.now();
  const loaded = await run<{ hash: string }>(page, LOAD, { origin: MODELS, ...m });
  const ms = Date.now() - t0;
  expect(loaded.hash).toBe(m.integrity);
  expect(downloads(await requests(), m.name)).toHaveLength(0);
  // The old file is gone only after the new copy verified.
  expect(await run(page, `return ctx.list(['stemina','models'])`)).not.toContain(m.name);
  test.info().annotations.push({ type: 'adopt-ms', description: String(ms) });
});

test('a corrupt legacy file is deleted and the model downloaded fresh', async ({ page }) => {
  const m = model('legacybad-1000000.onnx');
  await run(
    page,
    `const b = ctx.fakeBytes(arg.size); b[10] ^= 0xff; await ctx.writeLegacy(arg.name, b); return true`,
    m,
  );
  const loaded = await run<{ hash: string }>(page, LOAD, { origin: MODELS, ...m });
  expect(loaded.hash).toBe(m.integrity);
  expect(downloads(await requests(), m.name).length).toBeGreaterThan(0);
  expect(await run(page, `return ctx.list(['stemina','models'])`)).not.toContain(m.name);
});

test('rollback: the legacy store still finds a migrated model, and back again', async ({
  page,
}) => {
  const m = model('roundtrip-2500000.onnx');
  await run(page, `await ctx.writeLegacy(arg.name, ctx.fakeBytes(arg.size)); return true`, m);
  // Migrate (offlibrary).
  expect((await run<{ hash: string }>(page, LOAD, { origin: MODELS, ...m })).hash).toBe(
    m.integrity,
  );
  // Roll back (legacy): the file is moved back, not downloaded.
  const back = await run<{ hash: string }>(page, LOAD, { origin: MODELS, ...m, kind: 'legacy' });
  expect(back.hash).toBe(m.integrity);
  expect(await run(page, `return ctx.list(['stemina','models'])`)).toContain(m.name);
  // Roll forward again.
  const fwd = await run<{ hash: string }>(page, LOAD, { origin: MODELS, ...m });
  expect(fwd.hash).toBe(m.integrity);
  expect(downloads(await requests(), m.name)).toHaveLength(0);
});

test('two tabs loading the same model download it once', async ({ page, context }) => {
  const m = model('slow-tabs-3000000.onnx');
  const other = await context.newPage();
  await open(other);
  const [a, b] = await Promise.all([
    run<{ hash: string }>(page, LOAD, { origin: MODELS, ...m }),
    run<{ hash: string }>(other, LOAD, { origin: MODELS, ...m }),
  ]);
  expect(a.hash).toBe(m.integrity);
  expect(b.hash).toBe(m.integrity);
  const gets = downloads(await requests(), m.name);
  // One full transfer; a second request, if any, may only be a resume.
  expect(gets.filter((r) => !r.range).length).toBe(1);
});

test('the rollback switch: ?model-store=legacy persists, ?model-store=default clears', async ({
  page,
}) => {
  const resolve = () =>
    page.evaluate(() =>
      (
        window as unknown as { harness: { resolveModelStore(): { kind: string; source: string } } }
      ).harness.resolveModelStore(),
    );
  expect((await resolve()).kind).toBe('offlibrary');
  await page.goto(`${HARNESS}?model-store=legacy`);
  await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true);
  expect(await resolve()).toMatchObject({ kind: 'legacy' });
  await page.goto(HARNESS);
  await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true);
  expect(await resolve()).toMatchObject({ kind: 'legacy', source: 'localStorage' });
  await page.goto(`${HARNESS}?model-store=default`);
  await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true);
  await page.goto(HARNESS);
  await page.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true);
  expect((await resolve()).kind).toBe('offlibrary');
});
