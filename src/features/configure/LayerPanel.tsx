import { useEffect } from 'react';
import { listAiLayers, type AiLayerId, type CapabilityReport } from '@stemina/separator';
import { Panel } from '../../ui/Panel';
import { useLayer } from '../../state/layerStore';
import styles from './LayerPanel.module.css';

/**
 * Which library runs the model, and what it said when this device asked.
 *
 * The app ships one layer that works and one that was investigated. Saying
 * that plainly, in the same panel, is more useful than hiding the second one:
 * the answer to "can this run on diffusers.js?" is a fact about the library,
 * not a setting, and the panel is where it is legible.
 *
 * The diffusers row is only asked when it is chosen. Its package is a 1.3 MB
 * chunk, and nobody who came here to split a track should download a
 * generation library to find that out.
 */
export function LayerPanel({ report }: { readonly report: CapabilityReport | null }) {
  const choice = useLayer((state) => state.choice);
  const probes = useLayer((state) => state.probes);
  const probing = useLayer((state) => state.probing);
  const select = useLayer((state) => state.select);
  const probe = useLayer((state) => state.probe);

  useEffect(() => {
    if (choice.id !== 'onnx-web') void probe(choice.id);
  }, [choice.id, probe]);

  const active = probes[choice.id] ?? null;

  const note = (id: AiLayerId): string => {
    if (id === 'onnx-web') {
      if (!report) return 'Checking what this device can do…';
      return report.usable
        ? `Runs the graph on ${report.preferredDevice === 'webgpu' ? 'WebGPU' : 'WebAssembly'} here.`
        : report.summary;
    }
    const found = probes.diffusers;
    if (probing === 'diffusers') return 'Loading diffusers.js and asking it what it supports…';
    if (found) return found.summary;
    return 'Not asked on this device yet. Choosing it loads the library and asks.';
  };

  return (
    <Panel title="AI layer">
      <div className={styles.variants}>
        {listAiLayers().map((layer) => {
          const on = choice.id === layer.id;
          return (
            <button
              key={layer.id}
              type="button"
              className={styles.variant}
              data-on={on}
              aria-pressed={on}
              onClick={() => select(layer.id)}
            >
              <span className={styles.radio} aria-hidden="true" />
              <span className={styles.body}>
                <span className={styles.name}>
                  {layer.label}
                  {layer.separates ? null : <span className={styles.tag}>no separation</span>}
                </span>
                <span className={styles.note}>{note(layer.id)}</span>
              </span>
            </button>
          );
        })}
      </div>

      <p className={styles.truth}>
        Both layers can use WebGPU. Only the ONNX layer can separate: the model is a masking graph
        over complex spectra, and diffusers.js has no pipeline that takes a mix apart. Choosing it
        here is how that answer is checked on this device rather than taken on trust.
      </p>

      {active && active.status === 'unavailable' && choice.id !== 'onnx-web' ? (
        <p className={styles.warning}>
          A separation cannot start on {active.label}. Switch back to ONNX Runtime Web to run this
          track.
        </p>
      ) : null}
    </Panel>
  );
}
