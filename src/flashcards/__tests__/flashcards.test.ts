// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import { FlashcardManager } from '../flashcards.js';
import type { FlashcardClient } from '../flashcard-client.js';
import type { DefinitionResult, ReviewUndo } from '../../shared/types.js';
import { DEFAULT_SETTINGS, type Settings } from '../../shared/settings.js';

// The real page markup, minus the asset references happy-dom would try to fetch.
const HTML = readFileSync('src/flashcards/flashcards.html', 'utf-8')
  .replace(/<link\b[^>]*>/g, '')
  .replace(/<script\b[\s\S]*?<\/script>/g, '');

const DEFINITION: DefinitionResult = {
  word: '你好',
  mandarin: {
    entries: [
      { traditional: '你好', simplified: '你好', romanisation: 'ni3 hao3', definitions: ['hello'] }
    ]
  },
  cantonese: {
    entries: [
      { traditional: '你好', simplified: '你好', romanisation: 'nei5 hou2', definitions: ['hello'] }
    ]
  }
};

const UNDO: ReviewUndo = { reviewedAt: 1, loggedAt: 1, entry: ['你好', 0, 3, -1, 0] };

function createClient(overrides: Partial<FlashcardClient> = {}): FlashcardClient {
  return {
    getStatistics: vi.fn(async () => ({
      你好: { count: 5, firstSeen: 1, lastSeen: 2, context: '你好嗎' },
      再见: { count: 5, firstSeen: 1, lastSeen: 2 }
    })),
    findConfusables: vi.fn(async () => ({})),
    lookupWord: vi.fn(async () => DEFINITION),
    updateFlashcard: vi.fn(async () => UNDO),
    undoReview: vi.fn(async () => {}),
    recordConfusion: vi.fn(async () => {}),
    undoConfusion: vi.fn(async () => {}),
    setWordStatus: vi.fn(async () => {}),
    ...overrides
  };
}

/** Let the client's replies land before the test looks at the page. */
function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

