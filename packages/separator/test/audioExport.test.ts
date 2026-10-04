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
        {
          name: 'Track - original.wav',
          label: 'Original',
          data: Uint8Array.from([7, 8, 9]),
          sampleRate: 44_100,
          lengthSamples: 88_200,
          original: true,
          muted: true,
        },
      ],
      'Track',
      { tempo: 128 },
    );

    expect(zip.type).toBe('application/zip');
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(Object.keys(files)).toContain('Track/Track.als');
    expect(Object.keys(files)).toContain('Track/Samples/Imported/Track - bass.wav');
    expect(Object.keys(files)).toContain('Track/Samples/Imported/Track - drums.wav');
    expect(Object.keys(files)).toContain('Track/Samples/Imported/Track - original.wav');

    const liveSet = files['Track/Track.als'];
    expect(liveSet?.slice(0, 2)).toEqual(Uint8Array.from([0x1f, 0x8b]));

    const xml = new TextDecoder().decode(gunzipSync(liveSet));
    expect(xml).toContain(
      '<Ableton MajorVersion="5" MinorVersion="12.0_12049" SchemaChangeCount="12" Creator="Ableton Live 12.0.25"',
    );
    expect(xml.length).toBeGreaterThan(50_000);
    expect(xml.match(/<AudioTrack Id="/g)).toHaveLength(3);
    expect(xml.match(/<AudioTrack Id="\d+" SelectedToolPanel="7"/g)).toHaveLength(3);
    expect(xml).toContain('<EffectiveName Value="Bass"');
    expect(xml).toContain('<EffectiveName Value="Drums &amp; percussion"');
    expect(xml).toContain('<EffectiveName Value="Original"');
    expect(xml).toContain('<FreezeSequencer>');
    expect(xml).toContain('<MainTrack>');
    expect(xml).not.toContain('<MasterTrack>');
    // Two stem tracks plus the template's two return tracks.
    expect(xml.match(/<Target Value="AudioOut\/Main"/g)).toHaveLength(5);
    expect(xml.match(/<SampleRef>/g)).toHaveLength(3);
    expect(xml).toContain('<RelativePath Value="Samples/Imported/Track - bass.wav"');
    expect(xml).toContain('<RelativePath Value="Samples/Imported/Track - drums.wav"');
    expect(xml).toContain('<RelativePath Value="Samples/Imported/Track - original.wav"');
    expect(xml.match(/<RelativePathType Value="1"/g)).toHaveLength(3);
    expect(xml.match(/<CurrentStart Value="0"/g)).toHaveLength(3);
    expect(xml.match(/<CurrentEnd Value="4.266666666666667"/g)).toHaveLength(3);
    expect(xml.match(/<DefaultDuration Value="88200"/g)).toHaveLength(3);
    expect(xml.match(/<DefaultSampleRate Value="44100"/g)).toHaveLength(3);
    expect(xml.match(/<IsSongTempoLeader Value="false"/g)).toHaveLength(3);
    expect(xml).toContain('<Manual Value="128"');

    // Live refuses a set whose clips carry elements its schema does not know.
    expect(xml).not.toContain('<SamplesToAutoWarp');
    expect(xml).not.toContain('<SourceHint');
    expect(xml).not.toContain('<IsInKey');

    // Every arrangement track needs one clip slot per scene.
    const scenes = xml.match(/<Scene Id="/g)?.length ?? 0;
    expect(scenes).toBeGreaterThan(0);
    for (const track of xml.match(/<ClipSlotList>[\s\S]*?<\/ClipSlotList>/g) ?? []) {
      expect(track.match(/<ClipSlot Id="/g)).toHaveLength(scenes);
    }

    // Send knobs only balance when the template's return tracks survive.
    const returnTracks = xml.match(/<ReturnTrack Id="/g)?.length ?? 0;
    expect(returnTracks).toBe(2);
    for (const sends of xml.match(/<Sends>[\s\S]*?<\/Sends>/g) ?? []) {
      expect(sends.match(/<TrackSendHolder Id="/g)).toHaveLength(returnTracks);
    }

    const audioTracks = [...xml.matchAll(/<AudioTrack Id="[\s\S]*?<\/AudioTrack>/g)].map(
      (match) => match[0],
    );
    expect(audioTracks.at(-1)).toContain('<EffectiveName Value="Original"');
    expect(audioTracks.at(-1)).toContain('<On>');
    expect(audioTracks.at(-1)).toContain('<Manual Value="false"');

    const pointeeIds = [
      ...xml.matchAll(/<(?:AutomationTarget|[A-Za-z]*ModulationTarget|Pointee) Id="(\d+)"/g),
    ].map((match) => Number(match[1]));
    expect(new Set(pointeeIds).size).toBe(pointeeIds.length);
    const nextPointeeId = Number(xml.match(/<NextPointeeId Value="(\d+)"/)?.[1]);
    expect(nextPointeeId).toBeGreaterThan(Math.max(...pointeeIds));
  });

  it('puts the vocals track first in the arrangement', async () => {
    const zip = await createAbletonProject(
      [
        {
          name: 'T - bass.wav',
          label: 'Bass',
          data: Uint8Array.from([1]),
          sampleRate: 44_100,
          lengthSamples: 4410,
        },
        {
          name: 'T - vocals.wav',
          label: 'Vocals',
          data: Uint8Array.from([2]),
          sampleRate: 44_100,
          lengthSamples: 4410,
        },
        {
          name: 'T - drums.wav',
          label: 'Drums',
          data: Uint8Array.from([3]),
          sampleRate: 44_100,
          lengthSamples: 4410,
        },
      ],
      'T',
    );
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    const xml = new TextDecoder().decode(gunzipSync(files['T/T.als'] as Uint8Array));
    const names = [...xml.matchAll(/<EffectiveName Value="([^"]*)"/g)].map((match) => match[1]);
    expect(names.slice(0, 3)).toEqual(['Vocals', 'Bass', 'Drums']);
  });

  it('refuses to create an Ableton project without audio tracks', async () => {
    await expect(createAbletonProject([], 'Empty')).rejects.toThrow(
      'There are no stems to add to the Ableton project.',
    );
  });
});
