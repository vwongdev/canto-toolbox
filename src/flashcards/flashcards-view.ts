import type { ContextSighting, DefinitionResult, FlashcardRating } from '../shared/types.js';
import { createElement, setMultilineText } from '../shared/dom-element.js';
import { createContextList } from '../shared/context-sentence.js';
import { createDefinitionElement } from '../shared/definition-section.js';
import { DEFAULT_SETTINGS, type DisplaySettings } from '../shared/settings.js';
import type { ReviewCard } from './session.js';

export const ELEMENT_IDS = {
  progress: 'progress',
  progressTrack: 'progress-track',
  counter: 'counter',
  cardFront: 'card-front',
  cardBack: 'card-back',
  showAnswerContainer: 'show-answer-btn-container',
  ratingBtns: 'rating-btns',
  card: 'card',
  showAnswerBtn: 'show-answer-btn',
  showSentenceBtn: 'show-sentence-btn',
  reviewAgainBtn: 'review-again-btn',
  knowBtn: 'know-btn',
  finishedHeading: 'finished-heading',
  resultSummary: 'result-summary',
  nextReview: 'next-review',
  retiredNotice: 'retired-notice',
  retiredMessage: 'retired-message',
  undoRetireBtn: 'undo-retire-btn',
  saveNotice: 'save-notice',
  saveMessage: 'save-message',
  retrySaveBtn: 'retry-save-btn'
} as const;

/** Every control that leaves the deck for the statistics page. */
export const STATS_LINK_SELECTOR = '.stats-link';

/** Takes back the last answer; one on the review screen, one on the finished screen. */
export const UNDO_RATING_SELECTOR = '.undo-rating-btn';

export const SCREEN_IDS = {
  loading: 'loading',
  emptyState: 'empty-state',
  review: 'review',
  finished: 'finished'
} as const;

export type ScreenId = (typeof SCREEN_IDS)[keyof typeof SCREEN_IDS];

function setShown(document: Document, id: string, shown: boolean): void {
  const el = document.getElementById(id);
  if (el) el.style.display = shown ? '' : 'none';
}

export function setScreen(document: Document, id: ScreenId): void {
  for (const screenId of Object.values(SCREEN_IDS)) setShown(document, screenId, screenId === id);
}

/**
 * The empty screen covers two different situations — nothing tracked yet, and
 * a deck with nothing due — so its copy is set by the caller. Newlines become
 * line breaks to match the markup's original two-line shape.
 */
export function renderEmptyState(document: Document, message: string): void {
  setScreen(document, SCREEN_IDS.emptyState);

  const paragraph = document.getElementById(SCREEN_IDS.emptyState)?.querySelector('p');
  if (paragraph) setMultilineText(paragraph, message);
}

export function renderFinished(document: Document, correctCount: number, totalCount: number): void {
  setScreen(document, SCREEN_IDS.finished);
  const summaryEl = document.getElementById(ELEMENT_IDS.resultSummary);
  if (summaryEl) {
    summaryEl.textContent = `${correctCount} / ${totalCount} correct`;
  }
  renderNextReview(document, '');
  // The button pressed last is hidden now, and focus would fall back to the page.
  document.getElementById(ELEMENT_IDS.finishedHeading)?.focus();
}

/** When the deck next has cards, on the finished screen; empty until that is known. */
export function renderNextReview(document: Document, message: string): void {
  const nextReviewEl = document.getElementById(ELEMENT_IDS.nextReview);
  if (nextReviewEl) nextReviewEl.textContent = message;
}

/**
 * Retiring takes a word out of review and cannot be guessed at from the
 * session that carries on without it, so it is said out loud and taken back
 * with one press.
 */
export function showRetiredNotice(document: Document, word: string): void {
  const message = document.getElementById(ELEMENT_IDS.retiredMessage);
  if (message) message.textContent = `Retired ${word}.`;
  setShown(document, ELEMENT_IDS.retiredNotice, true);
}

export function hideRetiredNotice(document: Document): void {
  setShown(document, ELEMENT_IDS.retiredNotice, false);
}