describe('FlashcardManager keyboard shortcuts', () => {
  let document: Document;
  let client: FlashcardClient;

  async function start(overrides: Partial<FlashcardClient> = {}): Promise<void> {
    client = createClient(overrides);
    new FlashcardManager(document, client).init();
    await flush();
  }

  async function press(key: string, init: KeyboardEventInit = {}): Promise<void> {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
    await flush();
  }

  function isVisible(id: string): boolean {
    return document.getElementById(id)!.style.display !== 'none';
  }

  function currentWord(): string | undefined {
    return document.getElementById('card')!.dataset.currentWord;
  }

  beforeEach(() => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
  });

  it('says a deck that failed to load is not an empty one', async () => {
    await start({ getStatistics: vi.fn(async () => { throw new Error('asleep'); }) });

    const message = document.getElementById('empty-state')!.textContent;
    expect(isVisible('empty-state')).toBe(true);
    expect(message).toContain('could not be loaded');
    expect(message).not.toContain('No words to review yet');
  });

  it('reveals the answer on Space', async () => {
    await start();
    const word = currentWord();

    await press(' ');

    expect(client.lookupWord).toHaveBeenCalledWith(word);
    expect(isVisible('rating-btns')).toBe(true);
  });

  it('ignores a second reveal while the lookup is in flight', async () => {
    await start({ lookupWord: vi.fn(() => new Promise<never>(() => {})) });

    await press(' ');
    await press(' ');

    expect(client.lookupWord).toHaveBeenCalledTimes(1);
  });

  it('rates with the number keys once the answer is visible', async () => {
    await start();
    const word = currentWord();

    await press(' ');
    await press('4');

    expect(client.updateFlashcard).toHaveBeenCalledWith(word, 'easy', expect.any(Number));
  });

  // Fuzz is seeded from the review time, so a rating saved as of the click
  // would land on a different interval from the one its button showed.
  it('saves the rating as of when its buttons were priced', async () => {
    await start();
    const word = currentWord();
    const now = vi.spyOn(Date, 'now');

    now.mockReturnValue(1_000_000);
    await press(' ');
    now.mockReturnValue(1_060_000);
    await press('3');
    now.mockRestore();

    expect(client.updateFlashcard).toHaveBeenCalledWith(word, 'good', 1_000_000);
  });

  it('rates Good on Space once the answer is visible', async () => {
    await start();
    const word = currentWord();

    await press(' ');
    await press(' ');

    expect(client.updateFlashcard).toHaveBeenCalledWith(word, 'good', expect.any(Number));
  });

  // Four buttons asking the reader to grade themselves mean nothing until they
  // say what each one costs.
  it('writes on each rating button when it would bring the card back', async () => {
    await start();
    await press(' ');

    const intervals = Array.from(
      document.getElementById('rating-btns')!.querySelectorAll('.btn-interval'),
      el => el.textContent ?? ''
    );

    expect(intervals).toHaveLength(4);
    expect(intervals.every(text => /^\d+(m|h|d|mo)$/.test(text))).toBe(true);
  });

  it('reprices the buttons rather than stacking a second reading on them', async () => {
    await start();
    await press(' ');
    await press('3');
    await press(' ');

    expect(
      document.getElementById('rating-btns')!.querySelectorAll('.btn-interval')
    ).toHaveLength(4);
  });

  // Show Answer and the rating buttons hide once used, so without this focus
  // falls to the page and a keyboard user starts from the top every card.
  it('moves focus to Good on reveal and back to Show Answer on the next card', async () => {
    await start();

    await press(' ');
    expect(document.activeElement?.getAttribute('data-rating')).toBe('good');

    await press('3');
    expect(document.activeElement?.id).toBe('show-answer-btn');
  });

  it('reveals the sentence on S and offers Hard once the answer shows', async () => {
    await start();
    expect(currentWord()).toBe('你好');
    expect(document.querySelector('#card-front .context-sentence')).toBeNull();

    await press('s');
    expect(document.querySelector('#card-front .context-sentence')?.textContent).toBe('你好嗎');

    await press(' ');
    expect(document.activeElement?.getAttribute('data-rating')).toBe('hard');

    await press(' ');
    expect(client.updateFlashcard).toHaveBeenCalledWith('你好', 'hard', expect.any(Number));
  });

  it('offers no sentence for a word that has none', async () => {
    await start({ getStatistics: vi.fn(async () => ({ 再见: { count: 5, firstSeen: 1, lastSeen: 2 } })) });

    expect(document.getElementById('show-sentence-btn')).toBeNull();
    await press('s');
    await press(' ');
    expect(document.activeElement?.getAttribute('data-rating')).toBe('good');
  });

  it('marks the card busy while the answer loads', async () => {
    await start({ lookupWord: vi.fn(() => new Promise<never>(() => {})) });
    const card = document.getElementById('card')!;
    expect(card.getAttribute('aria-live')).toBe('polite');

    await press(' ');

    expect(card.getAttribute('aria-busy')).toBe('true');
  });

  it('says each rating interval in words for a screen reader', async () => {
    await start();
    await press(' ');

    const label = document.querySelector('[data-rating="good"]')!.getAttribute('aria-label');
    expect(label).toMatch(/^Good, next review in \d+ (minute|hour|day|month)s?$/);
    expect(document.getElementById('card')!.hasAttribute('aria-busy')).toBe(false);
  });

  it('does not rate before the answer is revealed', async () => {
    await start();

    await press('3');

    expect(client.updateFlashcard).not.toHaveBeenCalled();
  });

  it('ignores shortcuts when a modifier is held', async () => {
    await start();

    await press(' ', { metaKey: true });

    expect(client.lookupWord).not.toHaveBeenCalled();
  });

  it('requeues a card rated Again with the 1 key', async () => {
    await start();
    const first = currentWord();

    await press(' ');
    await press('1');
    expect(currentWord()).not.toBe(first);

    await press(' ');
    await press('3');
    expect(isVisible('review')).toBe(true);
    expect(currentWord()).toBe(first);

    await press(' ');
    await press('3');
    expect(isVisible('finished')).toBe(true);
    expect(document.getElementById('result-summary')!.textContent).toBe('2 / 2 correct');
  });

  it('counts the cards to relearn and moves the bar with every answer', async () => {
    await start();
    const track = document.getElementById('progress-track')!;
    const progress = () => [
      document.getElementById('counter')!.textContent,
      `${track.getAttribute('aria-valuenow')}/${track.getAttribute('aria-valuemax')}`,
    ];
    expect(progress()).toEqual(['Card 1 of 2', '0/2']);

    await press(' ');
    await press('1');
    expect(progress()).toEqual(['Card 2 of 2 · 1 to relearn', '1/3']);

    await press(' ');
    await press('1');
    expect(progress()).toEqual(['Card 2 of 2 · 2 to relearn', '2/4']);

    await press(' ');
    await press('3');
    expect(progress()).toEqual(['Card 2 of 2 · 1 to relearn', '3/4']);
  });

  it('moves on from a card rated Hard and counts it correct', async () => {
    await start();

    await press(' ');
    await press('2');
    await press(' ');
    await press('3');

    expect(isVisible('finished')).toBe(true);
    expect(document.getElementById('result-summary')!.textContent).toBe('2 / 2 correct');
  });

  // A requeued card is a drill the scheduler will not hear, so quoting an
  // interval on its buttons would promise a reschedule that never happens.
  it('shows no intervals on a requeued card', async () => {
    await start();

    await press(' ');
    await press('1');
    await press(' ');
    await press('3');
    await press(' ');

    expect(
      document.getElementById('rating-btns')!.querySelectorAll('.btn-interval')
    ).toHaveLength(0);
    expect(document.querySelector('[data-rating="good"]')!.hasAttribute('aria-label')).toBe(false);
  });

  it('shows the sentence the word was met in on the answer', async () => {
    await start();
    await press(' ');

    const context = document.getElementById('card-back')!.querySelector('.context');
    expect(context?.querySelector('.context-sentence')?.textContent).toBe('你好嗎');
  });

  it('links the sentence on the answer to the page it was read on', async () => {
    await start({
      getStatistics: vi.fn(async () => ({
        你好: {
          count: 5, firstSeen: 1, lastSeen: 2,
          contexts: [{ text: '你好嗎', source: { url: 'https://example.com/chat', title: '傾偈' }, seen: 1 }],
        },
      })),
    });
    await press(' ');

    const link = document.getElementById('card-back')!.querySelector<HTMLAnchorElement>('.context-source');
    expect(link?.getAttribute('href')).toBe('https://example.com/chat');
    expect(link?.textContent).toBe('傾偈');
  });

  it('places the sentence above the character breakdown', async () => {
    await start({
      lookupWord: vi.fn(async () => ({
        ...DEFINITION,
        etymology: [{ character: '你', definition: 'you', decomposition: '⿰亻尔', radical: '亻' }],
      })),
    });
    await press(' ');

    const order = Array.from(
      document.getElementById('card-back')!.querySelector('.definition-container')!.children,
      child => child.className,
    );

    expect(order.indexOf('context')).toBeLessThan(
      order.findIndex(name => name.includes('popup-etymology-section')),
    );
  });

  it('omits the sentence for a word that has none', async () => {
    await start();
    await press(' ');
    await press('3');
    await press(' ');

    expect(document.getElementById('card-back')!.querySelector('.context')).toBeNull();
  });

  it('sends a requeued card to the scheduler only on its first answer', async () => {
    await start();
    const first = currentWord();

    await press(' ');
    await press('1');
    await press(' ');
    await press('3');

    const rated = (client.updateFlashcard as ReturnType<typeof vi.fn>).mock.calls
      .filter(call => call[0] === first);
    expect(rated).toHaveLength(1);
    expect(rated[0]![1]).toBe('again');
  });

  it('does not re-rate the same cards when the session is restarted', async () => {
    await start();
    for (let i = 0; i < 2; i++) {
      await press(' ');
      await press('3');
    }
    expect(client.updateFlashcard).toHaveBeenCalledTimes(2);

    await press('Enter');
    for (let i = 0; i < 2; i++) {
      await press(' ');
      await press('3');
    }

    expect(client.updateFlashcard).toHaveBeenCalledTimes(2);
  });

  it('restarts the session on Enter from the finished screen', async () => {
    await start();
    for (let i = 0; i < 2; i++) {
      await press(' ');
      await press('3');
    }
    expect(isVisible('finished')).toBe(true);

    await press('Enter');

    expect(isVisible('review')).toBe(true);
    expect(document.getElementById('counter')!.textContent).toBe('Card 1 of 2');
  });
});

