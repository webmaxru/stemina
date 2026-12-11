/**
 * The static guide pages: /how-to-separate-vocals/, /stem-splitter-online-free/
 * and /faq/.
 *
 * The app is one client-rendered page, so search engines see one document.
 * These pages exist to answer the questions people actually type, in plain
 * HTML that is complete without JavaScript. They are written into `dist/` at
 * build time by the `stemina:content-pages` plugin in vite.config.ts and served
 * as ordinary files — no client-side routing, no runtime fetch.
 *
 * Every factual claim here is about this app and should be checkable against
 * the code or docs/: model sizes (capability.ts `preferredDtype`), formats
 * (`EXPORT_FORMATS`), speeds (docs/mobile.md, docs/troubleshooting.md). If one
 * of those changes, change the sentence here too.
 */

export interface FaqItem {
  readonly question: string;
  /** Plain-text answer for JSON-LD; the HTML answer is `answerHtml`. */
  readonly answer: string;
  readonly answerHtml: string;
}

export interface ContentPage {
  /** URL path with leading and trailing slash, e.g. `/faq/`. */
  readonly path: string;
  /** `<title>`; keep it under ~60 characters. */
  readonly title: string;
  /** Meta description; ~120–160 characters. */
  readonly description: string;
  readonly h1: string;
  /** Short lede under the heading. */
  readonly lede: string;
  /** Article body (trusted, hand-written HTML). */
  readonly body: string;
  readonly faq?: readonly FaqItem[];
  /** First published, `YYYY-MM-DD`; defaults to `lastmod`. */
  readonly published?: string;
  readonly lastmod: string;
}

const APP = '/';

export const SITE_ORIGIN = 'https://stemina.bpmtech.no';

const howToSeparateVocals: ContentPage = {
  path: '/how-to-separate-vocals/',
  title: 'How to Separate Vocals From a Song, Free and Private',
  description:
    'Pull the vocals out of any song in your browser with Stemina: free, no account, and your audio never leaves the device. Steps and tips for a cleaner stem.',
  h1: 'How to separate vocals from a song',
  lede: 'Stemina splits a track into six stems — vocals, drums, bass, guitar, piano and everything else — on your own computer. Nothing is uploaded, there is no account, and it costs nothing.',
  published: '2026-10-17',
  lastmod: '2026-10-17',
  body: `
<section>
<h2>The short version</h2>
<ol>
<li><strong>Open <a href="${APP}">stemina.bpmtech.no</a></strong> in Chrome or Edge on a desktop or laptop.</li>
<li><strong>Drop in the song.</strong> MP3, WAV, FLAC, M4A and OGG all work. You can add several files and they will run one after another.</li>
<li><strong>Let the model download once.</strong> About 353 MB on most machines. It is stored in your browser, so later runs start straight away and work offline.</li>
<li><strong>Press Separate.</strong> The track is processed in four-second segments on your graphics card, or on the processor if the browser has no WebGPU.</li>
<li><strong>Solo the vocals</strong> in the Mix bench to check the result.</li>
<li><strong>Export</strong> the vocal stem as a 16-bit or 32-bit float WAV, all stems as a ZIP, or an Ableton Live project with every stem on its own track.</li>
</ol>
</section>

<section>
<h2>What you get</h2>
<p>One pass produces six stems at 44.1 kHz stereo: <strong>vocals</strong>, <strong>drums</strong>, <strong>bass</strong>, <strong>guitar</strong>, <strong>piano</strong> and <strong>other</strong> (synths, strings, pads and anything that is not one of the first five). The six line up sample for sample, so they drop into a DAW at bar 1 and play back as the original mix.</p>
<p><strong>Want the instrumental instead of the vocal?</strong> Mute the vocal lane in the Mix bench to hear it. Muting changes playback only: the ZIP and the Ableton project always contain every stem, vocals included. So export all stems, then delete or mute the vocal track in your editor and combine the other five. Stemina exports stems, not a single bounced instrumental file.</p>
</section>

<section>
<h2>Before you start</h2>
<ul>
<li><strong>Browser.</strong> Chrome or Edge 121 or later with WebGPU is the fast path. Without WebGPU the app falls back to WebAssembly on the processor and still finishes, roughly ten times more slowly.</li>
<li><strong>Time.</strong> It depends almost entirely on the graphics chip. The slowest GPU we have profiled, an integrated Intel Iris Xe, takes about 17.6 seconds per four-second segment. At the default 25 % overlap each segment advances three seconds, so a four-minute song is 80 segments: roughly 23½ minutes of separation, plus loading the model. On the WebAssembly fallback our 15-second sample took just under two minutes.</li>
<li><strong>Storage.</strong> Keep about 1 GB free for the cached model and the working files.</li>
<li><strong>Phones.</strong> A recent phone may start a separation, but heat, memory and the screen locking make finishing a whole song unlikely. Use a computer.</li>
</ul>
</section>

<section>
<h2>Getting the cleanest vocal</h2>
<ul>
<li><strong>Start from the best copy you have.</strong> A WAV or FLAC, or a high-bitrate MP3, gives the model more to work with than a low-bitrate download.</li>
<li><strong>Raise the overlap for less hiss.</strong> The Configure screen lets neighbouring segments share up to 50 %. Going up buys roughly a decibel less broadband hiss and costs proportionally more time.</li>
<li><strong>Expect some bleed.</strong> Reverb tails, doubled backing vocals and vocal-like synths can land in either stem. A short tick in the vocal is usually a drum hit the model filed in the wrong place; no filter removes it cleanly, so cut around it in the Slice bench.</li>
<li><strong>Nothing is cleaned up after the model.</strong> Stemina applies no de-clicker, no noise reduction and no normalisation, so what you hear is exactly what the model produced.</li>
</ul>
</section>

<section>
<h2>Cutting a vocal sample</h2>
<p>Switch to the <strong>Slice</strong> bench, pick the vocal stem, zoom in and drag across the phrase you want. Cuts snap to zero crossings and get a short fade at each edge, so the sample starts and ends without a click. Each cut is saved as its own file.</p>
</section>

<section>
<h2>Is my song uploaded?</h2>
<p>No. Decoding, separation, playback and export all happen in your browser tab. The app downloads the model from Hugging Face. Optional usage sharing sends counts and timings, never audio or filenames.</p>
</section>

<section>
<h2>A note on rights</h2>
<p>Separating a song for practice, study, remixing at home or a karaoke night is one thing; releasing something built on someone else's recording is another. The stems are still the original recording, so clear the rights before you publish them.</p>
</section>

<p class="cta"><a class="button" href="${APP}">Open Stemina and separate a track</a></p>
<p class="related">Related: <a href="/stem-splitter-online-free/">a free stem splitter that runs in your browser</a> · <a href="/faq/">frequently asked questions</a></p>
`,
};

