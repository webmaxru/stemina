import { BS_ROFORMER_SW_6STEM } from '@stemina/separator';
import styles from '../../App.module.css';

export function AboutPage() {
  const { attribution, displayName, stems, chunkSamples, sampleRate } = BS_ROFORMER_SW_6STEM;

  return (
    <div className={styles.aboutPage}>
      <header className={styles.aboutPageHeader}>
        <span className="eyebrow">About Stemina</span>
        <h1 className={styles.aboutPageTitle}>Separation in the browser.</h1>
        <p className={styles.aboutPageLede}>
          Stemina takes a mixed track apart on your own device. The audio stays in this tab.
        </p>
        <a href="/">Back to the separator</a>
      </header>

      <div className={styles.aboutInner}>
        <section className={styles.aboutBlock}>
          <h2 className={`eyebrow ${styles.aboutHeading}`}>How it works</h2>
          <p className={styles.aboutText}>
            Your track is resampled to {(sampleRate / 1000).toFixed(1)} kHz stereo and cut into{' '}
            {(chunkSamples / sampleRate).toFixed(0)}-second segments. Each segment is turned into a
            complex spectrogram in a worker, masked by the model on your graphics card, and turned
            back into audio. Segments are cross-faded so the joins are inaudible.
          </p>
        </section>

        <section className={styles.aboutBlock}>
          <h2 className={`eyebrow ${styles.aboutHeading}`}>Privacy</h2>
          <p className={styles.aboutText}>
            There is no server. Nothing you open is uploaded, and no audio leaves this tab. The only
            network request Stemina makes is fetching the model itself, once, and caching it on this
            device.
          </p>
        </section>

        <section className={styles.aboutBlock}>
          <h2 className={`eyebrow ${styles.aboutHeading}`}>Model</h2>
          <p className={styles.aboutText}>
            <a href={attribution.modelCard} target="_blank" rel="noreferrer noopener">
              {displayName}
            </a>{' '}
            — {stems.length} stems, run with ONNX Runtime Web.
          </p>
        </section>

        <section className={styles.aboutBlock}>
          <h2 className={`eyebrow ${styles.aboutHeading}`}>Credits</h2>
          <ul className={styles.aboutList}>
            <li>
              <a href={attribution.architecture.url} target="_blank" rel="noreferrer noopener">
                {attribution.architecture.name}
              </a>{' '}
              — architecture
            </li>
            <li>
              <a href={attribution.trainingFramework.url} target="_blank" rel="noreferrer noopener">
                {attribution.trainingFramework.name}
              </a>{' '}
              — training framework
            </li>
            <li>
              <a href={attribution.checkpoint.url} target="_blank" rel="noreferrer noopener">
                {attribution.checkpoint.name}
              </a>{' '}
              — checkpoint
            </li>
            <li>
              <a href={attribution.onnxExport.url} target="_blank" rel="noreferrer noopener">
                {attribution.onnxExport.name}
              </a>{' '}
              — ONNX export
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}
