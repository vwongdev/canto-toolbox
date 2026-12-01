import type {
  ContextSighting,
  DefinitionResult,
  FlashcardStage,
  FrequencyBand,
  ReviewLog,
  SearchHit,
  WordStatistics,
  Statistics,
  WordStatus,
} from '../shared/types.js';
import { getFlashcardStage } from '../shared/statistics-utils.js';
import { createElement, setMultilineText } from '../shared/dom-element.js';
import { CHEVRON_SVG, createIcon } from '../shared/icons.js';
import { createDefinitionElement } from '../shared/definition-section.js';
import { createContextList } from '../shared/context-sentence.js';
import { BAND_LABELS, bandForRank } from '../shared/frequency.js';
import { toSyllables } from '../shared/pinyin.js';
import { MAX_TRACKED_WORDS } from '../shared/statistics-store.js';
import { DEFAULT_SETTINGS, type DisplaySettings, type ScriptPreference } from '../shared/settings.js';
import { bandOf, sortWords, SORT_LABELS, type SortKey } from './ordering.js';
import type { StudyOverview } from './overview.js';
import {
  activityDays,
  activityLevel,
  currentStreak,
  ACTIVITY_LEVELS,
  ACTIVITY_WEEKS,
  FORECAST_DAYS,
  type BandCoverage,
  type DirectionRetention,
  type ForecastDay,
} from './insights.js';

export const ELEMENT_IDS = {
  loading: 'loading',
  emptyState: 'empty-state',
  statsList: 'stats-list',
  statsPager: 'stats-pager',
  wordCount: 'word-count',
  clearBtn: 'clear-btn',
  flashcardBtn: 'flashcard-btn',
  settingsBtn: 'settings-btn',
  filterTabs: 'filter-tabs',
  bandTabs: 'band-tabs',
  statusTabs: 'status-tabs',
  sortSelect: 'sort-select',
  searchInput: 'search-input',
  searchResults: 'search-results',
  searchStatus: 'search-status',
} as const;

const OVERVIEW_IDS = {
  dueNow: 'overview-due-now',
  dueToday: 'overview-due-today',
  accuracy: 'overview-accuracy',
  reviews: 'overview-reviews',
  retired: 'overview-retired',
} as const;

/** Gives each row's panel an id its header can point `aria-controls` at. */
let panelCount = 0;

/**
 * Rows drawn at once. Each row is a full card, and a record nearing its cap
 * drew thousands of them into the action popup at every filter press.
 */
export const PAGE_SIZE = 50;

const STAGE_LABELS: Record<FlashcardStage, string> = {
  candidate: 'Candidate',
  new: 'New',
  learning: 'Learning',
  familiar: 'Familiar',
  mastered: 'Mastered',
};

export interface StatsElements {
  loadingEl: HTMLElement;
  emptyStateEl: HTMLElement;
  statsListEl: HTMLElement;
  statsPagerEl: HTMLElement;
  wordCountEl: HTMLElement;
  filterTabsEl: HTMLElement;
  bandTabsEl: HTMLElement;
  statusTabsEl: HTMLElement;
  sortSelectEl: HTMLSelectElement;
  searchInputEl: HTMLInputElement;
  searchResultsEl: HTMLElement;
  searchStatusEl: HTMLElement;
}

/** Every way the list can be narrowed or ordered, as the page currently has it. */
export interface ListView {
  stages: Set<FlashcardStage>;
  bands: Set<FrequencyBand>;
  /**
   * The one filter that is on by default. A retired word was removed from the
   * deck on purpose, so leaving it in the list pads the very list the reader
   * uses to decide what to study next.
   */
  showRetired: boolean;
  sort: SortKey;
  /** Zero-based. Anything that changes which words match starts it over. */
  page: number;
  /**
   * The reader's enrolment threshold. It decides which words are Candidates,
   * so the pills and badges have to count with the value the deck uses.
   */
  minCount?: number;
}

function stageOf(stat: WordStatistics, view: ListView): FlashcardStage {
  return getFlashcardStage(stat, undefined, view.minCount);
}

/** Lazily loads and renders a word's definition into its expanded container. */
export type LoadDefinition = (word: string, container: HTMLElement) => void;

/** Records a decision the reader made about a word, then re-renders the list. */
export type SetWordStatus = (word: string, status: WordStatus) => void;

/** Adds a word the record does not hold yet to the deck. */
export type StudyWord = (word: string) => void;

