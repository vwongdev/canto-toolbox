// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import { StatsManager } from '../stats.js';
import type { StatsClient } from '../stats-client.js';
import type { StatsStorage } from '../stats-storage.js';
import { SORT_LABELS } from '../ordering.js';
import type { DefinitionResult, ReviewHistory, SearchHit, Statistics } from '../../shared/types.js';
import { DEFAULT_SETTINGS } from '../../shared/settings.js';
import { PAGE_SIZE } from '../stats-view.js';
import { LEECH_LAPSES } from '../../shared/scheduler.js';

/** Let the client's promises settle and the page draw what they returned. */
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

// The real page markup, minus the asset references happy-dom would try to fetch.
const HTML = readFileSync('src/stats/stats.html', 'utf-8')
  .replace(/<link\b[^>]*>/g, '')
  .replace(/<script\b[\s\S]*?<\/script>/g, '');

const NOW = Date.now();
const HOUR_MS = 3_600_000;

const STATISTICS: Statistics = {
  常見: { count: 9, firstSeen: 1, lastSeen: 100, rank: 40 },
  少見: { count: 2, firstSeen: 1, lastSeen: 300, rank: 7000 },
  退休: { count: 5, firstSeen: 1, lastSeen: 200, rank: 500, suppressed: true },
  到期: {
    count: 1,
    firstSeen: 1,
    lastSeen: 50,
    rank: 2500,
    flashcard: {
      reviews: 2,
      correct: 1,
      consecutiveCorrect: 0,
      srs: {
        due: NOW - HOUR_MS,
        stability: 2,
        difficulty: 5,
        scheduledDays: 2,
        learningSteps: 0,
        lapses: 1,
        state: 2,
      },
    },
  },
};

function createClient(): StatsClient {
  return {
    getStatistics: vi.fn(async () => STATISTICS),
    getReviewLog: vi.fn(async () => ({})),
    getReviewHistory: vi.fn(async () => []),
    optimiseSchedule: vi.fn(),
    lookupWord: vi.fn(() => new Promise<DefinitionResult>(() => {})),
    setWordStatus: vi.fn(async () => {}),
    searchWords: vi.fn(async () => []),
    studyWord: vi.fn(async () => {}),
  };
}

const storage: StatsStorage = {
  getStatistics: vi.fn(async () => STATISTICS),
  clearStatistics: vi.fn(async () => {}),
  restoreStatistics: vi.fn(),
  importPleco: vi.fn(),
  restoreReviewHistory: vi.fn(),
};

describe('StatsManager overview', () => {
  let document: Document;
  let client: StatsClient;

  function text(id: string): string | null {
    return document.getElementById(id)!.textContent;
  }

  function listedWords(): string[] {
    return Array.from(
      document.getElementById('stats-list')!.querySelectorAll('.stat-word'),
      el => el.textContent ?? ''
    );
  }

  function retiredTab(): HTMLElement {
    return document.querySelector('[data-status="retired"]') as HTMLElement;
  }

  function clickRetired(): void {
    retiredTab().dispatchEvent(new Event('click', { bubbles: true }));
  }

  beforeEach(async () => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
    client = createClient();
    new StatsManager(document, client, storage).init();
    await settle();
  });

  it('reports what the scheduler already owes', () => {
    expect(text('overview-due-now')).toBe('1');
  });

  it('reports accuracy across the reviews that counted answers', () => {
    expect(text('overview-accuracy')).toBe('50%');
  });

  it('reports how many words are retired', () => {
    expect(text('overview-retired')).toBe('1');
  });

  it('lists the words most studied first by default', () => {
    expect(listedWords()[0]).toBe('常見');
  });

  it('offers exactly the sorts the comparators implement', () => {
    const select = document.getElementById('sort-select') as HTMLSelectElement;
    const offered = Array.from(select.options, option => [option.value, option.text]);

    expect(offered).toEqual(Object.entries(SORT_LABELS));
  });

  it('reorders the list when a different sort is chosen', () => {
    const select = document.getElementById('sort-select') as HTMLSelectElement;
    select.value = 'recent';
    select.dispatchEvent(new Event('change', { bubbles: true }));

    expect(listedWords()[0]).toBe('少見');
  });

  it('narrows the list to a frequency band', () => {
    document
      .querySelector('[data-band="core"]')!
      .dispatchEvent(new Event('click', { bubbles: true }));

    expect(listedWords()).toEqual(['常見']);
  });

  it('counts the words in each band', () => {
    expect(text('count-core')).toBe('1');
    expect(text('count-frequent')).toBe('1');
  });

  // A retired word was taken out of the deck on purpose; leaving it in the
  // list pads the very list the reader uses to pick what to study next.
  it('leaves retired words out of the list', () => {
    expect(listedWords()).not.toContain('退休');
  });

  it('shows retired words once the pill is pressed', () => {
    clickRetired();

    expect(listedWords()).toContain('退休');
    expect(retiredTab().getAttribute('aria-pressed')).toBe('true');
  });

  it('hides them again on a second press', () => {
    clickRetired();
    clickRetired();

    expect(listedWords()).not.toContain('退休');
    expect(retiredTab().getAttribute('aria-pressed')).toBe('false');
  });

  // The pill says what pressing it would reveal, so its own count is the one
  // tally the filter does not narrow.
  it('counts every retired word whether or not they are shown', () => {
    expect(text('count-retired')).toBe('1');

    clickRetired();

    expect(text('count-retired')).toBe('1');
  });

  it('counts a retired word towards a band only while retired words are shown', () => {
    clickRetired();

    expect(text('count-core')).toBe('2');
  });
});

