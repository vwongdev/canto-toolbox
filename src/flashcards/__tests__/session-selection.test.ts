import { describe, it, expect } from 'vitest';
import { partnersOf, reviewTimes, selectSession, type SessionLimits } from '../session.js';
import { MIN_COUNT } from '../../shared/statistics-utils.js';
import type { Statistics, WordStatistics } from '../../shared/types.js';

const NOW = Date.parse('2026-01-01T00:00:00Z');
const HOUR_MS = 3_600_000;

function tracked(count: number): WordStatistics {
  return { count, firstSeen: 1, lastSeen: 2 };
}

function srs(dueOffsetMs: number, state = 2) {
  return {
    reviews: 1,
    consecutiveCorrect: 1,
    lastReviewed: NOW - HOUR_MS,
    srs: {
      due: NOW + dueOffsetMs,
      stability: 5,
      difficulty: 5,
      scheduledDays: 5,
      learningSteps: 0,
      lapses: 0,
      state,
    },
  };
}

function scheduled(dueOffsetMs: number): WordStatistics {
  return { ...tracked(1), flashcard: srs(dueOffsetMs) };
}

/** The words a session offers, in order. */
function words(stats: Statistics, now = NOW, limits?: SessionLimits): string[] {
  return selectSession(stats, now, limits).map(card => card.word);
}

