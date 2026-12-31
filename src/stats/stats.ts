import type { SearchHit, Statistics, WordStatistics, WordStatus } from '../shared/types.js';
import { statsClient, type StatsClient } from './stats-client.js';
import { statsStorage, type StatsStorage } from './stats-storage.js';
import {
  ELEMENT_IDS,
  getRequiredElements,
  showError,
  renderStatistics,
  renderOverview,
  renderSortOptions,
  refreshStatRow,
  updateFilterCounts,
  updateFilterTabStates,
  type StatsElements
} from './stats-view.js';
import type { ListView } from './list-view.js';
import { renderDefinition, renderDefinitionLoading, renderSummary, summaryOf } from './stat-row.js';
import { refreshSearchRow, renderSearchResults, showSearch } from './search-view.js';
import { renderActivity, renderCoverage, renderForecast, renderRetention, renderScheduleFit, type ScheduleFitView } from './insights-view.js';
import { countFittable, reviewsByCard } from './schedule-fit.js';
import { clearScheduleParameters, watchScheduleParameters, type ScheduleParameters } from '../shared/schedule-parameters.js';
import { summarise } from './overview.js';
import { bandCoverage, forecast, trueRetention, type Retention } from './insights.js';
import { DEFAULT_SORT, isSortKey } from './ordering.js';
import { applyWordStatus, isBuriedLeech } from '../shared/statistics-utils.js';
import { contextsOf } from '../shared/word-contexts.js';
import { TransferControls } from './transfer-controls.js';
import { markActionPopup } from './action-popup.js';
import { DEFAULT_SETTINGS, watchSettings, type Settings } from '../shared/settings.js';

const CLEAR_LABEL = 'Clear Statistics';
const CLEAR_CONFIRM_LABEL = 'Clear everything?';
const CLEAR_FAILED_LABEL = 'Could not clear';

/** How long the armed button waits for the second press before standing down. */
const CLEAR_CONFIRM_MS = 5000;

const SEARCH_DELAY_MS = 150;

export class StatsManager {
  private readonly document: Document;
  private readonly client: StatsClient;
  private readonly storage: StatsStorage;
  private cachedStatistics: Statistics | null = null;
  private controlsReady = false;
  private view: ListView =
    { stages: new Set(), bands: new Set(), showRetired: false, leechesOnly: false, sort: DEFAULT_SORT, page: 0 };
  private settings: Settings = DEFAULT_SETTINGS;
  /** `null` once the review history has failed to load; `undefined` while it loads. */
  private retention: Retention | null | undefined;
  private scheduleFit: ScheduleFitView = { fittable: undefined, parameters: undefined, running: false };
  private searchHits: SearchHit[] = [];
  /** Counts searches sent, so a slow reply to an older query cannot overwrite a newer one. */
  private searchSeq = 0;
  /** Words added from the dictionary, which the record held here will not show until the page is reopened. */
  private readonly studiedFromSearch = new Set<string>();

  constructor(document: Document, client: StatsClient, storage: StatsStorage) {
    this.document = document;
    this.client = client;
    this.storage = storage;
  }

  /**
   * The threshold decides which words are Candidates, so a change redraws the
   * list and its counts from the record already held rather than waiting for
   * the page to be reopened. Redrawing closes any open row, so the next one
   * opened is drawn with the new display settings too.
   */
  applySettings(settings: Settings): void {
    this.settings = settings;
    this.view = { ...this.view, minCount: settings.minCount };

    const elements = getRequiredElements(this.document);
    if (elements && this.cachedStatistics) this.render(elements, this.cachedStatistics);
    if (elements && this.searchHits.length > 0) this.renderSearch(elements);
    this.drawRetention();
  }

  init(): void {
    this.loadStatistics();
    this.loadReviewLog();
    this.loadReviewHistory();
    this.setupSearch();
    this.setupClearButton();
    this.setupFlashcardButton();
    this.setupSettingsButton();
    new TransferControls(
      this.document,
      this.client,
      this.storage,
      () => { this.loadStatistics(); this.loadReviewHistory(); },
      () => this.view.minCount,
    ).init();
  }

  private loadStatistics(): void {
    const elements = getRequiredElements(this.document);
    if (!elements) return;

    this.client.getStatistics().then(
      statistics => this.showStatistics(statistics, elements),
      (error: unknown) => {
        console.error('[Stats] Failed to load statistics:', error);
        showError(elements.loadingEl, 'Failed to load statistics: ' + (error as Error).message);
      },
    );
  }

