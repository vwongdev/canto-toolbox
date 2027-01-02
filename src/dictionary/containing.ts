import type { CompactDictionary, ContainingForms, EtymologyDictionary } from '../shared/types.js';
import { parseComponents } from '../shared/decomposition.js';

interface Ranked extends ContainingForms {
  rank: number;
}

const UNRANKED = Number.MAX_SAFE_INTEGER;

function byRank(a: Ranked, b: Ranked): number {
  return a.rank - b.rank || a.traditional.length - b.traditional.length;
}

function formsOf({ traditional, simplified, written }: Ranked): ContainingForms {
  return { traditional, simplified, written };
}

/**
 * The longer words that hold `word`, commonest first, then the ones the corpus
 * does not rank, shortest first. Rows are scanned on every call, which only a
 * reader who asks for the list waits on; an index would cost the first hover.
 */
export function findWordsContaining(
  word: string,
  dicts: CompactDictionary[],
  rankOf: (traditional: string, simplified: string) => number | undefined,
  canLookUp: (word: string) => boolean,
  limit: number,
): ContainingForms[] {
  const candidates: Ranked[] = [];

  for (const { rows } of dicts) {
    for (const [traditional, simplified] of rows) {
      if (traditional.length <= word.length) continue;

      const written = traditional.includes(word) ? traditional : simplified;
      if (!written.includes(word)) continue;

      candidates.push({ traditional, simplified, written, rank: rankOf(traditional, simplified) ?? UNRANKED });
    }
  }
  candidates.sort(byRank);

  // 裡面 and 裏面 are one word to a reader, so a form already taken in either
  // script rules the next out.
  const taken = new Set<string>();
  const found: ContainingForms[] = [];
  for (const candidate of candidates) {
    if (found.length === limit) break;
    if (taken.has(candidate.traditional) || taken.has(candidate.simplified)) continue;
    if (!canLookUp(candidate.written)) continue;

    taken.add(candidate.traditional).add(candidate.simplified);
    found.push(formsOf(candidate));
  }
  return found;
}

/** What the dictionaries say of a character: its corpus rank, and its forms in the other script. */
export interface CharacterFacts {
  rank: number | undefined;
  script: 'traditional' | 'simplified' | 'both';
  variants: Set<string>;
}

/**
 * The ranked characters whose breakdown shows `component`, commonest first.
 * A character and its simplified form that both hold it (請 and 请 for 青)
 * are listed once.
 */
export function findCharactersContaining(
  component: string,
  etymology: EtymologyDictionary,
  factsOf: (character: string) => CharacterFacts,
  limit: number,
): ContainingForms[] {
  const own = factsOf(component).variants;
  const holders = new Map<string, CharacterFacts & { rank: number }>();

  for (const { character, decomposition, semantic, phonetic } of Object.values(etymology)) {
    const holds = semantic === component || phonetic === component
      || parseComponents(decomposition).includes(component);
    if (!holds || character === component || own.has(character)) continue;

    const { rank, ...facts } = factsOf(character);
    if (rank !== undefined) holders.set(character, { ...facts, rank });
  }

  return [...holders]
    .filter(([, { script, variants }]) =>
      script !== 'simplified' || ![...variants].some(variant => holders.has(variant)))
    .map(([character, { rank, script, variants }]): Ranked => {
      const [variant = character] = variants;
      return {
        traditional: script === 'simplified' ? variant : character,
        simplified: script === 'traditional' ? variant : character,
        written: character,
        rank,
      };
    })
    .sort(byRank)
    .slice(0, limit)
    .map(formsOf);
}
