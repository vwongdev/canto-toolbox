import { StatisticsStore, statisticsStore } from '../shared/statistics-store.js';
import { clearReviewHistory, restoreReviewHistory } from '../shared/review-history.js';
import type { DefinitionResult, ReviewHistory, Statistics } from '../shared/types';
import { restoreBackup, type RestoreOutcome } from './backup.js';
import { inScript, moveToScript, plecoStatistics, type PlecoCard } from './pleco-import.js';
import { loadScheduleParameters } from '../shared/schedule-parameters.js';
import { loadSettings } from '../shared/settings.js';

export interface StatsStorage {
  getStatistics(): Promise<Statistics>;
  clearStatistics(): Promise<void>;
  restoreStatistics(backup: Statistics): Promise<RestoreOutcome>;
  restoreReviewHistory(history: ReviewHistory): Promise<void>;
  importPleco(
    cards: PlecoCard[],
    lookup: (word: string) => Promise<DefinitionResult | undefined>,
  ): Promise<RestoreOutcome>;
}

export class StatsStorageClient implements StatsStorage {
  constructor(private readonly store: StatisticsStore) {}

  async getStatistics(): Promise<Statistics> {
    return this.store.read();
  }

  /**
   * Both areas are emptied — a read reconciles them, so clearing one is not
   * enough — and the review history with them, since it names every word
   * reviewed. The per-day review log holds no words and stays for the calendar.
   */
  async clearStatistics(): Promise<void> {
    await clearReviewHistory(await this.store.clear());
  }

  /** Merged into the record through the one write path every feature shares. */
  async restoreStatistics(backup: Statistics): Promise<RestoreOutcome> {
    let outcome: RestoreOutcome | undefined;
    const clearedAt = await this.store.clearedAt();
    await this.store.mutate((existing) => {
      outcome = restoreBackup(existing, backup, clearedAt);
      return outcome.statistics;
    });
    return outcome!;
  }

  /**
   * Merged as a backup is. The cards are filed against the record inside the
   * write, so a word's form and pin follow what the record holds right then;
   * a word new to the record takes the reader's chosen script, and one an
   * earlier import filed in the other script is moved into it. They are
   * scheduled with the reader's retention and fitted weights, as a review here
   * would be: an interval set at import stays until the card is
   * next reviewed.
   */
  async importPleco(
    cards: PlecoCard[],
    lookup: (word: string) => Promise<DefinitionResult | undefined>,
  ): Promise<RestoreOutcome> {
    let outcome: RestoreOutcome | undefined;
    const [clearedAt, settings, parameters] = await Promise.all([
      this.store.clearedAt(),
      loadSettings(),
      loadScheduleParameters(),
    ]);
    const scheduling = { retention: settings.desiredRetention / 100, weights: parameters?.w };
    const scripted = await inScript(cards, settings.script, lookup);
    await this.store.mutate((record) => {
      const existing = moveToScript(record, scripted);
      outcome = restoreBackup(existing, plecoStatistics(scripted, existing, Date.now(), scheduling), clearedAt);
      return outcome.statistics;
    });
    return outcome!;
  }

  /** Merged, so reviews already recorded here are kept beside the backup's. */
  async restoreReviewHistory(history: ReviewHistory): Promise<void> {
    await restoreReviewHistory(history);
  }
}

export const statsStorage = new StatsStorageClient(statisticsStore);
