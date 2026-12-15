import { createEmptyCard, type Card, type Grade } from 'ts-fsrs';
import { FIRST_REVIEW } from '../shared/review-history.js';
import { DEFAULT_RETENTION, schedulerFor } from '../shared/scheduler.js';
import type { ReviewHistory, TrainingSet } from '../shared/types.js';

/**
 * Turning the review history into what the FSRS optimiser trains on, and
 * scoring a set of weights against it.
 */

/**
 * Repeat reviews needed before a fit is offered. Below a few hundred the
 * optimiser has too little to move the defaults by more than noise.
 */
export const MIN_FIT_REVIEWS = 400;

const MINUTE_MS = 60_000;

/** Keeps a prediction of exactly 0 or 1 from scoring an infinite loss. */
const EPSILON = 1e-6;

interface Review {
  minute: number;
  grade: number;
  elapsedDays: number;
}

/**
 * Each card's reviews in order. Only a card whose history starts at its first
 * review can be replayed: one first reviewed before the history was kept
 * starts with a memory state nothing recorded. A word removed and studied
 * again starts a new card at its new first review.
 */
export function reviewsByCard(history: ReviewHistory): Review[][] {
  const byWord = new Map<string, Review[]>();
  for (const [word, minute, grade, elapsedDays] of history) {
    const reviews = byWord.get(word) ?? [];
    reviews.push({ minute, grade, elapsedDays });
    byWord.set(word, reviews);
  }

  const cards: Review[][] = [];
  for (const reviews of byWord.values()) {
    reviews.sort((a, b) => a.minute - b.minute);
    let card: Review[] | undefined;
    for (const review of reviews) {
      if (review.elapsedDays === FIRST_REVIEW) {
        card = [];
        cards.push(card);
      }
      card?.push(review);
    }
  }
  return cards;
}

/**
 * One training item per review that came at least a day after the one before:
 * the card's reviews up to and including it, as the optimiser's `FSRSItem`s
 * are. Flattened, with each item's length, which is how fsrs-browser takes them.
 */
export function trainingSet(cards: readonly Review[][]): TrainingSet {
  const set: TrainingSet = { ratings: [], deltaTs: [], lengths: [] };
  for (const card of cards) {
    const deltaTs = card.map((review, i) => (i === 0 ? 0 : review.elapsedDays));
    for (let end = 1; end < card.length; end++) {
      if (deltaTs[end]! <= 0) continue;
      set.ratings.push(...card.slice(0, end + 1).map(review => review.grade));
      set.deltaTs.push(...deltaTs.slice(0, end + 1));
      set.lengths.push(end + 1);
    }
  }
  return set;
}

/** One card in this many is held out of training to score the fit on. */
const HOLDOUT_EVERY = 5;

/**
 * The cards to train on and the cards to score the fit on. Scored on the
 * reviews it was trained on, a fit nearly always beats the weights it would
 * replace, so the comparison could never turn one down. Whole cards are held
 * out, since a card's later reviews replay its earlier ones.
 */
export function splitHoldout<T>(cards: readonly T[]): { training: T[]; heldOut: T[] } {
  const training: T[] = [];
  const heldOut: T[] = [];
  cards.forEach((card, i) => (i % HOLDOUT_EVERY === HOLDOUT_EVERY - 1 ? heldOut : training).push(card));
  return { training, heldOut };
}

/** How many training items {@link trainingSet} would make, without making them. */
export function countFittable(cards: readonly Review[][]): number {
  return cards.reduce(
    (count, card) => count + card.slice(1).filter(review => review.elapsedDays > 0).length,
    0,
  );
}

/**
 * Mean log loss of the recall the weights predicted for each repeat review,
 * replayed through the scheduler the extension reviews with. Lower is better;
 * undefined with no repeat review to score.
 */
export function logLoss(cards: readonly Review[][], weights?: readonly number[]): number | undefined {
  const scheduler = schedulerFor(DEFAULT_RETENTION, weights);
  let total = 0;
  let scored = 0;

  for (const card of cards) {
    let state: Card | undefined;
    for (const review of card) {
      const at = new Date(review.minute * MINUTE_MS);
      state ??= createEmptyCard(at);
      if (review.elapsedDays > 0) {
        const predicted = Math.min(1 - EPSILON, Math.max(EPSILON, scheduler.retrievability(state, at)));
        total -= Math.log(review.grade > 1 ? predicted : 1 - predicted);
        scored++;
      }
      state = scheduler.next(state, at, review.grade as Grade).card;
    }
  }

  return scored === 0 ? undefined : total / scored;
}
