import { statsStorage } from './stats-storage.js';
import { registerHandlers } from '../shared/message-router.js';
import { request } from '../shared/message-manager.js';
import { ensureOffscreenDocument } from '../shared/offscreen-document.js';
import { applyStatisticsClear, readReviewHistory } from '../shared/review-history.js';
import { statisticsStore } from '../shared/statistics-store.js';
import { readReviewLog } from '../shared/review-log.js';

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
      // A failure only leaves older reviews in the figure; the history still loads.
      await applyStatisticsClear(await statisticsStore.clearedAt()).catch((error: unknown) => {
        console.warn('[Stats] Failed to apply clear to review history:', error);
      });
      const history = await readReviewHistory();
      return { success: true, type: 'get_review_history', history };
    },

    search_words: async (msg) => {
      await ensureOffscreenDocument();
      const { hits } = await request({ type: 'dict_search', query: msg.query, seen: msg.seen });
      return { success: true, type: 'search_words', hits };
    },
  });
}
