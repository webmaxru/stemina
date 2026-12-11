import { bindUsagePreference } from './posthog';

const choice = document.querySelector<HTMLInputElement>('input[data-usage-choice]');
if (choice) bindUsagePreference(choice);
