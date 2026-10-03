import type { StemId } from '@stemina/separator';

/**
 * What each stem is, in the order the model emits it.
 *
 * The colours run low to high through the spectrum — violet for bass, orchid
 * for piano — so the legend reads as a frequency axis rather than an arbitrary
 * set of swatches. Luminance varies as well as hue, so the lanes stay
 * distinguishable without relying on colour perception alone.
 *
 * This array is the *display* order and is deliberately not the model's output
 * order (`bass, drums, other, vocals, guitar, piano`, which the export is fixed
 * to). Vocals lead because that is the stem people reach for first.
 */

export interface StemDescriptor {
  readonly id: StemId;
  readonly label: string;
  readonly hint: string;
  readonly colorVar: string;
}

export const STEMS: readonly StemDescriptor[] = [
  {
    id: 'vocals',
    label: 'Vocals',
    hint: 'Lead and backing voices',
    colorVar: 'var(--stem-vocals)',
  },
  { id: 'bass', label: 'Bass', hint: 'Bass guitar and synth bass', colorVar: 'var(--stem-bass)' },
  {
    id: 'drums',
    label: 'Drums',
    hint: 'Kit, percussion and programmed drums',
    colorVar: 'var(--stem-drums)',
  },
  {
    id: 'guitar',
    label: 'Guitar',
    hint: 'Electric and acoustic guitar',
    colorVar: 'var(--stem-guitar)',
  },
  { id: 'piano', label: 'Piano', hint: 'Piano and keys', colorVar: 'var(--stem-piano)' },
  {
    id: 'other',
    label: 'Other',
    hint: 'Everything the model could not place',
    colorVar: 'var(--stem-other)',
  },
];

const BY_ID = new Map(STEMS.map((stem) => [stem.id, stem]));

export function describeStem(id: StemId): StemDescriptor {
  const found = BY_ID.get(id);
  if (!found) throw new Error(`Unknown stem "${id}".`);
  return found;
}

const DISPLAY_RANK = new Map(STEMS.map((stem, index) => [stem.id, index]));

/**
 * Sort anything keyed by stem id into display order without touching the
 * original array. Engine order is load-bearing — `StemResult.index` is
 * positional within the sink — so reordering is presentation only, and the
 * objects keep their own `index`.
 */
export function orderForDisplay<T extends { readonly id: StemId }>(items: readonly T[]): T[] {
  return [...items].sort(
    (a, b) =>
      (DISPLAY_RANK.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
      (DISPLAY_RANK.get(b.id) ?? Number.MAX_SAFE_INTEGER),
  );
}

/** Resolved RGB values, for canvas drawing where CSS variables cannot reach. */
export const STEM_RGB: Record<StemId, [number, number, number]> = {
  bass: [110, 91, 255],
  drums: [255, 61, 110],
  other: [63, 168, 189],
  vocals: [255, 194, 68],
  guitar: [127, 212, 76],
  piano: [224, 123, 255],
};
