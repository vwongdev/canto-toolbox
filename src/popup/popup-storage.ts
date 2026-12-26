import { MAX_TRACKED_WORDS, StatisticsStore, evictionRank, statisticsStore } from '../shared/statistics-store.js';
import { createBatchedDebounce } from '../shared/debounce.js';
import { BoundedMap } from '../shared/bounded-map.js';
import { pullForward } from '../shared/scheduler.js';
import { applyWordStatus } from '../shared/statistics-utils.js';
import { MAX_CONTEXT_CHARS } from '../shared/context-sentence.js';
import { addContext, contextsOf, sourceFrom } from '../shared/word-contexts.js';
import type { ContextSource, Statistics, WordStatus } from '../shared/types';

const DEBOUNCE_DELAY = 500;

/** What a sighting knows about the word beyond the fact that it happened. */
export interface WordDetails {
  context?: string;
  /** The page `context` was read on, as the content script reported it. */
  source?: ContextSource;
  rank?: number;
  /** The reader asked for this word outright rather than dwelling on it. */
  pinned?: boolean;
}

export interface PopupStorage {
  /** Both settle with the batch the call joined, so a failed write reaches the caller. */
  updateStatistics(word: string, details?: WordDetails): Promise<void>;
  setStatus(word: string, status: WordStatus, details?: WordDetails): Promise<void>;
  read(): Promise<Statistics>;
  readWords(words: Iterable<string>): Promise<Statistics>;
  statusOf(word: string, statistics: Statistics): WordStatus;
}

interface BatchCaller {
  resolve: () => void;
  reject: (error: unknown) => void;
}

export class PopupStorageClient implements PopupStorage {
  private readonly queueUpdate: (word: string) => void;
  /**
   * Details ride alongside the debounced counts rather than through them: the
   * batcher accumulates a count per key, and only the first details seen for a
   * word in the batch are kept.
   */
  private readonly pendingDetails = new Map<string, WordDetails>();
  /**
   * The reader's latest decision per word in the batch. Only the latest
   * counts: pressing Study and then Known is a change of mind, not two
   * decisions to reconcile. Kept apart from the details, which keep the
   * *first* — so a Study pressed after the dwell had already queued the word
   * still pins it.
   */
  private readonly pendingStatuses = new Map<string, WordStatus>();
  /**
   * Queued calls that were decisions rather than sightings. A decision rides
   * the same batch so it cannot race the sightings written beside it, and is
   * taken back out of the count when the batch is written.
   */
  private readonly pendingDecisions = new Map<string, number>();
  /** Everyone waiting to hear whether the batch was written. */
  private pendingCallers: BatchCaller[] = [];

  constructor(private readonly store: StatisticsStore) {
    this.queueUpdate = createBatchedDebounce(
      (updates) => {
        const callers = this.pendingCallers;
        this.pendingCallers = [];
        this.flushUpdates(updates).then(
          () => callers.forEach(caller => caller.resolve()),
          (error: unknown) => callers.forEach(caller => caller.reject(error)),
        );
      },
      DEBOUNCE_DELAY
    );
  }

  updateStatistics(word: string, details: WordDetails = {}): Promise<void> {
    if (!isValidWord(word)) return Promise.resolve();

    this.rememberDetails(word, details);
    // Asking for a word is also a way of saying it is no longer retired.
    if (details.pinned) this.pendingStatuses.set(word, { pinned: true });

    return this.joinBatch(word);
  }

  /**
   * Record a decision about a word without it counting as a sighting — the
   * popup's Known button. A word not yet tracked is recorded with no sightings
   * at all, so the retirement has an entry to stick to.
   */
  setStatus(word: string, status: WordStatus, details: WordDetails = {}): Promise<void> {
    if (!isValidWord(word)) return Promise.resolve();

    this.rememberDetails(word, details);
    this.pendingStatuses.set(word, status);
    this.pendingDecisions.set(word, (this.pendingDecisions.get(word) ?? 0) + 1);

    return this.joinBatch(word);
  }