describe('FlashcardManager retiring a word', () => {
  let document: Document;
  let client: FlashcardClient;

  async function press(key: string): Promise<void> {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    await flush();
  }

  beforeEach(async () => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
    client = createClient();
    new FlashcardManager(document, client).init();
    await flush();
  });

  it('retires the word on screen and moves on', async () => {
    const first = document.getElementById('card')!.dataset.currentWord;

    await press('k');

    expect(client.setWordStatus).toHaveBeenCalledWith(
      first,
      { suppressed: true });
    expect(document.getElementById('card')!.dataset.currentWord).not.toBe(first);
  });

  it('shrinks the session rather than leaving a card unanswered', async () => {
    await press('k');
    expect(document.getElementById('counter')!.textContent).toBe('Card 1 of 1');
  });

  it('does not bring a retired word back when the session restarts', async () => {
    const first = document.getElementById('card')!.dataset.currentWord;
    await press('k');
    await press(' ');
    await press('3');

    expect(document.getElementById('finished')!.style.display).not.toBe('none');
    await press('Enter');

    expect(document.getElementById('card')!.dataset.currentWord).not.toBe(first);
  });

  it('does not send the retired card to the scheduler', async () => {
    await press('k');
    expect(client.updateFlashcard).not.toHaveBeenCalled();
  });
});

