import { describe, it, expect, vi, beforeAll } from 'vitest';
import {
  initDictionaries,
  isDefinitionValid,
  hasValidDefinition,
  lookupWordInDictionaries,
  findWordCoveringOffset,
  lookupWordAt,
  lookupEtymology,
  findConfusables,
  findContaining,
  searchDictionary,
} from '../dictionary.js';
import { withLongestFrom } from '../../../build-tools/processors/utils.js';
import type { DictionaryEntry, DefinitionResult } from '../../shared/types.js';

const mockMandarin = withLongestFrom({
  rows: [
    ['好', '好', 'hao3', ['good', 'well']],
    ['好', '好', 'hao4', ['to be fond of']],
    ['字', '字', 'zi4', ['letter', 'symbol', 'character']],
    ['好字', '好字', 'hao3 zi4', ['good handwriting']],
    ['廣東話', '广东话', 'Guang3dong1 hua4', ['Cantonese (dialect)', '(Cantonese) Cantonese']],
    ['女', '女', 'nu:3', ['female', 'woman', 'daughter']],
    ['子', '子', 'zi3', ['son', 'child', 'seed', 'egg']],
    ['東', '东', 'dong1', ['east', 'host']],
    ['仔', '仔', 'zai3', ['variant of 崽[zai3]', '(dialect) (bound form) young man']],
    ['喺', '喺', 'xi3', ['to be at, in or on (Cantonese)', 'Mandarin equivalent: 在[zai4]']],
    ['在', '在', 'zai4', ['to exist', 'to be at']],
    ['他', '他', 'ta1', ['he or him']],
    ['人民', '人民', 'ren2 min2', ['the people']],
    ['中華人民共和國', '中华人民共和国', 'Zhong1 hua2 Ren2 min2 Gong4 he2 guo2', ["People's Republic of China"]],
  ],
  index: {
    '好': [0, 1],
    '字': 2,
    '好字': 3,
    '廣東話': 4,
    '广东话': 4,
    '女': 5,
    '子': 6,
    '東': 7,
    '东': 7,
    '仔': 8,
    '喺': 9,
    '在': 10,
    '他': 11,
    '人民': 12,
    '中華人民共和國': 13,
    '中华人民共和国': 13,
  },
});

const mockCantonese = withLongestFrom({
  rows: [
    ['好', '好', 'hou2', ['good', 'well']],
    ['字', '字', 'zi6', ['character', 'letter']],
    ['佢', '佢', 'keoi5', ['he ', ' she ', ' it (Cantonese)', 'Mandarin equivalent: 他tā [他]']],
  ],
  index: {
    '好': 0,
    '字': 1,
    '佢': 2,
  },
});

const mockEtymology = {
  '好': { character: '好', decomposition: '⿰女子', radical: '女', etymologyType: 'ideographic', hint: 'woman with child' },
  '字': { character: '字', decomposition: '⿱宀子', radical: '宀', etymologyType: 'pictophonetic', semantic: '宀', phonetic: '子' },
  '女': { character: '女', decomposition: '女', radical: '女', etymologyType: 'pictographic', hint: 'a woman with folded hands' },
  '仔': { character: '仔', decomposition: '⿰亻子', radical: '亻', definition: 'small thing, child; young animal', etymologyType: 'ideographic' },
};

// Ranks from the real SUBTLEX-CH build; 廣東話 is genuinely outside the cap.
const mockFrequency = {
  '好': 10,
  '字': 1207,
  '仔': 3238,
  '广东话': 18450,
};

vi.stubGlobal('fetch', vi.fn((url: string) => {
  let data: unknown;
  if (url.includes('mandarin')) data = mockMandarin;
  else if (url.includes('cantonese')) data = mockCantonese;
  else if (url.includes('etymology')) data = mockEtymology;
  else if (url.includes('frequency')) data = mockFrequency;
  return Promise.resolve({ json: () => Promise.resolve(data) });
}));

