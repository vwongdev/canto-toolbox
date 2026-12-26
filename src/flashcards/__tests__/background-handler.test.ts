import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../shared/statistics-store.js', () => ({
  mutateStatistics: vi.fn(),
}));

vi.mock('../../shared/review-log.js', () => ({
  recordReview: vi.fn(async () => {}),
  unrecordReview: vi.fn(async () => {}),
}));

vi.mock('../../shared/review-history.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../shared/review-history.js')>(),
  appendReviewHistory: vi.fn(async () => {}),
  removeReviewHistory: vi.fn(async () => {}),
}));

import { register } from '../background-handler.js';
import { mutateStatistics } from '../../shared/statistics-store.js';
import { recordReview, unrecordReview } from '../../shared/review-log.js';
import { FIRST_REVIEW, NEW_STATE, REVIEW_STATE, appendReviewHistory, removeReviewHistory } from '../../shared/review-history.js';
import { LEECH_LAPSES, reviewCard } from '../../shared/scheduler.js';
import type { BackgroundMessage, BackgroundResponse, FlashcardRating, ReviewUndo, Statistics } from '../../shared/types.js';

type Listener = (
  message: BackgroundMessage,
  sender: unknown,
  sendResponse: (response: BackgroundResponse) => void,
) => boolean;

function registerAndGetListener(): Listener {
  register();
  const calls = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls;
  return calls[calls.length - 1]![0] as unknown as Listener;
}

/** Run a message through the handler and return the record it wrote and its response. */
async function handled(
  message: BackgroundMessage,
  existing: Statistics,
): Promise<{ written: Statistics; response: BackgroundResponse }> {
  let written: Statistics = {};
  vi.mocked(mutateStatistics).mockImplementation(async (transform) => {
    written = transform(existing);
  });

  const listener = registerAndGetListener();
  const sendResponse = vi.fn();
  listener(message, {}, sendResponse);
  await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());

  return { written, response: sendResponse.mock.calls[0]![0] };
}

async function applied(message: BackgroundMessage, existing: Statistics): Promise<Statistics> {
  return (await handled(message, existing)).written;
}

const TRACKED: Statistics = { 你好: { count: 5, firstSeen: 1, lastSeen: 2 } };

