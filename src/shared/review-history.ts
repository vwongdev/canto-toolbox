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

export function appendReviewHistory(entry: ReviewHistoryEntry): Promise<void> {
  const write = pending.then(async () => {
    const history = await readReviewHistory();
    await chrome.storage.local.set({ [REVIEW_HISTORY_KEY]: [...history, entry] });
  });

  pending = write.catch(() => {});
  return write;
}
