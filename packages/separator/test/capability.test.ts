import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * What this file exists for.
 *
 * Every other probe in `capability.ts` asks whether a feature is present, and
 * a phone answers yes to all of them: iOS 26 and Chrome on Android both ship
 * WebGPU, both report a coarse pointer and a GPU adapter, and both will
 * happily start a job they are the least likely to finish. Feature presence
 * is not capacity, and the gap between the two is what a user experiences as
 * a hang.
 *
 * So the platform probe is the one piece of capability detection that is a
 * *judgement* rather than a measurement, and the advisory it produces is the
 * only warning a handheld gets. Both are pinned here.
 */

const { detectCapabilities, handheldAdvisory, preferredDtype } = await import('../src/capability');

const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const IPADOS_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

interface Env {
  readonly ua: string;
  readonly touchPoints?: number;
  /** Chromium's own answer. Absent on WebKit and Gecko. */
  readonly uaDataMobile?: boolean;
  readonly coarse?: boolean;
  readonly webgpu?: boolean;
  readonly f16?: boolean;
}

/**
 * Stand up just enough of a browser for the probe.
 *
 * `detectCapabilities` reads `navigator`, `matchMedia`, `navigator.gpu` and
 * `navigator.storage`; anything it does not find it reports as absent, which
 * is the behaviour under test for the WASM-only cases.
 */
function fakeBrowser(env: Env): void {
  const adapter = {
    features: new Set(env.f16 === false ? [] : ['shader-f16']),
    limits: { maxBufferSize: 2 ** 31, maxStorageBufferBindingSize: 2 ** 31 },
    info: { vendor: 'test', architecture: 'test', description: 'Test Adapter' },
    requestAdapterInfo: undefined,
  };

  vi.stubGlobal('navigator', {
    userAgent: env.ua,
    maxTouchPoints: env.touchPoints ?? 0,
    hardwareConcurrency: 8,
    ...(env.uaDataMobile === undefined ? {} : { userAgentData: { mobile: env.uaDataMobile } }),
    ...(env.webgpu === false
      ? {}
      : {
          gpu: {
            requestAdapter: async () => adapter,
            getPreferredCanvasFormat: () => 'bgra8unorm',
          },
        }),
  });

  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: env.coarse === true && (query.includes('coarse') || query.includes('hover: none')),
    media: query,
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('platform probe', () => {
  it('believes Chromium when it says the device is mobile', async () => {
    fakeBrowser({ ua: ANDROID_UA, uaDataMobile: true, touchPoints: 5, coarse: true });
    const report = await detectCapabilities();
    expect(report.platform.handheld).toBe(true);
    expect(report.platform.appleHandheld).toBe(false);
  });

  it('believes Chromium when it says the device is not mobile', async () => {
    // A desktop with a touchscreen reports a coarse pointer. The UA-CH answer
    // has to win, or every convertible laptop gets a phone warning.
    fakeBrowser({ ua: DESKTOP_UA, uaDataMobile: false, touchPoints: 10, coarse: true });
    const report = await detectCapabilities();
    expect(report.platform.handheld).toBe(false);
  });

  it('falls back to pointer and hover where userAgentData is absent', async () => {
    fakeBrowser({ ua: ANDROID_UA, touchPoints: 5, coarse: true });
    const report = await detectCapabilities();
    expect(report.platform.handheld).toBe(true);
  });

  it('recognises an iPhone', async () => {
    fakeBrowser({ ua: IPHONE_UA, touchPoints: 5, coarse: true });
    const report = await detectCapabilities();
    expect(report.platform.handheld).toBe(true);
    expect(report.platform.appleHandheld).toBe(true);
  });

  it('recognises iPadOS, which claims to be a Mac', async () => {
    // iPadOS sends a desktop Safari UA verbatim. The only tell is the
    // touchscreen: a Macintosh reporting touch points does not exist.
    fakeBrowser({ ua: IPADOS_UA, touchPoints: 5, coarse: false });
    const report = await detectCapabilities();
    expect(report.platform.appleHandheld).toBe(true);
    expect(report.platform.handheld).toBe(true);
  });

  it('leaves a real Mac alone', async () => {
    fakeBrowser({ ua: IPADOS_UA, touchPoints: 0, coarse: false });
    const report = await detectCapabilities();
    expect(report.platform.appleHandheld).toBe(false);
    expect(report.platform.handheld).toBe(false);
  });
});

describe('handheld advisory', () => {
  it('is silent on a desktop', async () => {
    fakeBrowser({ ua: DESKTOP_UA, uaDataMobile: false });
    const report = await detectCapabilities();
    expect(handheldAdvisory(report)).toBeNull();
    expect(report.summary).toBe('Ready to run on Test Adapter with half-precision weights.');
  });

  it('qualifies a green light on a phone rather than withholding it', async () => {
    fakeBrowser({ ua: ANDROID_UA, uaDataMobile: true, touchPoints: 5, coarse: true });
    const report = await detectCapabilities();

    // Still usable — the point is that it is not blocked.
    expect(report.usable).toBe(true);
    expect(report.preferredDevice).toBe('webgpu');

    const advisory = handheldAdvisory(report);
    expect(advisory).toMatch(/foreground/);
    expect(advisory).toMatch(/short track/);
    expect(advisory).not.toMatch(/iOS/);
    expect(report.summary).toContain('Ready to run');
    expect(report.summary).toContain(advisory as string);
  });

  it('warns about eviction on iOS only', async () => {
    fakeBrowser({ ua: IPHONE_UA, touchPoints: 5, coarse: true });
    const advisory = handheldAdvisory(await detectCapabilities());
    expect(advisory).toMatch(/iOS/);
    expect(advisory).toMatch(/home screen/);
  });

  it('tells a handheld without WebGPU not to bother', async () => {
    fakeBrowser({
      ua: ANDROID_UA,
      uaDataMobile: true,
      touchPoints: 5,
      coarse: true,
      webgpu: false,
    });
    const report = await detectCapabilities();
    expect(report.preferredDevice).toBe('wasm');
    expect(handheldAdvisory(report)).toMatch(/desktop browser/);
    // The desktop CPU wording would promise "considerably longer"; on a phone
    // that is an understatement worth replacing outright.
    expect(report.summary).not.toMatch(/considerably longer/);
  });

  it('leaves the desktop CPU message alone', async () => {
    fakeBrowser({ ua: DESKTOP_UA, uaDataMobile: false, webgpu: false });
    const report = await detectCapabilities();
    expect(report.summary).toMatch(/WebGPU is unavailable/);
    expect(handheldAdvisory(report)).toBeNull();
  });
});

describe('preferredDtype', () => {
  type Report = Parameters<typeof preferredDtype>[0];
  const report = (webgpu: { available: boolean; f16: boolean }) =>
    ({ webgpu }) as unknown as Report;

  it('picks the half-size file wherever it runs: WebGPU with shader-f16, or the CPU', () => {
    expect(preferredDtype(report({ available: true, f16: true }))).toBe('fp16');
    // No adapter: WebAssembly computes in fp32 either way; fp16 halves the download.
    expect(preferredDtype(report({ available: false, f16: false }))).toBe('fp16');
  });

  it('keeps fp32 on a WebGPU adapter that cannot address half precision', () => {
    expect(preferredDtype(report({ available: true, f16: false }))).toBe('fp32');
  });
});