describe('StatsManager keyboard reachability', () => {
  let document: Document;

  function firstRowHeader(): HTMLButtonElement {
    return document.getElementById('stats-list')!.querySelector('.stat-header') as HTMLButtonElement;
  }

  beforeEach(async () => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
    new StatsManager(document, createClient(), storage).init();
    await settle();
  });

  // The row is the page's main control; as a div it answered neither Tab nor
  // Enter, which between them is every way to use the page without a mouse.
  it('makes each row a button that says whether it is open', () => {
    const header = firstRowHeader();
    expect(header.tagName).toBe('BUTTON');
    expect(header.getAttribute('aria-expanded')).toBe('false');

    header.dispatchEvent(new Event('click', { bubbles: true }));
    expect(header.getAttribute('aria-expanded')).toBe('true');

    header.dispatchEvent(new Event('click', { bubbles: true }));
    expect(header.getAttribute('aria-expanded')).toBe('false');
  });

  it('points each row at the panel it opens', () => {
    const header = firstRowHeader();
    const panel = header.parentElement!.querySelector('.stat-expanded')!;

    expect(panel.id).toBeTruthy();
    expect(header.getAttribute('aria-controls')).toBe(panel.id);
  });

  it('says which filters are on', () => {
    const core = document.querySelector('[data-band="core"]')!;
    expect(core.getAttribute('aria-pressed')).toBe('false');

    core.dispatchEvent(new Event('click', { bubbles: true }));
    expect(core.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('StatsManager clearing', () => {
  let document: Document;
  let clearBtn: HTMLButtonElement;

  beforeEach(async () => {
    vi.clearAllMocks();
    document = new DOMParser().parseFromString(HTML, 'text/html');
    new StatsManager(document, createClient(), storage).init();
    await settle();
    clearBtn = document.getElementById('clear-btn') as HTMLButtonElement;
  });

  function click(): void {
    clearBtn.dispatchEvent(new Event('click', { bubbles: true }));
  }

  it('asks before clearing rather than clearing on the first press', () => {
    click();

    expect(storage.clearStatistics).not.toHaveBeenCalled();
    expect(clearBtn.textContent).toBe('Clear everything?');
    expect(clearBtn.classList.contains('is-armed')).toBe(true);
  });

  it('clears on the second press', () => {
    click();
    click();

    expect(storage.clearStatistics).toHaveBeenCalledTimes(1);
    expect(clearBtn.textContent).toBe('Clear Statistics');
  });

  it('stands down when the button loses focus', () => {
    click();
    clearBtn.dispatchEvent(new Event('blur', { bubbles: true }));
    click();

    expect(storage.clearStatistics).not.toHaveBeenCalled();
    expect(clearBtn.textContent).toBe('Clear everything?');
  });
});

describe('StatsManager empty list', () => {
  let document: Document;

  function emptyText(): string {
    return document.getElementById('empty-state')!.querySelector('p')!.textContent ?? '';
  }

  function clickTab(selector: string): void {
    document.querySelector(selector)!.dispatchEvent(new Event('click', { bubbles: true }));
  }

  beforeEach(async () => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
    new StatsManager(document, createClient(), storage).init();
    await settle();
  });

  // The two rows narrow the list together, so naming them with one "or"
  // described a filter the page never applies.
  it('names the stage and the band as the one filter they are', () => {
    clickTab('[data-stage="mastered"]');
    expect(emptyText()).toBe('No Mastered words yet.');

    clickTab('[data-band="rare"]');
    expect(emptyText()).toBe('No Mastered words in Rare yet.');
  });

  it('puts its own copy back when the filter is lifted', () => {
    clickTab('[data-stage="mastered"]');
    clickTab('[data-stage="mastered"]');
    clickTab('[data-band="uncommon"]');

    expect(emptyText()).toBe('No Uncommon words yet.');
  });

  it('offers the way back out of a filter that hides everything', () => {
    clickTab('[data-stage="mastered"]');
    const reset = document.querySelector('.empty-state-reset') as HTMLButtonElement;
    expect(reset).toBeTruthy();

    reset.dispatchEvent(new Event('click', { bubbles: true }));

    expect(document.getElementById('stats-list')!.style.display).toBe('flex');
    expect(document.querySelector('.empty-state-reset')).toBeNull();
  });

  it('offers the sort only while there is a list to order', () => {
    const sortControl = document.querySelector('.sort-control') as HTMLElement;
    expect(sortControl.style.display).toBe('');

    clickTab('[data-stage="mastered"]');

    expect(sortControl.style.display).toBe('none');
  });

  // Seen but not enrolled is the state the reader acts on: the pill is how a
  // word gets from "looked up a couple of times" into the deck.
  it('narrows to words seen too rarely to have enrolled themselves', () => {
    clickTab('[data-stage="candidate"]');

    const words = Array.from(document.querySelectorAll('.stat-word'), el => el.textContent);
    expect(words).toEqual(['少見']);
  });

  it('counts candidates against the reader\'s threshold, redrawing when it changes', async () => {
    const page = new DOMParser().parseFromString(HTML, 'text/html');
    const manager = new StatsManager(page, createClient(), storage);
    manager.init();
    await settle();
    expect(page.getElementById('count-candidate')!.textContent).toBe('1');

    manager.applySettings({ ...DEFAULT_SETTINGS, minCount: 10 });

    expect(page.getElementById('count-candidate')!.textContent).toBe('2');
    expect(
      page.querySelector('[data-word="常見"] .stage-badge')!.textContent,
    ).toBe('Candidate');
  });

  it('opens the options page from the gear', () => {
    const openOptionsPage = vi.fn().mockResolvedValue(undefined);
    Object.assign(chrome.runtime, { openOptionsPage });

    document.getElementById('settings-btn')!.dispatchEvent(new Event('click', { bubbles: true }));

    expect(openOptionsPage).toHaveBeenCalledOnce();
  });

  it('offers Study this on a candidate row', () => {
    clickTab('[data-stage="candidate"]');

    const actions = Array.from(document.querySelectorAll('.stat-action'), el => el.textContent);
    expect(actions).toContain('Study this');
  });

  // Without this the page reports "No statistics yet" over a record full of
  // words, and the only filter hiding them is the one that is on by default.
  it('names the retired filter when it is what emptied the list', async () => {
    const retiredOnly = new DOMParser().parseFromString(HTML, 'text/html');
    const client: StatsClient = {
      ...createClient(),
      getStatistics: vi.fn(async () => ({
        退休: { count: 5, firstSeen: 1, lastSeen: 200, suppressed: true },
      })),
    };
    new StatsManager(retiredOnly, client, storage).init();
    await settle();

    const emptyState = retiredOnly.getElementById('empty-state')!;
    expect(emptyState.querySelector('p')!.textContent).toBe('Every word tracked so far is retired.');

    (emptyState.querySelector('.empty-state-reset') as HTMLButtonElement)
      .dispatchEvent(new Event('click', { bubbles: true }));

    expect(retiredOnly.getElementById('stats-list')!.style.display).toBe('flex');
  });

  it('dims a pill that holds no words', () => {
    expect(document.querySelector('[data-stage="mastered"]')!.classList.contains('is-empty'))
      .toBe(true);
    expect(document.querySelector('[data-stage="new"]')!.classList.contains('is-empty'))
      .toBe(false);
  });

  // Statistics are loaded again after a clear; a second listener on each row
  // would toggle a filter on and straight back off.
  it('wires each row of pills once however often the record is loaded', async () => {
    const reloaded = new DOMParser().parseFromString(HTML, 'text/html');
    const manager = new StatsManager(reloaded, createClient(), storage);
    manager.init();
    manager.init();
    await settle();

    reloaded
      .querySelector('[data-band="core"]')!
      .dispatchEvent(new Event('click', { bubbles: true }));

    expect(reloaded.querySelector('[data-band="core"]')!.classList.contains('active')).toBe(true);
  });
});

describe('StatsManager row status', () => {
  let document: Document;
  let client: StatsClient;

  function row(word: string): HTMLElement {
    return document
      .getElementById('stats-list')!
      .querySelector(`.stat-item[data-word="${word}"]`) as HTMLElement;
  }

  function openRow(word: string): HTMLElement {
    const item = row(word);
    (item.querySelector('.stat-header') as HTMLButtonElement)
      .dispatchEvent(new Event('click', { bubbles: true }));
    return item;
  }

  function press(item: HTMLElement, action: string): void {
    (item.querySelector(`[data-action="${action}"]`) as HTMLButtonElement)
      .dispatchEvent(new Event('click', { bubbles: true }));
  }

  /** Retired words are filtered out by default, which would take the row away. */
  function showRetired(): void {
    document.querySelector('[data-status="retired"]')!
      .dispatchEvent(new Event('click', { bubbles: true }));
  }

  beforeEach(async () => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
    client = createClient();
    new StatsManager(document, client, storage).init();
    await settle();
  });

  // The buttons live inside the row's own panel, so rebuilding the list took
  // the panel down with it — the reader lost the definition they had open to
  // the press they made while reading it.
  it('leaves the row open when a word is retired', () => {
    showRetired();
    const item = openRow('常見');
    press(item, 'retire');

    const header = item.querySelector('.stat-header')!;
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(item.querySelector<HTMLElement>('.stat-expanded')!.style.display).toBe('block');
    expect(item.querySelector('[data-action="retire"]')!.textContent).toBe('Retired');
  });

  // The badge is what a reader scrolling the list has to go on; the button
  // saying "Retired" is two clicks away inside the row.
  it('marks a retired word on its collapsed row', () => {
    showRetired();

    expect(row('退休').querySelector('.stage-badge--retired')!.textContent).toBe('Retired');
    expect(row('常見').querySelector('.stage-badge--retired')).toBeNull();

    press(openRow('常見'), 'retire');
    expect(row('常見').querySelector('.stage-badge--retired')!.textContent).toBe('Retired');
  });

  it('takes the retired badge off a word put back in the deck', () => {
    showRetired();
    const item = openRow('退休');
    press(item, 'retire');

    expect(row('退休').querySelector('.stage-badge--retired')).toBeNull();
    expect(row('退休').querySelector('.stage-badge')!.textContent).toBe('New');
  });

  it('asks for the opposite on the next press', () => {
    showRetired();
    const item = openRow('常見');
    press(item, 'retire');
    press(item, 'retire');

    expect(vi.mocked(client.setWordStatus).mock.calls.map(call => call[1])).toEqual([
      { suppressed: true },
      { suppressed: false },
    ]);
    expect(item.querySelector('[data-action="retire"]')!.textContent).toBe('I know this');
  });

  it('takes back a press that could not be saved', async () => {
    vi.mocked(client.setWordStatus).mockRejectedValueOnce(new Error('asleep'));
    press(openRow('常見'), 'retire');
    expect(document.getElementById('overview-retired')!.textContent).toBe('2');

    await settle();

    expect(row('常見').querySelector('[data-action="retire"]')!.textContent).toBe('I know this');
    expect(document.getElementById('overview-retired')!.textContent).toBe('1');
  });

  it('redraws the stage the word now counts towards', () => {
    const item = openRow('少見');
    expect(item.querySelector('.stage-badge')!.textContent).toBe('Candidate');

    press(item, 'study');
    expect(row('少見').querySelector('.stage-badge')!.textContent).toBe('New');
    expect(document.getElementById('overview-retired')!.textContent).toBe('1');
  });

  // The pills promise the list holds that stage and nothing else, so a word the
  // press moves out of one is rebuilt away, open panel or not.
  it('rebuilds the list when the press moves the word out of the filter', () => {
    document.querySelector('[data-stage="candidate"]')!
      .dispatchEvent(new Event('click', { bubbles: true }));

    press(openRow('少見'), 'study');

    expect(document.getElementById('stats-list')!.style.display).toBe('none');
    expect(document.getElementById('empty-state')!.style.display).toBe('block');
  });

  // Retiring is the one press that always moves a word out of the default
  // filter, so the row cannot be kept in place the way the others are.
  it('takes the row away when retiring hides the word', () => {
    press(openRow('常見'), 'retire');

    expect(row('常見')).toBeNull();
  });
});

describe('StatsManager met-in sentences', () => {
  it('lists every sentence a word was met in, each linked to its page', async () => {
    const statistics: Statistics = {
      常見: {
        ...STATISTICS['常見']!,
        contexts: [
          { text: '這個字很常見', source: { url: 'https://example.com/a', title: '文章' }, seen: 1 },
          { text: '常見問題', seen: 2 },
        ],
      },
    };
    const client: StatsClient = {
      ...createClient(),
      getStatistics: vi.fn(async () => statistics),
      lookupWord: vi.fn(async word => ({ word, mandarin: { entries: [] }, cantonese: { entries: [] } })),
    };
    const page = new DOMParser().parseFromString(HTML, 'text/html');
    new StatsManager(page, client, storage).init();
    await settle();

    const item = page.querySelector('.stat-item[data-word="常見"]') as HTMLElement;
    (item.querySelector('.stat-header') as HTMLButtonElement)
      .dispatchEvent(new Event('click', { bubbles: true }));
    await settle();

    expect(item.querySelector<HTMLDetailsElement>('details.stat-seen-in')?.open).toBe(false);
    const sentences = Array.from(item.querySelectorAll('.context-sentence'), el => el.textContent);
    expect(sentences).toEqual(['這個字很常見', '常見問題']);

    const links = item.querySelectorAll<HTMLAnchorElement>('a.context-source');
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute('href')).toBe('https://example.com/a');
    expect(links[0]!.rel).toBe('noopener');
  });
});

describe('StatsManager list summaries', () => {
  it('shows each word’s readings and gloss before it is opened', async () => {
    const client: StatsClient = {
      ...createClient(),
      getStatistics: vi.fn(async () => ({ 常見: STATISTICS['常見']! })),
      lookupWord: vi.fn(async word => ({
        word,
        mandarin: { entries: [{ traditional: '常見', simplified: '常见', romanisation: 'chang2 jian4', definitions: ['common'] }] },
        cantonese: { entries: [{ traditional: '常見', simplified: '常见', romanisation: 'soeng4 gin3', definitions: ['common'] }] },
      })),
    };
    const page = new DOMParser().parseFromString(HTML, 'text/html');
    new StatsManager(page, client, storage).init();
    await settle();

    const summary = page.querySelector('.stat-item[data-word="常見"] .search-summary')!;
    expect(summary.querySelector('.search-readings')?.textContent).toBe('cháng jiàn · soeng4 gin3');
    expect(summary.querySelector('.search-gloss')?.textContent).toBe('common');
  });
});

describe('StatsManager mix-ups', () => {
  it('lists the words a word was mistaken for, most often first', async () => {
    const statistics: Statistics = {
      常見: { ...STATISTICS['常見']!, confusedWith: { 當見: 1, 常現: 3 } },
    };
    const client: StatsClient = {
      ...createClient(),
      getStatistics: vi.fn(async () => statistics),
      lookupWord: vi.fn(async word => ({ word, mandarin: { entries: [] }, cantonese: { entries: [] } })),
    };
    const page = new DOMParser().parseFromString(HTML, 'text/html');
    new StatsManager(page, client, storage).init();
    await settle();

    const item = page.querySelector('.stat-item[data-word="常見"]') as HTMLElement;
    (item.querySelector('.stat-header') as HTMLButtonElement)
      .dispatchEvent(new Event('click', { bubbles: true }));
    await settle();

    expect(Array.from(item.querySelectorAll('.stat-mixup'), el => el.textContent)).toEqual(['常現 ×3', '當見']);
  });
});

describe('StatsManager search', () => {
  const MET: SearchHit = {
    word: '常見',
    traditional: '常見',
    simplified: '常见',
    pinyin: ['chang2 jian4'],
    jyutping: ['soeng4 gin3'],
    gloss: 'commonly seen; common; to see sth frequently',
    rank: 6321,
  };
  const UNMET: SearchHit = {
    word: '見',
    traditional: '見',
    simplified: '见',
    pinyin: ['jian4'],
    jyutping: [],
    gloss: 'to see; to meet; to appear (to be sth)',
  };

  /** Past the typing pause, and the reply drawn. */
  const searched = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 200));

  let page: Document;
  let client: StatsClient;
  let manager: StatsManager;

  async function type(query: string): Promise<void> {
    const input = page.getElementById('search-input') as HTMLInputElement;
    input.value = query;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await searched();
  }

  function results(): HTMLElement {
    return page.getElementById('search-results')!;
  }

  function open(item: Element): void {
    (item.querySelector('.stat-header') as HTMLButtonElement).dispatchEvent(new Event('click', { bubbles: true }));
  }

  beforeEach(async () => {
    page = new DOMParser().parseFromString(HTML, 'text/html');
    client = { ...createClient(), searchWords: vi.fn(async () => [MET, UNMET]) };
    manager = new StatsManager(page, client, storage);
    manager.init();
    await settle();
  });

  it('sends every tracked word with the query so met words can lead', async () => {
    await type(' 見 ');
    expect(client.searchWords).toHaveBeenCalledWith('見', Object.keys(STATISTICS));
  });

  it('draws met words with their stage, then the dictionary', async () => {
    await type('見');

    expect(page.body.classList.contains('is-searching')).toBe(true);
    expect(Array.from(results().children, el => el.querySelector('.stat-word')?.textContent ?? el.textContent))
      .toEqual(['Your words', '常見', 'Dictionary', '見']);
    expect(results().querySelector('[data-word="常見"] .stage-badge')!.textContent).toBe('New');
    expect(results().querySelector('[data-word="常見"] .search-gloss')!.textContent).toBe(MET.gloss);
    expect(results().querySelector('[data-word="見"] .search-readings')!.textContent).toBe('jiàn');
  });

  it('shows a dictionary word in the script the reader leads with', async () => {
    manager.applySettings({ ...DEFAULT_SETTINGS, script: 'simplified' });
    await type('見');

    expect(results().querySelector('[data-word="见"]')).not.toBeNull();
  });

  it('adds a dictionary word to the deck from its row', async () => {
    await type('見');
    const item = results().querySelector('[data-word="見"]')!;
    open(item);

    const study = item.querySelector<HTMLButtonElement>('[data-action="study"]')!;
    study.dispatchEvent(new Event('click', { bubbles: true }));

    expect(client.studyWord).toHaveBeenCalledWith('見');
    expect(study.disabled).toBe(true);
    expect(study.textContent).toBe('Added to deck');
  });

  it('offers a word again when adding it failed', async () => {
    vi.mocked(client.studyWord).mockRejectedValueOnce(new Error('asleep'));
    await type('見');
    results().querySelector<HTMLButtonElement>('[data-word="見"] [data-action="study"]')!
      .dispatchEvent(new Event('click', { bubbles: true }));
    await settle();

    const study = results().querySelector<HTMLButtonElement>('[data-word="見"] [data-action="study"]')!;
    expect(study.disabled).toBe(false);
    expect(study.textContent).toBe('Study this');
  });

  it('offers a word again once the record is cleared', async () => {
    await type('見');
    results().querySelector<HTMLButtonElement>('[data-word="見"] [data-action="study"]')!
      .dispatchEvent(new Event('click', { bubbles: true }));

    const clear = page.getElementById('clear-btn')!;
    clear.dispatchEvent(new Event('click', { bubbles: true }));
    clear.dispatchEvent(new Event('click', { bubbles: true }));
    await settle();
    await type('見');

    expect(results().querySelector('[data-word="見"] [data-action="study"]')!.textContent).toBe('Study this');
  });

  it('redraws the results when the record is loaded again', async () => {
    await type('見');
    vi.mocked(client.getStatistics).mockResolvedValue({});

    const clear = page.getElementById('clear-btn')!;
    clear.dispatchEvent(new Event('click', { bubbles: true }));
    clear.dispatchEvent(new Event('click', { bubbles: true }));
    await settle();

    expect(results().textContent).not.toContain('Your words');
    expect(results().querySelector('[data-word="常見"] [data-action="study"]')!.textContent).toBe('Study this');
  });

  it('repaints a met word retired from its search row', async () => {
    await type('見');
    const item = results().querySelector('[data-word="常見"]')!;
    open(item);
    item.querySelector<HTMLButtonElement>('[data-action="retire"]')!
      .dispatchEvent(new Event('click', { bubbles: true }));

    expect(client.setWordStatus).toHaveBeenCalledWith('常見', { suppressed: true });
    expect(item.querySelector('[data-action="retire"]')!.textContent).toBe('Retired');
    expect(item.querySelector('.stage-badge--retired')).not.toBeNull();
  });

  it('says so when nothing matches', async () => {
    vi.mocked(client.searchWords).mockResolvedValue([]);
    await type('zzz');

    expect(page.getElementById('search-status')!.textContent).toBe('No words match “zzz”.');
  });

  it('goes back to the list when the query is cleared', async () => {
    await type('見');
    await type('');

    expect(page.body.classList.contains('is-searching')).toBe(false);
    expect(results().children).toHaveLength(0);
  });
});

