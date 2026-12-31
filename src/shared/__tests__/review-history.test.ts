import { describe, it, expect, afterEach } from 'vitest';
import {
  FIRST_REVIEW,
  HISTORY_CHUNK_SIZE,
  HISTORY_CLEARED_AT_KEY,
  LEGACY_REVIEW_HISTORY_KEY,
  NEW_STATE,
  REVIEW_STATE,
  appendReviewHistory,
  applyStatisticsClear,
  clearReviewHistory,
  historyEntry,
  mergeReviewHistory,
  readReviewHistory,
  removeReviewHistory,
  restoreReviewHistory,
} from '../review-history.js';
import { fakeArea } from '../../__tests__/fake-storage.js';
import type { ReviewHistory } from '../types.js';

const NOW = Date.UTC(2026, 8, 27, 12);
const DAY_MS = 86_400_000;

describe('historyEntry', () => {
  it('marks a card\'s first review', () => {
    expect(historyEntry('你好', 'good', undefined, NOW, NEW_STATE)).toEqual(['你好', NOW / 60_000, 3, FIRST_REVIEW, NEW_STATE]);
  });

  it('counts whole days since the previous review', () => {
    expect(historyEntry('你好', 'again', NOW - 2.5 * DAY_MS, NOW, REVIEW_STATE)).toEqual(['你好', NOW / 60_000, 1, 2, REVIEW_STATE]);
  });
});

describe('mergeReviewHistory', () => {
  it('keeps a review held by both once, in time order', () => {
    expect(mergeReviewHistory(
      [['一', 1, 3, -1], ['二', 3, 1, 0]],
      [['二', 3, 1, 0], ['三', 2, 4, 5]],
    )).toEqual([['一', 1, 3, -1], ['三', 2, 4, 5], ['二', 3, 1, 0]]);
  });
});

function useFakeLocal(initial: Record<string, unknown> = {}) {
  const fake = fakeArea(initial);
  Object.assign(chrome.storage, { local: fake.area });
  return fake;
}

describe('applyStatisticsClear', () => {
  const original = chrome.storage.local;
  afterEach(() => { Object.assign(chrome.storage, { local: original }); });

  it('drops reviews from before a clear made on another device, once', async () => {
    const clearedAt = 100 * 60_000;
    useFakeLocal({ [LEGACY_REVIEW_HISTORY_KEY]: [['一', 50, 3, -1], ['二', 150, 3, 2]] });

    await applyStatisticsClear(clearedAt);
    expect(await readReviewHistory()).toEqual([['二', 150, 3, 2]]);

    // A backup restored after the clear brings older reviews back to keep.
    await restoreReviewHistory([['一', 50, 3, -1]]);
    await applyStatisticsClear(clearedAt);
    expect(await readReviewHistory()).toEqual([['一', 50, 3, -1], ['二', 150, 3, 2]]);
  });
});

describe('removeReviewHistory', () => {
  const original = chrome.storage.local;
  afterEach(() => { Object.assign(chrome.storage, { local: original }); });

  it('removes one review and leaves one like it', async () => {
    useFakeLocal();
    for (const entry of [['一', 1, 3, -1], ['二', 2, 1, 0], ['一', 1, 3, -1]] as ReviewHistory) {
      await appendReviewHistory(entry);
    }

    await removeReviewHistory(['一', 1, 3, -1]);

    expect(await readReviewHistory()).toEqual([['一', 1, 3, -1], ['二', 2, 1, 0]]);
  });
});

describe('removeReviewHistory from a history of several chunks', () => {
  const original = chrome.storage.local;
  afterEach(() => { Object.assign(chrome.storage, { local: original }); });

  it('writes only the last chunk when it holds the review', async () => {
    const full: ReviewHistory = Array.from({ length: HISTORY_CHUNK_SIZE }, (_, i) => ['字', i, 3, 1, 2]);
    const fake = useFakeLocal();
    await restoreReviewHistory([...full, ['一', 1000, 3, 1, 2]]);

    fake.mocks.set.mockClear();
    await removeReviewHistory(['一', 1000, 3, 1, 2]);
    expect(fake.mocks.set).toHaveBeenCalledExactlyOnceWith({ 'reviewHistory:1': [] });

    await removeReviewHistory(['字', 7, 3, 1, 2]);
    expect(await readReviewHistory()).toEqual(full.filter(([, minute]) => minute !== 7));
  });
});

describe('appendReviewHistory', () => {
  const original = chrome.storage.local;
  afterEach(() => { Object.assign(chrome.storage, { local: original }); });

  it('keeps every one of several reviews appended at once', async () => {
    useFakeLocal();
    await Promise.all([
      appendReviewHistory(['一', 1, 3, -1]),
      appendReviewHistory(['二', 2, 1, 0]),
      appendReviewHistory(['三', 3, 4, 5]),
    ]);

    expect(await readReviewHistory()).toEqual([['一', 1, 3, -1], ['二', 2, 1, 0], ['三', 3, 4, 5]]);
  });

  it('keeps appending after a write fails', async () => {
    const fake = useFakeLocal();
    fake.mocks.set.mockRejectedValueOnce(new Error('quota'));

    await expect(appendReviewHistory(['一', 1, 3, -1])).rejects.toThrow('quota');
    await appendReviewHistory(['二', 2, 3, 0]);

    expect(await readReviewHistory()).toEqual([['二', 2, 3, 0]]);
  });

  // A rating used to rewrite the whole history, and every tab's
  // storage.onChanged listener was handed both copies of it.
  it('writes only the last chunk, starting a new one when it is full', async () => {
    const full: ReviewHistory = Array.from({ length: HISTORY_CHUNK_SIZE }, (_, i) => ['字', i, 3, 1, 2]);
    const fake = useFakeLocal({ [LEGACY_REVIEW_HISTORY_KEY]: full });

    await appendReviewHistory(['一', 1000, 3, 1, 2]);
    expect(fake.items()).not.toHaveProperty(LEGACY_REVIEW_HISTORY_KEY);

    fake.mocks.set.mockClear();
    await appendReviewHistory(['二', 1001, 3, 1, 2]);

    expect(fake.mocks.set).toHaveBeenCalledOnce();
    expect(Object.keys(fake.mocks.set.mock.calls[0]![0])).toEqual([`reviewHistory:1`]);
    expect(await readReviewHistory()).toEqual([...full, ['一', 1000, 3, 1, 2], ['二', 1001, 3, 1, 2]]);
  });
});

describe('clearReviewHistory', () => {
  const original = chrome.storage.local;
  afterEach(() => { Object.assign(chrome.storage, { local: original }); });

  it('removes every chunk and the history from before chunks', async () => {
    const fake = useFakeLocal({ [LEGACY_REVIEW_HISTORY_KEY]: [['一', 1, 3, -1]] });
    await appendReviewHistory(['二', 2, 3, 0]);
    await restoreReviewHistory([['三', 3, 3, 0]]);

    await clearReviewHistory(500);

    expect(await readReviewHistory()).toEqual([]);
    expect(Object.keys(fake.items())).toEqual([HISTORY_CLEARED_AT_KEY]);
  });
});
