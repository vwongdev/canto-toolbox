import type {
  Confusables,
  DefinitionResult,
  FlashcardRating,
  ReviewUndo,
  Statistics,
} from '../shared/types.js';
import { flashcardClient, type FlashcardClient } from './flashcard-client.js';
import { partnersOf, reviewTimes, selectSession, type ReviewCard } from './session.js';
import {
  ELEMENT_IDS,
  SCREEN_IDS,
  setScreen,
  renderEmptyState,
  renderFinished,
  renderNextReview,
  updateProgress,
  getCurrentWord,
  renderFront,
  showFrontHeadword,
  revealFrontSentence,
  renderBack,
  renderBackLoading,
  renderBackError,
  isScreenVisible,
  isAnswerVisible,
  isAnswerRevealable,
  renderRatingIntervals,
  clearRatingIntervals,
  showRetiredNotice,
  hideRetiredNotice,
  showSaveNotice,
  hideSaveNotice,
  setUndoRating,
  STATS_LINK_SELECTOR,
  UNDO_RATING_SELECTOR
} from './flashcards-view.js';
import { previewSchedule } from '../shared/scheduler.js';
import { withConfusion, withoutConfusion } from '../shared/statistics-utils.js';
import { watchScheduleParameters } from '../shared/schedule-parameters.js';
import { DEFAULT_SETTINGS, watchSettings, type Settings } from '../shared/settings.js';
import { headwordFor } from '../shared/definition-section.js';
import { GATE_QUERY_FLAG, GATE_READY_MESSAGE, recordUnlock } from '../shared/distraction-gate.js';

const NOTHING_TRACKED =
  'No words to review yet.\nPress + Study in the popup to add a word, ' +
  'or keep reading — a word you look up often enough joins the deck on its own.';

const LOAD_FAILED = 'Your words could not be loaded.\nReload this page to try again.';

const RATING_KEYS: Readonly<Record<string, FlashcardRating>> = {
  '1': 'again',
  '2': 'hard',
  '3': 'good',
  '4': 'easy'
};

const ADVANCE_KEYS = [' ', 'Enter'];
const DEFAULT_RATING: FlashcardRating = 'good';

const STATS_PAGE = 'src/stats/stats.html';

/** A handful of chips under the answer; the likeliest mix-ups are listed first. */
const MAX_MIXUPS = 5;

/** Everything a retirement took out of the session, so undoing puts it back. */
interface RetiredWord {
  word: string;
  /** The card that was on screen when the word was retired. */
  card: ReviewCard;
  /** Its other queued appearances — a card requeued by an earlier "Again". */
  queued: ReviewCard[];
  session: ReviewCard[];
  totalCount: number;
  /** Whether it was waiting to be relearnt. */
  relearning: boolean;
}

/** The session as it stood before the last answer, so undoing returns to it. */
interface RatedCard {
  card: ReviewCard;
  /** The cards that were to follow it. */
  queue: ReviewCard[];
  correctCount: number;
  answeredCount: number;
  relearning: ReadonlySet<string>;
  sentenceHinted: boolean;
  /** Takes the review back off the record; absent for a drill, which never reached it. */
  revoke?: Write;
  /** Takes back the mix-up that gave the answer, when one did. */
  undoConfusion?: () => void;
}

type Write = () => Promise<void>;