describe('FlashcardManager undoing a retirement', () => {
  let document: Document;
  let client: FlashcardClient;

  async function start(): Promise<void> {
    client = createClient();
    new FlashcardManager(document, client).init();
    await flush();
  }

  async function retire(): Promise<void> {
    document.getElementById('know-btn')!.dispatchEvent(new Event('click', { bubbles: true }));
    await flush();
  }

  async function undo(): Promise<void> {
    document.getElementById('undo-retire-btn')!.dispatchEvent(new Event('click', { bubbles: true }));
    await flush();
  }

  function isVisible(id: string): boolean {
    return document.getElementById(id)!.style.display !== 'none';
  }

  beforeEach(() => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
  });

  // One keystroke buries every card the word owns, which is a lot to lose to a
  // mistyped rating.
  it('says which word was retired', async () => {
    await start();
    const word = document.getElementById('card')!.dataset.currentWord;

    await retire();

    expect(isVisible('retired-notice')).toBe(true);
    expect(document.getElementById('retired-message')!.textContent).toBe(`Retired ${word}.`);
  });

  it('puts the word back, on screen and in the record', async () => {
    await start();
    const word = document.getElementById('card')!.dataset.currentWord;

    await retire();
    await undo();

    expect(client.setWordStatus).toHaveBeenLastCalledWith(
      word,
      { suppressed: false });
    expect(document.getElementById('card')!.dataset.currentWord).toBe(word);
    expect(document.getElementById('counter')!.textContent).toBe('Card 1 of 2');
    expect(isVisible('retired-notice')).toBe(false);
  });

  // Retiring the last card ends the session; undoing has to bring the review
  // screen back rather than leaving the word restored behind a finished one.
  it('returns to the review from a session the retirement finished', async () => {
    await start();
    document.getElementById('show-answer-btn')!.dispatchEvent(new Event('click', { bubbles: true }));
    await flush();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }));
    await flush();
    const last = document.getElementById('card')!.dataset.currentWord;

    await retire();
    expect(isVisible('finished')).toBe(true);

    await undo();

    expect(isVisible('review')).toBe(true);
    expect(document.getElementById('card')!.dataset.currentWord).toBe(last);
  });

  it('takes the offer away once another card is answered', async () => {
    await start();
    await retire();

    document.getElementById('show-answer-btn')!.dispatchEvent(new Event('click', { bubbles: true }));
    await flush();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }));
    await flush();

    expect(isVisible('retired-notice')).toBe(false);
  });
});

