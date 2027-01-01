import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { MAX_WORD_LENGTH } from '../../src/dictionary/dictionary.js';
import type {
  CompactDictionary,
  CompactDictionaryEntry,
  Dictionary,
  DictionaryEntry,
} from '../../src/shared/types.js';

export function getRootDir(): string {
  const __dirname = dirname(fileURLToPath(import.meta.url));
  // When compiled: build-tools/dist/build-tools/processors -> go up 4 levels
  // When source: build-tools/processors -> go up 2 levels
  return join(__dirname, __dirname.includes('dist') ? '../../../../' : '../..');
}

function isDuplicate(existing: DictionaryEntry, newEntry: DictionaryEntry): boolean {
  return existing.traditional === newEntry.traditional && 
         existing.simplified === newEntry.simplified && 
         existing.romanisation === newEntry.romanisation;
}

/**
 * A source can split one reading across several lines (CC-Canto lists 呢排 on
 * two), so a repeated reading adds its senses to the entry already kept.
 */
function addEntryToDict(dict: Dictionary, key: string, entry: DictionaryEntry): void {
  if (!dict[key]) dict[key] = [];
  const existing = dict[key].find(e => isDuplicate(e, entry));
  if (!existing) {
    dict[key].push(entry);
    return;
  }
  for (const definition of entry.definitions) {
    if (!existing.definitions.includes(definition)) existing.definitions.push(definition);
  }
}

export function addDictionaryEntry(dict: Dictionary, entry: DictionaryEntry): void {
  if (entry.simplified) {
    addEntryToDict(dict, entry.simplified, entry);
  }
  if (entry.traditional && entry.traditional !== entry.simplified) {
    addEntryToDict(dict, entry.traditional, entry);
  }
}

function entryId(entry: DictionaryEntry): string {
  return `${entry.traditional}\0${entry.simplified}\0${entry.romanisation}`;
}

function addIndex(
  index: CompactDictionary['index'],
  word: string,
  row: number,
): void {
  const existing = index[word];
  if (existing === undefined) {
    index[word] = row;
    return;
  }
  if (typeof existing === 'number') {
    if (existing !== row) index[word] = [existing, row];
    return;
  }
  if (!existing.includes(row)) existing.push(row);
}

/** Words past `MAX_WORD_LENGTH` are left out, since no lookup reaches them. */
export function withLongestFrom(dict: Omit<CompactDictionary, 'longestFrom'>): CompactDictionary {
  const longestFrom: CompactDictionary['longestFrom'] = {};
  for (const word of Object.keys(dict.index)) {
    const characters = [...word];
    const first = characters[0];
    if (first === undefined || characters.length > MAX_WORD_LENGTH) continue;
    longestFrom[first] = Math.max(longestFrom[first] ?? 0, characters.length);
  }
  return { ...dict, longestFrom };
}

/**
 * Collapse a dual-keyed dictionary so each unique entry is stored once.
 * Both script forms still resolve: they share a row index rather than a
 * copied object. Walks keys in sorted order so repeated builds stay
 * byte-identical.
 */
export function compactDictionary(dict: Dictionary): CompactDictionary {
  const rows: CompactDictionaryEntry[] = [];
  const rowId = new Map<string, number>();
  const index: CompactDictionary['index'] = {};

  const byKey = Object.entries(dict).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [word, entries] of byKey) {
    for (const entry of entries) {
      const id = entryId(entry);
      let idx = rowId.get(id);
      if (idx === undefined) {
        idx = rows.length;
        rows.push([entry.traditional, entry.simplified, entry.romanisation, entry.definitions]);
        rowId.set(id, idx);
      }
      addIndex(index, word, idx);
    }
  }

  return withLongestFrom({ rows, index });
}