beforeAll(async () => {
  await initDictionaries();
});

const makeEntry = (romanisation: string, definitions: string[]): DictionaryEntry => ({
  traditional: '字',
  simplified: '字',
  romanisation,
  definitions,
});

describe('isDefinitionValid', () => {
  it('returns false for an empty entry list', () => {
    expect(isDefinitionValid([])).toBe(false);
  });

  it('returns false when all definitions are empty strings', () => {
    expect(isDefinitionValid([makeEntry('pin1', ['', '   '])])).toBe(false);
  });

  it('returns true when at least one definition is non-empty', () => {
    expect(isDefinitionValid([makeEntry('pin1', ['to spell'])])).toBe(true);
  });

  it('returns true when one entry has a valid definition among multiple empty ones', () => {
    expect(isDefinitionValid([makeEntry('pin1', ['']), makeEntry('pin3', ['spelling'])])).toBe(true);
  });
});

describe('hasValidDefinition', () => {
  const empty: DefinitionResult = {
    word: 'test',
    mandarin: { entries: [] },
    cantonese: { entries: [] },
  };

  it('returns false when both mandarin and cantonese are empty', () => {
    expect(hasValidDefinition(empty)).toBe(false);
  });

  it('returns true when mandarin has valid entries', () => {
    const result: DefinitionResult = {
      ...empty,
      mandarin: { entries: [makeEntry('pin1', ['to spell'])] },
    };
    expect(hasValidDefinition(result)).toBe(true);
  });

  it('returns true when cantonese has valid entries', () => {
    const result: DefinitionResult = {
      ...empty,
      cantonese: { entries: [makeEntry('ping3', ['to spell'])] },
    };
    expect(hasValidDefinition(result)).toBe(true);
  });
});

describe('lookupWordInDictionaries', () => {
  it('returns mandarin and cantonese entries for a known word', () => {
    const result = lookupWordInDictionaries('好');
    expect(result.word).toBe('好');
    expect(result.mandarin.entries.length).toBeGreaterThan(0);
    expect(result.cantonese.entries.length).toBeGreaterThan(0);
  });

  it('returns multiple mandarin entries for words with multiple readings', () => {
    const result = lookupWordInDictionaries('好');
    expect(result.mandarin.entries.length).toBe(2);
    expect(result.mandarin.entries[0]!.romanisation).toBe('hao3');
    expect(result.mandarin.entries[1]!.romanisation).toBe('hao4');
  });

  it('filters out Cantonese-marked definitions from mandarin entries', () => {
    const result = lookupWordInDictionaries('廣東話');
    const defs = result.mandarin.entries.flatMap(e => e.definitions);
    expect(defs.every(d => !d.toLowerCase().includes('(cantonese)'))).toBe(true);
  });

  it('names the Mandarin equivalent of a Cantonese word from either dictionary', () => {
    expect(lookupWordInDictionaries('喺').mandarinEquivalents).toEqual([{ traditional: '在', simplified: '在' }]);
    expect(lookupWordInDictionaries('佢').mandarinEquivalents).toEqual([{ traditional: '他', simplified: '他' }]);
    expect(lookupWordInDictionaries('好').mandarinEquivalents).toBeUndefined();
  });

  it('keeps the senses of a Cantonese word CC-Canto does not define, without the equivalent note', () => {
    const defs = lookupWordInDictionaries('喺').mandarin.entries.flatMap(e => e.definitions);
    expect(defs).toEqual(['to be at, in or on (Cantonese)']);
  });

  it('does not filter cantonese entries', () => {
    const result = lookupWordInDictionaries('字');
    expect(result.cantonese.entries.length).toBeGreaterThan(0);
  });

  it('returns empty entries for an unknown word', () => {
    const result = lookupWordInDictionaries('囧');
    expect(result.mandarin.entries).toEqual([]);
    expect(result.cantonese.entries).toEqual([]);
  });

  it('attaches etymology when characters are in the etymology dictionary', () => {
    const result = lookupWordInDictionaries('好');
    expect(result.etymology).toBeDefined();
    expect(result.etymology![0]!.character).toBe('好');
  });

  it('omits etymology when no characters are found', () => {
    const result = lookupWordInDictionaries('囧');
    expect(result.etymology).toBeUndefined();
  });

  it('marks the characters of a compound that have an entry of their own', () => {
    const result = lookupWordInDictionaries('好字');
    expect(result.charactersWithEntries).toEqual(['好', '字']);
  });

  it('leaves out characters the dictionaries have no entry for', () => {
    const result = lookupWordInDictionaries('廣東話');
    expect(result.charactersWithEntries).toEqual(['東']);
  });

  it('marks no characters on a single-character word', () => {
    const result = lookupWordInDictionaries('好');
    expect(result.charactersWithEntries).toBeUndefined();
  });
});

