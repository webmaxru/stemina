import posthog, { type CaptureResult } from 'posthog-js/dist/module.slim.no-external';
import { usageKey } from './usageConfig';

const host = import.meta.env.VITE_POSTHOG_HOST?.trim();
const key = usageKey(import.meta.env.VITE_POSTHOG_KEY, host);
let initialized = false;
let reportedPage: string | null = null;

const devices = ['auto', 'webgpu', 'wasm'];
const formats = ['wav16', 'wav32'];
const fields = {
  $pageview: {},
  audio_file_selected: { source: ['drop', 'file_picker'], file_count: 'number' },
  sample_track_selected: {},
  separation_started: {
    selected_stem_count: 'number',
    model_precision: ['fp16', 'fp32'],
    requested_device: devices,
    overlap_percent: 'number',
  },
  separation_completed: {
    stem_count: 'number',
    device: devices,
    duration_seconds: 'number',
    processing_duration_ms: 'number',
    result_saved: 'boolean',
  },
  separation_retried: { from_device: devices, to_device: devices },
  separation_cancelled: {
    phase: ['idle', 'decoding', 'configuring', 'loading', 'running', 'complete', 'failed'],
  },
  bpm_detected: { bpm: 'number', confidence: 'number' },
  sample_cut: {
    stem: ['bass', 'drums', 'other', 'vocals', 'guitar', 'piano'],
    duration_ms: 'number',
    fade_ms: 'number',
  },
  stems_zip_exported: { format: formats, stem_count: 'number' },
  ableton_project_exported: { format: formats, stem_count: 'number' },
  support_prompt_clicked: {
    provider: ['Ko-fi', 'Buy Me a Coffee', 'GitHub Sponsors', 'Open Collective', 'Liberapay'],
  },
  operation_failed: {
    operation: [
      'decode',
      'separation',
      'bpm',
      'stem_export',
      'zip_export',
      'ableton_export',
      'cut',
      'sample_export',
      'sample_zip_export',
      'demo',
    ],
  },
} as const;
type EventName = keyof typeof fields;
const routes = new Set([
  '/',
  '/about',
  '/faq/',
  '/how-to-separate-vocals/',
  '/stem-splitter-online-free/',
]);

function knownPage(): string | null {
  const path = window.location.pathname
    .replace(/\/index\.html$/, '/')
    .replace(/^\/about\/$/, '/about');
  return routes.has(path) ? path : null;
}

// Rebuild the final wire envelope. SDK defaults add referrers, full URLs,
// person properties and identifiers even when the caller supplied none.
function beforeSend({ event, uuid, timestamp, properties }: CaptureResult): CaptureResult | null {
  const page = knownPage();
  if (
    !key ||
    !page ||
    !Object.hasOwn(fields, event) ||
    properties.distinct_id !== '$posthog_cookieless' ||
    properties.$cookieless_mode !== true
  )
    return null;
  const safe: Record<string, string | number | boolean> = {
    token: key,
    distinct_id: '$posthog_cookieless',
    $cookieless_mode: true,
    $process_person_profile: false,
    $host: 'stemina.bpmtech.no',
    $pathname: page,
    $current_url: `https://stemina.bpmtech.no${page}`,
  };
  for (const [name, rule] of Object.entries(fields[event as EventName])) {
    const value: unknown = properties[name];
    if (
      rule === 'number' &&
      typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= 0 &&
      value <= Number.MAX_SAFE_INTEGER
    )
      safe[name] = value;
    else if (rule === 'boolean' && typeof value === 'boolean') safe[name] = value;
    else if (
      Array.isArray(rule) &&
      typeof value === 'string' &&
      rule.some((allowed) => allowed === value)
    )
      safe[name] = value;
  }
  return { event, uuid, ...(timestamp ? { timestamp } : {}), properties: safe };
}

export function track<E extends Exclude<EventName, '$pageview'>>(
  event: E,
  properties?: Partial<Record<keyof (typeof fields)[E], string | number | boolean>>,
): void {
  if (initialized) posthog.capture(event, properties);
}

/**
 * Initialises PostHog for a known page and sends one `$pageview` per page.
 * Does nothing unless the build carries a key and the proxy host. Nothing reads
 * the retired `stemina:usage-counts` preference any more, so a stored value
 * has no effect.
 */
export function startUsage(): void {
  if (typeof window === 'undefined') return;
  const page = knownPage();
  if (!key || !page) return;
  if (!initialized) {
    posthog.init(key, {
      api_host: host,
      defaults: '2026-08-30',
      cookieless_mode: 'always',
      person_profiles: 'never',
      persistence: 'memory',
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      capture_exceptions: false,
      capture_performance: false,
      disable_session_recording: true,
      disable_surveys: true,
      advanced_disable_flags: true,
      disable_external_dependency_loading: true,
      mask_all_text: true,
      mask_all_element_attributes: true,
      request_batching: false,
      before_send: beforeSend,
    });
    initialized = true;
  }
  if (reportedPage !== page) {
    reportedPage = page;
    posthog.capture('$pageview');
  }
}
