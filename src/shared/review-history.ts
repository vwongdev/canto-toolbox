import type { FlashcardRating, ReviewHistory, ReviewHistoryEntry } from './types.js';

/**
 * Every review answered, one compact tuple each. The statistics record keeps
 * only each card's latest review and the review log only a count per day, so
 * neither can say how often a card that was due was actually remembered —
 * the figure FSRS's 90% target is about, and the history its parameters are
 * fitted from.
 *
 * Its own keys in `chrome.storage.local`, beside the review log: it grows by
 * the review, far past sync's quotas, and `unlimitedStorage` lifts local's.
 * It is held in chunks of {@link HISTORY_CHUNK_SIZE} reviews, `reviewHistory:<n>`,
 * with their number under {@link REVIEW_HISTORY_CHUNKS_KEY}. As one array, every
 * rating rewrote all of it, and `storage.onChanged` copied the old and new
 * arrays into every tab listening; a rating now writes the last chunk alone.
 */
export const REVIEW_HISTORY_CHUNKS_KEY = 'reviewHistoryChunks';
export const HISTORY_CHUNK_SIZE = 500;
const CHUNK_KEY_PREFIX = 'reviewHistory:';

/** The whole history as one array, as versions before the chunks kept it; moved by the next write. */
export const LEGACY_REVIEW_HISTORY_KEY = 'reviewHistory';

const chunkKey = (index: number) => `${CHUNK_KEY_PREFIX}${index}`;
const chunkKeys = (count: number) => Array.from({ length: count }, (_, index) => chunkKey(index));
const asHistory = (value: unknown): ReviewHistory => (Array.isArray(value) ? (value as ReviewHistory) : []);

function chunkCountIn(items: Record<string, unknown>): number {
  const count = items[REVIEW_HISTORY_CHUNKS_KEY];
  return typeof count === 'number' && Number.isInteger(count) && count > 0 ? count : 0;
}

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
  const stored = await chrome.storage.local.get([REVIEW_HISTORY_CHUNKS_KEY, LEGACY_REVIEW_HISTORY_KEY]);
  const keys = chunkKeys(chunkCountIn(stored));
  const chunks = keys.length > 0 ? await chrome.storage.local.get(keys) : {};
  return [...asHistory(stored[LEGACY_REVIEW_HISTORY_KEY]), ...keys.flatMap(key => asHistory(chunks[key]))];
}

/**
 * Replace the whole history, for the rare writes that change more than its
 * end. The chunks and their count go in one write, so a reader never sees a
 * count naming chunks not yet written; what the old layout held beyond it goes after.
 */
async function writeReviewHistory(history: ReviewHistory): Promise<void> {
  const before = chunkCountIn(await chrome.storage.local.get([REVIEW_HISTORY_CHUNKS_KEY]));
  const count = Math.ceil(history.length / HISTORY_CHUNK_SIZE);
  const items: Record<string, unknown> = { [REVIEW_HISTORY_CHUNKS_KEY]: count };
  for (let index = 0; index < count; index++) {
    items[chunkKey(index)] = history.slice(index * HISTORY_CHUNK_SIZE, (index + 1) * HISTORY_CHUNK_SIZE);
  }
  await chrome.storage.local.set(items);
  await chrome.storage.local.remove([LEGACY_REVIEW_HISTORY_KEY, ...chunkKeys(before).slice(count)]);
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
  const write = pending.then(async () => {
    await writeReviewHistory(mergeReviewHistory(await readReviewHistory(), incoming));
  });

  pending = write.catch(() => {});
  return write;
}

export async function clearReviewHistory(clearedAt: number): Promise<void> {
  const count = chunkCountIn(await chrome.storage.local.get([REVIEW_HISTORY_CHUNKS_KEY]));
  await chrome.storage.local.remove([LEGACY_REVIEW_HISTORY_KEY, REVIEW_HISTORY_CHUNKS_KEY, ...chunkKeys(count)]);
  await chrome.storage.local.set({ [HISTORY_CLEARED_AT_KEY]: clearedAt });
}

/** Drops the reviews from before a statistics clear this history has not yet applied. */
export function applyStatisticsClear(clearedAt: number): Promise<void> {
  const write = pending.then(async () => {
    const stored = await chrome.storage.local.get([HISTORY_CLEARED_AT_KEY]);
    const applied = stored[HISTORY_CLEARED_AT_KEY];
    if (clearedAt <= (typeof applied === 'number' ? applied : 0)) return;

    const since = clearedAt / MINUTE_MS;
    await writeReviewHistory((await readReviewHistory()).filter(([, minute]) => minute >= since));
    await chrome.storage.local.set({ [HISTORY_CLEARED_AT_KEY]: clearedAt });
  });

  pending = write.catch(() => {});
  return write;
}

export function appendReviewHistory(entry: ReviewHistoryEntry): Promise<void> {
  const write = pending.then(async () => {
    const stored = await chrome.storage.local.get([REVIEW_HISTORY_CHUNKS_KEY, LEGACY_REVIEW_HISTORY_KEY]);
    if (stored[LEGACY_REVIEW_HISTORY_KEY] !== undefined) {
      await writeReviewHistory([...(await readReviewHistory()), entry]);
      return;
    }

    const count = chunkCountIn(stored);
    const last = count > 0 ? asHistory((await chrome.storage.local.get([chunkKey(count - 1)]))[chunkKey(count - 1)]) : [];
    const items: Record<string, unknown> = count > 0 && last.length < HISTORY_CHUNK_SIZE
      ? { [chunkKey(count - 1)]: [...last, entry] }
      : { [chunkKey(count)]: [entry], [REVIEW_HISTORY_CHUNKS_KEY]: count + 1 };
    await chrome.storage.local.set(items);
  });

  pending = write.catch(() => {});
  return write;
}

/** The history without the latest review like `entry`, or undefined if it holds none. */
function withoutEntry(history: ReviewHistory, entry: ReviewHistoryEntry): ReviewHistory | undefined {
  const index = history.map(held => JSON.stringify(held)).lastIndexOf(JSON.stringify(entry));
  return index === -1 ? undefined : history.filter((_, at) => at !== index);
}

/**
 * Take one review back out, the latest if the history holds several alike. An
 * undone answer is nearly always in the last chunk, which is then all that is written.
 */
export function removeReviewHistory(entry: ReviewHistoryEntry): Promise<void> {
  const write = pending.then(async () => {
    const count = chunkCountIn(await chrome.storage.local.get([REVIEW_HISTORY_CHUNKS_KEY]));
    if (count > 0) {
      const key = chunkKey(count - 1);
      const last = withoutEntry(asHistory((await chrome.storage.local.get([key]))[key]), entry);
      if (last) {
        await chrome.storage.local.set({ [key]: last });
        return;
      }
    }

    const history = withoutEntry(await readReviewHistory(), entry);
    if (history) await writeReviewHistory(history);
  });

  pending = write.catch(() => {});
  return write;
}