describe('lookupEtymology', () => {
  it('returns etymology for known characters', () => {
    const result = lookupEtymology('好字');
    expect(result.length).toBe(2);
    expect(result[0]!.character).toBe('好');
    expect(result[1]!.character).toBe('字');
  });

  it('skips unknown characters', () => {
    const result = lookupEtymology('好囧');
    expect(result.length).toBe(1);
    expect(result[0]!.character).toBe('好');
  });

  it('still answers correctly once the cache has turned over', () => {
    // The keys are whatever gets hovered, so the cache is capped; a word
    // pushed out has to be rebuilt rather than come back wrong or empty.
    for (let i = 0; i < 2100; i++) lookupEtymology(`好${i}`);

    const result = lookupEtymology('好字');
    expect(result.map(entry => entry.character)).toEqual(['好', '字']);
  });

  it('returns empty array when no characters are found', () => {
    expect(lookupEtymology('囧')).toEqual([]);
  });

  it('marks the components the dictionaries hold an entry for', () => {
    expect(lookupEtymology('好')[0]!.componentsWithEntries).toEqual(['女', '子']);
  });

  it('leaves out a component the dictionaries know nothing about', () => {
    // 宀 is a radical the dictionaries have no entry for; 子 is a word.
    expect(lookupEtymology('字')[0]!.componentsWithEntries).toEqual(['子']);
  });

  it('does not mark a character as a component of itself', () => {
    expect(lookupEtymology('女')[0]!.componentsWithEntries).toBeUndefined();
  });

  it('names the common characters that differ by one part', () => {
    expect(lookupEtymology('好')[0]!.lookalikes).toEqual([
      { character: '仔', definition: 'small thing, child; young animal', ownPart: '女', otherPart: '亻' },
    ]);
  });
});


describe('findConfusables', () => {
  it('pairs words through characters that differ by one part', () => {
    expect(findConfusables(['好', '仔', '字', '好字'])).toEqual({
      好: ['仔'],
      仔: ['好', '好字'],
      好字: ['仔'],
    });
  });

  it('leaves out words with no lookalike among the others', () => {
    expect(findConfusables(['好', '字'])).toEqual({});
  });
});

describe('lookupFrequency', () => {
  it('bands a very common word as core vocabulary', () => {
    expect(lookupWordAt('好').frequency).toEqual({ rank: 10, band: 'core' });
  });

  it('bands a mid-frequency word by its rank', () => {
    expect(lookupWordAt('字').frequency).toEqual({ rank: 1207, band: 'common' });
  });

  it('finds a traditional word through its simplified counterpart', () => {
    // 廣東話 is not in the corpus under its traditional form; 广东话 is.
    expect(lookupWordAt('廣東話').frequency).toEqual({ rank: 18450, band: 'uncommon' });
  });

  it('finds the same entry under the simplified form', () => {
    expect(lookupWordAt('广东话').word).toBe('广东话');
    expect(lookupWordAt('广东话').mandarin.entries[0]!.traditional).toBe('廣東話');
  });

  it('omits frequency for a word rarer than the corpus cap', () => {
    expect(lookupWordAt('好字').frequency).toBeUndefined();
  });
});