describe('flashcard background-handler update_flashcard', () => {
  beforeEach(() => {
    vi.mocked(chrome.runtime.onMessage.addListener).mockClear();
    vi.mocked(mutateStatistics).mockReset();
  });

  it('writes the rating to the word\'s card', async () => {
    const stats = await applied({ type: 'update_flashcard', word: '你好', rating: 'good' }, TRACKED);
    expect(stats['你好']!.flashcard?.reviews).toBe(1);
  });

  it('reports a rating that could not be saved and logs no review', async () => {
    vi.mocked(mutateStatistics).mockImplementation(async (transform) => {
      transform(TRACKED);
      throw new Error('disk full');
    });
    vi.mocked(recordReview).mockClear();
    vi.mocked(appendReviewHistory).mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const sendResponse = vi.fn();
    registerAndGetListener()({ type: 'update_flashcard', word: '你好', rating: 'good' }, {}, sendResponse);
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());

    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({ success: false, error: 'disk full' }));
    expect(recordReview).not.toHaveBeenCalled();
    expect(appendReviewHistory).not.toHaveBeenCalled();
  });

  it('counts correct answers for the accuracy the stats page reports', async () => {
    const stats = await applied({ type: 'update_flashcard', word: '你好', rating: 'again' }, TRACKED);
    expect(stats['你好']!.flashcard?.correct).toBe(0);
  });

  it('buries a card that has lapsed too many times', async () => {
    const leech: Statistics = {
      你好: {
        count: 5,
        firstSeen: 1,
        lastSeen: 2,
        flashcard: {
          reviews: 20,
          consecutiveCorrect: 0,
          srs: {
            due: 0,
            stability: 1,
            difficulty: 9,
            scheduledDays: 1,
            learningSteps: 0,
            lapses: LEECH_LAPSES - 1,
            state: 2,
          },
        },
      },
    };

    const stats = await applied({ type: 'update_flashcard', word: '你好', rating: 'again' }, leech);

    expect(stats['你好']!.flashcard?.srs?.lapses).toBe(LEECH_LAPSES);
    expect(stats['你好']!.suppressed).toBe(true);
  });

  function withLapses(lapses: number, leechBase?: number): Statistics {
    return {
      你好: {
        count: 5,
        firstSeen: 1,
        lastSeen: 2,
        ...(leechBase === undefined ? {} : { leechBase }),
        flashcard: {
          reviews: 30,
          consecutiveCorrect: 0,
          lastReviewed: 0,
          srs: { due: 0, stability: 1, difficulty: 9, scheduledDays: 1, learningSteps: 0, lapses, state: 2 },
        },
      },
    };
  }

  it('keeps a leech the reader put back in the deck when it is answered', async () => {
    const restored = await applied(
      { type: 'set_word_status', word: '你好', suppressed: false },
      { 你好: { ...withLapses(LEECH_LAPSES)['你好']!, suppressed: true } },
    );

    const stats = await applied({ type: 'update_flashcard', word: '你好', rating: 'easy' }, restored);

    expect(stats['你好']!.suppressed).toBeUndefined();
  });

  it('buries a restored leech again after half as many more lapses', async () => {
    const base = LEECH_LAPSES;
    const nearly = withLapses(base + LEECH_LAPSES / 2 - 1, base);

    const stats = await applied({ type: 'update_flashcard', word: '你好', rating: 'again' }, nearly);

    expect(stats['你好']!.suppressed).toBe(true);
  });

  it('leaves a word that still lapses rarely in the deck', async () => {
    const stats = await applied({ type: 'update_flashcard', word: '你好', rating: 'again' }, TRACKED);
    expect(stats['你好']!.suppressed).toBeUndefined();
  });

  it('schedules to the retention the reader set', async () => {
    const reviewed: Statistics = {
      你好: { ...TRACKED['你好']!, flashcard: reviewCard(undefined, 'good', new Date(0)) },
    };
    const dueWith = async (desiredRetention: number): Promise<number> => {
      vi.mocked(chrome.storage.sync.get).mockResolvedValueOnce({ settings: { desiredRetention } } as never);
      const stats = await applied(
        { type: 'update_flashcard', word: '你好', rating: 'good', reviewedAt: 30 * 86_400_000 },
        reviewed,
      );
      return stats['你好']!.flashcard!.srs!.due;
    };

    expect(await dueWith(95)).toBeLessThan(await dueWith(80));
  });

  it('dates the review to when its buttons were priced', async () => {
    const stats = await applied(
      { type: 'update_flashcard', word: '你好', rating: 'good', reviewedAt: 1_000 },
      TRACKED,
    );
    expect(stats['你好']!.flashcard?.lastReviewed).toBe(1_000);
  });

  it('ignores a rating for a word that is not tracked', async () => {
    const stats = await applied({ type: 'update_flashcard', word: '沒有', rating: 'good' }, TRACKED);
    expect(stats['沒有']).toBeUndefined();
  });
});

