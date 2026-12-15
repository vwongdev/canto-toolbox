import { statsStorage } from './stats-storage.js';
import { registerHandlers } from '../shared/message-router.js';
import { request } from '../shared/message-manager.js';
import { ensureOffscreenDocument } from '../shared/offscreen-document.js';
import { applyStatisticsClear, readReviewHistory } from '../shared/review-history.js';
import { statisticsStore } from '../shared/statistics-store.js';
import { readReviewLog } from '../shared/review-log.js';
import { roundTo } from 'ts-fsrs';
import { loadScheduleParameters, saveScheduleParameters } from '../shared/schedule-parameters.js';
import { MIN_FIT_REVIEWS, countFittable, logLoss, reviewsByCard, splitHoldout, trainingSet } from './schedule-fit.js';

/** Applies a statistics clear the history has not seen yet, then reads it. */
async function currentReviewHistory() {
  // A failure only leaves older reviews in; the history still loads.
  await applyStatisticsClear(await statisticsStore.clearedAt()).catch((error: unknown) => {
    console.warn('[Stats] Failed to apply clear to review history:', error);
  });
  return readReviewHistory();
}

export function register(): void {
  registerHandlers({
    get_statistics: async () => {
      const statistics = await statsStorage.getStatistics();
      return { success: true, type: 'get_statistics', statistics };
    },

    get_review_log: async () => {
      const log = await readReviewLog();
      return { success: true, type: 'get_review_log', log };
    },

    get_review_history: async () => {
      const history = await currentReviewHistory();
      return { success: true, type: 'get_review_history', history };
    },

    /**
     * The fit is scored against the weights it would replace, on cards held
     * out of training, and kept only if it predicts them better: a fit that
     * made the schedule worse would otherwise be applied on the reader's
     * say-so alone.
     */
    optimise_schedule: async () => {
      const cards = reviewsByCard(await currentReviewHistory());
      const reviews = countFittable(cards);
      if (reviews < MIN_FIT_REVIEWS) {
        throw new Error(`A fit needs ${MIN_FIT_REVIEWS} repeat reviews; the history holds ${reviews}.`);
      }

      const { training, heldOut } = splitHoldout(cards);
      await ensureOffscreenDocument();
      const { weights } = await request({ type: 'fsrs_train', ...trainingSet(training) });
      const w = weights.map(weight => roundTo(weight, 4));
      const current = await loadScheduleParameters();
      const logLossBefore = logLoss(heldOut, current?.w) ?? 0;
      const logLossAfter = logLoss(heldOut, w) ?? 0;
      const applied = logLossAfter < logLossBefore;

      if (applied) {
        await saveScheduleParameters({ w, fittedAt: Date.now(), reviews, logLossBefore, logLossAfter });
      }
      return { success: true, type: 'optimise_schedule', fit: { reviews, logLossBefore, logLossAfter, applied } };
    },

    search_words: async (msg) => {
      await ensureOffscreenDocument();
      const { hits } = await request({ type: 'dict_search', query: msg.query, seen: msg.seen });
      return { success: true, type: 'search_words', hits };
    },
  });
}