const stemSplitter: ContentPage = {
  path: '/stem-splitter-online-free/',
  title: 'Free Online Stem Splitter: Six Stems, Nothing Uploaded',
  description:
    'Stemina is a free stem splitter that runs in your browser: vocals, drums, bass, guitar, piano and other, with no upload, no account and no track count limit.',
  h1: 'A free stem splitter that runs in your browser',
  lede: 'Most online stem splitters upload your song to a server. Stemina brings the model to your browser instead, so the audio never leaves your computer.',
  published: '2026-10-17',
  lastmod: '2026-10-17',
  body: `
<section>
<h2>What it does</h2>
<p>Drop in a song and Stemina returns six separate stems:</p>
<ul class="stems">
<li><strong>Vocals</strong> — lead and backing vocals.</li>
<li><strong>Drums</strong> — kit and most percussion.</li>
<li><strong>Bass</strong> — bass guitar and synth bass.</li>
<li><strong>Guitar</strong> — acoustic and electric.</li>
<li><strong>Piano</strong> — acoustic and electric piano.</li>
<li><strong>Other</strong> — everything else: synths, strings, pads, effects.</li>
</ul>
<p>Then it gives you a small studio to work with them: all six lanes on one clock with solo, mute and gain; a Slice bench for cutting samples; BPM detection; and exports as 16-bit or 32-bit float WAV, a ZIP of every stem, or an Ableton Live project with each stem already on its own track.</p>
</section>

<section>
<h2>How it is different</h2>
<ul>
<li><strong>Nothing is uploaded.</strong> There is no server to send audio to. The separation runs in a background thread of your browser tab.</li>
<li><strong>Free, without quotas.</strong> No account, no credits and no daily cap. A single track can be up to 30 minutes long. Stems are written to disk as they are made, but the decoded source stays in memory, so memory grows with length: about 64 MB of source audio for a three-minute song and about 635 MB for thirty minutes.</li>
<li><strong>Batch processing.</strong> Add several tracks; they run one at a time from an editable queue, and a failed file can be retried without stopping the rest.</li>
<li><strong>Works offline after the first run.</strong> The model is cached on your device, and finished separations reopen in about a second after a reload.</li>
<li><strong>No account required.</strong> Cookieless usage counts are off unless you enable them in the footer.</li>
</ul>
</section>

<section>
<h2>What it needs, honestly</h2>
<table>
<thead><tr><th scope="col">You have</th><th scope="col">What to expect</th></tr></thead>
<tbody>
<tr><td>Desktop Chrome or Edge 121+ with WebGPU</td><td>The fast path. The model runs on your graphics card. Speed depends on the GPU: an integrated Intel Iris Xe takes about 17.6 s per four-second segment; a dedicated card is much faster.</td></tr>
<tr><td>A browser without WebGPU</td><td>Still works, on the processor through WebAssembly, roughly ten times more slowly. Our 15-second sample took just under two minutes.</td></tr>
<tr><td>A phone or tablet</td><td>May start, but is unlikely to finish a full song: phones throttle under sustained load, and the work stops when the screen locks.</td></tr>
</tbody>
</table>
<p>The first run downloads the model: 353 MB on most machines, or the 701 MB full-precision version on a GPU without half-precision support. Keep about 1 GB of storage free.</p>
</section>

<section>
<h2>The model</h2>
<p>Stemina runs <strong>BS-RoFormer-SW</strong>, a band-split transformer trained for six-stem separation by the open-source music-separation community, exported to ONNX and executed with ONNX Runtime Web. The song is resampled to 44.1 kHz stereo, cut into four-second segments, turned into a spectrogram, separated, turned back into audio and cross-faded so the joins are inaudible. Nothing post-processes the result: no de-noiser, no de-clicker, no filtering.</p>
<p>Separation is the model's judgement, not the original multitrack. Expect some bleed between stems, especially reverb, doubled parts and loud drum transients.</p>
</section>

<section>
<h2>When an online service may suit you better</h2>
<p>If you only have a phone, or a very old computer without WebGPU and a long track, a server-based splitter will usually finish faster, because the work happens on someone else's hardware. The trade is that your audio goes with it.</p>
</section>

<p class="cta"><a class="button" href="${APP}">Split a track now</a></p>
<p class="related">Related: <a href="/how-to-separate-vocals/">how to separate vocals from a song</a> · <a href="/faq/">frequently asked questions</a></p>
`,
};