  private showStatistics(statistics: Statistics, elements: StatsElements): void {
    this.cachedStatistics = statistics;
    updateFilterCounts(elements, statistics, this.view);
    this.setupListControls(elements);
    this.render(elements, statistics);
    if (this.searchHits.length > 0) this.renderSearch(elements);
  }

  private render(elements: StatsElements, statistics: Statistics): void {
    // The overview reads the whole record on purpose: what is owed does not
    // change because the list below is filtered to one stage.
    renderOverview(this.document, summarise(statistics));
    this.renderInsights(statistics);
    updateFilterCounts(elements, statistics, this.view);
    updateFilterTabStates(elements, this.view);
    renderStatistics(
      statistics,
      elements,
      (word, container) => this.loadDefinition(word, container),
      this.view,
      (word, status) => this.setWordStatus(elements, word, status),
      () => this.clearFilters(elements),
      page => this.goToPage(elements, page),
      (word, summary) => this.loadSummary(word, summary),
    );
  }

  /** A new page starts at its first row, wherever the last one was scrolled to. */
  private goToPage(elements: StatsElements, page: number): void {
    this.view.page = page;
    if (this.cachedStatistics) this.render(elements, this.cachedStatistics);
    elements.statsListEl.scrollIntoView?.({ block: 'start' });
  }

  /** Like the overview, the insights read the whole record and ignore the list's filters. */
  private renderInsights(statistics: Statistics): void {
    renderForecast(this.document, forecast(statistics));
    renderCoverage(this.document, bandCoverage(statistics));
  }

  /**
   * The review log is a record of its own, so it is fetched on its own: a page
   * whose log fails to load still shows everything the statistics can say.
   */
  private loadReviewLog(): void {
    this.client.getReviewLog().then(
      log => renderActivity(this.document, log),
      () => renderActivity(this.document, undefined),
    );
  }

  /** Fetched on its own for the same reason as the log. */
  private loadReviewHistory(): void {
    this.client.getReviewHistory().then(
      history => {
        this.retention = trueRetention(history);
        this.drawRetention();
        this.updateScheduleFit({ fittable: countFittable(reviewsByCard(history)) });
      },
      () => { this.retention = null; this.drawRetention(); },
    );
  }

  /** The fitted weights, from this page or another device. */
  applyScheduleParameters(parameters: ScheduleParameters | undefined): void {
    this.updateScheduleFit({ parameters });
  }

  private updateScheduleFit(change: Partial<ScheduleFitView>): void {
    this.scheduleFit = { ...this.scheduleFit, ...change };
    renderScheduleFit(this.document, this.scheduleFit, {
      onOptimise: () => this.optimiseSchedule(),
      onReset: () => void clearScheduleParameters().catch(() => {}),
    });
  }

  /** The stored weights, when they change, arrive through `applyScheduleParameters`. */
  private optimiseSchedule(): void {
    if (this.scheduleFit.running) return;
    this.updateScheduleFit({ running: true, outcome: undefined });
    this.client.optimiseSchedule().then(
      fit => this.updateScheduleFit({ running: false, outcome: fit }),
      () => this.updateScheduleFit({ running: false, outcome: 'failed' }),
    );
  }

  /** Redrawn when settings change too, since the target is the reader's desired retention. */
  private drawRetention(): void {
    if (this.retention === undefined) return;
    renderRetention(this.document, this.retention ?? undefined, this.settings.desiredRetention / 100);
  }

  /** The way out is offered as "Show all words", so it has to mean all of them. */
  private clearFilters(elements: StatsElements): void {
    this.view.stages.clear();
    this.view.bands.clear();
    this.view.showRetired = true;
    this.view.leechesOnly = false;
    this.view.page = 0;
    if (this.cachedStatistics) this.render(elements, this.cachedStatistics);
  }

  /**
   * A retired or chosen word changes which stage it counts towards, so the
   * overview and the pills are redrawn from the updated record. The row itself
   * is repainted in place: the buttons sit inside the row's expanded panel, and
   * rebuilding the list closed the panel the reader had just opened. Only a
   * word the press moves out of the current filter needs the list rebuilt.
   */
  private setWordStatus(elements: StatsElements, word: string, status: WordStatus): void {
    const stat = this.cachedStatistics?.[word];
    if (!stat || !this.cachedStatistics) return;

    const updated = applyWordStatus(stat, status);

    this.showWord(elements, word, updated);
    this.client.setWordStatus(word, status).catch((error: unknown) => {
      console.error('[Stats] Could not save word status:', error);
      // A later press has its own save to answer for.
      if (this.cachedStatistics?.[word] === updated) this.showWord(elements, word, stat);
    });
  }

