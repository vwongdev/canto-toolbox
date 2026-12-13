import { describe, it, expect } from 'vitest';
import {
  dueAt,
  isDue,
  isLearning,
  isMastered,
  previewSchedule,
  retrievability,
  reviewCard,
} from '../scheduler.js';
import type { FlashcardProgress } from '../types.js';

const NOW = new Date('2026-01-01T00:00:00Z');
const DAY_MS = 86_400_000;

/** Drill a word to the point the scheduler considers it durable. */
function drill(reviews: number, rating: 'good' | 'easy' = 'easy'): FlashcardProgress {
  let progress: FlashcardProgress | undefined;
  let at = NOW;

  for (let i = 0; i < reviews; i++) {
    progress = reviewCard(progress, rating, at);
    at = new Date(progress.srs!.due);
  }

  return progress!;
}

describe('reviewCard', () => {
  it('schedules a first review from an unseen word', () => {
    const progress = reviewCard(undefined, 'good', NOW);

    expect(progress.reviews).toBe(1);
    expect(progress.lastRating).toBe('good');
    expect(progress.lastReviewed).toBe(NOW.getTime());
    expect(progress.srs!.due).toBeGreaterThan(NOW.getTime());
  });

  it('brings a lapsed word back sooner than a recalled one', () => {
    const again = reviewCard(undefined, 'again', NOW);
    const easy = reviewCard(undefined, 'easy', NOW);

    expect(again.srs!.due).toBeLessThan(easy.srs!.due);
  });

  it('pushes the interval out as a word is recalled repeatedly', () => {
    const early = drill(2);
    const later = drill(5);

    expect(later.srs!.stability).toBeGreaterThan(early.srs!.stability);
    expect(later.reviews).toBe(5);
  });

  it('resets the streak on a failed recall but keeps the review count', () => {
    const recalled = reviewCard(reviewCard(undefined, 'good', NOW), 'good', NOW);
    expect(recalled.consecutiveCorrect).toBe(2);

    const lapsed = reviewCard(recalled, 'again', NOW);
    expect(lapsed.consecutiveCorrect).toBe(0);
    expect(lapsed.reviews).toBe(3);
  });

  it('counts Hard as a recall, as the session summary does', () => {
    const progress = reviewCard(reviewCard(undefined, 'good', NOW), 'hard', NOW);

    expect(progress.correct).toBe(2);
    expect(progress.consecutiveCorrect).toBe(2);
  });

  it('survives the JSON round trip through storage', () => {
    const progress = reviewCard(undefined, 'good', NOW);
    const restored = JSON.parse(JSON.stringify(progress)) as FlashcardProgress;

    expect(reviewCard(restored, 'good', NOW).srs!.stability).toBe(
      reviewCard(progress, 'good', NOW).srs!.stability
    );
  });
});

describe('isDue', () => {
  it('treats a never-reviewed word as due', () => {
    expect(isDue(undefined, NOW.getTime())).toBe(true);
    expect(dueAt(undefined)).toBe(0);
  });

  it('holds back a word that was just recalled', () => {
    const progress = reviewCard(undefined, 'easy', NOW);
    expect(isDue(progress, NOW.getTime())).toBe(false);
  });

  it('releases the word once its due date passes', () => {
    const progress = reviewCard(undefined, 'easy', NOW);
    expect(isDue(progress, progress.srs!.due + 1)).toBe(true);
  });
});

describe('isMastered', () => {
  it('is false while a word is still in its learning steps', () => {
    const progress = reviewCard(undefined, 'good', NOW);
    expect(isLearning(progress)).toBe(true);
    expect(isMastered(progress, NOW)).toBe(false);
  });

  it('is true for a durable word reviewed on schedule', () => {
    const progress = drill(6);
    expect(progress.srs!.stability).toBeGreaterThanOrEqual(60);
    expect(isMastered(progress, new Date(progress.lastReviewed!))).toBe(true);
  });

  it('lapses once too long has passed without a review', () => {
    const progress = drill(6);
    const longAfter = new Date(progress.lastReviewed! + progress.srs!.stability * DAY_MS * 10);

    expect(retrievability(progress, longAfter)).toBeLessThan(0.7);
    expect(isMastered(progress, longAfter)).toBe(false);
  });
});

describe('scheduling options', () => {
  it('brings a word back sooner the higher the retention asked for', () => {
    const progress = drill(4);
    const at = new Date(progress.srs!.due);

    const relaxed = reviewCard(progress, 'good', at, 0.8).srs!.due;
    const strict = reviewCard(progress, 'good', at, 0.95).srs!.due;

    expect(strict).toBeLessThan(relaxed);
  });

  // Words met in one reading session are introduced together; without fuzz
  // they would keep coming due on the same days.
  it('spreads the same card reviewed at slightly different times', () => {
    const progress = drill(4);
    const due = progress.srs!.due;

    const intervals = new Set(
      Array.from({ length: 20 }, (_, i) => reviewCard(progress, 'good', new Date(due + i)).srs!.scheduledDays),
    );

    expect(intervals.size).toBeGreaterThan(1);
  });
});

describe('previewSchedule', () => {
  it('prices the four ratings further and further out', () => {
    const progress = drill(3);
    const preview = previewSchedule(progress, new Date(progress.srs!.due));

    expect(preview.again).toBeLessThan(preview.hard);
    expect(preview.hard).toBeLessThan(preview.good);
    expect(preview.good).toBeLessThan(preview.easy);
  });

  it('prices a word the deck has never seen', () => {
    const preview = previewSchedule(undefined, NOW);

    expect(preview.again).toBeGreaterThanOrEqual(NOW.getTime());
    expect(preview.easy).toBeGreaterThan(preview.again);
  });

  it('survives a clock that has gone backwards', () => {
    const progress = drill(3);
    const before = new Date(progress.lastReviewed! - DAY_MS);

    expect(() => previewSchedule(progress, before)).not.toThrow();
  });

  it('prices each rating at exactly the interval the review then sets', () => {
    const progress = drill(4);
    const at = new Date(progress.srs!.due + DAY_MS);
    const preview = previewSchedule(progress, at, 0.85);

    for (const rating of ['again', 'hard', 'good', 'easy'] as const) {
      expect(reviewCard(progress, rating, at, 0.85).srs!.due).toBe(preview[rating]);
    }
  });

  it('records nothing', () => {
    const progress = drill(3);
    const before = structuredClone(progress);

    previewSchedule(progress, new Date(progress.srs!.due));

    expect(progress).toEqual(before);
  });
});

describe('fitted weights', () => {
  it('schedule a review differently from the defaults', () => {
    const progress = drill(4, 'good');
    const later = new Date(progress.srs!.due);
    const weights = [
      0.1026, 0.6259, 1.1165, 4.0156, 6.5104, 0.7219, 2.9015, 0.0739, 1.7582, 0.2894, 0.6809,
      1.5737, 0.0554, 0.3709, 1.7116, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1,
    ];

    expect(reviewCard(progress, 'good', later, 0.9, weights).srs!.due)
      .not.toBe(reviewCard(progress, 'good', later).srs!.due);
    expect(previewSchedule(progress, later, 0.9, weights).good)
      .toBe(reviewCard(progress, 'good', later, 0.9, weights).srs!.due);
  });
});