  private joinBatch(word: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.pendingCallers.push({ resolve, reject });
      this.queueUpdate(word);
    });
  }

  /** The whole record, reconciled across both storage areas. */
  read(): Promise<Statistics> {
    return this.store.read();
  }

  /** Only these words of the record, reconciled across both storage areas. */
  readWords(words: Iterable<string>): Promise<Statistics> {
    return this.store.readWords(words);
  }

  /**
   * The reader's decisions about a word as a lookup should report them. A
   * decision still waiting for its batch counts already, or pressing Known and
   * hovering the word again straight away would show it unpressed.
   */
  statusOf(word: string, statistics: Statistics): WordStatus {
    const stored = statistics[word];
    const pending = this.pendingStatuses.get(word);
    const decided = pending
      ? applyWordStatus(stored ?? { count: 0, firstSeen: 0, lastSeen: 0 }, pending)
      : stored;

    return {
      ...(decided?.suppressed && { suppressed: true }),
      ...(decided?.pinned && { pinned: true }),
    };
  }

  private rememberDetails(word: string, details: WordDetails): void {
    if (this.pendingDetails.has(word)) return;

    const context = details.context?.trim();
    // Filtered here, on the way into the record, so no path into it can store
    // more of a page's address than `sourceFrom` allows.
    const source = context && details.source
      ? sourceFrom(details.source.url, details.source.title)
      : undefined;
    this.pendingDetails.set(word, {
      ...(context && { context: context.slice(0, MAX_CONTEXT_CHARS) }),
      ...(source && { source }),
      ...(details.rank !== undefined && { rank: details.rank }),
    });
  }

  private async flushUpdates(updates: Map<string, number>): Promise<void> {
    const details = new Map(this.pendingDetails);
    const statuses = new Map(this.pendingStatuses);
    const decisions = new Map(this.pendingDecisions);
    this.pendingDetails.clear();
    this.pendingStatuses.clear();
    this.pendingDecisions.clear();

    await this.store.mutate((existing) => {
      const now = Date.now();
      const stats = new BoundedMap<string, Statistics[string]>(
        MAX_TRACKED_WORDS,
        evictionRank,
        Object.entries(existing)
      );

      // Collected and written in one go, so a batch of new words is ranked
      // against the record once rather than after each word in it.
      const touched: Array<[string, Statistics[string]]> = [];

      for (const [word, queued] of updates) {
        const sightings = queued - (decisions.get(word) ?? 0);
        const status = statuses.get(word);
        const tracked = stats.get(word);

        // Taking back a Known pressed on a word never tracked leaves nothing
        // to record.
        if (!tracked && sightings === 0 && !status?.suppressed && !status?.pinned) continue;

        const entry = tracked ?? { count: 0, firstSeen: now, lastSeen: now };
        if (sightings > 0) {
          entry.count += sightings;
          entry.lastSeen = now;
          if (entry.flashcard) entry.flashcard = pullForward(entry.flashcard, now);
        }

        const seen = details.get(word);

        // Each new sentence is another hook. One the word already holds is not
        // added again, so the list grows with the reading rather than the
        // hovering.
        if (seen?.context) {
          entry.contexts = addContext(contextsOf(entry), {
            text: seen.context,
            seen: now,
            ...(seen.source && { source: seen.source }),
          });
          delete entry.context;
        }

        // The rank never changes, but writing it on every sighting backfills
        // words tracked before it was recorded.
        if (seen?.rank !== undefined) entry.rank = seen.rank;

        // Only a decision changes a word's status. A dwell is a sighting, so it
        // never undoes a Known pressed a moment earlier; pressing Known again,
        // pressing Study, or the stats and flashcard pages' own controls are
        // what put a retired word back.
        touched.push([word, status ? applyWordStatus(entry, status) : entry]);
      }

      stats.setAll(touched);
      return stats.toObject();
    });
  }
}

function isValidWord(word: string): boolean {
  if (word?.trim()) return true;
  console.warn('[Background] Invalid word for statistics:', word);
  return false;
}

export const popupStorage = new PopupStorageClient(statisticsStore);
