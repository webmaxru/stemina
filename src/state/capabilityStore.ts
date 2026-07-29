import { create } from 'zustand';
import {
  detectCapabilities,
  preferredDtype,
  type CapabilityReport,
  type ModelDtype,
} from '@stemina/separator';

/**
 * What this machine can do, probed once.
 *
 * A browser AI app's biggest risk is that the device simply cannot run the
 * thing, so this is checked before a person is asked to choose a file — not
 * after they have waited through a decode.
 */

interface CapabilityState {
  readonly report: CapabilityReport | null;
  readonly probing: boolean;
  readonly error: string | null;
  readonly probe: () => Promise<void>;
}

export const useCapability = create<CapabilityState>((set) => ({
  report: null,
  probing: false,
  error: null,

  probe: async () => {
    set({ probing: true, error: null });
    try {
      const report = await detectCapabilities();
      set({ report, probing: false });
    } catch (error) {
      set({
        probing: false,
        error: error instanceof Error ? error.message : 'Device detection failed.',
      });
    }
  },
}));

/** The variant this device should default to, once the probe has landed. */
export function suggestedDtype(report: CapabilityReport | null): ModelDtype {
  return report ? preferredDtype(report) : 'fp16';
}
