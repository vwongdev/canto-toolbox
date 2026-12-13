import type { FlashcardRating, ReviewHistory, ReviewHistoryEntry } from './types.js';

/**
 * Every review answered, one compact tuple each. The statistics record keeps
 * only each card's latest review and the review log only a count per day, so
 * neither can say how often a card that was due was actually remembered —
 * the figure FSRS's 90% target is about, and the history its parameters are
 * fitted from.
 *
 * Its own key in `chrome.storage.local`, beside the review log: it grows by
 * the review, far past sync's quotas, and `unlimitedStorage` lifts local's.
 */
export const REVIEW_HISTORY_KEY = 'reviewHistory';

/**
 * The statistics clear this device's history last applied. The history is
 * local-only, so a clear made on another device reaches it through the
 * statistics' `CLEARED_AT_KEY`, and is applied once: a backup restored after
 * it brings older reviews back, and those are kept.
 */
export const HISTORY_CLEARED_AT_KEY = 'reviewHistoryClearedAt';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** FSRS's grade numbers, which is what an optimiser reads a review log in. */
const GRADES: Readonly<Record<FlashcardRating, number>> = { again: 1, hard: 2, good: 3, easy: 4 };

/** `elapsedDays` of a card's first review: there was no earlier one to count from. */
export const FIRST_REVIEW = -1;

/** FSRS `State` values the history records: a card never reviewed, and one past its learning steps. */
export const NEW_STATE = 0;
export const REVIEW_STATE = 2;

export function historyEntry(
  word: string,
  rating: FlashcardRating,
  previousReview: number | undefined,
  now: number,
  stateBefore: number,
): ReviewHistoryEntry {
  const elapsedDays = previousReview === undefined
    ? FIRST_REVIEW
    : Math.max(0, Math.floor((now - previousReview) / DAY_MS));
  return [word, Math.floor(now / MINUTE_MS), GRADES[rating], elapsedDays, stateBefore];
}

export async function readReviewHistory(): Promise<ReviewHistory> {
  const stored = (await chrome.storage.local.get([REVIEW_HISTORY_KEY]))[REVIEW_HISTORY_KEY];
  return Array.isArray(stored) ? (stored as ReviewHistory) : [];
}

/**
 * Each append waits for the one before it, as the review log's writes do:
 * two overlapping read-modify-writes would both read the same history and one
 * review would be lost.
 */
let pending: Promise<void> = Promise.resolve();

/** Both histories, a review held by each kept once, in the order given. */
export function mergeReviewHistory(existing: ReviewHistory, incoming: ReviewHistory): ReviewHistory {
  const key = ([word, minute, grade]: ReviewHistoryEntry) => `${word}\u0000${minute}\u0000${grade}`;
  const seen = new Set(existing.map(key));
  const added = incoming.filter(entry => !seen.has(key(entry)));
  return [...existing, ...added].sort((a, b) => a[1] - b[1]);
}

export async function restoreReviewHistory(incoming: ReviewHistory): Promise<void> {
  if (incoming.length === 0) return;
  const history = await readReviewHistory();
  await chrome.storage.local.set({ [REVIEW_HISTORY_KEY]: mergeReviewHistory(history, incoming) });
}

export async function clearReviewHistory(clearedAt: number): Promise<void> {
  await chrome.storage.local.remove(REVIEW_HISTORY_KEY);
  await chrome.storage.local.set({ [HISTORY_CLEARED_AT_KEY]: clearedAt });
}

/** Drops the reviews from before a statistics clear this history has not yet applied. */
export function applyStatisticsClear(clearedAt: number): Promise<void> {
  const write = pending.then(async () => {
    const stored = await chrome.storage.local.get([HISTORY_CLEARED_AT_KEY]);
    const applied = stored[HISTORY_CLEARED_AT_KEY];
    if (clearedAt <= (typeof applied === 'number' ? applied : 0)) return;

    const since = clearedAt / MINUTE_MS;
    const history = (await readReviewHistory()).filter(([, minute]) => minute >= since);
    await chrome.storage.local.set({ [REVIEW_HISTORY_KEY]: history, [HISTORY_CLEARED_AT_KEY]: clearedAt });
  });

  pending = write.catch(() => {});
  return write;
}

export function appendReviewHistory(entry: ReviewHistoryEntry): Promise<void> {
  const write = pending.then(async () => {
    const history = await readReviewHistory();
    await chrome.storage.local.set({ [REVIEW_HISTORY_KEY]: [...history, entry] });
  });

  pending = write.catch(() => {});
  return write;
}