export function getRequiredElements(document: Document): StatsElements | null {
  const loadingEl = document.getElementById(ELEMENT_IDS.loading);
  const emptyStateEl = document.getElementById(ELEMENT_IDS.emptyState);
  const statsListEl = document.getElementById(ELEMENT_IDS.statsList);
  const statsPagerEl = document.getElementById(ELEMENT_IDS.statsPager);
  const wordCountEl = document.getElementById(ELEMENT_IDS.wordCount);
  const filterTabsEl = document.getElementById(ELEMENT_IDS.filterTabs);
  const bandTabsEl = document.getElementById(ELEMENT_IDS.bandTabs);
  const statusTabsEl = document.getElementById(ELEMENT_IDS.statusTabs);
  const sortSelectEl = document.getElementById(ELEMENT_IDS.sortSelect);
  const searchInputEl = document.getElementById(ELEMENT_IDS.searchInput);
  const searchResultsEl = document.getElementById(ELEMENT_IDS.searchResults);
  const searchStatusEl = document.getElementById(ELEMENT_IDS.searchStatus);

  if (
    !loadingEl ||
    !emptyStateEl ||
    !statsListEl ||
    !statsPagerEl ||
    !wordCountEl ||
    !filterTabsEl ||
    !bandTabsEl ||
    !statusTabsEl ||
    !(sortSelectEl instanceof HTMLSelectElement) ||
    !(searchInputEl instanceof HTMLInputElement) ||
    !searchResultsEl ||
    !searchStatusEl
  ) {
    console.error('[Stats] Required DOM elements not found!');
    return null;
  }

  return {
    loadingEl,
    emptyStateEl,
    statsListEl,
    statsPagerEl,
    wordCountEl,
    filterTabsEl,
    bandTabsEl,
    statusTabsEl,
    sortSelectEl,
    searchInputEl,
    searchResultsEl,
    searchStatusEl,
  };
}

/**
 * Fills the sort control from the comparators that back it, so a label can
 * never name an order the list does not actually sort by.
 */
export function renderSortOptions(sortSelectEl: HTMLSelectElement): void {
  sortSelectEl.replaceChildren();

  for (const [key, label] of Object.entries(SORT_LABELS)) {
    sortSelectEl.appendChild(
      createElement<HTMLOptionElement>({
        tag: 'option',
        attributes: { value: key },
        textContent: label,
      })
    );
  }
}

/**
 * The numbers that say what to do next, rather than what has been read. Drawn
 * from the whole record, so filtering the list below does not change them.
 */
export function renderOverview(document: Document, overview: StudyOverview): void {
  const values: Record<string, string> = {
    [OVERVIEW_IDS.dueNow]: String(overview.dueNow),
    [OVERVIEW_IDS.dueToday]: String(overview.dueToday),
    [OVERVIEW_IDS.accuracy]:
      overview.accuracy === undefined ? '—' : `${Math.round(overview.accuracy * 100)}%`,
    [OVERVIEW_IDS.reviews]: String(overview.reviews),
    [OVERVIEW_IDS.retired]: String(overview.retired),
  };

  for (const [id, value] of Object.entries(values)) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  }
}

export function showError(loadingEl: HTMLElement, message: string): void {
  loadingEl.textContent = message;
  // A class rather than an inline hex: the hardcoded red stayed red on the
  // dark canvas, and nothing ever cleared it again.
  loadingEl.classList.add('is-error');
}

/**
 * Stage and band counts are tallied over the words the retired filter lets
 * through, so a pill never promises rows the list will not show. The retired
 * count is the exception: it says what pressing it would reveal.
 */
export function updateFilterCounts(
  elements: StatsElements,
  statistics: Statistics,
  view: ListView,
): void {
  const stages: Record<FlashcardStage, number> =
    { candidate: 0, new: 0, learning: 0, familiar: 0, mastered: 0 };
  const bands: Record<FrequencyBand, number> =
    { core: 0, common: 0, frequent: 0, uncommon: 0, rare: 0 };
  let retired = 0;

  for (const stat of Object.values(statistics)) {
    if (stat.suppressed) {
      retired++;
      if (!view.showRetired) continue;
    }

    stages[stageOf(stat, view)]++;
    bands[bandOf(stat)]++;
  }

  for (const [stage, count] of Object.entries(stages)) {
    setTabCount(elements.filterTabsEl, stage, count);
  }

  for (const [band, count] of Object.entries(bands)) {
    setTabCount(elements.bandTabsEl, band, count);
  }

  setTabCount(elements.statusTabsEl, 'retired', retired);
}

/**
 * A pill holding no words narrows the list to nothing, so it reads as spent
 * rather than as another cut worth trying. It stays clickable: the count moves
 * as words are studied, and a disabled control would have to be explained.
 */
function setTabCount(tabsEl: HTMLElement, value: string, count: number): void {
  const el = tabsEl.querySelector(`#count-${value}`);
  if (!el) return;

  el.textContent = String(count);
  el.closest('.filter-tab')?.classList.toggle('is-empty', count === 0);
}