describe('findWordCoveringOffset', () => {
  it('extends backwards past the cursor to the longest word', () => {
    // Hovering 字 alone would match 字; the compound covering it wins.
    expect(findWordCoveringOffset('好字', 1)!.matchedWord).toBe('好字');
  });

  it('still matches when the cursor is on the first character', () => {
    expect(findWordCoveringOffset('好字', 0)!.matchedWord).toBe('好字');
  });

  it('finds a compound embedded in a longer run', () => {
    expect(findWordCoveringOffset('囧好字囧', 2)!.matchedWord).toBe('好字');
  });

  it('falls back to the single character when no compound covers it', () => {
    expect(findWordCoveringOffset('字囧', 0)!.matchedWord).toBe('字');
  });

  it('returns null when nothing in range is a word', () => {
    expect(findWordCoveringOffset('囧', 0)).toBeNull();
  });

  it('rejects an offset outside the run', () => {
    expect(findWordCoveringOffset('好字', 5)).toBeNull();
    expect(findWordCoveringOffset('好字', -1)).toBeNull();
  });

  it('reports the matched word on the definition', () => {
    expect(findWordCoveringOffset('好字', 1)!.definition.word).toBe('好字');
  });

  // Enrichment is skipped for the candidates the scan rejects, so the one it
  // settles on has to be enriched on the way out.
  it('carries the character breakdown on the candidate it settles on', () => {
    expect(findWordCoveringOffset('囧好字囧', 2)!.definition.etymology).toBeDefined();
  });

  it('carries the corpus rank on the candidate it settles on', () => {
    expect(findWordCoveringOffset('囧好囧', 1)!.definition.frequency).toEqual({
      rank: 10,
      band: 'core',
    });
  });
});

describe('lookupWordAt', () => {
  it('returns the word covering the hovered character and where it sits', () => {
    const definition = lookupWordAt('囧好字', 2);
    expect(definition.word).toBe('好字');
    expect(definition.span).toEqual({ start: 1, end: 3 });
  });

  it('finds a word of more than four characters from the middle of it', () => {
    const definition = lookupWordAt('在中華人民共和國', 4);
    expect(definition.word).toBe('中華人民共和國');
    expect(definition.span).toEqual({ start: 1, end: 8 });
  });

  it('throws when no word covers the offset', () => {
    expect(() => lookupWordAt('囧', 0)).toThrow();
  });

  it('defaults to the longest word the run starts with', () => {
    expect(lookupWordAt('好字囧').word).toBe('好字');
    expect(lookupWordAt('好囧').word).toBe('好');
  });

  it('counts a leading astral character as one character', () => {
    // Outside the BMP, so a UTF-16 scan would split it and match nothing.
    expect(() => lookupWordAt('𠮷好字')).toThrow();
  });
});

describe('searchDictionary', () => {
  it('gives each match every reading and a gloss from both dictionaries', () => {
    expect(searchDictionary('good')[0]).toEqual({
      word: '好',
      traditional: '好',
      simplified: '好',
      rank: 10,
      pinyin: ['hao3', 'hao4'],
      jyutping: ['hou2'],
      gloss: 'good; well; to be fond of',
    });
  });
});

describe('findContaining', () => {
  it('glosses each word and character it lists', () => {
    const { words, characters } = findContaining('字');
    expect(words.map(({ written, gloss }) => [written, gloss])).toEqual([['好字', 'good handwriting']]);
    expect(characters).toEqual([]);

    expect(findContaining('女').characters.map(({ written, gloss }) => [written, gloss]))
      .toEqual([['好', 'good; well; to be fond of']]);
  });
});
