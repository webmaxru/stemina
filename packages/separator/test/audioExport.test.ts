import { describe, expect, it } from 'vitest';
import { availableFormats, EXPORT_FORMATS } from '../src/encode/audioExport';

describe('export formats', () => {
  it('offers only browser-independent WAV formats', () => {
    expect(EXPORT_FORMATS.map((format) => format.id)).toEqual(['wav16', 'wav32']);
  });

  it('reports both WAV formats as available', async () => {
    await expect(availableFormats(44100, 2)).resolves.toEqual(['wav16', 'wav32']);
  });
});