describe('StatsManager insights', () => {
  async function load(client: StatsClient = createClient()): Promise<Document> {
    const page = new DOMParser().parseFromString(HTML, 'text/html');
    new StatsManager(page, client, storage).init();
    await settle();
    return page;
  }

  function withLog(getReviewLog: StatsClient['getReviewLog']): StatsClient {
    return { ...createClient(), getReviewLog: vi.fn(getReviewLog) };
  }

  it('counts an overdue card in the forecast', async () => {
    const page = await load();

    expect(page.getElementById('forecast-headline')!.textContent).toBe('1 card in 14 days');
    expect(page.querySelectorAll('.forecast-day')).toHaveLength(14);
  });

  // Nobody's log goes back before this feature; months of blank squares would
  // claim they did not study.
  it('says the log is empty rather than drawing an empty calendar', async () => {
    const page = await load();

    expect(page.getElementById('activity-headline')!.textContent).toBe('No reviews logged yet');
    expect(page.querySelector('.activity-grid')).toBeNull();
  });

  it('shows the streak and a calendar once reviews are logged', async () => {
    const today = new Date();
    const key = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0'),
    ].join('-');
    const page = await load(withLog(async () => ({ [key]: 3 })));

    expect(page.getElementById('activity-headline')!.textContent).toBe('1-day streak');
    expect(page.querySelectorAll('.activity-grid .activity-cell--4')).toHaveLength(1);
  });

  it('shows true retention against the target', async () => {
    const minute = Math.floor(Date.now() / 60_000);
    const page = await load({
      ...createClient(),
      getReviewHistory: vi.fn(async () => [
        ['一', minute, 3, 2],
        ['二', minute, 3, 2],
        ['三', minute, 3, 2],
        ['四', minute, 1, 2],
        ['五', minute, 1, -1],
      ] satisfies ReviewHistory),
    });

    expect(page.getElementById('retention-headline')!.textContent).toBe('75% recalled');
    expect(page.querySelectorAll('#retention-body .meter-value')[1]!.textContent).toBe('90%');
  });

  it('measures retention against the reader\'s desired retention', async () => {
    const page = new DOMParser().parseFromString(HTML, 'text/html');
    const manager = new StatsManager(page, {
      ...createClient(),
      getReviewHistory: vi.fn(async () => [['一', Math.floor(Date.now() / 60_000), 3, 2]] satisfies ReviewHistory),
    }, storage);
    manager.init();
    await settle();

    manager.applySettings({ ...DEFAULT_SETTINGS, desiredRetention: 85 });

    expect(page.querySelectorAll('#retention-body .meter-value')[1]!.textContent).toBe('85%');
  });

  it('offers no fit until the history holds enough repeat reviews', async () => {
    const page = await load();

    expect(page.querySelector('.schedule-fit-optimise')).toBeNull();
    expect(page.getElementById('schedule-fit')!.textContent).toContain('You have 0.');
  });

  it('says when a fit was not kept because it predicted no better', async () => {
    // 100 words, each first met then reviewed four times a few days apart.
    const history: ReviewHistory = [];
    for (let w = 0; w < 100; w++) {
      history.push([`字${w}`, w, 3, -1, 0]);
      for (let r = 1; r <= 4; r++) history.push([`字${w}`, w + r * 3 * 1440, 3, 3, 2]);
    }
    const optimiseSchedule = vi.fn(async () => ({ reviews: 400, logLossBefore: 0.3, logLossAfter: 0.31, applied: false }));
    const page = await load({ ...createClient(), getReviewHistory: vi.fn(async () => history), optimiseSchedule });

    page.querySelector<HTMLButtonElement>('.schedule-fit-optimise')!.click();
    await settle();

    expect(optimiseSchedule).toHaveBeenCalledOnce();
    expect(page.getElementById('schedule-fit')!.textContent).toContain('the current schedule was kept');
  });

  it('keeps the rest of the page when the log fails to load', async () => {
    const page = await load(withLog(async () => { throw new Error('boom'); }));

    expect(page.getElementById('activity-body')!.textContent).toContain('could not be loaded');
    expect(page.getElementById('forecast-headline')!.textContent).toBe('1 card in 14 days');
  });

  // 退休 is retired and 到期 has a graduated recognition card.
  it('counts a retired word as known in its band', async () => {
    const page = await load();
    const core = page.querySelector('#coverage-body .meter-row')!;

    expect(core.querySelector('.meter-label')!.textContent).toBe('Core 1000');
    expect(core.querySelector('.meter-value')!.textContent).toBe('1 / 1,000');
    expect(page.getElementById('coverage-headline')!.textContent).toBe('2 words known');
  });

  it('updates coverage when a word is retired from the list', async () => {
    const page = await load();
    const item = page.querySelector('.stat-item[data-word="常見"]')!;
    (item.querySelector('.stat-header') as HTMLButtonElement)
      .dispatchEvent(new Event('click', { bubbles: true }));
    (item.querySelector('[data-action="retire"]') as HTMLButtonElement)
      .dispatchEvent(new Event('click', { bubbles: true }));

    expect(page.getElementById('coverage-headline')!.textContent).toBe('3 words known');
  });
});

