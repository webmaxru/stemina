/**
 * The built-in sample, so a first-time visitor can hear what Stemina does
 * without having a song file to hand.
 *
 * A 15-second excerpt (0:24–0:39) of "Start Again" by Alex Beroza, which uses
 * "The Swing State" by Subliminal and "Give it Up" by Madam Snowflake.
 * Licensed CC BY 3.0 on ccMixter; the excerpt was trimmed and faded.
 */
export const SAMPLE_TRACK = {
  url: '/samples/start-again-alex-beroza-excerpt.mp3',
  fileName: 'Start Again (sample).mp3',
  title: 'Start Again',
  artist: 'Alex Beroza',
  sourceUrl: 'https://ccmixter.org/files/AlexBeroza/31670',
  license: 'CC BY 3.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
  seconds: 15,
} as const;

/** Fetch the sample and wrap it as a File, the same shape a drop produces. */
export async function loadSampleFile(fetchImpl: typeof fetch = fetch): Promise<File> {
  const response = await fetchImpl(SAMPLE_TRACK.url);
  if (!response.ok) {
    throw new Error(`The sample track could not be loaded (${response.status}).`);
  }
  const blob = await response.blob();
  return new File([blob], SAMPLE_TRACK.fileName, { type: blob.type || 'audio/mpeg' });
}