describe('FlashcardManager finished screen', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const word = { count: 5, firstSeen: 1, lastSeen: 2 };
  const dueIn = (ms: number) => ({
    ...word,
    flashcard: {
      reviews: 1,
      consecutiveCorrect: 1,
      srs: { due: Date.now() + ms, stability: 1, difficulty: 5, scheduledDays: 1, learningSteps: 0, lapses: 0, state: 2 },
    },
  });
  let document: Document;

  async function finish(client: FlashcardClient): Promise<void> {
    new FlashcardManager(document, client).init();
    await flush();
    for (const key of [' ', '3']) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await flush();
    }
  }
  const nextReview = () => document.getElementById('next-review')!.textContent;

  beforeEach(() => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
  });

  it('takes focus to its heading', async () => {
    await finish(createClient({ getStatistics: vi.fn(async () => ({ 好: word })) }));

    expect(document.activeElement?.id).toBe('finished-heading');
    expect(nextReview()).toBe('');
  });

  it('says when the next review is once the last answer is saved', async () => {
    let land!: (undo: ReviewUndo) => void;
    const getStatistics = vi.fn<FlashcardClient['getStatistics']>()
      .mockResolvedValueOnce({ 好: word })
      .mockImplementation(async () => ({ 好: dueIn(DAY_MS), 人: dueIn(DAY_MS), 大: dueIn(5 * DAY_MS) }));
    await finish(createClient({
      getStatistics,
      updateFlashcard: vi.fn(() => new Promise<ReviewUndo>(resolve => { land = resolve; })),
    }));
    expect(getStatistics).toHaveBeenCalledTimes(1);
    expect(nextReview()).toBe('');

    land(UNDO);
    await flush();
    expect(nextReview()).toBe('Next review: tomorrow, 2 cards');
  });

  it('says so when more cards are already due', async () => {
    const getStatistics = vi.fn<FlashcardClient['getStatistics']>()
      .mockResolvedValueOnce({ 好: word })
      .mockImplementation(async () => ({ 好: dueIn(DAY_MS), 人: dueIn(-DAY_MS) }));
    await finish(createClient({ getStatistics }));

    expect(nextReview()).toBe('Next review: now, 1 card');
  });
});

describe('FlashcardManager undoing an answer', () => {
  let document: Document;
  let client: FlashcardClient;

  async function start(overrides: Partial<FlashcardClient> = {}): Promise<void> {
    client = createClient(overrides);
    new FlashcardManager(document, client).init();
    await flush();
  }

  async function press(...keys: string[]): Promise<void> {
    for (const key of keys) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await flush();
    }
  }

  const currentWord = () => document.getElementById('card')!.dataset.currentWord;
  const counter = () => document.getElementById('counter')!.textContent;
  const isVisible = (id: string) => document.getElementById(id)!.style.display !== 'none';
  const undoButton = () => document.querySelector<HTMLElement>('#review .undo-rating-btn')!;

  beforeEach(() => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
  });

  it('returns to the card, takes the review back and lets it be rated again', async () => {
    await start();
    const word = currentWord();
    expect(undoButton().style.display).toBe('none');
    await press(' ', '1');
    expect(undoButton().style.display).toBe('');

    undoButton().click();
    await flush();

    expect(currentWord()).toBe(word);
    expect(counter()).toBe('Card 1 of 2');
    expect(undoButton().style.display).toBe('none');
    expect(client.undoReview).toHaveBeenCalledWith(word, UNDO);

    await press(' ', '3');
    expect(client.updateFlashcard).toHaveBeenLastCalledWith(word, 'good', expect.any(Number));
    expect(client.updateFlashcard).toHaveBeenCalledTimes(2);

    // The requeued appearance went with the Again that made it.
    await press(' ', '3');
    expect(document.getElementById('result-summary')!.textContent).toBe('2 / 2 correct');
  });

  it('takes back the card an Again left to relearn', async () => {
    await start();
    await press(' ', '1');
    expect(counter()).toBe('Card 2 of 2 · 1 to relearn');

    await press('z');
    expect(counter()).toBe('Card 1 of 2');
  });

  it('returns to the review from a session the answer finished', async () => {
    await start();
    await press(' ', '3');
    const last = currentWord();
    await press(' ', '3');
    expect(isVisible('finished')).toBe(true);

    await press('z');

    expect(isVisible('review')).toBe(true);
    expect(currentWord()).toBe(last);
    expect(counter()).toBe('Card 2 of 2');
  });

  it('leaves the record alone when the answer was a drill', async () => {
    await start({ getStatistics: vi.fn(async () => ({ 再见: { count: 5, firstSeen: 1, lastSeen: 2 } })) });
    await press(' ', '1', ' ', '3', 'z');

    expect(isVisible('review')).toBe(true);
    expect(client.undoReview).not.toHaveBeenCalled();
    await press(' ', '3');
    expect(client.updateFlashcard).toHaveBeenCalledTimes(1);
  });

  it('waits for a rating still being saved before taking it back', async () => {
    let land!: (undo: ReviewUndo) => void;
    await start({ updateFlashcard: vi.fn(() => new Promise<ReviewUndo>(resolve => { land = resolve; })) });
    await press(' ', '3', 'z');
    expect(client.undoReview).not.toHaveBeenCalled();

    land(UNDO);
    await flush();
    expect(client.undoReview).toHaveBeenCalledTimes(1);
  });

  it('takes the review back before saving a new answer when the undo failed', async () => {
    const calls: string[] = [];
    const undoReview = vi.fn(async () => { calls.push('undo'); });
    undoReview.mockRejectedValueOnce(new Error('asleep'));
    await start({
      undoReview,
      updateFlashcard: vi.fn(async (_word, rating) => { calls.push(rating); return UNDO; }),
    });

    await press(' ', '1', 'z');
    expect(isVisible('save-notice')).toBe(true);
    await press(' ', '3');

    expect(calls).toEqual(['again', 'undo', 'good']);
    expect(isVisible('save-notice')).toBe(false);
  });

  it('has nothing to take back from a rating that never saved', async () => {
    await start({ updateFlashcard: vi.fn(async () => { throw new Error('asleep'); }) });
    await press(' ', '3', 'z');

    expect(client.undoReview).not.toHaveBeenCalled();
    expect(isVisible('save-notice')).toBe(false);
  });

  it('takes back the mix-up that gave the answer', async () => {
    await start({ findConfusables: vi.fn(async () => ({ 你好: ['再见'] })) });
    await press(' ');
    document.querySelector<HTMLButtonElement>('.card-mixup')!.click();
    await flush();

    await press('z');

    expect(client.undoConfusion).toHaveBeenCalledWith('你好', '再见');
  });

  it('still offers Hard when the sentence had been shown', async () => {
    await start();
    await press('s', ' ', '4', 'z', ' ');
    expect(document.activeElement?.getAttribute('data-rating')).toBe('hard');
  });

  it('withdraws the offer once a word is retired', async () => {
    await start();
    await press(' ', '3', 'k');
    expect(undoButton().style.display).toBe('none');
  });
});