describe('StatsManager pages', () => {
  const TOTAL = PAGE_SIZE * 2 + 5;
  let document: Document;

  // Counts fall with the index, so the default sort lists w0 first.
  const many: Statistics = Object.fromEntries(
    Array.from({ length: TOTAL }, (_, i) => [`w${i}`, { count: TOTAL - i, firstSeen: 1, lastSeen: 1 }]),
  );

  function rows(): string[] {
    return Array.from(document.querySelectorAll('#stats-list .stat-item'), el => (el as HTMLElement).dataset.word ?? '');
  }

  function pagerButton(label: string): HTMLButtonElement {
    return Array.from(document.querySelectorAll<HTMLButtonElement>('#stats-pager .pager-step'))
      .find(button => button.textContent?.includes(label))!;
  }

  beforeEach(async () => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
    const client = { ...createClient(), getStatistics: vi.fn(async () => many) };
    new StatsManager(document, client, storage).init();
    await settle();
  });

  it('draws one page of rows and steps through the rest', () => {
    expect(rows()).toHaveLength(PAGE_SIZE);
    expect(pagerButton('Prev').disabled).toBe(true);

    pagerButton('Next').click();
    pagerButton('Next').click();

    expect(rows()).toEqual(['w100', 'w101', 'w102', 'w103', 'w104']);
    expect(pagerButton('Next').disabled).toBe(true);
    expect(document.querySelector('.pager-status')!.textContent).toBe(`101–${TOTAL} of ${TOTAL}`);
  });

  it('starts a narrowed list on its first page', () => {
    pagerButton('Next').click();
    document.querySelector('[data-stage="candidate"]')!.dispatchEvent(new Event('click', { bubbles: true }));

    expect(rows()).toEqual(['w101', 'w102', 'w103', 'w104']);
    expect(document.getElementById('stats-pager')!.hidden).toBe(true);
  });
});

