import type { SearchHit, Statistics, WordStatistics } from '../shared/types.js';
import { createElement } from '../shared/dom-element.js';
import { BAND_LABELS, bandForRank } from '../shared/frequency.js';
import type { DisplaySettings, ScriptPreference } from '../shared/settings.js';
import { stageOf, type ListView } from './list-view.js';
import {
  createRow,
  createStatItem,
  findRow,
  paintAction,
  renderSummary,
  repaintRow,
  STUDY_COPY,
  type LoadDefinition,
  type SetWordStatus,
} from './stat-row.js';
import type { StatsElements } from './stats-view.js';

/** Adds a word the record does not hold yet to the deck. */
export type StudyWord = (word: string) => void;

function createHitSummary(hit: SearchHit, display: DisplaySettings): HTMLElement {
  const summaryEl = createElement({ className: 'search-summary' });
  renderSummary(summaryEl, hit, display);
  return summaryEl;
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
