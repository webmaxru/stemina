import { gzipSync, strToU8 } from 'fflate';
import live12TemplateSource from './abletonLive12Template.xml?raw';
import { safeBaseName } from './audioExport';
import { createZip, type ZipEntry, type ZipOptions } from './zip';

const DEFAULT_PROJECT_TEMPO = 120;
const SAMPLE_DIRECTORY = 'Samples/Imported';
const LIVE_SET_TEMPLATE = live12TemplateSource.replace(/\r\n/g, '\n');

export interface AbletonProjectEntry extends ZipEntry {
  readonly label: string;
  readonly sampleRate: number;
  readonly lengthSamples: number;
  readonly original?: boolean;
  readonly muted?: boolean;
}

export interface AbletonProjectOptions extends ZipOptions {
  readonly tempo?: number;
}

interface AbletonTrack {
  readonly fileName: string;
  readonly label: string;
  readonly sampleRate: number;
  readonly lengthSamples: number;
  readonly fileSize: number;
  readonly original: boolean;
  readonly muted: boolean;
}

export function abletonProjectFileName(trackName: string): string {
  return `${safeBaseName(trackName)} - ableton-project.zip`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function value(name: string, content: string | number | boolean): string {
  return `<${name} Value="${escapeXml(String(content))}" />`;
}

function replaceElementFrom(
  markup: string,
  tag: string,
  replacement: string,
  fromIndex: number,
): string {
  const open = `<${tag}>`;
  const start = markup.indexOf(open, fromIndex);
  if (start === -1) throw new Error(`Ableton template is missing <${tag}>.`);

  const endTag = `</${tag}>`;
  const end = markup.indexOf(endTag, start);
  if (end === -1) throw new Error(`Ableton template is missing ${endTag}.`);

  return `${markup.slice(0, start)}${replacement}${markup.slice(end + endTag.length)}`;
}

function extractElement(markup: string, tag: string, fromIndex = 0): string {
  const start = markup.indexOf(`<${tag}`, fromIndex);
  if (start === -1) throw new Error(`Ableton template is missing <${tag}>.`);

  const endTag = `</${tag}>`;
  const end = markup.indexOf(endTag, start);
  if (end === -1) throw new Error(`Ableton template is missing ${endTag}.`);

  return markup.slice(start, end + endTag.length);
}

function replaceFirstValue(
  markup: string,
  tag: string,
  content: string | number | boolean,
): string {
  const pattern = new RegExp(`<${tag} Value="[^"]*" \\/>`);
  if (!pattern.test(markup)) throw new Error(`Ableton template is missing ${tag}.`);
  return markup.replace(pattern, value(tag, content));
}

function elementRange(markup: string, tag: string, fromIndex: number): [number, number] {
  const openPattern = new RegExp(`<${tag}(?=[\\s/>])`, 'g');
  openPattern.lastIndex = fromIndex;
  const first = openPattern.exec(markup);
  if (!first) throw new Error(`Ableton template is missing <${tag}>.`);
  if (markup.startsWith('/>', openPattern.lastIndex)) {
    return [first.index, openPattern.lastIndex + 2];
  }

  const scan = new RegExp(`<${tag}(?=[\\s/>])|</${tag}>`, 'g');
  scan.lastIndex = first.index;
  let depth = 0;
  for (let match = scan.exec(markup); match; match = scan.exec(markup)) {
    depth += match[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return [first.index, scan.lastIndex];
  }
  throw new Error(`Ableton template is missing </${tag}>.`);
}

function replaceElement(markup: string, tag: string, replacement: string, fromIndex = 0): string {
  const [start, end] = elementRange(markup, tag, fromIndex);
  return `${markup.slice(0, start)}${replacement}${markup.slice(end)}`;
}

/**
 * Fill in a copy of the template's own arrangement clip.
 *
 * Live rejects a set whose clips carry elements outside its schema, so the
 * clip is never synthesised: a Live-authored prototype is cloned and only its
 * values are rewritten.
 */
function buildAudioClip(track: AbletonTrack, index: number, clipId: number, tempo: number): string {
  const durationSeconds = track.lengthSamples / track.sampleRate;
  const durationBeats = (durationSeconds * tempo) / 60;
  const relativePath = `${SAMPLE_DIRECTORY}/${track.fileName}`;

  let clip = audioClipTemplate.replace(
    /^<AudioClip Id="\d+" Time="[^"]*">/,
    `<AudioClip Id="${clipId}" Time="0">`,
  );

  // Unwarped clips measure their loop region in seconds and their arrangement
  // placement in beats.
  for (const [tag, content] of [
    ['CurrentStart', 0],
    ['CurrentEnd', durationBeats],
    ['LoopStart', 0],
    ['LoopEnd', durationSeconds],
    ['StartRelative', 0],
    ['LoopOn', false],
    ['OutMarker', durationSeconds],
    ['HiddenLoopStart', 0],
    ['HiddenLoopEnd', durationSeconds],
    ['Name', track.label],
    ['Annotation', 'Separated locally with Stemina'],
    ['Color', index],
    ['LeftTime', 0],
    ['RightTime', durationBeats],
    ['FreezeStart', 0],
    ['FreezeEnd', 0],
    ['IsWarped', false],
    ['RelativePathType', 1],
    ['RelativePath', relativePath],
    ['Path', relativePath],
    ['LivePackName', ''],
    ['LivePackId', ''],
    ['OriginalFileSize', track.fileSize],
    ['OriginalCrc', 0],
    ['LastModDate', 0],
    ['DefaultDuration', track.lengthSamples],
    ['DefaultSampleRate', track.sampleRate],
    ['Sync', false],
    ['Fade', false],
  ] as ReadonlyArray<readonly [string, string | number | boolean]>) {
    clip = replaceFirstValue(clip, tag, content);
  }

  clip = replaceElement(clip, 'SourceContext', '<SourceContext />');
  return replaceElement(
    clip,
    'WarpMarkers',
    `<WarpMarkers>
  <WarpMarker Id="0" SecTime="0" BeatTime="0" />
  <WarpMarker Id="1" SecTime="${durationSeconds}" BeatTime="${durationBeats}" />
</WarpMarkers>`,
  );
}

const tracksStart = LIVE_SET_TEMPLATE.indexOf('<Tracks>');
const tracksEnd = LIVE_SET_TEMPLATE.indexOf('</Tracks>', tracksStart);
const audioTrackTemplate = extractElement(LIVE_SET_TEMPLATE, 'AudioTrack', tracksStart);
const audioClipTemplate = extractElement(LIVE_SET_TEMPLATE, 'AudioClip', tracksStart);

/**
 * The template's return tracks are kept verbatim.
 *
 * A track carries one send knob per return track, so dropping them would leave
 * every cloned track's sends dangling and Live would refuse the document.
 */
const returnTracksTemplate = (() => {
  if (tracksStart === -1 || tracksEnd === -1) return '';
  const inner = LIVE_SET_TEMPLATE.slice(tracksStart + '<Tracks>'.length, tracksEnd);
  const firstReturn = inner.indexOf('<ReturnTrack ');
  return firstReturn === -1 ? '' : inner.slice(firstReturn);
})();

function buildAudioTrack(
  track: AbletonTrack,
  index: number,
  allocateId: () => number,
  tempo: number,
): string {
  let markup = audioTrackTemplate;
  markup = markup.replace(
    /<AudioTrack Id="\d+"(?: [^>]*)?>/,
    `<AudioTrack Id="${allocateId()}" SelectedToolPanel="7" SelectedTransformationName="" SelectedGeneratorName="">`,
  );
  markup = replaceFirstValue(markup, 'EffectiveName', track.label);
  markup = replaceFirstValue(markup, 'UserName', track.label);
  markup = replaceFirstValue(markup, 'MemorizedFirstClipName', track.label);
  markup = replaceFirstValue(markup, 'Color', index);
  if (track.muted) {
    markup = replaceFirstValue(markup, 'Manual', false);
  }

  // The clip slots stay: Live expects one per scene on every track.
  const mainSequencer = markup.indexOf('<MainSequencer>');
  const arranger = markup.indexOf('<ArrangerAutomation>', mainSequencer);
  markup = replaceElementFrom(
    markup,
    'Events',
    `<Events>\n${buildAudioClip(track, index, allocateId(), tempo)}\n</Events>`,
    arranger,
  );

  return markup.replace(
    /<([A-Za-z]*Target|Pointee) Id="\d+"/g,
    (_match, tag: string) => `<${tag} Id="${allocateId()}"`,
  );
}

function buildLiveSet(tracks: readonly AbletonTrack[], tempo: number): string {
  if (tracksStart === -1 || tracksEnd === -1) {
    throw new Error('Ableton template is missing its track collection.');
  }

  let nextPointeeId = 30_000;
  const allocateId = (): number => nextPointeeId++;
  const trackMarkup = tracks
    .map((track, index) => buildAudioTrack(track, index, allocateId, tempo))
    .join('\n');
  let liveSet = `${LIVE_SET_TEMPLATE.slice(0, tracksStart)}<Tracks>\n${trackMarkup}\n${returnTracksTemplate}</Tracks>${LIVE_SET_TEMPLATE.slice(
    tracksEnd + '</Tracks>'.length,
  )}`;

  liveSet = replaceFirstValue(liveSet, 'NextPointeeId', nextPointeeId);
  liveSet = liveSet.replace(/(<Tempo>[\s\S]*?<Manual) Value="[^"]+"/, `$1 Value="${tempo}"`);
  liveSet = liveSet.replace(
    /<FloatEvent Id="1" Time="-63072000" Value="[^"]+" \/>/,
    `<FloatEvent Id="1" Time="-63072000" Value="${tempo}" />`,
  );
  liveSet = replaceFirstValue(liveSet, 'PhaseNudgeTempo', tempo);

  return liveSet;
}