/** Offers to take back the answer to `word`, or withdraws the offer when there is none. */
export function setUndoRating(document: Document, word: string | undefined): void {
  document.querySelectorAll<HTMLElement>(UNDO_RATING_SELECTOR).forEach(button => {
    button.style.display = word === undefined ? 'none' : '';
    if (word !== undefined) button.title = `Go back to ${word} and answer it again`;
  });
}

/**
 * A write that never reached the record leaves the card due as if it had never
 * been answered, so it is said out loud and offered again.
 */
export function showSaveNotice(document: Document, count: number): void {
  const message = document.getElementById(ELEMENT_IDS.saveMessage);
  if (message) message.textContent = `Couldn't save ${count} ${count === 1 ? 'change' : 'changes'}.`;
  setShown(document, ELEMENT_IDS.saveNotice, true);
}

export function hideSaveNotice(document: Document): void {
  setShown(document, ELEMENT_IDS.saveNotice, false);
}

export interface Progress {
  /** How many of the session's cards have come up, the one on screen included. */
  seen: number;
  total: number;
  /** Cards answered Again and not yet passed. */
  relearning: number;
  /** Answers given, redos included. */
  answered: number;
  /** Answers still owed, the card on screen included. */
  left: number;
}

/**
 * The counter follows the session's cards, and the bar the answers, so a card
 * answered Again still moves the bar while the counter says it is owed a redo.
 */
export function updateProgress(
  document: Document,
  { seen, total, relearning, answered, left }: Progress,
): void {
  const progressEl = document.getElementById(ELEMENT_IDS.progress);
  const trackEl = document.getElementById(ELEMENT_IDS.progressTrack);
  const counterEl = document.getElementById(ELEMENT_IDS.counter);
  const answers = answered + left;
  if (progressEl) {
    progressEl.style.width = `${(answered / answers) * 100}%`;
  }
  trackEl?.setAttribute('aria-valuenow', String(answered));
  trackEl?.setAttribute('aria-valuemax', String(answers));
  if (counterEl) {
    counterEl.textContent = `Card ${seen} of ${total}${relearning > 0 ? ` · ${relearning} to relearn` : ''}`;
  }
}

export function getCurrentWord(document: Document): string | undefined {
  return document.getElementById(ELEMENT_IDS.card)?.dataset.currentWord;
}

function isVisible(document: Document, id: string): boolean {
  const el = document.getElementById(id);
  return el !== null && el.style.display !== 'none';
}

export function isScreenVisible(document: Document, id: ScreenId): boolean {
  return isVisible(document, id);
}

/** True once the answer is revealed and the rating buttons are actionable. */
export function isAnswerVisible(document: Document): boolean {
  return isVisible(document, ELEMENT_IDS.ratingBtns);
}

/** False while a lookup is in flight, so a reveal cannot be requested twice. */
export function isAnswerRevealable(document: Document): boolean {
  return isVisible(document, ELEMENT_IDS.showAnswerContainer);
}

function createFrontSentence(card: ReviewCard & { context: ContextSighting }): HTMLElement {
  const sentence = createContextList(card.word, [{ text: card.context.text }], { label: '' });
  sentence.classList.add('card-front-sentence');
  return sentence;
}

/**
 * The card front: the word alone, with the sentence it was met in either shown
 * outright, when the reader has asked for sentence cards, or one press away.
 * `headword` is the word in the reader's chosen script; while it is still
 * being looked up the word holds its place unseen, so the tracked form never
 * shows first.
 */