describe('FlashcardManager mix-ups on the answer', () => {
  let document: Document;

  beforeEach(() => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
  });

  it('records the word it was taken for and rates the card Again', async () => {
    const client = createClient({ findConfusables: vi.fn(async () => ({ 你好: ['再见'], 再见: ['你好'] })) });
    new FlashcardManager(document, client).init();
    await flush();

    const word = document.getElementById('card')!.dataset.currentWord!;
    const other = word === '你好' ? '再见' : '你好';
    document.getElementById('show-answer-btn')!.dispatchEvent(new Event('click', { bubbles: true }));
    await flush();

    const chip = document.querySelector<HTMLButtonElement>('.card-mixup')!;
    expect(chip.textContent).toBe(other);
    chip.click();
    await flush();

    expect(client.recordConfusion).toHaveBeenCalledWith(word, other);
    expect(client.updateFlashcard).toHaveBeenCalledWith(word, 'again', expect.any(Number));
  });
});

describe('FlashcardManager with the reader\'s settings', () => {
  let document: Document;

  async function start(settings: Partial<Settings>): Promise<void> {
    const manager = new FlashcardManager(document, createClient());
    manager.applySettings({ ...DEFAULT_SETTINGS, ...settings });
    manager.init();
    await flush();
  }

  beforeEach(() => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
  });

  it('sizes the session by the reader\'s new-card limit', async () => {
    await start({ maxNewCards: 1 });
    expect(document.getElementById('counter')!.textContent).toBe('Card 1 of 1');
  });

  it('enrols words at the reader\'s threshold', async () => {
    await start({ minCount: 6 });
    expect(document.getElementById('empty-state')!.style.display).toBe('');
  });

  it('shows the sentence on the front when the reader asks for sentence cards', async () => {
    await start({ sentenceOnFront: true });

    const front = document.getElementById('card-front')!;
    expect(front.querySelector('.context-sentence')?.textContent).toBe('你好嗎');
    expect(document.getElementById('show-sentence-btn')).toBeNull();
  });

  it('shows the front in the reader\'s chosen script', async () => {
    const manager = new FlashcardManager(document, createClient({
      getStatistics: vi.fn(async () => ({ 再见: { count: 5, firstSeen: 1, lastSeen: 2 } })),
      lookupWord: vi.fn(async () => ({
        word: '再见',
        mandarin: { entries: [{ traditional: '再見', simplified: '再见', romanisation: 'zai4 jian4', definitions: ['goodbye'] }] },
        cantonese: { entries: [] },
      })),
    }));
    manager.applySettings({ ...DEFAULT_SETTINGS, script: 'traditional' });
    manager.init();
    await flush();
    await flush();

    const characters = document.querySelector('#card-front .card-characters')!;
    expect(characters.textContent).toBe('再見');
    expect(characters.classList.contains('card-characters-pending')).toBe(false);
  });

  it('withholds the reading on the answer when the reader hides it', async () => {
    await start({ hideRomanisation: true });

    document.getElementById('show-answer-btn')!.dispatchEvent(new Event('click', { bubbles: true }));
    await flush();

    const back = document.getElementById('card-back')!;
    expect(back.querySelector('.definition-pinyin')).toBeNull();
    expect(back.querySelectorAll('.romanisation-reveal')).toHaveLength(2);
  });
});

