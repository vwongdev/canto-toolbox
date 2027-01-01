import { isKnown } from '../shared/statistics-utils.js';
import { storedWord } from '../shared/stored-word.js';
import type { PageWord, SegmentedWord, Statistics } from '../shared/types.js';

/** The words the reader knows, by the rule the stats page's coverage uses. */
export function knownWordsIn(statistics: Statistics, now: Date = new Date()): Set<string> {
  const known = new Set<string>();
  for (const [word, stat] of Object.entries(statistics)) {
    if (isKnown(stat, now)) known.add(word);
  }
  return known;
}

/**
 * The dictionary's words joined with the reader's record. A word is known in
 * whichever script it was learnt in. Names are dropped: whether a reader has
 * met a character's name says nothing about the level of the text.
 */
export function classifyWords(
  runs: readonly string[],
  segmented: readonly SegmentedWord[][],
  known: ReadonlySet<string>,
): PageWord[][] {
  return runs.map((run, i) =>
    (segmented[i] ?? [])
      .filter(word => !word.name)
      .map(({ start, end, variants }) => ({
        start,
        end,
        ...(variants && { variants }),
        knownAs: [run.slice(start, end), ...(variants ?? [])].filter(form => known.has(form)),
      })),
  );
}

/**
 * The words a storage change moved into or out of being known, and which way.
 * Nearly every write is a sighting — a count going up — which leaves every
 * verdict as it was, so both the worker's cache and the page's marks ignore
 * those and wait for a review, a retirement or a word being put back.
 */
export function knownFlips(changes: Record<string, chrome.storage.StorageChange>): Map<string, boolean> {
  const now = new Date();
  const flips = new Map<string, boolean>();

  for (const [key, change] of Object.entries(changes)) {
    const before = storedWord(key, change.oldValue);
    const after = storedWord(key, change.newValue);

    const knownBefore = before ? isKnown(before[1], now) : false;
    const knownAfter = after ? isKnown(after[1], now) : false;
    if (knownBefore !== knownAfter) flips.set((after ?? before)![0], knownAfter);
  }

  return flips;
}

/**
 * The known set, built from the record on first use and kept until a change
 * could alter it. A page is segmented in slices, and reading and reconciling
 * the whole record once per slice would cost more than the segmentation.
 */
export class KnownWordsCache {
  private cached: Promise<Set<string>> | null = null;

  constructor(private readonly read: () => Promise<Statistics>) {
    chrome.storage.onChanged.addListener((changes) => {
      if (knownFlips(changes).size > 0) this.cached = null;
    });
  }

  get(): Promise<Set<string>> {
    if (!this.cached) {
      const pending = this.read().then(statistics => knownWordsIn(statistics));
      // A failed read is not remembered, so the next slice tries again.
      pending.catch(() => {
        if (this.cached === pending) this.cached = null;
      });
      this.cached = pending;
    }
    return this.cached;
  }
}