function updateTabStates(tabsEl: HTMLElement, key: string, active: ReadonlySet<string>): void {
  tabsEl.querySelectorAll('.filter-tab').forEach(tab => {
    const value = (tab as HTMLElement).dataset[key];
    const on = value !== undefined && active.has(value);
    tab.classList.toggle('active', on);
    // The pills are toggles, not links: without this the state they carry is
    // colour alone, which a screen reader never sees.
    tab.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

export function updateFilterTabStates(elements: StatsElements, view: ListView): void {
  updateTabStates(elements.filterTabsEl, 'stage', view.stages as ReadonlySet<string>);
  updateTabStates(elements.bandTabsEl, 'band', view.bands as ReadonlySet<string>);
  updateTabStates(elements.statusTabsEl, 'status', new Set(view.showRetired ? ['retired'] : []));
  elements.sortSelectEl.value = view.sort;
}

/** The markup's own copy, restored whenever the record really is empty. */
const NOTHING_TRACKED =
  'No statistics yet.\nStart hovering over Chinese words on web pages to track them.';

const FILTER_RESET_CLASS = 'empty-state-reset';

/** Puts the way out of a filter that hides everything, or takes it away again. */
function setFilterReset(emptyStateEl: HTMLElement, clearFilters: (() => void) | undefined): void {
  emptyStateEl.querySelector(`.${FILTER_RESET_CLASS}`)?.remove();
  if (!clearFilters) return;

  emptyStateEl.appendChild(
    createElement<HTMLButtonElement>({
      tag: 'button',
      className: FILTER_RESET_CLASS,
      textContent: 'Show all words',
      attributes: { type: 'button' },
      listeners: { click: () => clearFilters() },
    })
  );
}

function matchesView(stat: WordStatistics, view: ListView): boolean {
  if (stat.suppressed && !view.showRetired) return false;
  if (view.stages.size > 0 && !view.stages.has(stageOf(stat, view))) return false;
  if (view.bands.size > 0 && !view.bands.has(bandOf(stat))) return false;
  return true;
}

/**
 * The tracked total, and the cap it is heading for. Words are evicted silently
 * once the record is full, so the number is worth showing before it bites.
 */
function describeTotal(total: number): string {
  const words = `${total.toLocaleString()} ${total === 1 ? 'word' : 'words'} tracked`;
  return total >= MAX_TRACKED_WORDS * 0.8
    ? `${words} of ${MAX_TRACKED_WORDS.toLocaleString()}`
    : words;
}

/**
 * Why the list is empty. The two filter rows are ANDed, so naming them with a
 * single "or" described a narrowing the page never applies.
 */
function noMatchMessage(view: ListView): string {
  const stages = [...view.stages].map(stage => STAGE_LABELS[stage]).join(' or ');
  const bands = [...view.bands].map(band => BAND_LABELS[band]).join(' or ');

  if (stages && bands) return `No ${stages} words in ${bands} yet.`;
  if (stages) return `No ${stages} words yet.`;
  if (bands) return `No ${bands} words yet.`;
  if (!view.showRetired) return 'Every word tracked so far is retired.';

  // An unfiltered list with words in it is never empty.
  return NOTHING_TRACKED;
}

/**
 * The empty state is the same element whichever emptiness it is reporting, so
 * its copy is rewritten each time rather than edited once and left behind.
 */
function setEmptyMessage(emptyStateEl: HTMLElement, message: string): void {
  const paragraph = emptyStateEl.querySelector('p');
  if (paragraph) setMultilineText(paragraph, message);
}

/** The sort control orders the list, so it is shown only with one. */
function showList(elements: StatsElements, shown: boolean): void {
  elements.statsListEl.style.display = shown ? 'flex' : 'none';
  if (!shown) elements.statsPagerEl.hidden = true;
  const sortControl = elements.sortSelectEl.closest<HTMLElement>('.sort-control');
  if (sortControl) sortControl.style.display = shown ? '' : 'none';
}

export function renderStatistics(
  statistics: Statistics,
  elements: StatsElements,
  loadDefinition: LoadDefinition,
  view: ListView,
  setStatus: SetWordStatus,
  clearFilters: () => void,
  goToPage: (page: number) => void,
): void {
  const { loadingEl, emptyStateEl, statsListEl, wordCountEl } = elements;
  const allWords = Object.keys(statistics);

  loadingEl.style.display = 'none';

  if (allWords.length === 0) {
    emptyStateEl.style.display = 'block';
    showList(elements, false);
    wordCountEl.textContent = '0 words tracked';
    setEmptyMessage(emptyStateEl, NOTHING_TRACKED);
    setFilterReset(emptyStateEl, undefined);
    return;
  }

  const filtered = allWords.filter(word => {
    const stat = statistics[word];
    return stat !== undefined && matchesView(stat, view);
  });

  const empty = filtered.length === 0;
  emptyStateEl.style.display = empty ? 'block' : 'none';
  showList(elements, !empty);
  wordCountEl.textContent = describeTotal(allWords.length);

  // The words are there; a filter is hiding them, so the way back is offered
  // rather than left to be found among nine pills.
  setFilterReset(emptyStateEl, empty ? clearFilters : undefined);

  if (empty) {
    setEmptyMessage(emptyStateEl, noMatchMessage(view));
    return;
  }

  statsListEl.replaceChildren();

  // A retire can shrink the list under the reader, so the page is held to the
  // last one there is.
  const pageCount = Math.ceil(filtered.length / PAGE_SIZE);
  const page = Math.min(view.page, pageCount - 1);
  renderPager(elements.statsPagerEl, page, pageCount, filtered.length, goToPage);

  const start = page * PAGE_SIZE;
  sortWords(filtered, statistics, view.sort).slice(start, start + PAGE_SIZE).forEach(word => {
    const stat = statistics[word];
    if (!stat) return;
    statsListEl.appendChild(createStatItem(word, stat, stageOf(stat, view), loadDefinition, setStatus));
  });
}

function renderPager(
  pagerEl: HTMLElement,
  page: number,
  pageCount: number,
  total: number,
  goToPage: (page: number) => void,
): void {
  pagerEl.hidden = pageCount <= 1;
  if (pagerEl.hidden) {
    pagerEl.replaceChildren();
    return;
  }

  const step = (label: string, target: number, disabled: boolean): HTMLButtonElement => {
    const button = createElement<HTMLButtonElement>({
      tag: 'button',
      className: 'pager-step',
      textContent: label,
      attributes: { type: 'button' },
      listeners: { click: () => goToPage(target) },
    });
    button.disabled = disabled;
    return button;
  };

  const first = page * PAGE_SIZE + 1;
  const last = Math.min(total, (page + 1) * PAGE_SIZE);

  pagerEl.replaceChildren(
    step('‹ Prev', page - 1, page === 0),
    createElement({
      className: 'pager-status',
      textContent: `${first.toLocaleString()}–${last.toLocaleString()} of ${total.toLocaleString()}`,
    }),
    step('Next ›', page + 1, page === pageCount - 1),
  );
}

/** The words this one was mistaken for in review, most often first, with how often. */
function createMixups(confusedWith: Readonly<Record<string, number>>): HTMLElement {
  const words = Object.entries(confusedWith)
    .sort(([, a], [, b]) => b - a)
    .map(([other, times]) =>
      createElement({
        tag: 'span',
        className: 'stat-mixup',
        attributes: { lang: 'zh' },
        textContent: times > 1 ? `${other} ×${times}` : other,
      }),
    );

  return createElement({
    className: 'stat-mixups',
    children: [createElement({ tag: 'span', className: 'stat-mixups-label', textContent: 'Mixed up with' }), ...words],
  });
}

/** Loading placeholder shown while a definition request is in flight. */
export function renderDefinitionLoading(container: HTMLElement): void {
  container.replaceChildren();
  container.appendChild(createElement({
    className: 'stat-loading',
    textContent: 'Loading definition…'
  }));
  container.style.display = 'block';
}

export function renderDefinition(
  container: HTMLElement,
  definition: DefinitionResult | undefined,
  word: string,
  contexts: readonly ContextSighting[] = [],
  display: DisplaySettings = DEFAULT_SETTINGS,
  confusedWith: Readonly<Record<string, number>> = {},
): void {
  container.replaceChildren();
  if (Object.keys(confusedWith).length > 0) container.appendChild(createMixups(confusedWith));

  if (definition) {
    container.appendChild(createDefinitionElement(word, definition, false, { display }));
    container.dataset.loaded = 'true';
  } else {
    container.appendChild(createElement({
      className: 'stat-error',
      textContent: 'Something went wrong'
    }));
  }

  if (contexts.length > 0) container.appendChild(createSeenIn(word, contexts));
}

/**
 * The sentences a word was met in, closed under the definition like the
 * character breakdown: the panel is opened to read what the word means.
 */
function createSeenIn(word: string, contexts: readonly ContextSighting[]): HTMLElement {
  const summary = createElement({
    tag: 'summary',
    className: 'stat-seen-in-toggle',
    children: [createElement({ tag: 'span', className: 'stat-seen-in-label', textContent: 'Seen in' })],
  });
  summary.appendChild(createIcon(CHEVRON_SVG, { tag: 'span', className: 'stat-seen-in-chevron' }));

  return createElement({
    tag: 'details',
    className: 'stat-seen-in',
    children: [summary, createContextList(word, contexts, { label: '' })],
  });
}

function createStageBadge(stage: FlashcardStage): HTMLElement {
  return createElement({
    tag: 'span',
    className: `stage-badge stage-badge--${stage}`,
    textContent: STAGE_LABELS[stage],
  });
}

/**
 * A retired word keeps the stage its progress earned, so retirement is drawn
 * beside that stage rather than in place of it — and on the collapsed row,
 * since a status only the open panel admits to is one the reader has to hunt
 * for a word at a time.
 */
function createRetiredBadge(): HTMLElement {
  return createElement({
    tag: 'span',
    className: 'stage-badge stage-badge--retired',
    textContent: 'Retired',
  });
}

/**
 * Retiring and choosing are the two things the reader can say about a word
 * that hovering cannot: that they already know it, and that they want it
 * studied sooner than the exposure gate would allow.
 */
interface ActionCopy {
  on: { label: string; title: string };
  off: { label: string; title: string };
}

const STUDY_COPY: ActionCopy = {
  on: { label: 'Studying', title: 'Stop prioritising this word' },
  off: { label: 'Study this', title: 'Add this word to the deck now' },
};

const RETIRE_COPY: ActionCopy = {
  on: { label: 'Retired', title: 'Put this word back in the deck' },
  off: { label: 'I know this', title: 'Stop reviewing this word' },
};

/**
 * The button as the flag currently stands. It is painted rather than rebuilt so
 * a press can repaint the row it is in without replacing the pressed button —
 * which would drop the focus that reached it.
 */
function paintAction(button: HTMLButtonElement, copy: ActionCopy, on: boolean): void {
  const text = on ? copy.on : copy.off;

  button.className = `stat-action${on ? ' stat-action--on' : ''}`;
  button.textContent = text.label;
  button.title = text.title;
  // The press reads the flag back off the button, so repainting is enough to
  // change what the next press asks for.
  button.dataset.on = String(on);
}

function createAction(
  action: string,
  copy: ActionCopy,
  on: boolean,
  press: (next: boolean) => void,
): HTMLButtonElement {
  const button = createElement<HTMLButtonElement>({
    tag: 'button',
    dataset: { action },
    listeners: {
      click: (event: Event) => {
        event.stopPropagation();
        press(button.dataset.on !== 'true');
      },
    },
  });

  paintAction(button, copy, on);
  return button;
}

function createStatusControls(
  word: string,
  stat: WordStatistics,
  setStatus: SetWordStatus,
): HTMLElement {
  const study = createAction(
    'study',
    STUDY_COPY,
    stat.pinned === true,
    next => setStatus(word, { pinned: next }),
  );

  const know = createAction(
    'retire',
    RETIRE_COPY,
    stat.suppressed === true,
    next => setStatus(word, { suppressed: next }),
  );

  return createElement({ className: 'stat-actions', children: [study, know] });
}

/**
 * One row brought up to date with the record, leaving the rest of the list —
 * and the open panel the buttons live in — where they are. A press that moves
 * the word out of the current filter is not this function's to draw: it reports
 * false and the caller rebuilds.
 */
export function refreshStatRow(
  elements: StatsElements,
  word: string,
  stat: WordStatistics,
  view: ListView,
): boolean {
  const item = findRow(elements.statsListEl, word);
  if (!item || !matchesView(stat, view)) return false;

  return repaintRow(item, stat, view);
}

function findRow(container: HTMLElement, word: string): HTMLElement | undefined {
  return Array.from(container.children).find(
    child => (child as HTMLElement).dataset.word === word,
  ) as HTMLElement | undefined;
}

function repaintRow(item: HTMLElement, stat: WordStatistics, view: ListView): boolean {
  item
    .querySelector('.stage-badge:not(.stage-badge--retired)')
    ?.replaceWith(createStageBadge(stageOf(stat, view)));

  const retiredBadge = item.querySelector('.stage-badge--retired');
  if (stat.suppressed === true) {
    if (!retiredBadge) item.querySelector('.stat-word-row')?.appendChild(createRetiredBadge());
  } else {
    retiredBadge?.remove();
  }

  const study = item.querySelector<HTMLButtonElement>('[data-action="study"]');
  const know = item.querySelector<HTMLButtonElement>('[data-action="retire"]');
  if (!study || !know) return false;

  paintAction(study, STUDY_COPY, stat.pinned === true);
  paintAction(know, RETIRE_COPY, stat.suppressed === true);
  return true;
}

function createStatItem(
  word: string,
  stat: WordStatistics,
  stage: FlashcardStage,
  loadDefinition: LoadDefinition,
  setStatus: SetWordStatus,
  summary?: HTMLElement,
): HTMLElement {
  const count = stat.count || 0;

  return createRow(word, {
    badges: [
      createStageBadge(stage),
      ...(stat.suppressed === true ? [createRetiredBadge()] : []),
    ],
    details: [
      createElement({
        className: 'stat-count',
        textContent: String(count)
      }),
      createElement({
        className: 'stat-label',
        textContent: count === 1 ? 'time studied' : 'times studied'
      }),
    ],
    actions: createStatusControls(word, stat, setStatus),
    ...(summary && { summary }),
  }, loadDefinition);
}

/** Readings and a short gloss, so a list of matches says which one is meant. */
function createHitSummary(hit: SearchHit, display: DisplaySettings): HTMLElement {
  const readings = display.hideRomanisation
    ? []
    : [
        ...hit.pinyin.map(reading => toSyllables(reading, 'pinyin').map(s => s.text).join('')),
        ...hit.jyutping,
      ];

  return createElement({
    className: 'search-summary',
    children: [
      ...(readings.length > 0
        ? [createElement({ tag: 'span', className: 'search-readings', textContent: readings.join(' · ') })]
        : []),
      createElement({ tag: 'span', className: 'search-gloss', textContent: hit.gloss }),
    ],
  });
}

/**
 * A word met on no page yet. Adding it is the one thing to say about it: it
 * has no progress to retire, and once added it is a word like any other the
 * next time the list is drawn.
 */
function createDictionaryItem(
  word: string,
  hit: SearchHit,
  display: DisplaySettings,
  studied: boolean,
  loadDefinition: LoadDefinition,
  study: StudyWord,
): HTMLElement {
  const button = createElement<HTMLButtonElement>({
    tag: 'button',
    dataset: { action: 'study' },
    attributes: { type: 'button' },
    listeners: {
      click: (event: Event) => {
        event.stopPropagation();
        study(word);
        paintStudied(button);
      },
    },
  });

  if (studied) paintStudied(button);
  else paintAction(button, STUDY_COPY, false);

  return createRow(word, {
    badges: [],
    details: hit.rank === undefined
      ? []
      : [createElement({ className: 'stat-label', textContent: BAND_LABELS[bandForRank(hit.rank)] })],
    actions: createElement({ className: 'stat-actions', children: [button] }),
    summary: createHitSummary(hit, display),
  }, loadDefinition);
}

/**
 * Added for good: the record is written behind a short batch, so there is no
 * entry yet for an undo to act on.
 */
function paintStudied(button: HTMLButtonElement): void {
  paintAction(button, STUDY_COPY, true);
  button.textContent = 'Added to deck';
  button.title = '';
  button.disabled = true;
}

/** The form a match is shown in: the one the record holds, else the reader's script, else the query's own. */
export function hitForm(hit: SearchHit, statistics: Statistics, script: ScriptPreference): string {
  const held = [hit.word, hit.traditional, hit.simplified].find(form => statistics[form]);
  if (held) return held;
  return script === 'as-written' ? hit.word : hit[script];
}

export interface SearchActions {
  loadDefinition: LoadDefinition;
  setStatus: SetWordStatus;
  study: StudyWord;
}

function searchGroupLabel(text: string): HTMLElement {
  return createElement({ className: 'search-group-label', textContent: text });
}

/**
 * Words the reader has met lead, drawn as the list draws them — stage, count
 * and the same controls — so finding a word leaves nothing to do elsewhere.
 * The rest of the dictionary follows.
 */
export function renderSearchResults(
  elements: StatsElements,
  hits: SearchHit[],
  statistics: Statistics,
  view: ListView,
  display: DisplaySettings,
  studied: ReadonlySet<string>,
  actions: SearchActions,
): void {
  const met: HTMLElement[] = [];
  const others: HTMLElement[] = [];

  for (const hit of hits) {
    const word = hitForm(hit, statistics, display.script);
    const stat = statistics[word];
    const summary = createHitSummary(hit, display);

    if (stat) {
      met.push(createStatItem(word, stat, stageOf(stat, view), actions.loadDefinition, actions.setStatus, summary));
    } else {
      others.push(createDictionaryItem(word, hit, display, studied.has(word), actions.loadDefinition, actions.study));
    }
  }

  elements.searchResultsEl.replaceChildren(
    ...(met.length > 0 ? [searchGroupLabel('Your words'), ...met] : []),
    ...(others.length > 0 ? [searchGroupLabel('Dictionary'), ...others] : []),
  );
}

/** A tracked word's search row brought up to date with the record, whatever the list's filters. */
export function refreshSearchRow(elements: StatsElements, word: string, stat: WordStatistics, view: ListView): void {
  const item = findRow(elements.searchResultsEl, word);
  if (item) repaintRow(item, stat, view);
}

/** Searching swaps the list and its controls for the results, and back. */
export function showSearch(elements: StatsElements, searching: boolean, status = ''): void {
  elements.searchResultsEl.ownerDocument.body.classList.toggle('is-searching', searching);
  elements.searchStatusEl.textContent = status;
  if (!searching) elements.searchResultsEl.replaceChildren();
}

/** What sets one kind of row apart; the header, panel and expansion are shared. */
interface RowParts {
  badges: HTMLElement[];
  details: HTMLElement[];
  actions: HTMLElement;
  /** A line under the word, for a list that has to say what each word means before it is opened. */
  summary?: HTMLElement;
}

function createRow(word: string, parts: RowParts, loadDefinition: LoadDefinition): HTMLElement {
  const item = createElement({
    className: 'stat-item',
    dataset: { word }
  });

  // A real button: the row is the page's main control, and as a div it could
  // be reached by neither Tab nor Enter.
  const panelId = `stat-panel-${++panelCount}`;
  const header = createElement<HTMLButtonElement>({
    tag: 'button',
    className: 'stat-header',
    attributes: { type: 'button', 'aria-expanded': 'false', 'aria-controls': panelId },
  });

  const wordRow = createElement({
    className: 'stat-word-row',
    children: [
      createElement({ className: 'stat-word', textContent: word, attributes: { lang: 'zh' } }),
      ...parts.badges,
    ],
  });

  const expandIcon = createIcon(CHEVRON_SVG, { className: 'stat-expand-icon' });

  const detailsEl = createElement({
    className: 'stat-details',
    children: [...parts.details, expandIcon]
  });

  header.appendChild(
    parts.summary
      ? createElement({ className: 'stat-title', children: [wordRow, parts.summary] })
      : wordRow,
  );
  header.appendChild(detailsEl);

  // The definition is rendered into a container of its own, so re-rendering it
  // cannot take the row's controls with it.
  const definitionEl = createElement({ className: 'stat-definition' });
  const expandedContent = createElement({
    id: panelId,
    className: 'stat-expanded',
    style: { display: 'none' },
    children: [definitionEl, parts.actions],
  });

  item.appendChild(header);
  item.appendChild(expandedContent);

  header.addEventListener('click', () => {
    toggleExpansion(item, header, word, expandedContent, definitionEl, loadDefinition);
  });

  return item;
}

function toggleExpansion(
  item: HTMLElement,
  header: HTMLElement,
  word: string,
  expandedContent: HTMLElement,
  definitionEl: HTMLElement,
  loadDefinition: LoadDefinition
): void {
  const isExpanded = expandedContent.style.display !== 'none';

  if (isExpanded) {
    expandedContent.style.display = 'none';
    item.classList.remove('expanded');
  } else {
    expandedContent.style.display = 'block';
    if (!definitionEl.dataset.loaded) loadDefinition(word, definitionEl);
    item.classList.add('expanded');
  }

  header.setAttribute('aria-expanded', isExpanded ? 'false' : 'true');
}

export const INSIGHT_IDS = {
  forecastHeadline: 'forecast-headline',
  forecastBody: 'forecast-body',
  activityHeadline: 'activity-headline',
  activityBody: 'activity-body',
  retentionHeadline: 'retention-headline',
  retentionBody: 'retention-body',
  coverageHeadline: 'coverage-headline',
  coverageBody: 'coverage-body',
} as const;

/**
 * Fills one collapsible section. The headline sits in the summary, so a
 * section still says its one thing while closed — which is how the popup
 * shows it.
 */
function fillInsight(
  document: Document,
  headlineId: string,
  bodyId: string,
  headline: string,
  body: HTMLElement[],
): void {
  const headlineEl = document.getElementById(headlineId);
  const bodyEl = document.getElementById(bodyId);
  if (headlineEl) headlineEl.textContent = headline;
  bodyEl?.replaceChildren(...body);
}

function insightNote(text: string, className = 'insight-note'): HTMLElement {
  return createElement({ tag: 'p', className, textContent: text });
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

function describeDay(start: number): string {
  return new Date(start).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

/**
 * Bars rather than a list of dates: the question is the shape — a quiet week
 * or a pile-up on Thursday — and a column per day answers it at a glance. Only
 * the peak is labelled; every bar names its day and count on hover.
 */
export function renderForecast(document: Document, days: ForecastDay[]): void {
  const total = days.reduce((sum, day) => sum + day.count, 0);

  if (total === 0) {
    fillInsight(document, INSIGHT_IDS.forecastHeadline, INSIGHT_IDS.forecastBody, 'Nothing scheduled', [
      insightNote('No card has a review date yet. Rate a flashcard and its next one lands here.', 'insight-empty'),
    ]);
    return;
  }

  const max = Math.max(...days.map(day => day.count));
  const peak = days.findIndex(day => day.count === max);

  const bars = days.map((day, i) => {
    const label = `${i === 0 ? 'Today' : describeDay(day.start)}: ${plural(day.count, 'card')}`;

    return createElement({
      tag: 'li',
      className: 'forecast-day',
      attributes: { title: label, 'aria-label': label },
      children: [
        createElement({
          className: 'forecast-value',
          textContent: i === peak ? String(day.count) : '',
        }),
        createElement({
          className: 'forecast-track',
          children: [
            createElement({
              className: day.count > 0 ? 'forecast-bar' : 'forecast-bar is-zero',
              style: { height: `${(day.count / max) * 100}%` },
            }),
          ],
        }),
        createElement({
          className: 'forecast-label',
          textContent: i === 0 ? 'Today' : String(new Date(day.start).getDate()),
          attributes: { 'aria-hidden': 'true' },
        }),
      ],
    });
  });

  fillInsight(
    document,
    INSIGHT_IDS.forecastHeadline,
    INSIGHT_IDS.forecastBody,
    `${plural(total, 'card')} in ${FORECAST_DAYS} days`,
    [
      createElement({
        tag: 'ol',
        className: 'forecast',
        attributes: { 'aria-label': `Cards due on each of the next ${FORECAST_DAYS} days` },
        style: { gridTemplateColumns: `repeat(${FORECAST_DAYS}, minmax(0, 1fr))` },
        children: bars,
      }),
      insightNote('Today includes every card already overdue.'),
    ],
  );
}

/**
 * The streak and a calendar of past study. Nothing was logged by day before
 * the log existed, so an empty log is said to be empty rather than drawn as
 * months of rest days the reader may well have spent studying.
 */
export function renderActivity(
  document: Document,
  log: ReviewLog | undefined,
  now: number = Date.now(),
): void {
  const { activityHeadline, activityBody } = INSIGHT_IDS;

  if (!log) {
    fillInsight(document, activityHeadline, activityBody, '', [
      insightNote('Review history could not be loaded.', 'insight-empty'),
    ]);
    return;
  }

  const logged = Object.values(log).some(count => count > 0);
  if (!logged) {
    fillInsight(document, activityHeadline, activityBody, 'No reviews logged yet', [
      insightNote(
        'Reviews are counted by day from now on. Earlier study was not recorded by day, so the calendar starts empty.',
        'insight-empty',
      ),
    ]);
    return;
  }

  const streak = currentStreak(log, now);
  const days = activityDays(log, now);
  const max = Math.max(...days.map(day => day.count));
  const shown = days.reduce((sum, day) => sum + day.count, 0);

  const cells = days.map(day => {
    const label = `${day.key}: ${plural(day.count, 'review')}`;
    return createElement({
      className: `activity-cell activity-cell--${activityLevel(day.count, max)}`,
      attributes: { title: label },
    });
  });

  const legend = createElement({
    className: 'activity-legend',
    attributes: { 'aria-hidden': 'true' },
    children: [
      'Less',
      ...Array.from({ length: ACTIVITY_LEVELS + 1 }, (_, level) =>
        createElement({ className: `activity-cell activity-cell--${level}` }),
      ),
      'More',
    ],
  });

  fillInsight(
    document,
    activityHeadline,
    activityBody,
    streak > 0 ? `${streak}-day streak` : 'No current streak',
    [
      createElement({
        className: 'activity-grid',
        attributes: {
          role: 'img',
          'aria-label': `${plural(shown, 'review')} over the last ${ACTIVITY_WEEKS} weeks`,
        },
        children: cells,
      }),
      legend,
      insightNote(`${plural(shown, 'review')} in the last ${ACTIVITY_WEEKS} weeks`),
    ],
  );
}

/** Each direction's own name, so a card added later is labelled without an edit here. */
function directionLabel(direction: string): string {
  return direction.charAt(0).toUpperCase() + direction.slice(1);
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function meterRow(label: string, fraction: number | undefined, value: string): HTMLElement {
  return createElement({
    className: 'meter-row',
    children: [
      createElement({ className: 'meter-label', textContent: label }),
      createElement({
        className: 'meter-track',
        children: fraction === undefined || fraction <= 0 ? [] : [
          createElement({
            className: 'meter-fill',
            style: { width: `${Math.min(fraction, 1) * 100}%` },
          }),
        ],
      }),
      createElement({ className: 'meter-value', textContent: value }),
    ],
  });
}

export function renderRetention(document: Document, retention: DirectionRetention[]): void {
  const reviewed = retention.filter(entry => entry.accuracy !== undefined);

  // The weakest direction is the one worth naming, but only once there is
  // another to compare it with.
  const weakest = reviewed.length > 1
    ? reviewed.reduce((low, entry) => (entry.accuracy! < low.accuracy! ? entry : low))
    : undefined;

  const rows = retention.map(entry => meterRow(
    directionLabel(entry.direction),
    entry.accuracy,
    entry.accuracy === undefined
      ? 'No reviews yet'
      : `${percent(entry.accuracy)} of ${entry.reviews.toLocaleString()}`,
  ));

  fillInsight(
    document,
    INSIGHT_IDS.retentionHeadline,
    INSIGHT_IDS.retentionBody,
    weakest ? `Weakest: ${directionLabel(weakest.direction)} ${percent(weakest.accuracy!)}` : '',
    [...rows, insightNote('Share of answers rated Good or Easy, retired words aside.')],
  );
}

export function renderCoverage(document: Document, coverage: BandCoverage[]): void {
  const known = coverage.reduce((sum, entry) => sum + entry.known, 0);

  const rows = coverage.map(entry => meterRow(
    BAND_LABELS[entry.band],
    entry.size === undefined ? undefined : entry.known / entry.size,
    entry.size === undefined
      ? `${entry.known.toLocaleString()} known`
      : `${entry.known.toLocaleString()} / ${entry.size.toLocaleString()}`,
  ));

  fillInsight(
    document,
    INSIGHT_IDS.coverageHeadline,
    INSIGHT_IDS.coverageBody,
    `${plural(known, 'word')} known`,
    [
      ...rows,
      insightNote(
        'Known means its recognition card is Familiar or Mastered, or you retired it. ' +
        'A word buried for being forgotten does not count.',
      ),
    ],
  );
}

