import posthog from 'posthog-js';

const posthogKey = import.meta.env.VITE_POSTHOG_KEY;
const posthogHost = import.meta.env.VITE_POSTHOG_HOST;

export const isPostHogConfigured = Boolean(posthogKey && posthogHost);

if (posthogKey && posthogHost) {
  posthog.init(posthogKey, {
    api_host: posthogHost,
    defaults: '2026-08-30',
    cookieless_mode: 'always',
    capture_exceptions: {
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
      capture_console_errors: false,
    },
    logs: {
      serviceName: 'stemina-web',
      environment: import.meta.env.MODE,
    },
  });
} else if (import.meta.env.DEV) {
  if (!posthogKey) {
    console.error(
      'VITE_POSTHOG_KEY variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once VITE_POSTHOG_KEY is configured',
    );
  }
  if (!posthogHost) {
    console.error(
      'VITE_POSTHOG_HOST variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once VITE_POSTHOG_HOST is configured',
    );
  }
}

type PostHogLogAttributes = Record<string, string | number | boolean>;

export const posthogLog = {
  info(message: string, attributes: PostHogLogAttributes): void {
    if (isPostHogConfigured) posthog.logger.info(message, attributes);
  },
  warn(message: string, attributes: PostHogLogAttributes): void {
    if (isPostHogConfigured) posthog.logger.warn(message, attributes);
  },
};

export { posthog };
