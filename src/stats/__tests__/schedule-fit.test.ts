import { describe, it, expect } from 'vitest';
import { countFittable, logLoss, reviewsByCard, splitHoldout, trainingSet } from '../schedule-fit.js';
import type { ReviewHistory } from '../../shared/types.js';

const DAY = 1440;

describe('reviewsByCard', () => {
  it('drops a card first reviewed before the history began, and splits a word studied anew', () => {
    const history: ReviewHistory = [
      ['舊', 0, 3, 5, 2],
      ['舊', 10 * DAY, 3, 10, 2],
      ['新', 0, 3, -1, 0],
      ['新', 2 * DAY, 1, 2, 2],
      ['新', 30 * DAY, 3, -1, 0],
    ];

    expect(reviewsByCard(history).map(card => card.map(review => review.minute))).toEqual([
      [0, 2 * DAY],
      [30 * DAY],
    ]);
  });
});

describe('trainingSet', () => {
  it('makes one item per review a day or more after the last, each the card so far', () => {
    const cards = reviewsByCard([
      ['字', 0, 3, -1, 0],
      ['字', 10, 3, 0, 1],
      ['字', 2 * DAY, 3, 2, 2],
      ['字', 8 * DAY, 1, 6, 2],
    ]);

    expect(trainingSet(cards)).toEqual({
      ratings: [3, 3, 3, 3, 3, 3, 1],
      deltaTs: [0, 0, 2, 0, 0, 2, 6],
      lengths: [3, 4],
    });
    expect(countFittable(cards)).toBe(2);
  });
});

describe('logLoss', () => {
  it('scores only repeat reviews, lower when they go as predicted', () => {
    const recalled = reviewsByCard([['字', 0, 3, -1, 0], ['字', 3 * DAY, 3, 3, 2]]);
    const forgotten = reviewsByCard([['字', 0, 3, -1, 0], ['字', 3 * DAY, 1, 3, 2]]);

    expect(logLoss(reviewsByCard([['字', 0, 3, -1, 0]]))).toBeUndefined();
    expect(logLoss(recalled)!).toBeLessThan(logLoss(forgotten)!);
  });
});

describe('splitHoldout', () => {
  it('holds one card in five out of training, never splitting a card', () => {
    const { training, heldOut } = splitHoldout(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']);

    expect(heldOut).toEqual(['e', 'j']);
    expect(training).toEqual(['a', 'b', 'c', 'd', 'f', 'g', 'h', 'i']);
  });
});
