import { dueAt, isDue } from '../shared/scheduler.js';
import { confusionsOf, isEnrolled } from '../shared/statistics-utils.js';
import { DEFAULT_SETTINGS, type Settings } from '../shared/settings.js';
import { contextForReview } from '../shared/word-contexts.js';
import type {
  Confusables,
  ContextSighting,
  Statistics,
  WordStatistics,
} from '../shared/types.js';

/** How big a session is and what may enter it, as the reader has set them. */
export type SessionLimits = Pick<Settings, 'maxCards' | 'maxNewCards' | 'minCount'>;

export interface ReviewCard {
  word: string;
  /**
   * One of the sentences the word was met in, when any was captured — a
   * different one each time this card comes round, see `contextForReview`.
   */
  context?: ContextSighting;
}

/**
 * The words `word` could be taken for, in the order an answer offers them:
 * the ones the reader has actually mixed it up with first, then the
 * lookalikes from the dictionary, which this page does not have. Only words
 * still in the deck count — a retired word is one the reader has said they
 * know.
 */
export function partnersOf(
  word: string,
  statistics: Statistics,
  confusables: Confusables = {},
): string[] {
  const partners = new Set([...confusionsOf(statistics[word]), ...(confusables[word] ?? [])]);
  partners.delete(word);
  return [...partners].filter(partner => statistics[partner] && !statistics[partner].suppressed);
}

function toCard(word: string, stat: WordStatistics): ReviewCard {
  const context = contextForReview(stat, stat.flashcard?.reviews ?? 0);
  return {
    word,
    ...(context && { context }),
  };
}

/**
 * The card this word offers the session: owed once its schedule is due, new
 * while it has none and has cleared the exposure gate.
 */
function chooseCard(
  word: string,
  stat: WordStatistics,
  now: number,
  minCount: number,
): { card: ReviewCard; due: number } | { card: ReviewCard; introduce: true } | null {
  const progress = stat.flashcard;
  if (progress?.srs) {
    return isDue(progress, now) ? { card: toCard(word, stat), due: dueAt(progress) } : null;
  }
  return isEnrolled(stat, minCount) ? { card: toCard(word, stat), introduce: true } : null;
}

/**
 * Which unseen word is worth a session slot. The commonest word the reader has
 * met pays back the most for the same effort, so new cards follow the corpus
 * rank rather than arriving in whatever order a shuffle produced. A word the
 * corpus never ranked is rarer than its cap and goes last; ties fall back to
 * how often the reader has actually met it.
 */
function compareNewWords(a: WordStatistics, b: WordStatistics): number {
  const rankA = a.rank ?? Infinity;
  const rankB = b.rank ?? Infinity;
  if (rankA !== rankB) return rankA - rankB;
  return b.count - a.count;
}

/**
 * A session is the cards the scheduler says are owed, most overdue first,
 * topped up with cards not yet introduced. Words already in the deck stay
 * eligible however rarely they are hovered; new ones still have to clear the
 * exposure gate, and retired ones are left out entirely. New cards have a cap
 * of their own inside the session's, so due reviews are never crowded out.
 */
export function selectSession(
  statistics: Statistics,
  now: number = Date.now(),
  { maxCards, maxNewCards, minCount }: SessionLimits = DEFAULT_SETTINGS,
): ReviewCard[] {
  const due: Array<{ card: ReviewCard; due: number }> = [];
  const fresh: Array<{ card: ReviewCard; stat: WordStatistics }> = [];

  for (const [word, stat] of Object.entries(statistics)) {
    if (stat.suppressed) continue;

    const chosen = chooseCard(word, stat, now, minCount);
    if (!chosen) continue;

    if ('due' in chosen) due.push(chosen);
    else fresh.push({ card: chosen.card, stat });
  }

  due.sort((a, b) => a.due - b.due);
  fresh.sort((a, b) => compareNewWords(a.stat, b.stat));

  const reviews = due.slice(0, maxCards).map(entry => entry.card);
  const room = Math.min(maxNewCards, maxCards - reviews.length);

  return [...reviews, ...fresh.slice(0, room).map(entry => entry.card)];
}

/** Epoch ms of the soonest scheduled review in the deck. */
export function nextReviewAt(statistics: Statistics): number | undefined {
  let soonest: number | undefined;

  for (const stat of Object.values(statistics)) {
    if (stat.suppressed) continue;

    const due = stat.flashcard?.srs?.due;
    if (due === undefined) continue;
    if (soonest === undefined || due < soonest) soonest = due;
  }

  return soonest;
}
