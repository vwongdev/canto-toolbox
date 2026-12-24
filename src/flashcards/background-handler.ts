import { registerHandlers } from '../shared/message-router.js';
import { requestOffscreen } from '../shared/offscreen-document.js';
import { mutateStatistics } from '../shared/statistics-store.js';
import { NEW_STATE, appendReviewHistory, historyEntry, removeReviewHistory } from '../shared/review-history.js';
import { recordReview, unrecordReview } from '../shared/review-log.js';
import { isLeech, reviewCard } from '../shared/scheduler.js';
import { loadScheduleParameters } from '../shared/schedule-parameters.js';
import { loadSettings } from '../shared/settings.js';
import { applyWordStatus, withConfusion, withoutConfusion } from '../shared/statistics-utils.js';
import type { FlashcardProgress, ReviewUndo, WordStatistics } from '../shared/types.js';

/**
 * A word buries itself once its card becomes a leech. Burying is the
 * same state as the reader retiring a word by hand, so the stats page offers
 * one control to undo either: the deck stops spending slots on it, and nothing
 * about its progress is thrown away.
 */
function withLeechBuried(stat: WordStatistics, progress: FlashcardProgress): WordStatistics {
  return isLeech(progress, stat.leechBase) ? applyWordStatus(stat, { suppressed: true }) : stat;
}

/** Whether the review `undo` describes is still the word's latest. */
function isLatestReview({ flashcard }: WordStatistics, undo: ReviewUndo): boolean {
  return flashcard?.lastReviewed === undo.reviewedAt
    && flashcard.reviews === (undo.before?.reviews ?? 0) + 1;
}

function withoutLatestReview(stat: WordStatistics, { before, buried }: ReviewUndo): WordStatistics {
  const next = { ...stat };
  if (before) next.flashcard = before;
  else delete next.flashcard;

  if (buried) {
    delete next.suppressed;
    if (buried.pinned) next.pinned = true;
    // Undoing a burial is the later decision, so a merge must not bring it back.
    next.statusAt = Date.now();
  }
  return next;
}

export function register(): void {
  registerHandlers({
    update_flashcard: async (msg) => {
      let undo = undefined as ReviewUndo | undefined;
      const [settings, parameters] = await Promise.all([loadSettings(), loadScheduleParameters()]);
      const retention = settings.desiredRetention / 100;
      const now = msg.reviewedAt === undefined ? new Date() : new Date(msg.reviewedAt);

      await mutateStatistics((existing) => {
        const stats = { ...existing };
        const stat = stats[msg.word];
        if (!stat) return stats;

        const before = stat.flashcard;
        const progress = reviewCard(before, msg.rating, now, retention, parameters?.w);
        const next = { ...withLeechBuried(stat, progress), flashcard: progress };
        stats[msg.word] = next;
        undo = {
          ...(before && { before }),
          reviewedAt: progress.lastReviewed ?? now.getTime(),
          loggedAt: Date.now(),
          entry: historyEntry(msg.word, msg.rating, before?.lastReviewed, now.getTime(), before?.srs?.state ?? NEW_STATE),
          ...(next.suppressed && !stat.suppressed && { buried: { pinned: stat.pinned === true } }),
        };
        return stats;
      });

      // The review itself is already saved, so a log that fails to write costs
      // a square on the calendar rather than the rating the reader just gave.
      if (undo) {
        await recordReview(undo.loggedAt).catch((error: unknown) => {
          console.warn('[Flashcards] Failed to log review:', error);
        });
        await appendReviewHistory(undo.entry).catch((error: unknown) => {
          console.warn('[Flashcards] Failed to append review history:', error);
        });
      }
      return { success: true, type: 'update_flashcard', ...(undo && { undo }) };
    },

    undo_review: async ({ word, undo }) => {
      let undone = false;
      await mutateStatistics((existing) => {
        const stat = existing[word];
        if (!stat || !isLatestReview(stat, undo)) return existing;

        undone = true;
        return { ...existing, [word]: withoutLatestReview(stat, undo) };
      });

      if (undone) {
        await unrecordReview(undo.loggedAt).catch((error: unknown) => {
          console.warn('[Flashcards] Failed to take review out of log:', error);
        });
        await removeReviewHistory(undo.entry).catch((error: unknown) => {
          console.warn('[Flashcards] Failed to take review out of history:', error);
        });
      }
      return { success: true, type: 'undo_review' };
    },

    /**
     * A mix-up goes both ways — taking 清 for 晴 says the reader cannot yet
     * tell the two apart — so it is kept on each word the record holds.
     */
    record_confusion: async (msg) => {
      if (msg.word === msg.other) return { success: true, type: 'record_confusion' };

      const change = msg.undo ? withoutConfusion : withConfusion;
      await mutateStatistics((existing) => {
        const stats = { ...existing };
        for (const [word, other] of [[msg.word, msg.other], [msg.other, msg.word]] as const) {
          const stat = stats[word];
          if (stat) stats[word] = change(stat, other);
        }
        return stats;
      });
      return { success: true, type: 'record_confusion' };
    },

    find_confusables: async (msg) => {
      const { confusables } = await requestOffscreen({ type: 'dict_confusables', words: msg.words });
      return { success: true, type: 'find_confusables', confusables };
    },

    set_word_status: async (msg) => {
      await mutateStatistics((existing) => {
        const stats = { ...existing };
        const stat = stats[msg.word];
        if (!stat) return stats;

        stats[msg.word] = applyWordStatus(stat, msg);
        return stats;
      });
      return { success: true, type: 'set_word_status' };
    },
  });
}