/** Vocals lead the arrangement; everything else keeps its engine order. */
function arrangementOrder(tracks: readonly AbletonTrack[]): readonly AbletonTrack[] {
  const rank = (track: AbletonTrack): number => {
    if (track.original) return 2;
    return /\bvocals?\b/i.test(track.label) ? 0 : 1;
  };
  return [...tracks].sort((left, right) => rank(left) - rank(right));
}

/**
 * Create a portable Ableton Live 12 project archive.
 *
 * A Live Set is a gzip-compressed XML document. The surrounding ZIP mirrors
 * Ableton's project directory convention so every arrangement clip resolves
 * its WAV through a project-relative `Samples/Imported` path.
 */
export async function createAbletonProject(
  source: AsyncIterable<AbletonProjectEntry> | Iterable<AbletonProjectEntry>,
  projectName: string,
  options: AbletonProjectOptions = {},
): Promise<Blob> {
  const safeProjectName = safeBaseName(projectName);
  const tempo = options.tempo ?? DEFAULT_PROJECT_TEMPO;
  const tracks: AbletonTrack[] = [];

  async function* projectSource(): AsyncGenerator<ZipEntry> {
    for await (const entry of source) {
      const fileName = `${safeBaseName(entry.name)}.wav`;
      tracks.push({
        fileName,
        label: entry.label,
        sampleRate: entry.sampleRate,
        lengthSamples: entry.lengthSamples,
        fileSize: entry.data.byteLength,
        original: entry.original ?? false,
        muted: entry.muted ?? false,
      });
      yield {
        name: `${safeProjectName}/${SAMPLE_DIRECTORY}/${fileName}`,
        data: entry.data,
      };
    }

    if (tracks.length === 0) throw new Error('There are no stems to add to the Ableton project.');

    yield {
      name: `${safeProjectName}/${safeProjectName}.als`,
      data: gzipSync(strToU8(buildLiveSet(arrangementOrder(tracks), tempo))),
    };
  }

  return createZip(projectSource(), options);
}