describe('flashcard background-handler undo_review', () => {
  beforeEach(() => {
    vi.mocked(chrome.runtime.onMessage.addListener).mockClear();
    vi.mocked(mutateStatistics).mockReset();
    vi.mocked(unrecordReview).mockClear();
    vi.mocked(removeReviewHistory).mockClear();
  });

  async function reviewed(
    existing: Statistics,
    rating: FlashcardRating,
  ): Promise<{ written: Statistics; undo: ReviewUndo }> {
    const { written, response } = await handled({ type: 'update_flashcard', word: '你好', rating }, existing);
    return { written, undo: (response as { undo: ReviewUndo }).undo };
  }

  it('leaves no trace of a first review', async () => {
    const { written, undo } = await reviewed(TRACKED, 'good');

    expect(await applied({ type: 'undo_review', word: '你好', undo }, written)).toEqual(TRACKED);
    expect(unrecordReview).toHaveBeenCalledWith(undo.loggedAt);
    expect(removeReviewHistory).toHaveBeenCalledWith(undo.entry);
  });

  it('digs up a pinned word the review buried as a leech', async () => {
    const existing: Statistics = {
      你好: {
        ...TRACKED['你好']!,
        pinned: true,
        flashcard: {
          reviews: 20,
          consecutiveCorrect: 0,
          lastReviewed: 0,
          srs: {
            due: 0, stability: 1, difficulty: 9, scheduledDays: 1,
            learningSteps: 0, lapses: LEECH_LAPSES - 1, state: REVIEW_STATE,
          },
        },
      },
    };
    const { written, undo } = await reviewed(existing, 'again');
    expect(written['你好']!.suppressed).toBe(true);

    expect(await applied({ type: 'undo_review', word: '你好', undo }, written))
      .toEqual({ 你好: { ...existing['你好'], statusAt: expect.any(Number) } });
  });

  it('keeps a review given since', async () => {
    const first = await reviewed(TRACKED, 'good');
    const second = await reviewed(first.written, 'good');

    expect(await applied({ type: 'undo_review', word: '你好', undo: first.undo }, second.written))
      .toEqual(second.written);
    expect(unrecordReview).not.toHaveBeenCalled();
    expect(removeReviewHistory).not.toHaveBeenCalled();
  });
});

describe('flashcard background-handler set_word_status', () => {
  beforeEach(() => {
    vi.mocked(chrome.runtime.onMessage.addListener).mockClear();
    vi.mocked(mutateStatistics).mockReset();
  });

  it('retires a word', async () => {
    const stats = await applied(
      { type: 'set_word_status', word: '你好', suppressed: true },
      TRACKED,
    );
    expect(stats['你好']!.suppressed).toBe(true);
  });

  it('puts a retired word back', async () => {
    const stats = await applied({ type: 'set_word_status', word: '你好', suppressed: false }, {
      你好: { ...TRACKED['你好']!, suppressed: true },
    });
    expect(stats['你好']!.suppressed).toBeUndefined();
  });

  it('takes a word out of retirement when it is chosen', async () => {
    const stats = await applied({ type: 'set_word_status', word: '你好', pinned: true }, {
      你好: { ...TRACKED['你好']!, suppressed: true },
    });

    expect(stats['你好']!.pinned).toBe(true);
    expect(stats['你好']!.suppressed).toBeUndefined();
  });

  it('drops the pin when a chosen word is retired', async () => {
    const stats = await applied({ type: 'set_word_status', word: '你好', suppressed: true }, {
      你好: { ...TRACKED['你好']!, pinned: true },
    });

    expect(stats['你好']!.suppressed).toBe(true);
    expect(stats['你好']!.pinned).toBeUndefined();
  });

  it('keeps the progress a word has made when its status changes', async () => {
    const stats = await applied({ type: 'set_word_status', word: '你好', suppressed: true }, {
      你好: { ...TRACKED['你好']!, flashcard: { reviews: 4, consecutiveCorrect: 2 } },
    });

    expect(stats['你好']!.flashcard?.reviews).toBe(4);
  });
});