function faqItem(question: string, answerHtml: string): FaqItem {
  const answer = answerHtml
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { question, answer, answerHtml };
}

const FAQ_ITEMS: readonly FaqItem[] = [
  faqItem(
    'Is Stemina really free?',
    'Yes. There is no account, no credits, no trial and no limit on how many tracks you separate. A single track can be up to 30 minutes long, because the decoded audio has to fit in the browser tab’s memory. Separation runs on your own hardware, so there is no server bill to pass on. If you find it useful, there may be a “Support Stemina” link in the footer.',
  ),
  faqItem(
    'Is my audio uploaded anywhere?',
    "No. Decoding, separation, playback and export all happen inside your browser tab. Your audio stays on your device: every finished separation, with a copy of the original file, is saved automatically in your browser's private storage for this site, so you can reopen it later. Remove one with Delete under Stored projects on the start screen, or clear this site's data in your browser settings to remove everything. A run that is interrupted leaves partial files, which are removed automatically after six hours.",
  ),
  faqItem(
    'What network requests does the app make?',
    'It downloads the app and model, then keeps them on your device. Usage sharing is off until you tick the box in the footer. When ticked, the app and guides send event names, known page paths, operation outcomes, settings, counts and timings to PostHog EU through yes.salnikov.no; the requests carry your IP address and browser user agent, which PostHog uses to count visitors without cookies. No audio, filenames, typed text, session replay or raw error messages are sent. Norwegian law (ekomloven §3-15) requires your consent for this, so nothing is sent before you tick the box. Untick it to stop sharing. A support link opens its provider in a new tab.',
  ),
  faqItem(
    'What is the script on these guide pages?',
    'The guide pages, not the app, include <a href="https://www.npmjs.com/package/agentprose" rel="noopener noreferrer">agentprose</a>, an open-source script that gives AI assistants in your browser read-only tools to search and quote these guides. It is served from this site, sets no cookies and makes no request when the page loads. Only when an AI agent uses one of its tools does it contact agentprose.cloud. A search sends the query, and every tool call sends a usage report: the tool’s name, whether it worked, how long it took, a short error code, the page address, the search query (up to 200 characters), the number of results or a citation check, any page address the agent passed in, and a random ID for that page load. It never sends your audio or anything from the app.',
  ),
  faqItem(
    'Which stems do I get?',
    'Six: vocals, drums, bass, guitar, piano and other. “Other” is everything that is not one of the first five, such as synths, strings and pads. The model always produces all six in one pass.',
  ),
  faqItem(
    'Which browsers does it work in?',
    'Desktop Chrome or Edge 121 or later is the fast path, because they support WebGPU. Without WebGPU the app falls back to WebAssembly on the processor, which works but is roughly ten times slower.',
  ),
  faqItem(
    'How long does a separation take?',
    'It depends on your graphics chip. The slowest GPU profiled so far, an integrated Intel Iris Xe, takes about 17.6 seconds per four-second segment. At the default 25 % overlap a four-minute song is 80 segments, so it takes roughly 23½ minutes there, plus loading the model; a dedicated graphics card is much faster. On the WebAssembly fallback, the 15-second sample took just under two minutes.',
  ),
  faqItem(
    'Why is there a large download the first time?',
    "That is the separation model: 353 MB on most machines, or 701 MB on a GPU without half-precision support. It is stored in your browser's private file system so later runs start immediately and work offline. An interrupted download resumes where it stopped.",
  ),
  faqItem(
    'Why does it download the model again on every visit?',
    'Browsers may clear site storage when the disk is nearly full, and iPhone and iPad clear it after seven days without a visit. Stemina asks the browser to keep its storage, but the browser decides.',
  ),
  faqItem(
    'Does it work on a phone?',
    'A recent phone may start a separation, but finishing a full song is unlikely: phones throttle under sustained load, and the work stops when the screen locks or you switch apps. A computer is the reliable choice.',
  ),
  faqItem(
    'Which file formats can I use?',
    'Input: MP3, WAV, FLAC, M4A and OGG. Output: WAV at 16-bit or 32-bit float, a ZIP of every stem, or an Ableton Live project with each stem on its own track.',
  ),
  faqItem(
    'How do I make an instrumental or karaoke version?',
    'Mute the vocal lane in the Mix bench to listen. Muting affects playback only: the ZIP and the Ableton project always contain all six stems. Export them, then delete or mute the vocal track in your audio editor and combine the other five. Stemina exports stems rather than a single bounced mix.',
  ),
  faqItem(
    'Why does a stem tick or hiss?',
    'A short tick is usually a drum hit the model placed in the wrong stem. Hiss is broadband residue; raising the overlap on the Configure screen lowers it by about a decibel at the cost of time. Stemina deliberately applies no clean-up filters after the model.',
  ),
  faqItem(
    'Can I use the stems commercially?',
    "The stems are still the original recording, so the song's rights holders decide. Separating a track does not grant any rights to it. Clear the recording before you release anything built on it.",
  ),
  faqItem(
    'Can I use it offline?',
    'Yes, after the first run. Your first separation leaves everything Stemina needs on your device: the app, these guides, the separation engine and the model, which is checked against its published SHA-256 hash. After that you can open stemina.bpmtech.no with no connection at all and separate tracks. Only the first model download needs the network.',
  ),
  faqItem(
    'Can I install Stemina as an app?',
    'Yes. In Chrome or Edge, use the install icon in the address bar (or Install Stemina in the menu); on Android, Add to Home screen; on iPhone and iPad, Share and then Add to Home Screen. It opens in its own window and works offline after the first run. The model stays on the device until you delete it under Model on the configure screen.',
  ),
  faqItem(
    'Who makes Stemina?',
    'Maxim Salnikov, a developer in Oslo, Norway. The separation model is the work of the open-source music-separation community; the About page credits each part of it.',
  ),
];

const faq: ContentPage = {
  path: '/faq/',
  title: 'Stemina FAQ: Free, Private Stem Separation',
  description:
    'Answers about Stemina, the free in-browser stem splitter: privacy, browsers, speed, the model download, file formats, phones and using the stems.',
  h1: 'Frequently asked questions',
  lede: 'Everything people ask about Stemina, answered plainly. Short version: it is free, it runs on your device, and your audio is never uploaded.',
  published: '2026-10-17',
  lastmod: '2026-12-11',
  faq: FAQ_ITEMS,
  body: '',
};

export const CONTENT_PAGES: readonly ContentPage[] = [howToSeparateVocals, stemSplitter, faq];
