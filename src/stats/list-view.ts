import type { FlashcardStage, FrequencyBand, WordStatistics } from '../shared/types.js';
import { getFlashcardStage, isBuriedLeech } from '../shared/statistics-utils.js';
import { bandOf, type SortKey } from './ordering.js';

export const STAGE_LABELS: Record<FlashcardStage, string> = {
  candidate: 'Candidate',
  new: 'New',
  learning: 'Learning',
  familiar: 'Familiar',
  mastered: 'Mastered',
};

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
  /** Narrows the list to words buried as leeches, which it shows retired or not. */
  leechesOnly: boolean;
  sort: SortKey;
  /** Zero-based. Anything that changes which words match starts it over. */
  page: number;
  /**
   * The reader's enrolment threshold. It decides which words are Candidates,
   * so the pills and badges have to count with the value the deck uses.
   */
  minCount?: number;
}

export function stageOf(stat: WordStatistics, view: ListView): FlashcardStage {
  return getFlashcardStage(stat, undefined, view.minCount);
}

export function matchesStatus(stat: WordStatistics, view: ListView): boolean {
  if (view.leechesOnly) return isBuriedLeech(stat);
  return !stat.suppressed || view.showRetired;
}

export function matchesView(stat: WordStatistics, view: ListView): boolean {
  if (!matchesStatus(stat, view)) return false;
  if (view.stages.size > 0 && !view.stages.has(stageOf(stat, view))) return false;
  if (view.bands.size > 0 && !view.bands.has(bandOf(stat))) return false;
  return true;
}
