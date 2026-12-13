import type { Database } from 'sql.js';
import type {
  DefinitionResult, FlashcardProgress, FlashcardRating, Statistics, WordStatistics,
} from '../shared/types.js';
import type { ScriptPreference } from '../shared/settings.js';
import { DEFAULT_RETENTION, reviewCard } from '../shared/scheduler.js';

/** What the reader's own cards are scheduled with, so imported ones match them. */
export interface Scheduling {
  /** The `desiredRetention` setting, as a fraction. */
  retention: number;
  /** The reader's fitted FSRS weights, if any. */
  weights?: readonly number[] | undefined;
}

const DEFAULT_SCHEDULING: Scheduling = { retention: DEFAULT_RETENTION };

/** A file that cannot be imported, with a message fit to show the reader. */
export class PlecoImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlecoImportError';
  }
}

/** A Pleco card the reader has reviewed at least once. */
export interface PlecoCard {
  /** The headword as Pleco leads with it, in either script. */
  headword: string;
  /** The headword in the other script; the same as `headword` where they agree. */
  alternate: string;
  /** One digit per review, oldest first. */
  grades: string;
  firstReviewed: number;
  lastReviewed: number;
  /** Set where the dictionary confirmed `headword` is in the reader's chosen script. */
  placed?: true;
}

/**
 * Pleco records each review as a digit from 1 to 6. It does not document
 * them; 6 is by far the commonest final grade, so it is read as an ordinary
 * pass rather than as Easy, which would space every card too far apart.
 */
const RATINGS: Readonly<Record<string, FlashcardRating>> = {
  1: 'again',
  2: 'again',
  3: 'hard',
  4: 'hard',
  5: 'hard',
  6: 'good',
};

const REQUIRED_TABLES = ['pleco_flash_cards', 'pleco_flash_scorefiles'];

function rows(db: Database, sql: string): unknown[][] {
  return db.exec(sql)[0]?.values ?? [];
}

/** Pleco separates a headword's syllables with `@`, which no reader typed. */
function headword(value: unknown): string {
  return typeof value === 'string' ? value.replace(/@/g, '').trim() : '';
}

/**
 * The reviewed cards of a Pleco flashcard backup (`.pqb`). Pleco keeps one
 * score table per score file; the first one is read, which is the only one
 * unless the reader made more.
 */
export function readPlecoCards(db: Database): PlecoCard[] {
  // sql.js opens any bytes and only finds them not to be SQLite at the first query.
  let tables: Set<unknown>;
  try {
    tables = new Set(rows(db, "SELECT name FROM sqlite_master WHERE type = 'table'").map(([name]) => name));
  } catch {
    tables = new Set();
  }
  if (!REQUIRED_TABLES.every(table => tables.has(table))) {
    throw new PlecoImportError('This file is not a Pleco flashcard backup.');
  }

  const scoreFile = rows(db, 'SELECT id FROM pleco_flash_scorefiles ORDER BY sort, id LIMIT 1')[0]?.[0];
  const scores = `pleco_flash_scores_${scoreFile}`;
  if (!Number.isInteger(scoreFile) || !tables.has(scores)) return [];

  return rows(db, `
    SELECT c.hw, c.althw, s.history, s.firstreviewedtime, s.lastreviewedtime
    FROM pleco_flash_cards c JOIN "${scores}" s ON s.card = c.id
    WHERE s.reviewed > 0 AND s.history <> ''
  `).flatMap(([hw, althw, history, first, last]) => {
    const word = headword(hw);
    if (!word || typeof history !== 'string' || typeof first !== 'number' || typeof last !== 'number') return [];
    return [{
      headword: word,
      alternate: headword(althw) || word,
      grades: history,
      firstReviewed: first * 1000,
      lastReviewed: Math.max(first, last) * 1000,
    }];
  });
}

/**
 * The card's Pleco reviews replayed through this extension's scheduler. Pleco
 * keeps only the first and last review times, so the reviews between are
 * spread evenly across them.
 */
export function plecoProgress(
  card: PlecoCard,
  { retention, weights }: Scheduling = DEFAULT_SCHEDULING,
): FlashcardProgress | undefined {
  const ratings = [...card.grades].flatMap(grade => RATINGS[grade] ?? []);
  const span = card.lastReviewed - card.firstReviewed;

  let progress: FlashcardProgress | undefined;
  ratings.forEach((rating, index) => {
    const at = ratings.length === 1 ? card.lastReviewed : card.firstReviewed + span * index / (ratings.length - 1);
    progress = reviewCard(progress, rating, new Date(at), retention, weights);
  });
  return progress;
}

/**
 * The cards led by the reader's chosen script. Pleco does not record which of
 * a card's two forms is traditional, so the dictionary is asked; a card it
 * cannot place keeps Pleco's order.
 */
export async function inScript(
  cards: PlecoCard[],
  script: ScriptPreference,
  lookup: (word: string) => Promise<DefinitionResult | undefined>,
): Promise<PlecoCard[]> {
  if (script === 'as-written') return cards;
  return Promise.all(cards.map(async (card) => {
    if (card.headword === card.alternate) return card;
    const definition = await lookup(card.headword).catch(() => undefined);
    const entry = [...definition?.mandarin.entries ?? [], ...definition?.cantonese.entries ?? []].find(e =>
      (e.traditional === card.headword && e.simplified === card.alternate)
      || (e.traditional === card.alternate && e.simplified === card.headword));
    if (!entry) return card;
    return entry[script] === card.alternate
      ? { ...card, headword: card.alternate, alternate: card.headword, placed: true }
      : { ...card, placed: true };
  }));
}

/**
 * The record with each placed card's word moved into the reader's chosen
 * script, so an earlier import's other form does not outlive the setting. A
 * word held in both forms is left as it is: two records cannot be merged into
 * one without losing one's reviews.
 */
export function moveToScript(existing: Statistics, cards: PlecoCard[]): Statistics {
  const moved = { ...existing };
  for (const card of cards) {
    if (!card.placed || !holds(moved, card.alternate) || holds(moved, card.headword)) continue;
    moved[card.headword] = moved[card.alternate]!;
    delete moved[card.alternate];
  }
  return moved;
}

function holds(statistics: Statistics, word: string): boolean {
  return Object.prototype.hasOwnProperty.call(statistics, word);
}

/**
 * The Pleco cards as a record to merge into `existing`. A word is filed under
 * whichever form the record already holds, else Pleco's own headword. Each is
 * pinned into the deck, except a word the reader retired here: that decision
 * is theirs, and the merge keeps it.
 */
export function plecoStatistics(
  cards: PlecoCard[],
  existing: Statistics,
  now: number = Date.now(),
  scheduling: Scheduling = DEFAULT_SCHEDULING,
): Statistics {
  const imported: Statistics = {};

  for (const card of cards) {
    const flashcard = plecoProgress(card, scheduling);
    if (!flashcard) continue;

    const key = holds(existing, card.alternate) && !holds(existing, card.headword) ? card.alternate : card.headword;
    const previous = imported[key]?.flashcard?.lastReviewed;
    if (previous !== undefined && previous >= card.lastReviewed) continue;

    const word: WordStatistics = { count: 0, firstSeen: card.firstReviewed, lastSeen: card.lastReviewed, flashcard };
    const held = existing[key];
    if (!held?.suppressed) {
      word.pinned = true;
      // Without a newer decision the merge keeps the record's own, which for a
      // word not yet pinned here would leave it out of the deck.
      if (held && !held.pinned) word.statusAt = now;
    }
    imported[key] = word;
  }

  return imported;
}