describe('StatsManager leeches', () => {
  const LEECH: Statistics = {
    ...STATISTICS,
    遺忘: {
      count: 6,
      firstSeen: 1,
      lastSeen: 400,
      rank: 900,
      suppressed: true,
      confusedWith: { 遺失: 2 },
      flashcard: {
        reviews: 20,
        correct: 8,
        consecutiveCorrect: 0,
        srs: {
          due: NOW + HOUR_MS,
          stability: 1,
          difficulty: 9,
          scheduledDays: 1,
          learningSteps: 0,
          lapses: LEECH_LAPSES,
          state: 2,
        },
      },
    },
  };

  let document: Document;

  function listedWords(): string[] {
    return Array.from(document.querySelectorAll('#stats-list .stat-word'), el => el.textContent ?? '');
  }

  function click(selector: string): void {
    document.querySelector(selector)!.dispatchEvent(new Event('click', { bubbles: true }));
  }

  function row(word: string): HTMLElement {
    return document.querySelector(`#stats-list .stat-item[data-word="${word}"]`) as HTMLElement;
  }

  beforeEach(async () => {
    document = new DOMParser().parseFromString(HTML, 'text/html');
    const client: StatsClient = {
      ...createClient(),
      getStatistics: vi.fn(async () => LEECH),
      lookupWord: vi.fn(async word => ({
        word,
        mandarin: { entries: [] },
        cantonese: { entries: [] },
        etymology: [{ character: '遺', decomposition: '⿺辶貴', radical: '辶' }],
      })),
    };
    new StatsManager(document, client, storage).init();
    await settle();
  });

  it('lists only the leeches once their pill is pressed, retired words hidden or not', () => {
    expect(document.getElementById('count-leech')!.textContent).toBe('1');

    click('[data-status="leech"]');

    expect(listedWords()).toEqual(['遺忘']);
  });

  // The reader retired 退休 because they know it; 遺忘 was buried because they
  // kept forgetting it, and one badge for both said the opposite of that.
  it('marks a leech apart from a word the reader retired', () => {
    click('[data-status="retired"]');

    expect(row('遺忘').querySelector('.stage-badge--leech')!.textContent).toBe('Leech');
    expect(row('遺忘').querySelector('.stage-badge--retired')).toBeNull();
    expect(row('退休').querySelector('.stage-badge--retired')!.textContent).toBe('Retired');
  });

  // Rescheduling a leech has already failed, so its row leads with what it is
  // built from and what it keeps being taken for.
  it('opens a leech with its character breakdown and mix-ups showing', async () => {
    click('[data-status="leech"]');
    (row('遺忘').querySelector('.stat-header') as HTMLButtonElement)
      .dispatchEvent(new Event('click', { bubbles: true }));
    await settle();

    const breakdown = row('遺忘').querySelector('.popup-etymology-section')!;
    expect(breakdown.classList.contains('is-collapsed')).toBe(false);
    expect(row('遺忘').querySelector('.stat-mixups')!.textContent).toContain('遺失 ×2');
  });
});