export function renderFront(
  document: Document,
  card: ReviewCard,
  sentenceShown = false,
  headword: string | undefined = card.word,
): void {
  const cardFront = document.getElementById(ELEMENT_IDS.cardFront);
  const cardBack = document.getElementById(ELEMENT_IDS.cardBack);

  if (cardFront) {
    const { context } = card;
    cardFront.replaceChildren(
      createElement({ tag: 'span', className: 'card-ask', textContent: 'What does it mean?' }),
      createElement({
        className: headword === undefined ? 'card-characters card-characters-pending' : 'card-characters',
        textContent: headword ?? card.word,
        attributes: { lang: 'zh' },
      }),
      ...(context === undefined ? [] : [
        sentenceShown
          ? createFrontSentence({ ...card, context })
          : createElement({
            tag: 'button',
            id: ELEMENT_IDS.showSentenceBtn,
            className: 'btn btn-show-sentence',
            attributes: { type: 'button' },
            children: [
              'Show sentence',
              createElement({ tag: 'kbd', className: 'key-hint', textContent: 'S' }),
            ],
          }),
      ]),
    );
    cardFront.style.display = '';
  }
  if (cardBack) {
    cardBack.replaceChildren();
    cardBack.style.display = 'none';
  }
  setShown(document, ELEMENT_IDS.showAnswerContainer, true);
  setShown(document, ELEMENT_IDS.ratingBtns, false);

  const cardEl = document.getElementById(ELEMENT_IDS.card);
  if (cardEl) {
    cardEl.dataset.currentWord = card.word;
    cardEl.removeAttribute('aria-busy');
  }
  // The button pressed last is hidden now, and focus would fall back to the page.
  document.getElementById(ELEMENT_IDS.showAnswerBtn)?.focus();
}

/** Swaps the front's Show sentence button for the sentence. False if there was none to show. */
export function revealFrontSentence(document: Document, card: ReviewCard): boolean {
  const button = document.getElementById(ELEMENT_IDS.showSentenceBtn);
  if (!button || card.context === undefined) return false;
  button.replaceWith(createFrontSentence({ ...card, context: card.context }));
  return true;
}

function finishBack(document: Document, defaultRating: FlashcardRating): void {
  document.getElementById(ELEMENT_IDS.card)?.removeAttribute('aria-busy');
  setShown(document, ELEMENT_IDS.ratingBtns, true);
  document.querySelector<HTMLElement>(`#${ELEMENT_IDS.ratingBtns} [data-rating="${defaultRating}"]`)?.focus();
}

/**
 * "Mixed it up with…": on an answer the reader got wrong, the words it could
 * have been taken for. Picking one records the mix-up and rates the card
 * Again, since a word mistaken for another was not recalled.
 */
function createMixups(mixups: { words: string[]; onPick: (word: string) => void }): HTMLElement {
  return createElement({
    className: 'card-mixups',
    children: [
      createElement({ tag: 'span', className: 'card-mixups-label', textContent: 'Mixed it up with' }),
      ...mixups.words.map(word =>
        createElement({
          tag: 'button',
          className: 'btn btn-subtle card-mixup',
          textContent: word,
          attributes: { type: 'button', lang: 'zh', title: `Took it for ${word}: rates Again` },
          listeners: { click: () => mixups.onPick(word) },
        }),
      ),
    ],
  });
}

/** Loading placeholder shown on the card back while a lookup is in flight. */
export function renderBackLoading(document: Document): void {
  const cardBack = document.getElementById(ELEMENT_IDS.cardBack);
  if (cardBack) {
    cardBack.textContent = 'Loading…';
    cardBack.style.display = '';
  }
  document.getElementById(ELEMENT_IDS.card)?.setAttribute('aria-busy', 'true');
  setShown(document, ELEMENT_IDS.showAnswerContainer, false);
}