describe('FlashcardManager in front of a distraction site', () => {
  let document: Document;

  async function start(statistics: Awaited<ReturnType<FlashcardClient['getStatistics']>>) {
    const done = vi.fn();
    const ready = vi.fn();
    // Lookalikes that never arrive: the signal must not wait on them.
    const client = createClient({
      getStatistics: vi.fn(async () => statistics),
      findConfusables: vi.fn(() => new Promise<never>(() => {})),
    });
    new FlashcardManager(document, client, done, ready).init();
    await flush();
    return { done, ready };
  }

  beforeEach(() => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
  });

  it('says it has cards before waiting on the lookalikes', async () => {
    const { done, ready } = await start({ 你好: { count: 5, firstSeen: 1, lastSeen: 2 } });
    expect(ready).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
  });

  it('never says it has cards when nothing is due', async () => {
    const { done, ready } = await start({});
    expect(ready).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledOnce();
  });
});

describe('FlashcardManager saves that fail', () => {
  let document: Document;
  let client: FlashcardClient;

  async function start(overrides: Partial<FlashcardClient> = {}): Promise<void> {
    client = createClient(overrides);
    new FlashcardManager(document, client).init();
    await flush();
  }

  async function click(id: string): Promise<void> {
    document.getElementById(id)!.dispatchEvent(new Event('click', { bubbles: true }));
    await flush();
  }

  async function rateGood(): Promise<void> {
    await click('show-answer-btn');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }));
    await flush();
  }

  function isVisible(id: string): boolean {
    return document.getElementById(id)!.style.display !== 'none';
  }

  beforeEach(() => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
  });

  it('says how many answers did not reach the record', async () => {
    await start({ updateFlashcard: vi.fn(async () => { throw new Error('asleep'); }) });

    await rateGood();
    await rateGood();

    expect(isVisible('save-notice')).toBe(true);
    expect(document.getElementById('save-message')!.textContent).toBe("Couldn't save 2 changes.");
  });

  it('resends the failed answers on retry and clears the notice', async () => {
    const updateFlashcard = vi.fn()
      .mockRejectedValueOnce(new Error('asleep'))
      .mockResolvedValue(undefined);
    await start({ updateFlashcard });
    const word = document.getElementById('card')!.dataset.currentWord;

    await rateGood();
    await click('retry-save-btn');

    expect(updateFlashcard).toHaveBeenCalledTimes(2);
    expect(updateFlashcard).toHaveBeenLastCalledWith(word, 'good', expect.any(Number));
    expect(isVisible('save-notice')).toBe(false);
  });

  it('does not retry a retirement the reader has since undone', async () => {
    const setWordStatus = vi.fn()
      .mockRejectedValueOnce(new Error('asleep'))
      .mockResolvedValue(undefined);
    await start({ setWordStatus });

    await click('know-btn');
    expect(isVisible('save-notice')).toBe(true);

    await click('undo-retire-btn');

    expect(isVisible('save-notice')).toBe(false);
    expect(setWordStatus).toHaveBeenCalledTimes(2);
  });
});
