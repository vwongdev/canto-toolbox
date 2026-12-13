import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  FIRST_REVIEW,
  NEW_STATE,
  REVIEW_HISTORY_KEY,
  REVIEW_STATE,
  appendReviewHistory,
  applyStatisticsClear,
  historyEntry,
  mergeReviewHistory,
} from '../review-history.js';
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

describe('applyStatisticsClear', () => {
  let items: Record<string, unknown>;

  beforeEach(() => {
    items = {};
    vi.mocked(chrome.storage.local.get).mockImplementation(
      (async (keys: string[]) => Object.fromEntries(keys.map(key => [key, items[key]]))) as unknown as typeof chrome.storage.local.get,
    );
    vi.mocked(chrome.storage.local.set).mockImplementation(
      (async (next: Record<string, unknown>) => { Object.assign(items, next); }) as unknown as typeof chrome.storage.local.set,
    );
  });

  it('drops reviews from before a clear made on another device, once', async () => {
    const clearedAt = 100 * 60_000;
    items[REVIEW_HISTORY_KEY] = [['一', 50, 3, -1], ['二', 150, 3, 2]];

    await applyStatisticsClear(clearedAt);
    expect(items[REVIEW_HISTORY_KEY]).toEqual([['二', 150, 3, 2]]);

    // A backup restored after the clear brings older reviews back to keep.
    items[REVIEW_HISTORY_KEY] = [['一', 50, 3, -1], ['二', 150, 3, 2]];
    await applyStatisticsClear(clearedAt);
    expect(items[REVIEW_HISTORY_KEY]).toEqual([['一', 50, 3, -1], ['二', 150, 3, 2]]);
  });
});

describe('appendReviewHistory', () => {
  let stored: ReviewHistory | undefined;

  beforeEach(() => {
    stored = undefined;
    vi.mocked(chrome.storage.local.get).mockImplementation(
      (async () => ({ [REVIEW_HISTORY_KEY]: stored })) as unknown as typeof chrome.storage.local.get,
    );
    vi.mocked(chrome.storage.local.set).mockImplementation(
      (async (items: Record<string, unknown>) => {
        stored = items[REVIEW_HISTORY_KEY] as ReviewHistory;
      }) as unknown as typeof chrome.storage.local.set,
    );
  });

  it('keeps every one of several reviews appended at once', async () => {
    await Promise.all([
      appendReviewHistory(['一', 1, 3, -1]),
      appendReviewHistory(['二', 2, 1, 0]),
      appendReviewHistory(['三', 3, 4, 5]),
    ]);

    expect(stored).toEqual([['一', 1, 3, -1], ['二', 2, 1, 0], ['三', 3, 4, 5]]);
  });

  it('keeps appending after a write fails', async () => {
    vi.mocked(chrome.storage.local.set).mockRejectedValueOnce(new Error('quota'));

    await expect(appendReviewHistory(['一', 1, 3, -1])).rejects.toThrow('quota');
    await appendReviewHistory(['二', 2, 3, 0]);

    expect(stored).toEqual([['二', 2, 3, 0]]);
  });
});