  private showWord(elements: StatsElements, word: string, stat: WordStatistics): void {
    this.cachedStatistics = { ...this.cachedStatistics, [word]: stat };

    renderOverview(this.document, summarise(this.cachedStatistics));
    this.renderInsights(this.cachedStatistics);
    updateFilterCounts(elements, this.cachedStatistics, this.view);

    refreshSearchRow(elements, word, stat, this.view);
    if (!refreshStatRow(elements, word, stat, this.view)) {
      this.render(elements, this.cachedStatistics);
    }
  }

  /**
   * Searched as the reader types, after a short pause: the dictionary answers
   * from the offscreen document, and a request per keystroke would queue
   * behind itself.
   */
  private setupSearch(): void {
    const elements = getRequiredElements(this.document);
    if (!elements) return;

    let pending: ReturnType<typeof setTimeout> | undefined;
    elements.searchInputEl.addEventListener('input', () => {
      clearTimeout(pending);
      pending = setTimeout(() => this.search(elements), SEARCH_DELAY_MS);
    });
  }

  private search(elements: StatsElements): void {
    const query = elements.searchInputEl.value.trim();
    const seq = ++this.searchSeq;

    if (!query) {
      this.searchHits = [];
      showSearch(elements, false);
      return;
    }

    if (this.searchHits.length === 0) showSearch(elements, true, 'Searching…');

    this.client.searchWords(query, Object.keys(this.cachedStatistics ?? {})).then(
      hits => {
        if (seq !== this.searchSeq) return;
        this.searchHits = hits;
        showSearch(elements, true, hits.length > 0 ? '' : `No words match “${query}”.`);
        this.renderSearch(elements);
      },
      (error: unknown) => {
        if (seq !== this.searchSeq) return;
        console.error('[Stats] Search failed:', error);
        this.searchHits = [];
        showSearch(elements, true, 'Search failed: ' + (error as Error).message);
        this.renderSearch(elements);
      },
    );
  }

  private renderSearch(elements: StatsElements): void {
    renderSearchResults(
      elements,
      this.searchHits,
      this.cachedStatistics ?? {},
      this.view,
      this.settings,
      this.studiedFromSearch,
      {
        loadDefinition: (word, container) => this.loadDefinition(word, container),
        setStatus: (word, status) => this.setWordStatus(elements, word, status),
        study: word => this.studyWord(elements, word),
      },
    );
  }

  private studyWord(elements: StatsElements, word: string): void {
    this.studiedFromSearch.add(word);
    this.client.studyWord(word).catch((error: unknown) => {
      console.error('[Stats] Could not add word to the deck:', error);
      this.studiedFromSearch.delete(word);
      this.renderSearch(elements);
    });
  }

  /**
   * Wired once. Statistics are loaded again after a clear, and re-running this
   * would leave two listeners on each row of pills — a click toggling a filter
   * on and straight back off.
   */
  private setupListControls(elements: StatsElements): void {
    if (this.controlsReady) return;
    this.controlsReady = true;

    renderSortOptions(elements.sortSelectEl);
    this.setupTabs(elements, elements.filterTabsEl, 'stage');
    this.setupTabs(elements, elements.bandTabsEl, 'band');

    // Its own listener rather than a third `setupTabs` row: the stage and band
    // pills toggle membership of a set, and these each toggle a flag.
    elements.statusTabsEl.addEventListener('click', (e: Event) => {
      if (!(e.target instanceof HTMLElement)) return;
      const status = e.target.closest<HTMLElement>('[data-status]')?.dataset.status;
      if (status === 'retired') this.view.showRetired = !this.view.showRetired;
      else if (status === 'leech') this.view.leechesOnly = !this.view.leechesOnly;
      else return;

      this.view.page = 0;
      if (this.cachedStatistics) this.render(elements, this.cachedStatistics);
    });

    elements.sortSelectEl.addEventListener('change', () => {
      const chosen = elements.sortSelectEl.value;
      if (!isSortKey(chosen)) return;

      this.view = { ...this.view, sort: chosen, page: 0 };
      if (this.cachedStatistics) this.render(elements, this.cachedStatistics);
    });
  }

