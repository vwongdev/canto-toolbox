import { describe, it, expect } from 'vitest';
import {
  activityDays,
  activityLevel,
  bandCoverage,
  currentStreak,
  forecast,
  trueRetention,
  BAND_SIZES,
} from '../insights.js';
import { REVIEW_STATE } from '../../shared/review-history.js';
import { bandForRank } from '../../shared/frequency.js';
import type { FlashcardProgress, FrequencyBand, Statistics } from '../../shared/types.js';

// Local noon on a Sunday, so day boundaries hold in whatever zone this runs in.
const NOW = new Date(2026, 8, 27, 12).getTime();
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function progress(extra: Partial<FlashcardProgress> = {}, srs: Partial<NonNullable<FlashcardProgress['srs']>> = {}): FlashcardProgress {
  return {
    reviews: 4,
    correct: 3,
    consecutiveCorrect: 2,
    srs: {
      due: NOW + DAY_MS,
      stability: 5,
      difficulty: 5,
      scheduledDays: 5,
      learningSteps: 0,
      lapses: 0,
      state: 2,
      ...srs,
    },
    ...extra,
  };
}

function word(extra: Partial<Statistics[string]> = {}): Statistics[string] {
  return { count: 3, firstSeen: 1, lastSeen: 2, ...extra };
}

describe('forecast', () => {
  it('has one entry per day starting today', () => {
    const days = forecast({}, NOW);

    expect(days).toHaveLength(14);
    expect(days[0]!.start).toBe(new Date(2026, 8, 27).getTime());
    expect(days[13]!.start).toBe(new Date(2026, 9, 10).getTime());
  });

  it('puts overdue cards on today', () => {
    const stats: Statistics = { 我: word({ flashcard: progress({}, { due: NOW - 3 * DAY_MS }) }) };
    expect(forecast(stats, NOW)[0]!.count).toBe(1);
  });

  it('leaves out cards due past the window and cards of retired words', () => {
    const stats: Statistics = {
      说话: word({ flashcard: progress({}, { due: NOW + 20 * DAY_MS }) }),
      你好: word({ suppressed: true, flashcard: progress({}, { due: NOW + HOUR_MS }) }),
    };

    expect(forecast(stats, NOW).every(day => day.count === 0)).toBe(true);
  });
});

describe('currentStreak', () => {
  it('is zero with nothing logged', () => {
    expect(currentStreak({}, NOW)).toBe(0);
  });

  it('counts back through consecutive days', () => {
    const log = { '2026-09-27': 2, '2026-09-26': 1, '2026-09-25': 5, '2026-09-23': 1 };
    expect(currentStreak(log, NOW)).toBe(3);
  });

  it('keeps yesterday\'s streak alive until today is over', () => {
    const log = { '2026-09-26': 1, '2026-09-25': 1 };
    expect(currentStreak(log, NOW)).toBe(2);
  });

  it('is broken by a whole day missed', () => {
    expect(currentStreak({ '2026-09-25': 4 }, NOW)).toBe(0);
  });
});

describe('activityDays', () => {
  it('starts on a Sunday and ends today', () => {
    const days = activityDays({}, new Date(2026, 8, 30, 12).getTime(), 2);

    expect(days[0]!.key).toBe('2026-09-20');
    expect(days.at(-1)!.key).toBe('2026-09-30');
    expect(days).toHaveLength(11);
  });

  it('carries each day\'s logged count', () => {
    const days = activityDays({ '2026-09-27': 6 }, NOW, 1);
    expect(days).toEqual([{ key: '2026-09-27', count: 6 }]);
  });
});

describe('activityLevel', () => {
  it('draws a day with no reviews as empty', () => {
    expect(activityLevel(0, 10)).toBe(0);
  });

  it('draws even a single review as at least the lightest shade', () => {
    expect(activityLevel(1, 100)).toBe(1);
  });

  it('draws the busiest day as the darkest shade', () => {
    expect(activityLevel(10, 10)).toBe(4);
  });
});

describe('BAND_SIZES', () => {
  it('matches the boundaries bands are drawn at', () => {
    let upper = 0;
    for (const band of ['core', 'common', 'frequent', 'uncommon'] as FrequencyBand[]) {
      const lower = upper + 1;
      upper += BAND_SIZES[band]!;
      expect(bandForRank(lower)).toBe(band);
      expect(bandForRank(upper)).toBe(band);
    }
  });
});

describe('bandCoverage', () => {
  it('counts known and tracked words per band', () => {
    const stats: Statistics = {
      我: word({ rank: 2, flashcard: progress() }),
      朋友: word({ rank: 166 }),
      你好: word({ rank: 2021, suppressed: true }),
      蜻蜓: word({ rank: 15065, flashcard: progress() }),
    };

    const coverage = Object.fromEntries(
      bandCoverage(stats, new Date(NOW)).map(entry => [entry.band, entry]),
    );

    expect(coverage.core).toEqual({ band: 'core', known: 1, tracked: 2, size: 1000 });
    expect(coverage.common).toMatchObject({ known: 1, tracked: 1 });
    expect(coverage.uncommon).toMatchObject({ known: 1, tracked: 1, size: 10000 });
    expect(coverage.rare).toMatchObject({ known: 0, tracked: 0, size: undefined });
  });
});

describe('trueRetention', () => {
  const minute = (time: number) => Math.floor(time / 60_000);

  it('counts reviews of cards in the Review state, recalled unless rated Again', () => {
    const retention = trueRetention([
      ['一', minute(NOW - DAY_MS), 3, 2, REVIEW_STATE],
      ['二', minute(NOW - DAY_MS), 2, 5, REVIEW_STATE],
      ['三', minute(NOW - HOUR_MS), 1, 1, REVIEW_STATE],
    ], NOW);

    expect(retention).toEqual({ reviews: 3, recalled: 2 });
  });

  it('leaves out learning and relearning steps', () => {
    const retention = trueRetention([
      ['一', minute(NOW - HOUR_MS), 3, 0, 1],
      ['二', minute(NOW - HOUR_MS), 1, 0, 3],
      ['三', minute(NOW - HOUR_MS), 3, 3, REVIEW_STATE],
    ], NOW);

    expect(retention).toEqual({ reviews: 1, recalled: 1 });
  });

  it('leaves out same-day reviews logged before the state was recorded', () => {
    const retention = trueRetention([
      ['一', minute(NOW - HOUR_MS), 1, 0],
      ['二', minute(NOW - HOUR_MS), 3, 2],
    ], NOW);

    expect(retention).toEqual({ reviews: 1, recalled: 1 });
  });

  it('leaves out first reviews and reviews older than the window', () => {
    const retention = trueRetention([
      ['一', minute(NOW - HOUR_MS), 1, -1],
      ['二', minute(NOW - 31 * DAY_MS), 1, 3],
      ['三', minute(NOW - 29 * DAY_MS), 3, 3],
    ], NOW);

    expect(retention).toEqual({ reviews: 1, recalled: 1 });
  });
});
