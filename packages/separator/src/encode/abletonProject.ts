import { gzipSync, strToU8 } from 'fflate';
import live12TemplateSource from './abletonLive12Template.xml?raw';
import { safeBaseName } from './audioExport';
import { createZip, type ZipEntry, type ZipOptions } from './zip';

const PROJECT_TEMPO = 120;
const SAMPLE_DIRECTORY = 'Samples/Imported';
const LIVE_SET_TEMPLATE = live12TemplateSource.replace(/\r\n/g, '\n');

export interface AbletonProjectEntry extends ZipEntry {
  readonly label: string;
  readonly sampleRate: number;
  readonly lengthSamples: number;
}

interface AbletonTrack {
  readonly fileName: string;
  readonly label: string;
  readonly sampleRate: number;
  readonly lengthSamples: number;
  readonly fileSize: number;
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

function replaceFirstValue(markup: string, tag: string, content: string | number): string {
  const pattern = new RegExp(`<${tag} Value="[^"]*" \\/>`);
  if (!pattern.test(markup)) throw new Error(`Ableton template is missing ${tag}.`);
  return markup.replace(pattern, value(tag, content));
}

function buildAudioClip(track: AbletonTrack): string {
  const durationSeconds = track.lengthSamples / track.sampleRate;
  const durationBeats = (durationSeconds * PROJECT_TEMPO) / 60;
  const relativePath = `${SAMPLE_DIRECTORY}/${track.fileName}`;
  const label = escapeXml(track.label);
  const path = escapeXml(relativePath);

  return `<AudioClip Id="0" Time="0">
  <LomId Value="0" />
  <LomIdView Value="0" />
  ${value('CurrentStart', 0)}
  ${value('CurrentEnd', durationBeats)}
  <Loop>
    ${value('LoopStart', 0)}
    ${value('LoopEnd', durationBeats)}
    ${value('StartRelative', 0)}
    ${value('LoopOn', false)}
    ${value('OutMarker', durationBeats)}
    ${value('HiddenLoopStart', 0)}
    ${value('HiddenLoopEnd', durationBeats)}
  </Loop>
  <Name Value="${label}" />
  <Annotation Value="Separated locally with Stemina" />
  ${value('Color', 0)}
  ${value('LaunchMode', 0)}
  ${value('LaunchQuantisation', 0)}
  <TimeSignature>
    <TimeSignatures>
      <RemoteableTimeSignature Id="0">
        ${value('Numerator', 4)}
        ${value('Denominator', 4)}
        ${value('Time', 0)}
      </RemoteableTimeSignature>
    </TimeSignatures>
  </TimeSignature>
  <Envelopes>
    <Envelopes />
  </Envelopes>
  <ScrollerTimePreserver>
    ${value('LeftTime', 0)}
    ${value('RightTime', durationBeats)}
  </ScrollerTimePreserver>
  <TimeSelection>
    ${value('AnchorTime', 0)}
    ${value('OtherTime', 0)}
  </TimeSelection>
  ${value('Legato', false)}
  ${value('Ram', false)}
  <GrooveSettings>
    ${value('GrooveId', -1)}
  </GrooveSettings>
  ${value('Disabled', false)}
  ${value('VelocityAmount', 0)}
  <FollowAction>
    ${value('FollowTime', 4)}
    ${value('IsLinked', true)}
    ${value('LoopIterations', 1)}
    ${value('FollowActionA', 4)}
    ${value('FollowActionB', 0)}
    ${value('FollowChanceA', 100)}
    ${value('FollowChanceB', 0)}
    ${value('JumpIndexA', 1)}
    ${value('JumpIndexB', 1)}
    ${value('FollowActionEnabled', false)}
  </FollowAction>
  <Grid>
    ${value('FixedNumerator', 1)}
    ${value('FixedDenominator', 16)}
    ${value('GridIntervalPixel', 20)}
    ${value('Ntoles', 2)}
    ${value('SnapToGrid', true)}
    ${value('Fixed', false)}
  </Grid>
  ${value('FreezeStart', 0)}
  ${value('FreezeEnd', 0)}
  ${value('IsWarped', false)}
  ${value('TakeId', 1)}
  ${value('IsInKey', true)}
  <ScaleInformation>
    ${value('Root', 0)}
    ${value('Name', 0)}
  </ScaleInformation>
  <SampleRef>
    <FileRef>
      ${value('RelativePathType', 3)}
      <RelativePath Value="${path}" />
      <Path Value="" />
      ${value('Type', 1)}
      <LivePackName Value="" />
      <LivePackId Value="" />
      ${value('OriginalFileSize', track.fileSize)}
      ${value('OriginalCrc', 0)}
      <SourceHint Value="" />
    </FileRef>
    ${value('LastModDate', 0)}
    <SourceContext />
    ${value('SampleUsageHint', 0)}
    ${value('DefaultDuration', track.lengthSamples)}
    ${value('DefaultSampleRate', track.sampleRate)}
    ${value('SamplesToAutoWarp', 1)}
  </SampleRef>
  <Onsets>
    <UserOnsets />
    ${value('HasUserOnsets', false)}
  </Onsets>
  ${value('WarpMode', 0)}
  ${value('GranularityTones', 30)}
  ${value('GranularityTexture', 65)}
  ${value('FluctuationTexture', 25)}
  ${value('TransientResolution', 6)}
  ${value('TransientLoopMode', 2)}
  ${value('TransientEnvelope', 100)}
  ${value('ComplexProFormants', 100)}
  ${value('ComplexProEnvelope', 128)}
  ${value('Sync', true)}
  ${value('HiQ', true)}
  ${value('Fade', true)}
  <Fades>
    ${value('FadeInLength', 0)}
    ${value('FadeOutLength', 0)}
    ${value('ClipFadesAreInitialized', true)}
    ${value('CrossfadeInState', 0)}
    ${value('FadeInCurveSkew', 0)}
    ${value('FadeInCurveSlope', 0)}
    ${value('FadeOutCurveSkew', 0)}
    ${value('FadeOutCurveSlope', 0)}
    ${value('IsDefaultFadeIn', true)}
    ${value('IsDefaultFadeOut', true)}
  </Fades>
  ${value('PitchCoarse', 0)}
  ${value('PitchFine', 0)}
  ${value('SampleVolume', 1)}
  <WarpMarkers>
    <WarpMarker Id="0" SecTime="0" BeatTime="0" />
    <WarpMarker Id="1" SecTime="${durationSeconds}" BeatTime="${durationBeats}" />
  </WarpMarkers>
  <SavedWarpMarkersForStretched />
  ${value('MarkersGenerated', true)}
  ${value('IsSongTempoLeader', false)}
</AudioClip>`;
}

const tracksStart = LIVE_SET_TEMPLATE.indexOf('<Tracks>');
const tracksEnd = LIVE_SET_TEMPLATE.indexOf('</Tracks>', tracksStart);
const audioTrackTemplate = extractElement(LIVE_SET_TEMPLATE, 'AudioTrack', tracksStart);

function buildAudioTrack(track: AbletonTrack, index: number, allocateId: () => number): string {
  let markup = audioTrackTemplate;
  markup = markup.replace(
    /<AudioTrack Id="\d+"(?: [^>]*)?>/,
    `<AudioTrack Id="${index + 1}" SelectedToolPanel="7" SelectedTransformationName="" SelectedGeneratorName="">`,
  );
  markup = replaceFirstValue(markup, 'EffectiveName', track.label);
  markup = replaceFirstValue(markup, 'UserName', track.label);
  markup = replaceFirstValue(markup, 'MemorizedFirstClipName', track.label);
  markup = replaceFirstValue(markup, 'Color', index);

  const mixer = markup.indexOf('<Mixer>');
  markup = replaceElementFrom(markup, 'Sends', '<Sends />', mixer);

  const mainSequencer = markup.indexOf('<MainSequencer>');
  markup = replaceElementFrom(markup, 'ClipSlotList', '<ClipSlotList />', mainSequencer);

  const arranger = markup.indexOf('<ArrangerAutomation>', mainSequencer);
  markup = replaceElementFrom(
    markup,
    'Events',
    `<Events>\n${buildAudioClip(track)}\n</Events>`,
    arranger,
  );

  return markup.replace(
    /<(AutomationTarget|[A-Za-z]*ModulationTarget|Pointee) Id="\d+"/g,
    (_match, tag: string) => `<${tag} Id="${allocateId()}"`,
  );
}

function buildLiveSet(tracks: readonly AbletonTrack[]): string {
  if (tracksStart === -1 || tracksEnd === -1) {
    throw new Error('Ableton template is missing its track collection.');
  }

  let nextPointeeId = 30_000;
  const allocateId = (): number => nextPointeeId++;
  const trackMarkup = tracks
    .map((track, index) => buildAudioTrack(track, index, allocateId))
    .join('\n');
  let liveSet = `${LIVE_SET_TEMPLATE.slice(0, tracksStart)}<Tracks>\n${trackMarkup}\n</Tracks>${LIVE_SET_TEMPLATE.slice(
    tracksEnd + '</Tracks>'.length,
  )}`;

  liveSet = replaceFirstValue(liveSet, 'NextPointeeId', nextPointeeId);
  liveSet = liveSet.replace(
    /(<Tempo>[\s\S]*?<Manual) Value="[^"]+"/,
    `$1 Value="${PROJECT_TEMPO}"`,
  );
  liveSet = liveSet.replace(
    /<FloatEvent Id="1" Time="-63072000" Value="[^"]+" \/>/,
    `<FloatEvent Id="1" Time="-63072000" Value="${PROJECT_TEMPO}" />`,
  );
  liveSet = replaceFirstValue(liveSet, 'PhaseNudgeTempo', PROJECT_TEMPO);

  return liveSet;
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
  options: ZipOptions = {},
): Promise<Blob> {
  const safeProjectName = safeBaseName(projectName);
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
      });
      yield {
        name: `${safeProjectName}/${SAMPLE_DIRECTORY}/${fileName}`,
        data: entry.data,
      };
    }

    if (tracks.length === 0) throw new Error('There are no stems to add to the Ableton project.');

    yield {
      name: `${safeProjectName}/${safeProjectName}.als`,
      data: gzipSync(strToU8(buildLiveSet(tracks))),
    };
  }

  return createZip(projectSource(), options);
}
