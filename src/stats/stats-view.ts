import type { FlashcardStage, FrequencyBand, Statistics, WordStatistics } from '../shared/types.js';
import { isBuriedLeech } from '../shared/statistics-utils.js';
import { createElement, setMultilineText } from '../shared/dom-element.js';
import { BAND_LABELS } from '../shared/frequency.js';
import { MAX_TRACKED_WORDS } from '../shared/statistics-store.js';
import { bandOf, sortWords, SORT_LABELS } from './ordering.js';
import type { StudyOverview } from './overview.js';
import { matchesStatus, matchesView, STAGE_LABELS, stageOf, type ListView } from './list-view.js';
import { createStatItem, findRow, repaintRow, type LoadDefinition, type SetWordStatus } from './stat-row.js';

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

/**
 * Rows drawn at once. Each row is a full card, and a record nearing its cap
 * drew thousands of them into the action popup at every filter press.
 */
export const PAGE_SIZE = 50;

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

/** Lazily fills the readings-and-gloss line under a word in the list. */
export type LoadSummary = (word: string, summary: HTMLElement) => void;

export function getRequiredElements(document: Document): StatsElements | null {
  function byId<T extends HTMLElement>(id: string, type: new () => T): T {
    const el = document.getElementById(id);
    if (!(el instanceof type)) throw new Error(id);
    return el;
  }

  try {
    return {
      loadingEl: byId(ELEMENT_IDS.loading, HTMLElement),
      emptyStateEl: byId(ELEMENT_IDS.emptyState, HTMLElement),
      statsListEl: byId(ELEMENT_IDS.statsList, HTMLElement),
      statsPagerEl: byId(ELEMENT_IDS.statsPager, HTMLElement),
      wordCountEl: byId(ELEMENT_IDS.wordCount, HTMLElement),
      filterTabsEl: byId(ELEMENT_IDS.filterTabs, HTMLElement),
      bandTabsEl: byId(ELEMENT_IDS.bandTabs, HTMLElement),
      statusTabsEl: byId(ELEMENT_IDS.statusTabs, HTMLElement),
      sortSelectEl: byId(ELEMENT_IDS.sortSelect, HTMLSelectElement),
      searchInputEl: byId(ELEMENT_IDS.searchInput, HTMLInputElement),
      searchResultsEl: byId(ELEMENT_IDS.searchResults, HTMLElement),
      searchStatusEl: byId(ELEMENT_IDS.searchStatus, HTMLElement),
    };
  } catch {
    console.error('[Stats] Required DOM elements not found!');
    return null;
  }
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
 * Stage and band counts are tallied over the words the status filters let
 * through, so a pill never promises rows the list will not show. The retired
 * and leech counts are the exception: each says what pressing it would reveal.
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
  let leeches = 0;

  for (const stat of Object.values(statistics)) {
    if (stat.suppressed) retired++;
    if (isBuriedLeech(stat)) leeches++;
    if (!matchesStatus(stat, view)) continue;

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
  setTabCount(elements.statusTabsEl, 'leech', leeches);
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
  updateTabStates(elements.statusTabsEl, 'status', new Set([
    ...(view.showRetired ? ['retired'] : []),
    ...(view.leechesOnly ? ['leech'] : []),
  ]));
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

  if (view.leechesOnly) {
    if (!stages && !bands) return 'No word has been buried as a leech.';
    return `No leeches${stages ? ` at ${stages}` : ''}${bands ? ` in ${bands}` : ''}.`;
  }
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
  loadSummary: LoadSummary,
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
    const summary = createElement({ className: 'search-summary' });
    loadSummary(word, summary);
    statsListEl.appendChild(createStatItem(word, stat, stageOf(stat, view), loadDefinition, setStatus, summary));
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