describe('selectSession', () => {
  it('excludes words scheduled ahead', () => {
    const stats: Statistics = {
      你好: { ...tracked(1), flashcard: srs(HOUR_MS) },
    };
    expect(selectSession(stats, NOW)).toEqual([]);
  });

  it('includes words whose due date has passed', () => {
    const stats: Statistics = { 你好: scheduled(-HOUR_MS) };
    expect(selectSession(stats, NOW)).toEqual([
      { word: '你好' },
    ]);
  });

  it('reviews the card likeliest forgotten before an older-due one', () => {
    const DAY_MS = 24 * HOUR_MS;
    const longInterval: WordStatistics = {
      ...tracked(1),
      flashcard: {
        ...srs(-30 * DAY_MS),
        lastReviewed: NOW - 120 * DAY_MS,
        srs: { ...srs(-30 * DAY_MS).srs, stability: 365, scheduledDays: 90 },
      },
    };
    const shortInterval: WordStatistics = {
      ...tracked(1),
      flashcard: {
        ...srs(-HOUR_MS),
        lastReviewed: NOW - 3 * DAY_MS,
        srs: { ...srs(-HOUR_MS).srs, stability: 0.5, scheduledDays: 1 },
      },
    };
    const stats: Statistics = { 記得: longInterval, 快忘: shortInterval };

    expect(words(stats, NOW, { maxCards: 1, maxNewCards: 0, minCount: MIN_COUNT })).toEqual(['快忘']);
  });

  it('reviews a word looked up while reading before the backlog', () => {
    const DAY_MS = 24 * HOUR_MS;
    const lookedUp: WordStatistics = {
      ...tracked(1),
      flashcard: {
        ...srs(-HOUR_MS),
        lastReviewed: NOW - 10 * DAY_MS,
        srs: { ...srs(-HOUR_MS).srs, stability: 365, scheduledDays: 90 },
      },
    };
    const overdue: WordStatistics = {
      ...tracked(1),
      flashcard: { ...srs(-10 * DAY_MS), lastReviewed: NOW - 15 * DAY_MS },
    };
    const stats: Statistics = { 很久: overdue, 查過: lookedUp };

    expect(words(stats, NOW, { maxCards: 1, maxNewCards: 0, minCount: MIN_COUNT })).toEqual(['查過']);
  });

  it('orders equally recallable due reviews most overdue first', () => {
    const stats: Statistics = {
      最近: scheduled(-HOUR_MS),
      很久: scheduled(-100 * HOUR_MS),
      中間: scheduled(-10 * HOUR_MS),
    };

    expect(words(stats)).toEqual(['很久', '中間', '最近']);
  });

  it('gates unseen words on the exposure threshold', () => {
    const stats: Statistics = { 幾次: tracked(MIN_COUNT - 1), 很多次: tracked(MIN_COUNT) };
    expect(words(stats)).toEqual(['很多次']);
  });

  it('lets a pinned word skip the exposure threshold', () => {
    const stats: Statistics = { 一次: { ...tracked(1), pinned: true } };
    expect(words(stats)).toEqual(['一次']);
  });

  it('leaves retired words out of the session', () => {
    const stats: Statistics = {
      退休: { ...scheduled(-HOUR_MS), suppressed: true },
      繼續: scheduled(-HOUR_MS),
    };

    expect(words(stats)).toEqual(['繼續']);
  });

  it('keeps a reviewed word eligible however rarely it was hovered', () => {
    const stats: Statistics = { 你好: scheduled(-HOUR_MS) };
    expect(stats['你好']!.count).toBeLessThan(2);
    expect(words(stats)).toEqual(['你好']);
  });

  it('puts due reviews ahead of unseen words', () => {
    const stats: Statistics = { 新字: tracked(5), 舊字: scheduled(-HOUR_MS) };
    expect(words(stats)[0]).toBe('舊字');
  });

  it('introduces the commonest unseen words first', () => {
    const stats: Statistics = {
      罕見: { ...tracked(5), rank: 9000 },
      常見: { ...tracked(5), rank: 50 },
      中等: { ...tracked(5), rank: 1200 },
    };

    expect(words(stats)).toEqual(['常見', '中等', '罕見']);
  });

  it('puts words the corpus never ranked behind ranked ones', () => {
    const stats: Statistics = {
      沒有排名: tracked(50),
      有排名: { ...tracked(5), rank: 8000 },
    };

    expect(words(stats)).toEqual(['有排名', '沒有排名']);
  });

  it('falls back to hover count when neither word is ranked', () => {
    const stats: Statistics = { 很少: tracked(5), 很多: tracked(20) };
    expect(words(stats)).toEqual(['很多', '很少']);
  });

  it('caps how many unseen words enter one session', () => {
    const stats: Statistics = {};
    for (let i = 0; i < 30; i++) stats[`字${i}`] = tracked(5);

    expect(selectSession(stats, NOW)).toHaveLength(10);
  });

  it('is empty when nothing is tracked', () => {
    expect(selectSession({}, NOW)).toEqual([]);
  });

  describe('with the reader\'s limits', () => {
    const limits = { maxCards: 3, maxNewCards: 2, minCount: 2 };

    it('caps unseen words at the reader\'s new-card limit', () => {
      const stats: Statistics = {};
      for (let i = 0; i < 30; i++) stats[`字${i}`] = tracked(5);

      expect(selectSession(stats, NOW, limits)).toHaveLength(2);
    });

    it('fills the session with due reviews up to the reader\'s size before any new word', () => {
      const stats: Statistics = {
        一: scheduled(-HOUR_MS),
        二: scheduled(-2 * HOUR_MS),
        三: scheduled(-3 * HOUR_MS),
        四: scheduled(-4 * HOUR_MS),
        新: tracked(5),
      };

      expect(words(stats, NOW, limits)).toEqual(['四', '三', '二']);
    });

    it('enrols unseen words at the reader\'s threshold', () => {
      const stats: Statistics = { 一次: tracked(1), 兩次: tracked(2) };
      expect(words(stats, NOW, limits)).toEqual(['兩次']);
    });

    it('offers no new cards when the reader has turned them off', () => {
      const stats: Statistics = { 新: tracked(5), 舊: scheduled(-HOUR_MS) };
      expect(words(stats, NOW, { ...limits, maxNewCards: 0 })).toEqual(['舊']);
    });
  });

  it('carries the context sentence on the card', () => {
    const stats: Statistics = { 你好: { ...scheduled(-HOUR_MS), context: '你好嗎' } };
    expect(selectSession(stats, NOW)[0]!.context?.text).toBe('你好嗎');
  });

  // Each card is answered once a session, so its review count picks the next
  // sentence and a cloze is not cut from the same one every time.
  it('turns to the next sentence as the card is reviewed', () => {
    const contexts = ['你好嗎', '跟他說你好', '你好，歡迎光臨'].map((text, i) => ({ text, seen: i }));
    const withReviews = (reviews: number): Statistics => ({
      你好: { ...tracked(1), contexts, flashcard: { ...srs(-HOUR_MS), reviews } },
    });

    expect(selectSession(withReviews(1), NOW)[0]!.context?.text).toBe('跟他說你好');
    expect(selectSession(withReviews(2), NOW)[0]!.context?.text).toBe('你好，歡迎光臨');
    expect(selectSession(withReviews(3), NOW)[0]!.context?.text).toBe('你好嗎');
  });
});

describe('partnersOf', () => {
  it('lists recorded mix-ups before dictionary lookalikes', () => {
    const stats: Statistics = {
      清: { ...tracked(5), confusedWith: { 請: 1 } },
      晴: tracked(1),
      請: tracked(1),
    };
    expect(partnersOf('清', stats, { 清: ['晴'] })).toEqual(['請', '晴']);
  });

  it('leaves out retired and untracked words', () => {
    const stats: Statistics = { 清: tracked(5), 晴: { ...tracked(1), suppressed: true } };
    expect(partnersOf('清', stats, { 清: ['晴', '情'] })).toEqual([]);
  });
});

describe('reviewTimes', () => {
  it('lists the soonest review first, retired words aside', () => {
    const stats: Statistics = {
      早: { ...scheduled(-HOUR_MS), suppressed: true },
      中: scheduled(2 * HOUR_MS),
      晚: scheduled(HOUR_MS),
      新: tracked(5),
    };
    expect(reviewTimes(stats)).toEqual([NOW + HOUR_MS, NOW + 2 * HOUR_MS]);
  });

  it('is empty with nothing scheduled', () => {
    expect(reviewTimes({ 新: tracked(5) })).toEqual([]);
  });
});
