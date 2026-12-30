// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import type { CaptureResult } from 'posthog-js';

const sdk = vi.hoisted(() => ({ init: vi.fn(), capture: vi.fn() }));
vi.mock('posthog-js/dist/module.slim.no-external', () => ({ default: sdk }));

async function setup(configured: boolean, host = 'https://yes.salnikov.no') {
  vi.stubEnv('VITE_POSTHOG_KEY', configured ? 'phc_test' : '');
  vi.stubEnv('VITE_POSTHOG_HOST', host);
  const api = await import('../../src/posthog');
  api.startUsage();
  return api;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
  window.localStorage.clear();
  history.replaceState(null, '', '/');
});

it('does not initialize without a configured key', async () => {
  const api = await setup(false);
  api.track('sample_track_selected');
  expect(sdk.init).not.toHaveBeenCalled();
  expect(sdk.capture).not.toHaveBeenCalled();
});

it('does not contact the direct ingestion host when the proxy is misconfigured', async () => {
  await setup(true, 'https://eu.i.posthog.com');
  expect(sdk.init).not.toHaveBeenCalled();
  expect(sdk.capture).not.toHaveBeenCalled();
});

it('does not start on a path that is not a known page', async () => {
  history.replaceState(null, '', '/private-file.wav');
  await setup(true);
  expect(sdk.init).not.toHaveBeenCalled();
});

it('starts on load with the proxy and cookieless settings and sends a pageview without interaction', async () => {
  await setup(true);
  expect(sdk.init).toHaveBeenCalledTimes(1);
  expect(sdk.init.mock.calls[0][0]).toBe('phc_test');
  expect(sdk.init.mock.calls[0][1]).toMatchObject({
    api_host: 'https://yes.salnikov.no',
    ui_host: 'https://eu.posthog.com',
    cookieless_mode: 'always',
    person_profiles: 'never',
    persistence: 'memory',
    autocapture: false,
    capture_pageview: false,
    disable_session_recording: true,
    advanced_disable_flags: true,
  });
  expect(sdk.capture).toHaveBeenCalledExactlyOnceWith('$pageview');
});

it('ignores the retired preference: starts with a stored on, a stored off, or blocked storage', async () => {
  for (const legacy of ['on', 'off']) {
    window.localStorage.setItem('stemina:usage-counts', legacy);
    const reads = vi.spyOn(Storage.prototype, 'getItem');
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    const removes = vi.spyOn(Storage.prototype, 'removeItem');
    await setup(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.capture).toHaveBeenCalledExactlyOnceWith('$pageview');
    expect(reads).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    expect(removes).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    expect(window.localStorage.getItem('stemina:usage-counts')).toBe(legacy);
    vi.resetModules();
    vi.clearAllMocks();
  }
  const blocked = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('blocked', 'SecurityError');
  });
  await setup(true);
  expect(sdk.init).toHaveBeenCalledTimes(1);
  expect(sdk.capture).toHaveBeenCalledExactlyOnceWith('$pageview');
  expect(blocked).not.toHaveBeenCalled();
});

it('sends one pageview per page and operation events only after start', async () => {
  vi.stubEnv('VITE_POSTHOG_KEY', 'phc_test');
  vi.stubEnv('VITE_POSTHOG_HOST', 'https://yes.salnikov.no');
  const api = await import('../../src/posthog');
  api.track('sample_track_selected');
  expect(sdk.capture).not.toHaveBeenCalled();
  api.startUsage();
  api.startUsage();
  expect(sdk.init).toHaveBeenCalledTimes(1);
  expect(sdk.capture).toHaveBeenCalledTimes(1);
  api.track('separation_completed', { stem_count: 6, device: 'wasm' });
  expect(sdk.capture).toHaveBeenLastCalledWith('separation_completed', {
    stem_count: 6,
    device: 'wasm',
  });
  history.replaceState(null, '', '/about');
  api.startUsage();
  expect(sdk.init).toHaveBeenCalledTimes(1);
  expect(sdk.capture).toHaveBeenLastCalledWith('$pageview');
  expect(sdk.capture).toHaveBeenCalledTimes(3);
});

it('rebuilds the final wire event without user text, IDs, private URLs or error details', async () => {
  history.replaceState(null, '', '/faq/?q=private-file.wav#private-file.wav');
  await setup(true);
  const options = sdk.init.mock.calls[0][1];
  const properties = {
    distinct_id: '$posthog_cookieless',
    $cookieless_mode: true,
    $raw_user_agent: 'Mozilla/5.0 (Test Browser)',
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
    distinct_id: '$posthog_cookieless',
    // Required cookieless hash input: without it PostHog drops the event
    // (cookieless_missing_user_agent) and nothing is ever ingested.
    $raw_user_agent: 'Mozilla/5.0 (Test Browser)',
  });
  expect(JSON.stringify(clean)).not.toContain('private-file');
  expect(options.before_send({ ...inputEvent, event: '$exception' })).toBeNull();
  // No gate on SDK sentinel values: an event whose distinct_id /
  // $cookieless_mode differ (SDK change) is rebuilt cookieless, not dropped.
  const noSentinels = options.before_send({
    ...inputEvent,
    properties: { duration_ms: 500, stem: 'vocals', $raw_user_agent: 'Mozilla/5.0 (Test Browser)' },
  });
  expect(noSentinels?.properties).toMatchObject({
    distinct_id: '$posthog_cookieless',
    $cookieless_mode: true,
    $raw_user_agent: 'Mozilla/5.0 (Test Browser)',
    stem: 'vocals',
  });
  history.replaceState(null, '', '/private-file.wav');
  expect(options.before_send(inputEvent)).toBeNull();
});
