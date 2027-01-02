import { popupStorage, type WordDetails } from './popup-storage.js';
import { registerHandlers } from '../shared/message-router.js';
import { ensureOffscreenDocument, requestOffscreen } from '../shared/offscreen-document.js';
import { confusionsOf } from '../shared/statistics-utils.js';
import type { DefinitionResult, HoverSegment, Statistics } from '../shared/types.js';
import { KnownWordsCache, classifyWords } from './known-words.js';

/**
 * The popup has room for a few lookalikes, and the ones the reader has met
 * are the ones they could have mistaken this word for. The dictionary cannot
 * see the record, so the order is settled here.
 */
function withStudiedLookalikesFirst(definition: DefinitionResult, statistics: Statistics): DefinitionResult {
  if (!definition.etymology?.some(entry => entry.lookalikes)) return definition;

  const studied = (character: string): number => (statistics[character] ? 0 : 1);
  return {
    ...definition,
    etymology: definition.etymology.map(entry =>
      entry.lookalikes
        ? { ...entry, lookalikes: [...entry.lookalikes].sort((a, b) => studied(a.character) - studied(b.character)) }
        : entry,
    ),
  };
}

/** The words a lookup reports on: the one matched and its lookalikes. */
function wordsReported(matched: string, definition: DefinitionResult): string[] {
  const lookalikes = definition.etymology?.flatMap(entry => entry.lookalikes ?? []) ?? [];
  return [matched, ...lookalikes.map(lookalike => lookalike.character)];
}

async function lookupInOffscreen(
  word: string,
  options: { segment?: HoverSegment; allowMissing?: boolean } = {},
): Promise<DefinitionResult> {
  const { definition } = await requestOffscreen({
    type: 'dict_lookup',
    word,
    ...(options.segment && { segment: options.segment }),
    ...(options.allowMissing && { allowMissing: true }),
  });
  return definition;
}

export function register(): void {
  const knownWords = new KnownWordsCache(() => popupStorage.read());

  // Start the host that holds the maps as soon as the worker boots, so a
  // hover shortly after idle is not also paying for document creation.
  void ensureOffscreenDocument();

  /**
   * What the dictionary knows about a word at the moment it is studied. The
   * corpus rank is recorded here rather than looked up when a session is built,
   * because the pages that build sessions have no dictionary of their own.
   */
  async function describe(word: string): Promise<WordDetails> {
    try {
      const definition = await lookupInOffscreen(word, { allowMissing: true });
      const rank = definition.frequency?.rank;

      return rank !== undefined ? { rank } : {};
    } catch (error) {
      console.error('[Background] Could not describe tracked word:', error);
      return {};
    }
  }

  registerHandlers({
    /**
     * Showing a definition is not studying it — the popup follows the cursor,
     * so a lookup can be an accident of scrolling past. Statistics are written
     * only once the content script confirms the word was dwelled on.
     */
    lookup_word: async (msg) => {
      const definition = await lookupInOffscreen(msg.word, {
        ...(msg.segment && { segment: msg.segment }),
      });

      if (!msg.withStatus) return { success: true, type: 'lookup_word', definition };

      // Only the words the popup reports on are read, once the lookup has
      // named them. A record that cannot be read costs the popup its Known
      // state, not its definition.
      const matched = definition.word || msg.word;
      const record = await popupStorage.readWords(wordsReported(matched, definition))
        .catch((error: unknown): Statistics => {
          console.error('[Background] Could not read word status:', error);
          return {};
        });
      const status = popupStorage.statusOf(matched, record);
      const confusedWith = confusionsOf(record[matched]);

      return {
        success: true,
        type: 'lookup_word',
        definition: withStudiedLookalikesFirst(definition, record),
        status,
        ...(confusedWith.length > 0 && { confusedWith }),
      };
    },
    lookup_containing: async (msg) => {
      const { containing } = await requestOffscreen({ type: 'dict_containing', word: msg.word });
      return { success: true, type: 'lookup_containing', containing };
    },
    track_word: async (msg) => {
      await popupStorage.updateStatistics(msg.word, {
        ...(await describe(msg.word)),
        ...(msg.context && { context: msg.context }),
        ...(msg.source && { source: msg.source }),
        ...(msg.pin && { pinned: true }),
      });
      return { success: true, type: 'track_word' };
    },
    /**
     * Knowing a word is not studying it, so this records no sighting. Only a
     * word being retired is described: putting one back needs nothing new
     * recorded about it.
     */
    mark_known: async (msg) => {
      await popupStorage.setStatus(msg.word, { suppressed: msg.known }, {
        ...(msg.known && (await describe(msg.word))),
        ...(msg.context && { context: msg.context }),
        ...(msg.source && { source: msg.source }),
      });
      return { success: true, type: 'mark_known' };
    },
    /**
     * The join happens here rather than in the tab: the worker already reads
     * the record for the popup's Known state, and a page is then sent one
     * verdict per word instead of every word the reader has ever met.
     */
    segment_text: async (msg) => {
      const known = knownWords.get();
      const { words: segmented } = await requestOffscreen({ type: 'dict_segment', runs: msg.runs });

      return { success: true, type: 'segment_text', words: classifyWords(msg.runs, segmented, await known) };
    },
  });
}
