import { gunzipSync, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { availableFormats, EXPORT_FORMATS } from '../src/encode/audioExport';
import { abletonProjectFileName, createAbletonProject } from '../src/encode/abletonProject';

describe('export formats', () => {
  it('offers only browser-independent WAV formats', () => {
    expect(EXPORT_FORMATS.map((format) => format.id)).toEqual(['wav16', 'wav32']);
  });

  it('reports both WAV formats as available', async () => {
    await expect(availableFormats(44100, 2)).resolves.toEqual(['wav16', 'wav32']);
  });

  it('names the portable Ableton project archive clearly', () => {
    expect(abletonProjectFileName('Track.wav')).toBe('Track - ableton-project.zip');
  });

  it('packages a gzipped Live set and its stems as a self-contained project', async () => {
    const zip = await createAbletonProject(
      [
        {
          name: 'Track - bass.wav',
          label: 'Bass',
          data: Uint8Array.from([1, 2, 3]),
          sampleRate: 44_100,
          lengthSamples: 88_200,
        },
        {
          name: 'Track - drums.wav',
          label: 'Drums & percussion',
          data: Uint8Array.from([4, 5, 6]),
          sampleRate: 44_100,
          lengthSamples: 88_200,
        },
      ],
      'Track',
    );

    expect(zip.type).toBe('application/zip');
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(Object.keys(files)).toContain('Track/Track.als');
    expect(Object.keys(files)).toContain('Track/Samples/Imported/Track - bass.wav');
    expect(Object.keys(files)).toContain('Track/Samples/Imported/Track - drums.wav');

    const liveSet = files['Track/Track.als'];
    expect(liveSet?.slice(0, 2)).toEqual(Uint8Array.from([0x1f, 0x8b]));

    const xml = new TextDecoder().decode(gunzipSync(liveSet));
    expect(xml).toContain(
      '<Ableton MajorVersion="5" MinorVersion="12.0_12049" SchemaChangeCount="12" Creator="Ableton Live 12.0.25"',
    );
    expect(xml.length).toBeGreaterThan(50_000);
    expect(xml.match(/<AudioTrack Id="/g)).toHaveLength(2);
    expect(xml.match(/<AudioTrack Id="\d+" SelectedToolPanel="7"/g)).toHaveLength(2);
    expect(xml).toContain('<EffectiveName Value="Bass"');
    expect(xml).toContain('<EffectiveName Value="Drums &amp; percussion"');
    expect(xml).toContain('<FreezeSequencer>');
    expect(xml).toContain('<MainTrack>');
    expect(xml).not.toContain('<MasterTrack>');
    expect(xml.match(/<Target Value="AudioOut\/Main"/g)).toHaveLength(2);
    expect(xml).not.toContain('<TrackSendHolder');
    expect(xml.match(/<SampleRef>/g)).toHaveLength(2);
    expect(xml).toContain('<RelativePath Value="Samples/Imported/Track - bass.wav"');
    expect(xml).toContain('<RelativePath Value="Samples/Imported/Track - drums.wav"');
    expect(xml.match(/<CurrentStart Value="0"/g)).toHaveLength(2);
    expect(xml.match(/<CurrentEnd Value="4"/g)).toHaveLength(2);
    expect(xml.match(/<DefaultDuration Value="88200"/g)).toHaveLength(2);
    expect(xml.match(/<DefaultSampleRate Value="44100"/g)).toHaveLength(2);
    expect(xml.match(/<SamplesToAutoWarp Value="1"/g)).toHaveLength(2);
    expect(xml.match(/<IsSongTempoLeader Value="false"/g)).toHaveLength(2);

    const pointeeIds = [
      ...xml.matchAll(/<(?:AutomationTarget|[A-Za-z]*ModulationTarget|Pointee) Id="(\d+)"/g),
    ].map((match) => Number(match[1]));
    expect(new Set(pointeeIds).size).toBe(pointeeIds.length);
    const nextPointeeId = Number(xml.match(/<NextPointeeId Value="(\d+)"/)?.[1]);
    expect(nextPointeeId).toBeGreaterThan(Math.max(...pointeeIds));
  });

  it('refuses to create an Ableton project without audio tracks', async () => {
    await expect(createAbletonProject([], 'Empty')).rejects.toThrow(
      'There are no stems to add to the Ableton project.',
    );
  });
});