export function renderBackError(document: Document, defaultRating: FlashcardRating = 'good'): void {
  const cardBack = document.getElementById(ELEMENT_IDS.cardBack);
  if (cardBack) {
    cardBack.replaceChildren(
      createElement({ className: 'flashcard-error', textContent: 'Definition not found' })
    );
  }
  finishBack(document, defaultRating);
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MONTH_MS = 30 * DAY_MS;

type IntervalUnit = 'minute' | 'hour' | 'day' | 'month';

const UNIT_SUFFIX: Record<IntervalUnit, string> = { minute: 'm', hour: 'h', day: 'd', month: 'mo' };

function intervalParts(ms: number): [number, IntervalUnit] {
  const ahead = Math.max(ms, 0);

  if (ahead < HOUR_MS) return [Math.max(Math.round(ahead / MINUTE_MS), 1), 'minute'];
  if (ahead < DAY_MS) return [Math.round(ahead / HOUR_MS), 'hour'];
  if (ahead < MONTH_MS) return [Math.round(ahead / DAY_MS), 'day'];
  return [Math.round(ahead / MONTH_MS), 'month'];
}

/**
 * How far off a review is, in the fewest characters that still say it. This
 * sits on a button between a word and a keyboard hint, so "10m" earns its
 * place where "in 10 minutes" would not.
 */
function formatInterval(ms: number): string {
  const [value, unit] = intervalParts(ms);
  return `${value}${UNIT_SUFFIX[unit]}`;
}

/** The same interval in words, for a screen reader, which would read "3d" as letters. */
function describeInterval(ms: number): string {
  const [value, unit] = intervalParts(ms);
  return new Intl.NumberFormat('en', { style: 'unit', unit, unitDisplay: 'long' }).format(value);
}

/**
 * What each rating costs, written on the button that charges it. Without this
 * the four buttons are a self-assessment with no stated consequence, and
 * "Hard" and "Good" are indistinguishable until the word comes back.
 */
export function renderRatingIntervals(
  document: Document,
  due: Record<FlashcardRating, number>,
  now: number,
): void {
  const ratingBtns = document.getElementById(ELEMENT_IDS.ratingBtns);
  if (!ratingBtns) return;

  ratingBtns.querySelectorAll<HTMLElement>('[data-rating]').forEach(button => {
    const rating = button.dataset.rating as FlashcardRating | undefined;
    if (!rating || due[rating] === undefined) return;

    const existing = button.querySelector('.btn-interval');
    const interval = existing ?? createElement({ tag: 'span', className: 'btn-interval' });
    interval.textContent = formatInterval(due[rating] - now);
    if (!existing) button.appendChild(interval);

    const name = rating.charAt(0).toUpperCase() + rating.slice(1);
    button.setAttribute('aria-label', `${name}, next review in ${describeInterval(due[rating] - now)}`);
  });
}

/** The front's word, once its form in the reader's chosen script is known. */
export function showFrontHeadword(document: Document, headword: string): void {
  const characters = document.getElementById(ELEMENT_IDS.cardFront)?.querySelector('.card-characters');
  if (!characters) return;
  characters.textContent = headword;
  characters.classList.remove('card-characters-pending');
}

/** Strip the intervals for a drill, which the scheduler will not hear. */
export function clearRatingIntervals(document: Document): void {
  const ratingBtns = document.getElementById(ELEMENT_IDS.ratingBtns);
  ratingBtns?.querySelectorAll('.btn-interval').forEach(interval => interval.remove());
  ratingBtns?.querySelectorAll('[data-rating]').forEach(button => button.removeAttribute('aria-label'));
}

export function renderBack(
  document: Document,
  card: ReviewCard,
  definition: DefinitionResult,
  {
    display = DEFAULT_SETTINGS,
    mixups,
    defaultRating = 'good',
  }: {
    display?: DisplaySettings;
    /** The rating focused once the answer shows, which Space and Enter give. */
    defaultRating?: FlashcardRating;
    /** Words the reader can say they took this one for. */
    mixups?: { words: string[]; onPick: (word: string) => void };
  } = {},
): void {
  const cardBack = document.getElementById(ELEMENT_IDS.cardBack);

  if (cardBack) {
    cardBack.replaceChildren();

    // Context is handed to the definition so it lands under the senses and
    // above the breakdown, rather than after a disclosure that hid it.
    cardBack.appendChild(
      createDefinitionElement(card.word, definition, false, {
        display,
        ...(card.context !== undefined && { context: card.context }),
      })
    );
    if (mixups && mixups.words.length > 0) cardBack.appendChild(createMixups(mixups));
    cardBack.style.display = '';
  }
  setShown(document, ELEMENT_IDS.showAnswerContainer, false);
  finishBack(document, defaultRating);
}
