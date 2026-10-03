import { gzipSync, strToU8 } from 'fflate';
import { safeBaseName } from './audioExport';
import { createZip, type ZipEntry, type ZipOptions } from './zip';

const PROJECT_TEMPO = 120;
const SAMPLE_DIRECTORY = 'Samples/Imported';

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

function buildMixer(id: number): string {
  return `<Mixer>
            <LomId Value="0" />
            <LomIdView Value="0" />
            <IsExpanded Value="true" />
            <On>
              <LomId Value="0" />
              <Manual Value="true" />
              <AutomationTarget Id="${id}">
                <LockEnvelope Value="0" />
              </AutomationTarget>
            </On>
            <Pointee Id="${id + 1}" />
            <Sends />
            <Speaker>
              <LomId Value="0" />
              <Manual Value="true" />
              <AutomationTarget Id="${id + 2}">
                <LockEnvelope Value="0" />
              </AutomationTarget>
            </Speaker>
            <SoloSink Value="false" />
            <PanMode Value="0" />
            <Pan>
              <LomId Value="0" />
              <Manual Value="0" />
              <AutomationTarget Id="${id + 3}">
                <LockEnvelope Value="0" />
              </AutomationTarget>
            </Pan>
            <Volume>
              <LomId Value="0" />
              <Manual Value="1" />
              <AutomationTarget Id="${id + 4}">
                <LockEnvelope Value="0" />
              </AutomationTarget>
            </Volume>
            <CrossFadeState>
              <LomId Value="0" />
              <Manual Value="1" />
              <AutomationTarget Id="${id + 5}">
                <LockEnvelope Value="0" />
              </AutomationTarget>
            </CrossFadeState>
          </Mixer>`;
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
                  ${value('Disabled', false)}
                  <GrooveSettings>
                    ${value('GrooveId', -1)}
                  </GrooveSettings>
                  ${value('IsWarped', false)}
                  ${value('TakeId', 1)}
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
                    </FileRef>
                    ${value('LastModDate', 0)}
                    <SourceContext />
                    ${value('SampleUsageHint', 0)}
                    ${value('DefaultDuration', track.lengthSamples)}
                    ${value('DefaultSampleRate', track.sampleRate)}
                  </SampleRef>
                  <Onsets>
                    <UserOnsets />
                    ${value('HasUserOnsets', false)}
                  </Onsets>
                  ${value('WarpMode', 0)}
                  ${value('Sync', true)}
                  ${value('HiQ', true)}
                  ${value('Fade', true)}
                  <Fades>
                    ${value('FadeInLength', 0)}
                    ${value('FadeOutLength', 0)}
                    ${value('ClipFadesAreInitialized', true)}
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
                  ${value('IsSongTempoMaster', false)}
                </AudioClip>`;
}

function buildAudioTrack(track: AbletonTrack, index: number): string {
  const id = index + 1;
  const automationId = 100 + index * 20;
  const label = escapeXml(track.label);

  return `<AudioTrack Id="${id}">
        <LomId Value="0" />
        <LomIdView Value="0" />
        ${value('IsContentSelectedInDocument', false)}
        ${value('PreferredContentViewMode', 0)}
        <TrackDelay>
          ${value('Value', 0)}
          ${value('IsValueSampleBased', false)}
        </TrackDelay>
        <Name>
          <EffectiveName Value="${label}" />
          <UserName Value="${label}" />
          <Annotation Value="Separated locally with Stemina" />
          <MemorizedFirstClipName Value="${label}" />
        </Name>
        ${value('Color', index)}
        <AutomationEnvelopes>
          <Envelopes />
        </AutomationEnvelopes>
        ${value('TrackGroupId', -1)}
        ${value('TrackUnfolded', true)}
        <DevicesListWrapper LomId="0" />
        <ClipSlotsListWrapper LomId="0" />
        <ViewData Value="{}" />
        <TakeLanes>
          <TakeLanes />
          ${value('AreTakeLanesFolded', true)}
        </TakeLanes>
        ${value('LinkedTrackGroupId', -1)}
        <DeviceChain>
          <AudioInputRouting>
            <Target Value="AudioIn/External/S0" />
            <UpperDisplayString Value="Ext. In" />
            <LowerDisplayString Value="1/2" />
          </AudioInputRouting>
          <AudioOutputRouting>
            <Target Value="AudioOut/Master" />
            <UpperDisplayString Value="Master" />
            <LowerDisplayString Value="" />
          </AudioOutputRouting>
          ${buildMixer(automationId)}
          <MainSequencer>
            <LomId Value="0" />
            <LomIdView Value="0" />
            ${value('IsExpanded', true)}
            <On>
              <LomId Value="0" />
              <Manual Value="true" />
              <AutomationTarget Id="${automationId + 6}">
                <LockEnvelope Value="0" />
              </AutomationTarget>
            </On>
            <Pointee Id="${automationId + 7}" />
            <ClipSlotList />
            ${value('MonitoringEnum', 1)}
            <Sample>
              <ArrangerAutomation>
                <Events>
                  ${buildAudioClip(track)}
                </Events>
                <AutomationTransformViewState>
                  ${value('IsTransformPending', false)}
                  <TimeAndValueTransforms />
                </AutomationTransformViewState>
              </ArrangerAutomation>
            </Sample>
            <Recorder>
              ${value('IsArmed', false)}
              ${value('TakeCounter', 1)}
            </Recorder>
          </MainSequencer>
          <DeviceChain>
            <Devices />
            <SignalModulations />
          </DeviceChain>
        </DeviceChain>
      </AudioTrack>`;
}

function buildLiveSet(projectName: string, tracks: readonly AbletonTrack[]): string {
  const trackMarkup = tracks.map(buildAudioTrack).join('\n      ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<Ableton MajorVersion="5" MinorVersion="11.0_11300" SchemaChangeCount="7" Creator="Stemina">
  <LiveSet>
    ${value('NextPointeeId', 100 + tracks.length * 20)}
    ${value('OverwriteProtectionNumber', 1)}
    <LomId Value="0" />
    <LomIdView Value="0" />
    <Tracks>
      ${trackMarkup}
    </Tracks>
    <MasterTrack>
      <Name>
        <EffectiveName Value="Master" />
        <UserName Value="" />
        <Annotation Value="" />
        <MemorizedFirstClipName Value="" />
      </Name>
      <DeviceChain>
        <Mixer>
          <Tempo>
            <LomId Value="0" />
            ${value('Manual', PROJECT_TEMPO)}
          </Tempo>
          <TimeSignature>
            <LomId Value="0" />
            ${value('Manual', 201)}
          </TimeSignature>
        </Mixer>
        <DeviceChain>
          <Devices />
          <SignalModulations />
        </DeviceChain>
      </DeviceChain>
    </MasterTrack>
    <PreHearTrack>
      <Name>
        <EffectiveName Value="Cue" />
        <UserName Value="" />
        <Annotation Value="" />
        <MemorizedFirstClipName Value="" />
      </Name>
      <DeviceChain>
        <DeviceChain>
          <Devices />
          <SignalModulations />
        </DeviceChain>
      </DeviceChain>
    </PreHearTrack>
    <Scenes />
    <Locators />
    <Transport>
      ${value('PhaseNudgeTempo', PROJECT_TEMPO)}
      ${value('LoopOn', false)}
      ${value('LoopStart', 0)}
      ${value('LoopLength', 4)}
    </Transport>
    <Name Value="${escapeXml(projectName)}" />
  </LiveSet>
</Ableton>
`;
}

/**
 * Create a portable Ableton project archive.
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
      data: gzipSync(strToU8(buildLiveSet(safeProjectName, tracks))),
    };
  }

  return createZip(projectSource(), options);
}