function fisherYatesShuffle<T>(arr: T[]): T[] {
  const result = [...arr];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

function formatRelative(deltaMs: number): string {
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const minutes = Math.round(deltaMs / 60_000);
  if (Math.abs(minutes) < 60) return format.format(minutes, 'minute');

  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return format.format(hours, 'hour');

  return format.format(Math.round(hours / 24), 'day');
}

function emptyStateMessage(statistics: Statistics, now: number): string {
  const [next] = reviewTimes(statistics);
  if (next === undefined) return NOTHING_TRACKED;

  return `All caught up.\nYour next review is due ${formatRelative(next - now)}.`;
}

/** When reviews next fall due, and how many cards fall due by that same description. */
function nextReviewMessage(statistics: Statistics, now: number): string {
  const describe = (due: number): string => (due <= now ? 'now' : formatRelative(due - now));
  const times = reviewTimes(statistics).map(describe);
  const [next] = times;
  if (next === undefined) return '';

  const count = times.filter(time => time === next).length;
  return `Next review: ${next}, ${count} ${count === 1 ? 'card' : 'cards'}`;
}

export class FlashcardManager {
  private readonly document: Document;
  private readonly client: FlashcardClient;
  private reviewQueue: ReviewCard[] = [];
  private sessionCards: ReviewCard[] = [];
  /** The record the session was built from, so a card can price its own ratings. */
  private statistics: Statistics = {};
  /** The deck's lookalikes, from the dictionary, so an answer can offer them. */
  private confusables: Confusables = {};
  private correctCount = 0;
  private totalCount = 0;
  /** Answers given this round, redos included. */
  private answeredCount = 0;
  /** Words answered Again this round and not yet passed. */
  private relearning = new Set<string>();
  /** Definitions already fetched this session, keyed by word. */
  private readonly definitions = new Map<string, DefinitionResult>();
  /**
   * Cards whose answer has already reached the scheduler this session. A
   * requeued "Again" and a "Review again" round are drills, not new evidence
   * about memory: sending them would have FSRS reschedule against an interval
   * of roughly zero and rewrite a stability that was never really tested.
   */
  private readonly scheduled = new Set<string>();
  /**
   * Whether the reader asked for the current card's sentence before the
   * answer. Recall prompted by the sentence is weaker evidence than recall of
   * the word alone, so the answer then offers Hard rather than Good. FSRS
   * hears only the rating the reader gives.
   */
  private sentenceHinted = false;
  /** What the last retirement took out of the session, in case it was a slip. */
  private retired: RetiredWord | undefined;
  /** The last answer given, until the reader retires a word or restarts. */
  private rated: RatedCard | undefined;
  /**
   * Takes each word's undone review off the record. Run again before the word
   * is next saved: should the first attempt fail, the new answer would
   * otherwise be scheduled on top of the one it replaces.
   */
  private readonly revocations = new Map<string, Write>();
  /**
   * The latest write for each rating or status, kept until it lands. A later
   * write to the same key supersedes an earlier one, so undoing a retirement
   * whose save failed does not leave the failed retirement to be retried.
   */
  private readonly writes = new Map<string, Write>();
  /** Writes that failed, by key, waiting for the reader to retry them. */
  private readonly unsaved = new Map<string, Write>();
  private settings: Settings = DEFAULT_SETTINGS;
  private weights: readonly number[] | undefined;
  /**
   * When each word's rating buttons were priced. FSRS fuzz is seeded from the
   * review time, so the rating is saved as of this moment to land on the
   * interval its button showed.
   */
  private readonly pricedAt = new Map<string, number>();

  /** Called whenever the reader is through: a finished session or nothing to review. */
  private readonly onSessionDone: () => void;
  /** Called once a session has cards, before the lookalikes it waits on are found. */
  private readonly onSessionReady: () => void;

  constructor(
    document: Document,
    client: FlashcardClient,
    onSessionDone: () => void = () => {},
    onSessionReady: () => void = () => {},
  ) {
    this.document = document;
    this.client = client;
    this.onSessionDone = onSessionDone;
    this.onSessionReady = onSessionReady;
  }

  /**
   * A change lands on the next card drawn. The session already chosen stays as
   * it is: resizing it mid-review would drop cards the reader was promised.
   */
  applySettings(settings: Settings): void {
    this.settings = settings;
  }

  /** The reader's fitted FSRS weights, which the worker schedules with too. */
  applyScheduleWeights(weights: readonly number[] | undefined): void {
    this.weights = weights;
  }

  init(): void {
    this.setupRatingButtons();
    this.setupButtons();
    this.setupStatsLinks();
    this.setupKeyboardShortcuts();

    void this.client.getStatistics().then(
      async statistics => {
        const now = Date.now();
        const session = selectSession(statistics, now, this.settings);
        if (session.length === 0) {
          renderEmptyState(this.document, emptyStateMessage(statistics, now));
          this.onSessionDone();
          return;
        }
        this.onSessionReady();

        // Lookalikes cannot be found without the dictionary, and a deck that
        // cannot reach it can still be reviewed.
        const confusables = await this.client
          .findConfusables(Object.keys(statistics).filter(word => !statistics[word]!.suppressed))
          .catch(() => ({}));

        this.startSession(statistics, session, confusables);
      },
      (error: unknown) => {
        console.error('[Flashcards] Failed to load statistics:', error);
        renderEmptyState(this.document, LOAD_FAILED);
        this.onSessionDone();
      },
    );
  }

  private startSession(statistics: Statistics, session: ReviewCard[], confusables: Confusables): void {
    this.confusables = confusables;
    this.statistics = statistics;
    this.sessionCards = session;
    this.reviewQueue = [...session];
    this.correctCount = 0;
    this.answeredCount = 0;
    this.relearning.clear();
    this.totalCount = session.length;
    setScreen(this.document, SCREEN_IDS.review);
    this.showNextCard();
  }

  showNextCard(): void {
    const card = this.reviewQueue.shift();
    if (card === undefined) {
      renderFinished(this.document, this.correctCount, this.totalCount);
      void this.showNextReview();
      this.onSessionDone();
      return;
    }

    const unseen = this.reviewQueue.filter(queued => !this.relearning.has(queued.word)).length;
    updateProgress(this.document, {
      seen: this.totalCount - unseen,
      total: this.totalCount,
      relearning: this.relearning.size,
      answered: this.answeredCount,
      left: this.reviewQueue.length + 1,
    });

    this.sentenceHinted = false;
    const { script } = this.settings;
    const cached = this.definitions.get(card.word);
    const headword = script === 'as-written' ? card.word : cached && (headwordFor(cached, script) ?? card.word);
    renderFront(this.document, card, this.settings.sentenceOnFront, headword);
    if (script === 'as-written') return;

    if (headword === undefined) {
      this.withDefinition(card, definition =>
        showFrontHeadword(this.document, (definition && headwordFor(definition, script)) || card.word));
    }
    // Looked up now so the next front is drawn in the chosen script at once.
    const next = this.reviewQueue[0];
    if (next) void this.definitionOf(next.word);
  }

  /**
   * The schedule this session's answers left, read once all of them have been
   * saved: until then the record still holds the cards as due.
   */
  private async showNextReview(): Promise<void> {
    const ready = (): boolean =>
      this.writes.size === 0 && isScreenVisible(this.document, SCREEN_IDS.finished);
    if (!ready()) return;

    try {
      const statistics = await this.client.getStatistics();
      if (ready()) renderNextReview(this.document, nextReviewMessage(statistics, Date.now()));
    } catch (error) {
      console.error('[Flashcards] Failed to read the next review:', error);
    }
  }

  private showSentence(): void {
    const card = this.currentCard();
    if (card && revealFrontSentence(this.document, card)) this.sentenceHinted = true;
  }

  private defaultRating(): FlashcardRating {
    return this.sentenceHinted ? 'hard' : DEFAULT_RATING;
  }

  /**
   * The record keeps the mix-up; this session's copy does, so its cards offer it.
   * Returns what takes it back.
   */
  private recordConfusion(word: string, other: string): () => void {
    const change = (apply: typeof withConfusion): void => {
      for (const [a, b] of [[word, other], [other, word]] as const) {
        const stat = this.statistics[a];
        if (stat) this.statistics[a] = apply(stat, b);
      }
    };

    change(withConfusion);
    const recorded = this.client.recordConfusion(word, other);
    recorded.catch(() => {});

    return () => {
      change(withoutConfusion);
      void recorded.then(() => this.client.undoConfusion(word, other)).catch(() => {});
    };
  }

  /** A word's definition from this session's cache or a lookup, undefined if it fails. */
  private async definitionOf(word: string): Promise<DefinitionResult | undefined> {
    const cached = this.definitions.get(word);
    if (cached) return cached;

    try {
      const definition = await this.client.lookupWord(word);
      this.definitions.set(word, definition);
      return definition;
    } catch {
      return undefined;
    }
  }

  /** Fetch the word's definition, or hand back the copy this session already has. */
  private withDefinition(
    card: ReviewCard,
    render: (definition: DefinitionResult | undefined) => void,
  ): void {
    const cached = this.definitions.get(card.word);
    if (cached) {
      render(cached);
      return;
    }

    void this.definitionOf(card.word).then(definition => {
      if (this.isCurrent(card)) render(definition);
    });
  }

  /** A lookup that returns after the reader has moved on must not redraw the card. */
  private isCurrent(card: ReviewCard): boolean {
    return getCurrentWord(this.document) === card.word;
  }

  private setupButtons(): void {
    const actions: ReadonlyArray<[string, () => void]> = [
      [ELEMENT_IDS.showAnswerBtn, () => this.showAnswer()],
      [ELEMENT_IDS.reviewAgainBtn, () => this.restartSession()],
      [ELEMENT_IDS.knowBtn, () => this.retireCurrentWord()],
      [ELEMENT_IDS.undoRetireBtn, () => this.undoRetire()],
      [ELEMENT_IDS.retrySaveBtn, () => this.retryUnsaved()],
    ];

    for (const [id, action] of actions) {
      this.document.getElementById(id)?.addEventListener('click', action);
    }

    this.document.querySelectorAll(UNDO_RATING_SELECTOR).forEach(button => {
      button.addEventListener('click', () => this.undoRating());
    });

    // The button is drawn afresh with each card, so the front listens for it.
    this.document.getElementById(ELEMENT_IDS.cardFront)?.addEventListener('click', (e: Event) => {
      if (e.target instanceof Element && e.target.closest(`#${ELEMENT_IDS.showSentenceBtn}`)) this.showSentence();
    });
  }

  private showAnswer(): void {
    const card = this.currentCard();
    if (!card) return;

    renderBackLoading(this.document);

    const mixups = {
      words: partnersOf(card.word, this.statistics, this.confusables).slice(0, MAX_MIXUPS),
      onPick: (other: string) => {
        if (!this.isCurrent(card)) return;
        this.rate('again', this.recordConfusion(card.word, other));
      },
    };

    this.withDefinition(card, definition => {
      const defaultRating = this.defaultRating();
      if (definition) renderBack(this.document, card, definition, { display: this.settings, mixups, defaultRating });
      else renderBackError(this.document, defaultRating);
      this.priceRatings(card);
    });
  }

  /**
   * Write on each rating button when it would bring this card back. A drill
   * reschedules nothing, so it shows no intervals.
   */
  private priceRatings(card: ReviewCard): void {
    if (this.scheduled.has(card.word)) {
      clearRatingIntervals(this.document);
      return;
    }
    const now = Date.now();
    const stat = this.statistics[card.word];
    const retention = this.settings.desiredRetention / 100;
    this.pricedAt.set(card.word, now);
    renderRatingIntervals(this.document, previewSchedule(stat?.flashcard, new Date(now), retention, this.weights), now);
  }

  /** The card on screen, rebuilt from the session so its context travels with it. */
  private currentCard(): ReviewCard | undefined {
    const word = getCurrentWord(this.document);
    if (!word) return undefined;

    return this.sessionCards.find(card => card.word === word);
  }

  private setupRatingButtons(): void {
    const ratingBtns = this.document.getElementById(ELEMENT_IDS.ratingBtns);
    if (!ratingBtns) return;

    ratingBtns.addEventListener('click', (e: Event) => {
      if (!(e.target instanceof HTMLElement)) return;
      const rating = e.target.closest<HTMLElement>('[data-rating]')?.dataset.rating as
        | FlashcardRating
        | undefined;
      if (!rating) return;
      this.rate(rating);
    });
  }

  private setupKeyboardShortcuts(): void {
    // Space and Enter press a control the reader has tabbed to. One clicked, or
    // focused by the page, has focus too, but the keys then drive the review.
    let tabbing = false;
    let tabbedTo: EventTarget | null = null;
    this.document.addEventListener('focusin', (e: FocusEvent) => {
      tabbedTo = tabbing ? e.target : null;
      tabbing = false;
    });

    this.document.addEventListener('keydown', (e: KeyboardEvent) => {
      tabbing = e.key === 'Tab';
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const advances = ADVANCE_KEYS.includes(e.key);
      if (e.repeat) {
        // The answer focuses a rating, which the browser would press again for a held key.
        if (advances) e.preventDefault();
        return;
      }
      if (advances && e.target === tabbedTo && (e.target as Element).checkVisibility()) return;
      if (this.handleKey(e.key)) e.preventDefault();
    });
  }

  /** Returns true when the key was consumed by a shortcut. */
  private handleKey(key: string): boolean {
    if ((key === 'z' || key === 'Z') && this.rated) {
      this.undoRating();
      return true;
    }

    if (isScreenVisible(this.document, SCREEN_IDS.finished)) {
      if (!ADVANCE_KEYS.includes(key)) return false;
      this.restartSession();
      return true;
    }

    if (!isScreenVisible(this.document, SCREEN_IDS.review)) return false;

    if (key === 'k' || key === 'K') {
      this.retireCurrentWord();
      return true;
    }

    if (isAnswerVisible(this.document)) {
      const rating = RATING_KEYS[key] ?? (ADVANCE_KEYS.includes(key) ? this.defaultRating() : undefined);
      if (!rating) return false;
      this.rate(rating);
      return true;
    }

    if (!isAnswerRevealable(this.document)) return false;

    if (key === 's' || key === 'S') {
      this.showSentence();
      return true;
    }

    if (!ADVANCE_KEYS.includes(key)) return false;
    this.showAnswer();
    return true;
  }

  private rate(rating: FlashcardRating, undoConfusion?: () => void): void {
    const card = this.currentCard();
    if (!card) return;

    // Answering another card is moving on; the offer to undo goes with it.
    this.dismissRetired();
    const rated: RatedCard = {
      card,
      queue: [...this.reviewQueue],
      correctCount: this.correctCount,
      answeredCount: this.answeredCount,
      relearning: new Set(this.relearning),
      sentenceHinted: this.sentenceHinted,
      ...(undoConfusion && { undoConfusion }),
    };

    this.answeredCount++;
    if (rating === 'again') {
      this.reviewQueue.push(card);
      this.relearning.add(card.word);
    } else {
      this.relearning.delete(card.word);
      this.correctCount++;
    }

    if (!this.scheduled.has(card.word)) {
      this.scheduled.add(card.word);
      const reviewedAt = this.pricedAt.get(card.word);
      this.pricedAt.delete(card.word);
      rated.revoke = this.saveRating(card.word, rating, reviewedAt);
    }

    this.offerUndo(rated);
    this.showNextCard();
  }

  /** Saves the rating and returns what takes it back off the record. */
  private saveRating(word: string, rating: FlashcardRating, reviewedAt: number | undefined): Write {
    const revokeEarlier = this.revocations.get(word);
    let undo: ReviewUndo | undefined;
    let sent: Promise<void> = Promise.resolve();

    this.save(`rating:${word}`, () => {
      sent = (async () => {
        await revokeEarlier?.();
        undo = await this.client.updateFlashcard(word, rating, reviewedAt);
      })();
      return sent;
    });

    return async () => {
      // What to take back is known only once the rating has landed or failed.
      await sent.catch(() => {});
      if (undo) await this.client.undoReview(word, undo);
      else await revokeEarlier?.();
    };
  }

  private offerUndo(rated: RatedCard | undefined): void {
    this.rated = rated;
    setUndoRating(this.document, rated?.card.word);
  }

  /** Return to the last card answered, as if its answer had not been given. */
  private undoRating(): void {
    const rated = this.rated;
    if (!rated) return;

    this.offerUndo(undefined);
    rated.undoConfusion?.();

    const { word } = rated.card;
    if (rated.revoke) {
      this.scheduled.delete(word);
      this.revocations.set(word, rated.revoke);
      this.save(`rating:${word}`, rated.revoke);
    }

    this.reviewQueue = [rated.card, ...rated.queue];
    this.correctCount = rated.correctCount;
    this.answeredCount = rated.answeredCount;
    this.relearning = new Set(rated.relearning);
    setScreen(this.document, SCREEN_IDS.review);
    this.showNextCard();
    // The reader has still seen the sentence, so the answer still offers Hard.
    if (rated.sentenceHinted) this.showSentence();
  }

  /**
   * A sleeping service worker or a failed storage write would otherwise lose
   * the answer without a sign, and the card would come back due as if never
   * reviewed.
   */
  private save(key: string, write: Write): void {
    this.writes.set(key, write);
    this.unsaved.delete(key);
    this.updateSaveNotice();

    void write().then(
      () => {
        if (this.writes.get(key) !== write) return;
        this.writes.delete(key);
        void this.showNextReview();
      },
      () => {
        if (this.writes.get(key) !== write) return;
        this.unsaved.set(key, write);
        this.updateSaveNotice();
      },
    );
  }

  private retryUnsaved(): void {
    for (const [key, write] of [...this.unsaved]) this.save(key, write);
  }

  private updateSaveNotice(): void {
    if (this.unsaved.size > 0) showSaveNotice(this.document, this.unsaved.size);
    else hideSaveNotice(this.document);
  }

  /**
   * Retire the word on screen. The commonest words are the ones hovered most,
   * so without this the deck fills with 的 and 是 and keeps asking about them;
   * a reader who already knows a word should be able to say so once.
   */
  private dismissRetired(): void {
    if (!this.retired) return;
    this.retired = undefined;
    hideRetiredNotice(this.document);
  }

  private retireCurrentWord(): void {
    const card = this.currentCard();
    if (!card) return;

    this.dismissRetired();
    this.offerUndo(undefined);
    this.save(`status:${card.word}`, () => this.client.setWordStatus(card.word, { suppressed: true }));

    // Its requeued appearances are owed no answer either, and a retired word must not
    // come back through the restart the finished screen offers.
    this.retired = {
      word: card.word,
      queued: this.reviewQueue.filter(queued => queued.word === card.word),
      session: this.sessionCards.filter(queued => queued.word === card.word),
      totalCount: this.totalCount,
      relearning: this.relearning.delete(card.word),
      card,
    };
    this.reviewQueue = this.reviewQueue.filter(queued => queued.word !== card.word);
    this.sessionCards = this.sessionCards.filter(queued => queued.word !== card.word);
    this.totalCount = Math.max(this.totalCount - 1, this.correctCount);

    showRetiredNotice(this.document, card.word);
    this.showNextCard();
  }

  /**
   * Put back the word the last press buried. Retiring is one keystroke and
   * takes the word out of review, which is a lot to lose to a
   * mistyped rating.
   */
  private undoRetire(): void {
    const retired = this.retired;
    if (!retired) return;

    this.retired = undefined;
    hideRetiredNotice(this.document);
    this.save(`status:${retired.word}`, () => this.client.setWordStatus(retired.word, { suppressed: false }));

    // Retiring moved the session on, so whatever it moved on to is owed its
    // turn back once the retired card has had the one it lost.
    const displaced = isScreenVisible(this.document, SCREEN_IDS.review)
      ? this.currentCard()
      : undefined;

    this.sessionCards = [...this.sessionCards, ...retired.session];
    this.totalCount = retired.totalCount;
    if (retired.relearning) this.relearning.add(retired.word);
    this.reviewQueue = [
      retired.card,
      ...retired.queued.filter(queued => queued !== retired.card),
      ...(displaced ? [displaced] : []),
      ...this.reviewQueue,
    ];

    setScreen(this.document, SCREEN_IDS.review);
    this.showNextCard();
  }

  /**
   * The deck opens in a tab of its own, so without these the only way on from
   * a finished or empty session is to close it.
   */
  private setupStatsLinks(): void {
    this.document.querySelectorAll(STATS_LINK_SELECTOR).forEach(link => {
      link.addEventListener('click', () => {
        this.document.location.href = chrome.runtime.getURL(STATS_PAGE);
      });
    });
  }

  private restartSession(): void {
    this.offerUndo(undefined);
    this.reviewQueue = fisherYatesShuffle(this.sessionCards);
    this.correctCount = 0;
    this.answeredCount = 0;
    this.relearning.clear();
    this.totalCount = this.sessionCards.length;
    setScreen(this.document, SCREEN_IDS.review);
    this.showNextCard();
  }
}

// Framed over a distraction site, finishing opens the site, and the stats page
// cannot load inside the frame.
const gated = new URLSearchParams(document.location.search).has(GATE_QUERY_FLAG);
if (gated) document.documentElement.classList.add('gated');

const flashcardManager = new FlashcardManager(
  document,
  flashcardClient,
  gated ? () => void recordUnlock().catch(() => {}) : undefined,
  // The message says only that cards are coming, so any page may hear it.
  gated ? () => window.parent.postMessage(GATE_READY_MESSAGE, '*') : undefined,
);

// The session is sized by the settings, so it is not built until they are read.
const settingsRead = new Promise<void>(resolve => {
  watchSettings(settings => {
    flashcardManager.applySettings(settings);
    resolve();
  });
});

// A button priced before the weights arrive would promise an interval the
// worker, which reads them per rating, does not give.
const weightsRead = new Promise<void>(resolve => {
  watchScheduleParameters(parameters => {
    flashcardManager.applyScheduleWeights(parameters?.w);
    resolve();
  });
});

const start = (): void => void Promise.all([settingsRead, weightsRead]).then(() => flashcardManager.init());

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start);
} else {
  start();
}
