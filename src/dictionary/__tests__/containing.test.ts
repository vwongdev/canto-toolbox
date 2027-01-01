import { describe, it, expect } from 'vitest';
import { findCharactersContaining, findWordsContaining, type CharacterFacts } from '../containing.js';
import type { CompactDictionary, EtymologyDictionary } from '../../shared/types.js';

function dict(...words: [traditional: string, simplified: string][]): CompactDictionary {
  return { rows: words.map(([t, s]) => [t, s, '', ['sense']]), index: {}, longestFrom: {} };
}

const same = (word: string) => ({ traditional: word, simplified: word, written: word });

describe('findWordsContaining', () => {
  const ranks: Record<string, number> = { 大学: 2, 学校: 1, 里面: 5 };
  const find = (word: string, dicts: CompactDictionary[], canLookUp = (_: string) => true, limit = 8) =>
    findWordsContaining(word, dicts, (_, simplified) => ranks[simplified], canLookUp, limit);

  const school = dict(['學', '学'], ['學而時習', '学而时习'], ['學者', '学者'], ['大學', '大学'], ['學校', '学校']);

  it('leads with the commonest, then the shortest unranked, and leaves out the word itself', () => {
    expect(find('學', [school]).map(w => w.written)).toEqual(['學校', '大學', '學者', '學而時習']);
  });

  it('reports the form that holds a simplified word', () => {
    expect(find('学', [school], undefined, 1)).toEqual([{ traditional: '學校', simplified: '学校', written: '学校' }]);
  });

  it('lists a word once across dictionaries and variant forms', () => {
    expect(find('面', [dict(['裡面', '里面'], ['裏面', '里面']), dict(['裡面', '里面'])])).toHaveLength(1);
  });

  it('fills the limit past words that cannot be looked up', () => {
    expect(find('學', [school], word => word !== '學校', 1).map(w => w.written)).toEqual(['大學']);
  });
});

describe('findCharactersContaining', () => {
  const entry = (character: string, decomposition: string, phonetic?: string) =>
    ({ character, decomposition, radical: '', ...(phonetic && { phonetic }) });
  const etymology: EtymologyDictionary = {
    青: entry('青', '⿱龶月'),
    請: entry('請', '⿰言青'),
    请: entry('请', '⿰讠青'),
    情: entry('情', '⿰忄青'),
    靛: entry('靛', '⿰青定'),
    從: entry('從', '⿰彳从'),
    从: entry('从', '⿰人人'),
    徒: entry('徒', '⿰彳走', '从'),
  };
  const facts: Record<string, CharacterFacts> = {
    請: { rank: 1, script: 'traditional', variants: new Set(['请']) },
    请: { rank: 1, script: 'simplified', variants: new Set(['請']) },
    情: { rank: 2, script: 'both', variants: new Set() },
    從: { rank: 3, script: 'traditional', variants: new Set(['从']) },
    从: { rank: 3, script: 'simplified', variants: new Set(['從']) },
    徒: { rank: 4, script: 'both', variants: new Set() },
  };
  const find = (component: string) => findCharactersContaining(
    component,
    etymology,
    character => facts[character] ?? { rank: undefined, script: 'both', variants: new Set() },
    8,
  );

  it('lists ranked characters, pairing the two scripts of one', () => {
    expect(find('青')).toEqual([{ traditional: '請', simplified: '请', written: '請' }, same('情')]);
  });

  it('keeps a simplified character whose traditional form lacks the component', () => {
    expect(find('讠')).toEqual([{ traditional: '請', simplified: '请', written: '请' }]);
  });

  it("leaves out the component's own other form and finds one named only as the sound", () => {
    expect(find('从')).toEqual([same('徒')]);
  });
});
