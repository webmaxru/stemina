// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import type { CaptureResult } from 'posthog-js';

const sdk = vi.hoisted(() => ({ init: vi.fn(), capture: vi.fn() }));
vi.mock('posthog-js/dist/module.slim.no-external', () => ({ default: sdk }));

async function setup(configured: boolean, host = 'https://yes.salnikov.no') {
  vi.stubEnv('VITE_POSTHOG_KEY', configured ? 'phc_test' : '');
  vi.stubEnv('VITE_POSTHOG_HOST', host);
  const api = await import('../../src/posthog');
  const input = document.createElement('input');
  input.type = 'checkbox';
  document.body.append(input);
  const unbind = api.bindUsagePreference(input);
  return { api, input, unbind };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
  window.localStorage.clear();
  document.body.replaceChildren();
  history.replaceState(null, '', '/');
});

it('does not initialize without a configured key, even with a stored opt-in', async () => {
  localStorage.setItem('stemina:usage-counts', 'on');
  const { api, unbind } = await setup(false);
  api.track('sample_track_selected');
  expect(sdk.init).not.toHaveBeenCalled();
  expect(sdk.capture).not.toHaveBeenCalled();
  unbind();
});

it('does not contact the direct ingestion host when the proxy is misconfigured', async () => {
  localStorage.setItem('stemina:usage-counts', 'on');
  const { api, input, unbind } = await setup(true, 'https://eu.i.posthog.com');
  expect(api.usageConfigured).toBe(false);
  expect(input.checked).toBe(false);
  expect(sdk.init).not.toHaveBeenCalled();
  unbind();
});

it('leaves the decision to the visitor when the browser sends DNT or GPC (ADR-0010)', async () => {
  vi.spyOn(window, 'navigator', 'get').mockReturnValue(
    Object.assign(Object.create(window.navigator), { globalPrivacyControl: true, doNotTrack: '1' }),
  );
  try {
    const { input, unbind } = await setup(true);
    expect(input.disabled).toBe(false);
    expect(input.checked).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();
    input.click();
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.capture).toHaveBeenCalledWith('$pageview');
    input.click();
    expect(localStorage.getItem('stemina:usage-counts')).toBe('off');
    unbind();
    vi.resetModules();
    vi.clearAllMocks();
    const again = await setup(true);
    expect(again.input.checked).toBe(false);
    expect(sdk.init).not.toHaveBeenCalled();
    again.unbind();
  } finally {
    vi.restoreAllMocks();
  }
});

it('sends an explicit pageview and operation events only while opted in', async () => {
  const { api, input, unbind } = await setup(true);
  api.track('sample_track_selected');
  expect(sdk.init).not.toHaveBeenCalled();
  expect(sdk.capture).not.toHaveBeenCalled();
  input.click();
  expect(sdk.init).toHaveBeenCalledTimes(1);
  expect(sdk.capture).toHaveBeenCalledWith('$pageview');
  api.track('separation_completed', { stem_count: 6, device: 'wasm' });
  expect(sdk.capture).toHaveBeenCalledWith('separation_completed', {
    stem_count: 6,
    device: 'wasm',
  });
  input.click();
  api.track('sample_track_selected');
  expect(sdk.capture).toHaveBeenCalledTimes(2);
  input.click();
  expect(sdk.init).toHaveBeenCalledTimes(1);
  expect(sdk.capture).toHaveBeenLastCalledWith('$pageview');
  expect(sdk.capture).toHaveBeenCalledTimes(3);
  unbind();
});

it('rebuilds the final wire event without user text, IDs, private URLs or error details', async () => {
  history.replaceState(null, '', '/faq/?q=private-file.wav#private-file.wav');
  const { input, unbind } = await setup(true);
  input.click();
  const options = sdk.init.mock.calls[0][1];
  const properties = {
    distinct_id: '$posthog_cookieless',
    $cookieless_mode: true,
    duration_ms: 500,
    stem: 'private-file.wav',
    filename: 'private-file.wav',
    $current_url: location.href,
    $referrer: 'https://other.invalid/private-file.wav',
    $device_id: 'private-file.wav',
  };
  const inputEvent = {
    uuid: 'event-uuid',
    event: 'sample_cut',
    properties,
    $set: { name: 'private-file.wav' },
  };
  const clean: CaptureResult = options.before_send(inputEvent);
  expect(clean.properties).toMatchObject({
    duration_ms: 500,
    $pathname: '/faq/',
    $cookieless_mode: true,
  });
  expect(JSON.stringify(clean)).not.toContain('private-file');
  expect(options.before_send({ ...inputEvent, event: '$exception' })).toBeNull();
  input.click();
  expect(options.before_send(inputEvent)).toBeNull();
  unbind();
});
