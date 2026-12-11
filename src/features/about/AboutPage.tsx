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

        <section id="privacy" className={styles.aboutBlock}>
          <h2 className={`eyebrow ${styles.aboutHeading}`}>Privacy</h2>
          <p className={styles.aboutText}>
            No audio or filenames leave your device. The model is downloaded once and cached here.
            Usage sharing is off by default.
          </p>
          <p className={styles.aboutText}>
            If you tick the box in the footer, Stemina sends event names, known page paths,
            operation outcomes, settings, counts and timings to PostHog EU through yes.salnikov.no.
            The requests carry your IP address and browser user agent; PostHog&apos;s cookieless
            mode combines them with a daily salt to count visitors. No analytics cookies, session
            replay, typed text or raw errors are collected.
          </p>
          <p className={styles.aboutText}>
            Norwegian law (ekomloven §3-15) requires your consent before information from your
            device is sent for this purpose, so nothing is sent until you tick the box. Untick the
            same box to stop sharing. Your choice is kept only in this browser&apos;s storage.
          </p>
          <p className={styles.aboutText}>
            On the guide pages, AI agents can search the guides through agentprose. When an agent
            does, the search goes to agentprose.cloud with the page address and the query; the FAQ
            lists exactly what is sent.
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
          <p className={styles.aboutText}>
            The model files are fetched from the external model repository; Stemina does not claim
            ownership of them or grant rights to redistribute them. The model card describes the
            architecture, training framework, and export pipeline as MIT-licensed, but separately
            states that the pretrained weights were rehosted without a stated licence. The MIT
            notice therefore applies to the identified code, not automatically to the weights.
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

        <section className={styles.aboutBlock}>
          <h2 className={`eyebrow ${styles.aboutHeading}`}>Educational project</h2>
          <p className={styles.aboutText}>
            Stemina is an independent educational and research project. It is not affiliated with
            or endorsed by the model authors, checkpoint rehosters, Hugging Face, or ONNX Runtime.
            This page is an attribution and rights notice, not a licence for the model files.
          </p>
          <p className={styles.aboutText}>
            Use audio only when you have the necessary rights and permissions. If you need to
            redistribute the model, host it commercially, or use it in a commercial product, obtain
            permission from the relevant rights holders first.
          </p>
        </section>
      </div>
    </div>
  );
}