describe('flashcard background-handler record_confusion', () => {
  beforeEach(() => {
    vi.mocked(chrome.runtime.onMessage.addListener).mockClear();
    vi.mocked(mutateStatistics).mockReset();
  });

  it('records the mix-up on both words when both are tracked', async () => {
    const stats = await applied({ type: 'record_confusion', word: '清', other: '晴' }, {
      清: { count: 5, firstSeen: 1, lastSeen: 2 },
      晴: { count: 5, firstSeen: 1, lastSeen: 2, confusedWith: { 清: 1 } },
    });

    expect(stats['清']!.confusedWith).toEqual({ 晴: 1 });
    expect(stats['晴']!.confusedWith).toEqual({ 清: 2 });
  });

  it('takes a mix-up back off both words', async () => {
    const stats = await applied({ type: 'record_confusion', word: '清', other: '晴', undo: true }, {
      清: { count: 5, firstSeen: 1, lastSeen: 2, confusedWith: { 晴: 1 } },
      晴: { count: 5, firstSeen: 1, lastSeen: 2, confusedWith: { 清: 2 } },
    });

    expect(stats['清']!.confusedWith).toBeUndefined();
    expect(stats['晴']!.confusedWith).toEqual({ 清: 1 });
  });

  it('does not start tracking the other word', async () => {
    const stats = await applied(
      { type: 'record_confusion', word: '清', other: '晴' },
      { 清: { count: 5, firstSeen: 1, lastSeen: 2 } },
    );

    expect(stats['晴']).toBeUndefined();
  });
});

describe('flashcard background-handler review history', () => {
  const DAY_MS = 86_400_000;

  beforeEach(() => {
    vi.mocked(chrome.runtime.onMessage.addListener).mockClear();
    vi.mocked(mutateStatistics).mockReset();
    vi.mocked(appendReviewHistory).mockClear();
  });

  it('appends a card\'s first review', async () => {
    await applied({ type: 'update_flashcard', word: '你好', rating: 'good' }, TRACKED);
    expect(appendReviewHistory).toHaveBeenCalledWith(['你好', expect.any(Number), 3, FIRST_REVIEW, NEW_STATE]);
  });

  it('appends the days since the card was last reviewed and its state before', async () => {
    const lastReviewed = Date.now() - 4 * DAY_MS;
    await applied({ type: 'update_flashcard', word: '你好', rating: 'again' }, {
      你好: {
        ...TRACKED['你好']!,
        flashcard: {
          reviews: 3,
          consecutiveCorrect: 1,
          lastReviewed,
          srs: {
            due: Date.now(), stability: 4, difficulty: 5, scheduledDays: 4,
            learningSteps: 0, lapses: 0, state: REVIEW_STATE,
          },
        },
      },
    });
    expect(appendReviewHistory).toHaveBeenCalledWith(['你好', expect.any(Number), 1, 4, REVIEW_STATE]);
  });

  it('appends nothing for a word that is not tracked', async () => {
    await applied({ type: 'update_flashcard', word: '沒有', rating: 'good' }, TRACKED);
    expect(appendReviewHistory).not.toHaveBeenCalled();
  });
});

describe('flashcard background-handler review log', () => {
  beforeEach(() => {
    vi.mocked(chrome.runtime.onMessage.addListener).mockClear();
    vi.mocked(mutateStatistics).mockReset();
    vi.mocked(recordReview).mockClear();
  });

  it('logs a review against the day it was given', async () => {
    await applied({ type: 'update_flashcard', word: '你好', rating: 'good' }, TRACKED);
    expect(recordReview).toHaveBeenCalledTimes(1);
  });

  it('logs nothing for a word that is not tracked', async () => {
    await applied({ type: 'update_flashcard', word: '沒有', rating: 'good' }, TRACKED);
    expect(recordReview).not.toHaveBeenCalled();
  });

  it('still reports the rating saved when the log cannot be written', async () => {
    vi.mocked(recordReview).mockRejectedValueOnce(new Error('quota'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const listener = registerAndGetListener();
    vi.mocked(mutateStatistics).mockImplementation(async (transform) => {
      transform(TRACKED);
    });
    const sendResponse = vi.fn();
    listener({ type: 'update_flashcard', word: '你好', rating: 'good' }, {}, sendResponse);

    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({ success: true, type: 'update_flashcard' })),
    );
  });
});
