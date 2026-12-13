import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  roundTo,
  Rating,
  State,
  type Card,
  type FSRS,
  type Grade,
} from 'ts-fsrs';
import type { FlashcardProgress, FlashcardRating, SrsState } from './types.js';

/**
 * Review scheduling, delegated to FSRS rather than hand-rolled: the four
 * ratings the review UI already offers are exactly FSRS's grade scale, and the
 * algorithm decides *when* a word comes back instead of the deck being
 * reshuffled at random every session.
 *
 * `SrsState` is a compact projection of the FSRS card — epoch-millisecond
 * dates and rounded reals — because every tracked word's progress shares a
 * single `chrome.storage` item.
 */

/** Recall probability FSRS aims for when a word comes due; Anki's default. */
export const DEFAULT_RETENTION = 0.9;

const schedulers = new Map<string, FSRS>();

/**
 * Fuzz spreads out the words met together in one reading session, which would
 * otherwise come due on the same days for as long as they are reviewed. It is
 * seeded from the review time and the card, so the same `now` gives the same
 * interval.
 *
 * `weights` are the reader's fitted FSRS parameters, when they have any
 * (`schedule-parameters.ts`); FSRS's defaults otherwise.
 */
export function schedulerFor(retention: number, weights?: readonly number[]): FSRS {
  const key = `${retention}|${weights?.join(',') ?? ''}`;
  let scheduler = schedulers.get(key);
  if (!scheduler) {
    scheduler = fsrs(generatorParameters({
      enable_fuzz: true,
      request_retention: retention,
      ...(weights && { w: weights }),
    }));
    schedulers.set(key, scheduler);
  }
  return scheduler;
}

const GRADES: Readonly<Record<FlashcardRating, Grade>> = {
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
  easy: Rating.Easy,
};

/** Stability at which a word counts as mastered: recalled ~two months on. */
const MASTERED_STABILITY_DAYS = 60;

/** Below this recall probability a word has lapsed out of `mastered` again. */
const MASTERED_RETRIEVABILITY = 0.7;

/**
 * Failures before a card is treated as a leech. FSRS answers a lapse by
 * shortening the interval, which is the right response to forgetting but not
 * to a card that keeps being forgotten: past this many, the interval is not
 * what is wrong, and drilling it on repeat costs the session slots every other
 * word could have used.
 */
export const LEECH_LAPSES = 8;

const PRECISION = 4;

/**
 * FSRS rejects a review dated before the last one. A device whose clock has
 * gone backwards must not take the review down with it.
 */
function reviewTime(progress: FlashcardProgress | undefined, now: Date): Date {
  const last = progress?.lastReviewed;
  return last !== undefined && last > now.getTime() ? new Date(last) : now;
}

function toCard(progress: FlashcardProgress | undefined, now: Date): Card {
  const srs = progress?.srs;
  if (!srs) return createEmptyCard(now);

  return {
    due: new Date(srs.due),
    stability: srs.stability,
    difficulty: srs.difficulty,
    scheduled_days: srs.scheduledDays,
    learning_steps: srs.learningSteps,
    reps: progress?.reviews ?? 0,
    lapses: srs.lapses,
    state: srs.state as State,
    ...(progress?.lastReviewed !== undefined && { last_review: new Date(progress.lastReviewed) }),
  };
}

function toSrsState(card: Card): SrsState {
  return {
    due: card.due.getTime(),
    stability: roundTo(card.stability, PRECISION),
    difficulty: roundTo(card.difficulty, PRECISION),
    scheduledDays: card.scheduled_days,
    learningSteps: card.learning_steps,
    lapses: card.lapses,
    state: card.state,
  };
}

/**
 * Apply a rating and return the word's updated progress, scheduling included.
 * Given the `now`, `retention` and `weights` that {@link previewSchedule} was given, the
 * word comes due exactly when its button said.
 */
export function reviewCard(
  progress: FlashcardProgress | undefined,
  rating: FlashcardRating,
  now: Date = new Date(),
  retention: number = DEFAULT_RETENTION,
  weights?: readonly number[],
): FlashcardProgress {
  const at = reviewTime(progress, now);
  const { card } = schedulerFor(retention, weights).next(toCard(progress, at), at, GRADES[rating]);
  const correct = rating !== 'again';

  return {
    reviews: card.reps,
    correct: (progress?.correct ?? 0) + (correct ? 1 : 0),
    consecutiveCorrect: correct ? (progress?.consecutiveCorrect ?? 0) + 1 : 0,
    lastRating: rating,
    lastReviewed: at.getTime(),
    srs: toSrsState(card),
  };
}

