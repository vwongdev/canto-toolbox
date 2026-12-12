import { addDictionaryEntry } from './utils.js';
import type { Dictionary, DictionaryEntry } from '../../src/shared/types.js';

/**
 * Senses are separated by a bare `/`. CC-Canto also writes `/` with a space
 * beside it inside one sense ("surprise / agreement", "his/ her"), and that
 * one is text.
 */
const SENSE_SEPARATOR = /(?<! )\/(?! )/;

/** CC-Canto's tag for a Cantonese sense, which says nothing in a Cantonese dictionary. */
const CANTONESE_TAG = /\(Cant\.\)/g;

/** A closing full stop, kept after an ellipsis or an abbreviation such as "etc." or "sb.". */
const TRAILING_FULL_STOP = /(?<![.\s])(?<!\b(?:etc|sb|sth|lit|fig|abbr|esp|approx|Co|Ltd|Inc|St|Dr|Mr|Mrs|Ms|Jr|vs|no))\.$/;

function cleanSense(sense: string): string {
  return sense
    .replace(CANTONESE_TAG, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(TRAILING_FULL_STOP, '');
}

function parseDefinitions(definitionsStr: string): string[] {
  const senses = definitionsStr.split(SENSE_SEPARATOR).map(cleanSense).filter(d => d.length > 0);
  return [...new Set(senses)];
}

function createEntry(traditional: string, simplified: string, pinyin: string, jyutping: string, definitions: string[]): DictionaryEntry {
  return {
    traditional,
    simplified,
    romanisation: jyutping || pinyin || '',
    definitions,
  };
}

export function parseCedictFormat(text: string): Dictionary {
  const dict: Dictionary = {};
  
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#') || !line.trim()) continue;
    
    let entry: DictionaryEntry | null = null;
    
    const match1 = line.match(/^(\S+)\s+(\S+)\s+\[([^\]]*)\]\s+\{([^}]+)\}\s+\/(.+)\//);
    if (match1) {
      entry = createEntry(match1[1]!, match1[2]!, match1[3]!, match1[4]!, parseDefinitions(match1[5]!));
    } else {
      const match2 = line.match(/^(\S+)\s+(\S+)\s+\[([^\]]*)\]\s+\/(.+)\//);
      if (match2) {
        entry = createEntry(match2[1]!, match2[2]!, match2[3]!, '', parseDefinitions(match2[4]!));
      } else {
        const match3 = line.match(/^(\S+)\s+(\S+)\s+\[([^\]]*)\]\s+\{([^}]+)\}$/);
        if (match3) {
          entry = createEntry(match3[1]!, match3[2]!, match3[3]!, match3[4]!, []);
        }
      }
    }
    
    if (entry) addDictionaryEntry(dict, entry);
  }
  
  return dict;
}
