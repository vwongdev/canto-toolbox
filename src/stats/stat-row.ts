import type {
  ContextSighting,
  DefinitionResult,
  DictionaryEntry,
  FlashcardStage,
  SearchHit,
  WordStatistics,
  WordStatus,
} from '../shared/types.js';
import { isBuriedLeech } from '../shared/statistics-utils.js';
import { createElement } from '../shared/dom-element.js';
import { CHEVRON_SVG, createIcon } from '../shared/icons.js';
import { createDefinitionElement } from '../shared/definition-section.js';
import { createContextList } from '../shared/context-sentence.js';
import { toSyllables } from '../shared/pinyin.js';
import { primaryGloss } from '../shared/gloss.js';
import { DEFAULT_SETTINGS, type DisplaySettings } from '../shared/settings.js';
import { STAGE_LABELS, stageOf, type ListView } from './list-view.js';

/** Gives each row's panel an id its header can point `aria-controls` at. */
let panelCount = 0;

/** Lazily loads and renders a word's definition into its expanded container. */
export type LoadDefinition = (word: string, container: HTMLElement) => void;

/** Records a decision the reader made about a word, then re-renders the list. */
export type SetWordStatus = (word: string, status: WordStatus) => void;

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
  leech = false,
): void {
  container.replaceChildren();
  if (Object.keys(confusedWith).length > 0) container.appendChild(createMixups(confusedWith));

  if (definition) {
    // A leech keeps being forgotten, so what it is built from is opened up
    // front: the parts are the hook rescheduling it never gave it.
    container.appendChild(createDefinitionElement(word, definition, false, { display, expandEtymology: leech }));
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
const STATUS_BADGE_SELECTOR = '.stage-badge--retired, .stage-badge--leech';

/**
 * A leech is retired too, but by the deck rather than the reader, and because
 * it kept being forgotten rather than because it is known — so it carries its
 * own badge in place of the reader's Retired.
 */
function createStatusBadge(stat: WordStatistics): HTMLElement | undefined {
  if (stat.suppressed !== true) return undefined;

  const leech = isBuriedLeech(stat);
  return createElement({
    tag: 'span',
    className: `stage-badge stage-badge--${leech ? 'leech' : 'retired'}`,
    textContent: leech ? 'Leech' : 'Retired',
    ...(leech && { attributes: { title: 'Buried automatically after being forgotten too often' } }),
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

export const STUDY_COPY: ActionCopy = {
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
export function paintAction(button: HTMLButtonElement, copy: ActionCopy, on: boolean): void {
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

export function findRow(container: HTMLElement, word: string): HTMLElement | undefined {
  return Array.from(container.children).find(
    child => (child as HTMLElement).dataset.word === word,
  ) as HTMLElement | undefined;
}

export function repaintRow(item: HTMLElement, stat: WordStatistics, view: ListView): boolean {
  item
    .querySelector(`.stage-badge:not(${STATUS_BADGE_SELECTOR})`)
    ?.replaceWith(createStageBadge(stageOf(stat, view)));

  item.querySelector(STATUS_BADGE_SELECTOR)?.remove();
  const statusBadge = createStatusBadge(stat);
  if (statusBadge) item.querySelector('.stat-word-row')?.appendChild(statusBadge);

  const study = item.querySelector<HTMLButtonElement>('[data-action="study"]');
  const know = item.querySelector<HTMLButtonElement>('[data-action="retire"]');
  if (!study || !know) return false;

  paintAction(study, STUDY_COPY, stat.pinned === true);
  paintAction(know, RETIRE_COPY, stat.suppressed === true);
  return true;
}

export function createStatItem(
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
      ...[createStatusBadge(stat)].filter(badge => badge !== undefined),
    ],
    details: [
      createElement({
        className: 'stat-count',
        textContent: String(count)
      }),
      createElement({
        className: 'stat-label',
        textContent: count === 1 ? 'look-up' : 'look-ups'
      }),
    ],
    actions: createStatusControls(word, stat, setStatus),
    ...(summary && { summary }),
  }, loadDefinition);
}

type WordSummary = Pick<SearchHit, 'pinyin' | 'jyutping' | 'gloss'>;

/** The readings and gloss of a looked-up word, in the shape a search hit carries them. */
export function summaryOf(definition: DefinitionResult): WordSummary {
  const readings = (entries: DictionaryEntry[]) => [...new Set(entries.map(entry => entry.romanisation))];
  return {
    pinyin: readings(definition.mandarin.entries),
    jyutping: readings(definition.cantonese.entries),
    gloss: primaryGloss(definition),
  };
}

/** Readings and a short gloss, so a list of words says what each one is before it is opened. */
export function renderSummary(summaryEl: HTMLElement, summary: WordSummary, display: DisplaySettings): void {
  const readings = display.hideRomanisation
    ? []
    : [
        ...summary.pinyin.map(reading => toSyllables(reading, 'pinyin').map(s => s.text).join('')),
        ...summary.jyutping,
      ];

  summaryEl.replaceChildren(
    ...(readings.length > 0
      ? [createElement({ tag: 'span', className: 'search-readings', textContent: readings.join(' · ') })]
      : []),
    createElement({ tag: 'span', className: 'search-gloss', textContent: summary.gloss }),
  );
}

/** What sets one kind of row apart; the header, panel and expansion are shared. */
interface RowParts {
  badges: HTMLElement[];
  details: HTMLElement[];
  actions: HTMLElement;
  /** A line under the word, for a list that has to say what each word means before it is opened. */
  summary?: HTMLElement;
}

export function createRow(word: string, parts: RowParts, loadDefinition: LoadDefinition): HTMLElement {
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
