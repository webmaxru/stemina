import { useEffect } from 'react';
import type { CapabilityReport } from '@stemina/separator';
import { useCapability } from '../../state/capabilityStore';
import { useSession } from '../../state/sessionStore';
import { formatBytes } from '../../ui/format';
import { Button } from '../../ui/Button';
import { useTheme, type ThemePreference } from '../../state/themeStore';
import styles from './DeviceRail.module.css';

/**
 * The status strip along the top of the machine.
 *
 * A browser AI app's real risk is not a bug — it is that this particular
 * device cannot run the model at all, or can only run it slowly. That answer
 * belongs on screen permanently, in the same place, before anything is
 * uploaded. Not behind a "system requirements" link, and not in a modal that
 * appears once and is dismissed.
 */

type Tone = 'good' | 'warn' | 'bad' | 'neutral';

interface Chip {
  readonly key: string;
  readonly text: string;
  readonly tone: Tone;
  readonly title: string;
}

function buildChips(report: CapabilityReport): Chip[] {
  const chips: Chip[] = [];

  if (report.webgpu.available) {
    chips.push({
      key: 'device',
      text: 'WebGPU',
      tone: 'good',
      title: report.webgpu.adapterLabel ?? 'A WebGPU adapter was found.',
    });
    chips.push({
      key: 'f16',
      text: report.webgpu.f16 ? 'fp16' : 'fp32 only',
      tone: report.webgpu.f16 ? 'good' : 'warn',
      title: report.webgpu.f16
        ? 'This adapter supports half-precision shaders, so the smaller model runs natively.'
        : 'This adapter has no half-precision shader support, so the larger model is the better choice.',
    });
  } else {
    chips.push({
      key: 'device',
      text: 'WebAssembly',
      tone: 'warn',
      title: report.webgpu.reason ?? 'No WebGPU adapter is available, so the CPU will do the work.',
    });
  }

  chips.push({
    key: 'threads',
    text: report.wasm.threads ? `${report.wasm.suggestedThreads} threads` : 'single thread',
    tone: report.wasm.threads ? 'good' : 'warn',
    title: report.wasm.threads
      ? 'This page is cross-origin isolated, so WebAssembly can use several cores.'
      : 'Without cross-origin isolation, WebAssembly runs on one core.',
  });

  if (report.storage.opfs) {
    chips.push({
      key: 'storage',
      text: report.storage.quotaBytes
        ? `${formatBytes(report.storage.quotaBytes)} free`
        : 'storage ok',
      tone: 'good',
      title: 'The model and separated stems are cached on this device.',
    });
  } else {
    chips.push({
      key: 'storage',
      text: 'no cache',
      tone: 'warn',
      title:
        report.storage.reason ??
        'Private browsing usually blocks local storage; the model is re-downloaded each visit.',
    });
  }

  return chips;
}

export function DeviceRail() {
  const { report, probing, error, probe } = useCapability();
  const preference = useTheme((state) => state.preference);
  const setPreference = useTheme((state) => state.setPreference);
  const phase = useSession((state) => state.phase);
  const running = phase === 'running' || phase === 'loading';

  useEffect(() => {
    void probe();
  }, [probe]);

  return (
    <header className={styles.rail}>
      <div className={styles.mark}>
        <span className={styles.markDot} data-live={running} aria-hidden="true" />
        <span>Stemina</span>
      </div>

      <div className={styles.strip} role="status" aria-live="polite">
        {probing && <span className={styles.probing}>Checking this device…</span>}

        {error && (
          <span className={styles.chip} data-tone="bad">
            {error}
          </span>
        )}

        {report &&
          buildChips(report).map((chip) => (
            <span key={chip.key} className={styles.chip} data-tone={chip.tone} title={chip.title}>
              {chip.text}
            </span>
          ))}
      </div>

      <div className={styles.actions}>
        <label className={styles.themeControl}>
          <span className="visually-hidden">Theme</span>
          <select
            value={preference}
            aria-label="Theme"
            onChange={(event) => setPreference(event.target.value as ThemePreference)}
          >
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
            <option value="synthwave">Synthwave</option>
          </select>
        </label>
        <Button
          size="sm"
          variant="quiet"
          onClick={() => document.getElementById('about')?.scrollIntoView({ behavior: 'smooth' })}
        >
          About
        </Button>
      </div>
    </header>
  );
}
