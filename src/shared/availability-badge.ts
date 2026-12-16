import type { DefinitionResult } from './types.js';
import { createElement } from './dom-element.js';

/** The one dictionary a word turned up in, when it did not turn up in both. */
export type LanguageAvailability = 'mandarin' | 'cantonese';

const LABELS: Record<LanguageAvailability, string> = {
  mandarin: 'Mandarin only',
  cantonese: 'Cantonese only',
};

const DESCRIPTIONS: Record<LanguageAvailability, string> = {
  mandarin: 'Only CC-CEDICT has an entry for this word; CC-Canto gives no Cantonese reading for it.',
  cantonese: 'The dictionaries give a Mandarin word to use in its place, or only CC-Canto has an ' +
    'entry for it and the Mandarin subtitle corpus never uses it: it is colloquial Cantonese.',
};

/**
 * Which dictionary alone holds the word, if only one does. A Cantonese entry
 * with no senses is a bare reading — it says how the characters are said, not
 * that the word is Cantonese — so it is not enough to call a word Cantonese
 * only. Nor is CC-CEDICT's silence: it leaves out compounds that mean no more
 * than their characters (很多, 試試), so a word with a SUBTLEX-CH rank is in
 * everyday Mandarin whatever CC-CEDICT says. A word the dictionaries give a
 * Mandarin equivalent for is Cantonese whichever of them holds it (喺 is in
 * CC-CEDICT alone).
 */
export function languageAvailability(definition: DefinitionResult): LanguageAvailability | null {
  const mandarin = definition.mandarin?.entries ?? [];
  const cantonese = definition.cantonese?.entries ?? [];

  if (definition.mandarinEquivalents?.length) return 'cantonese';
  if (mandarin.length > 0 && cantonese.length === 0) return 'mandarin';
  if (
    mandarin.length === 0 &&
    !definition.frequency &&
    cantonese.some(entry => entry.definitions.length > 0)
  ) {
    return 'cantonese';
  }
  return null;
}

/**
 * A chip saying the word belongs to one language's dictionary. A learner of
 * both needs to know that 唔該 will not be understood in Beijing before
 * drilling it, and the empty column alone reads as a gap in the data.
 */
export function createAvailabilityBadge(definition: DefinitionResult): HTMLElement | null {
  const availability = languageAvailability(definition);
  if (!availability) return null;

  return createElement({
    tag: 'span',
    className: `availability-badge availability-badge--${availability}`,
    textContent: LABELS[availability],
    attributes: { title: DESCRIPTIONS[availability] },
  });
}

/**
 * What to say instead in Mandarin, beside the Cantonese-only chip: knowing 冇
 * is Cantonese is half the lesson, and 沒有 is the other half. Each word is
 * drawn in the script the headword is.
 */
export function createMandarinEquivalent(definition: DefinitionResult, headword: string | undefined): HTMLElement | null {
  const equivalents = definition.mandarinEquivalents ?? [];
  if (equivalents.length === 0) return null;

  const script = isSimplified(definition, headword) ? 'simplified' : 'traditional';

  return createElement({
    tag: 'span',
    className: 'mandarin-equivalent',
    children: [
      createElement({ tag: 'span', className: 'mandarin-equivalent-label', textContent: 'In Mandarin' }),
      createElement({
        tag: 'span',
        className: 'mandarin-equivalent-form',
        attributes: { lang: 'zh' },
        textContent: equivalents.map(forms => forms[script]).join(' / '),
      }),
    ],
  });
}

function isSimplified(definition: DefinitionResult, headword: string | undefined): boolean {
  const entries = [...definition.mandarin.entries, ...definition.cantonese.entries];
  return entries.some(entry => entry.simplified === headword)
    && !entries.some(entry => entry.traditional === headword);
}