  /**
   * Each tab toggles one value; an empty set means the filter is off entirely.
   * The set is read off the view on every click rather than captured, so
   * replacing the view does not leave the pills editing a discarded one.
   */
  private setupTabs(
    elements: StatsElements,
    tabsEl: HTMLElement,
    key: 'stage' | 'band',
  ): void {
    tabsEl.addEventListener('click', (e: Event) => {
      if (!(e.target instanceof HTMLElement)) return;
      const tab = e.target.closest(`[data-${key}]`) as HTMLElement | null;
      const value = tab?.dataset[key];
      if (!value) return;

      const active: Set<string> = key === 'stage' ? this.view.stages : this.view.bands;
      if (active.has(value)) active.delete(value);
      else active.add(value);
      this.view.page = 0;

      if (this.cachedStatistics) this.render(elements, this.cachedStatistics);
    });
  }

  private loadDefinition(word: string, container: HTMLElement): void {
    renderDefinitionLoading(container);
    const stat = this.cachedStatistics?.[word];
    const contexts = contextsOf(stat);
    const confusedWith = stat?.confusedWith;
    const leech = stat !== undefined && isBuriedLeech(stat);
    this.client.lookupWord(word).then(
      definition => renderDefinition(container, definition, word, contexts, this.settings, confusedWith, leech),
      () => renderDefinition(container, undefined, word, contexts, this.settings, confusedWith, leech),
    );
  }

  /** A row whose lookup fails keeps an empty line: the word is still there to open. */
  private loadSummary(word: string, summary: HTMLElement): void {
    this.client.lookupWord(word).then(
      definition => renderSummary(summary, summaryOf(definition), this.settings),
      () => {},
    );
  }

  private async clearStatistics(): Promise<void> {
    await this.storage.clearStatistics();
    this.cachedStatistics = null;
    this.studiedFromSearch.clear();
    this.view.stages.clear();
    this.view.bands.clear();
    this.view.showRetired = false;
    this.view.leechesOnly = false;
    this.view.sort = DEFAULT_SORT;
    this.view.page = 0;
    this.loadStatistics();
    this.retention = undefined;
    this.loadReviewHistory();
  }

  private setupFlashcardButton(): void {
    const flashcardBtn = this.document.getElementById(ELEMENT_IDS.flashcardBtn);
    if (!flashcardBtn) return;

    flashcardBtn.addEventListener('click', () => {
      void chrome.tabs.create({ url: chrome.runtime.getURL('src/flashcards/flashcards.html') });
    });
  }

  private setupSettingsButton(): void {
    const settingsBtn = this.document.getElementById(ELEMENT_IDS.settingsBtn);
    if (!settingsBtn) return;

    settingsBtn.addEventListener('click', () => {
      void chrome.runtime.openOptionsPage();
    });
  }

  /**
   * Clearing is irreversible, so it asks twice — but through the button
   * itself rather than `confirm()`. The page is the extension's action popup,
   * and a modal dialog there is unreliable: it can take the popup down with
   * it, leaving the reader unsure whether anything was cleared.
   */
  private setupClearButton(): void {
    const clearBtn = this.document.getElementById(ELEMENT_IDS.clearBtn);
    if (!clearBtn) {
      console.error('[Stats] Clear button not found');
      return;
    }

    let armed = false;
    let disarm: ReturnType<typeof setTimeout> | undefined;

    const reset = (): void => {
      armed = false;
      if (disarm !== undefined) clearTimeout(disarm);
      disarm = undefined;
      clearBtn.textContent = CLEAR_LABEL;
      clearBtn.classList.remove('is-armed');
    };

    clearBtn.addEventListener('click', async () => {
      if (!armed) {
        armed = true;
        clearBtn.textContent = CLEAR_CONFIRM_LABEL;
        clearBtn.classList.add('is-armed');
        disarm = setTimeout(reset, CLEAR_CONFIRM_MS);
        return;
      }

      reset();

      try {
        await this.clearStatistics();
      } catch (error) {
        console.error('Error clearing statistics:', error);
        clearBtn.textContent = CLEAR_FAILED_LABEL;
        setTimeout(reset, CLEAR_CONFIRM_MS);
      }
    });

    // Tabbing away is an answer of "no".
    clearBtn.addEventListener('blur', reset);
  }
}

export const statsManager = new StatsManager(document, statsClient, statsStorage);

void markActionPopup(document);

watchSettings(settings => statsManager.applySettings(settings));
watchScheduleParameters(parameters => statsManager.applyScheduleParameters(parameters));

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => statsManager.init());
} else {
  statsManager.init();
}