/**
 * When each rating would bring the word back, without recording anything. The
 * reader is being asked to grade their own recall, and the four buttons mean
 * nothing until they say what they cost.
 */
export function previewSchedule(
  progress: FlashcardProgress | undefined,
  now: Date = new Date(),
  retention: number = DEFAULT_RETENTION,
  weights?: readonly number[],
): Record<FlashcardRating, number> {
  const at = reviewTime(progress, now);
  const scheduler = schedulerFor(retention, weights);
  const card = toCard(progress, at);
  const preview = {} as Record<FlashcardRating, number>;

  for (const [rating, grade] of Object.entries(GRADES) as Array<[FlashcardRating, Grade]>) {
    preview[rating] = scheduler.next(card, at, grade).card.due.getTime();
  }

  return preview;
}

/**
 * A card that has been forgotten so often that rescheduling it is not the
 * answer. `leechBase` is the lapse count when the reader last put the word
 * back after it was buried: lapses never reset, so judged by the full count a
 * restored leech would be buried again by its next answer. From that point it
 * gets half the allowance again, as Anki re-alerts a leech at half its
 * threshold.
 */
export function isLeech(progress: FlashcardProgress | undefined, leechBase?: number): boolean {
  const lapses = progress?.srs?.lapses ?? 0;
  return leechBase === undefined
    ? lapses >= LEECH_LAPSES
    : lapses - leechBase >= LEECH_LAPSES / 2;
}

const DAY_MS = 86_400_000;

/**
 * A word dwelled on while reading, after it has left the learning steps, most
 * likely failed to come back on its own: the most honest recall test the
 * extension ever sees. It is made due now so the next session asks about it,
 * rather than months on. No rating reaches FSRS — a hover is not a graded
 * answer, and the reader may only have wanted the Cantonese reading — so the
 * session's answer is what reschedules it.
 */
export function pullForward(progress: FlashcardProgress, now: number): FlashcardProgress {
  const srs = progress.srs;
  if (!srs || srs.state !== State.Review || srs.due <= now) return progress;
  return { ...progress, srs: { ...srs, due: now } };
}

/**
 * Whether the card was made due early by {@link pullForward}. A review sets
 * `due` exactly `scheduledDays` after the review, so an earlier `due` can only
 * have come from a lookup, and the card's own record says so without another
 * field to store.
 */
export function isPulledForward(progress: FlashcardProgress | undefined): boolean {
  const srs = progress?.srs;
  if (srs?.state !== State.Review || progress?.lastReviewed === undefined) return false;
  return srs.due < progress.lastReviewed + srs.scheduledDays * DAY_MS;
}

/** Never-reviewed words are due immediately. */
export function dueAt(progress: FlashcardProgress | undefined): number {
  return progress?.srs?.due ?? 0;
}

export function isDue(progress: FlashcardProgress | undefined, now: number = Date.now()): boolean {
  return dueAt(progress) <= now;
}

/** Probability the word is still recalled right now, per the forgetting curve. */
export function retrievability(
  progress: FlashcardProgress | undefined,
  now: Date = new Date(),
): number {
  if (!progress?.srs) return 0;
  // The forgetting curve does not depend on the retention target.
  return schedulerFor(DEFAULT_RETENTION).retrievability(toCard(progress, now), now);
}

/**
 * True once a word is both durable and still likely to be recalled today, so
 * `mastered` lapses on its own when the review never happens.
 */
export function isMastered(progress: FlashcardProgress, now: Date = new Date()): boolean {
  const srs = progress.srs;
  if (!srs || srs.stability < MASTERED_STABILITY_DAYS) return false;
  return retrievability(progress, now) >= MASTERED_RETRIEVABILITY;
}

export function isLearning(progress: FlashcardProgress): boolean {
  const state = progress.srs?.state;
  return state === undefined || state === State.Learning || state === State.Relearning;
}
