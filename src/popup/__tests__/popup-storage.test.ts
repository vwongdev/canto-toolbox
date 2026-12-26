import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { PopupStorageClient } from '../popup-storage.js';
import { MAX_TRACKED_WORDS, StatisticsStore } from '../../shared/statistics-store.js';
import { asItems, fakeArea } from '../../__tests__/fake-storage.js';
import type { Statistics } from '../../shared/types.js';

function setup(existing: Statistics = {}) {
  const sync = fakeArea();
  const local = fakeArea(asItems(existing));
  const client = new PopupStorageClient(new StatisticsStore(sync.area, local.area));
  return { client, sync, local };
}

describe('PopupStorageClient', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  describe('updateStatistics', () => {
    it('does not throw for a valid word', () => {
      expect(() => setup().client.updateStatistics('好')).not.toThrow();
    });

    it('ignores empty strings', () => {
      const { client, local } = setup();
      void client.updateStatistics('');
      expect(local.mocks.set).not.toHaveBeenCalled();
    });

    it('ignores whitespace-only strings', () => {
      const { client, local } = setup();
      void client.updateStatistics('   ');
      expect(local.mocks.set).not.toHaveBeenCalled();
    });

    it('writes only the word it was given', async () => {
      const { client, local } = setup({
        舊: { count: 3, firstSeen: 1, lastSeen: 2 },
        好: { count: 1, firstSeen: 1, lastSeen: 2 },
      });

      void client.updateStatistics('好');
      await vi.runAllTimersAsync();
      await vi.waitFor(() => expect(local.mocks.set).toHaveBeenCalled());

      expect(Object.keys(local.mocks.set.mock.calls[0]![0])).toEqual(['w:好']);
      expect(local.words()['好']).toMatchObject({ count: 2 });
    });
  });

  describe('eviction', () => {
    /** Fill past the cap with words that all outrank a rare one on count. */
    function crowdedStatistics(): Statistics {
      const stats: Statistics = {};
      for (let i = 0; i < MAX_TRACKED_WORDS + 100; i++) {
        stats[`字${i}`] = { count: 100, firstSeen: 1, lastSeen: 2 };
      }
      return stats;
    }

    async function flush(existing: Statistics): Promise<Statistics> {
      const { client, local } = setup(existing);
      void client.updateStatistics('觸發');
      // The word that triggered the flush is itself evicted, so the flush may
      // only remove.
      await vi.runAllTimersAsync();
      await vi.waitFor(() => expect(local.mocks.remove).toHaveBeenCalled());
      return local.words() as Statistics;
    }

    it('keeps a reviewed word that hover count alone would evict', async () => {
      const stats = crowdedStatistics();
      stats['稀有'] = {
        count: 1,
        firstSeen: 1,
        lastSeen: 2,
        flashcard: { reviews: 3, consecutiveCorrect: 2 },
      };

      const written = await flush(stats);

      expect(Object.keys(written)).toHaveLength(MAX_TRACKED_WORDS);
      expect(written['稀有']).toBeDefined();
    });

    it('still evicts unreviewed words down to the cap', async () => {
      const written = await flush(crowdedStatistics());
      expect(Object.keys(written)).toHaveLength(MAX_TRACKED_WORDS);
    });

    /** A deck that fills the cap on its own has to be ranked within itself. */
    function reviewedDeck(size: number): Statistics {
      const stats: Statistics = {};
      for (let i = 0; i < size; i++) {
        stats[`字${i}`] = {
          count: 1,
          firstSeen: 1,
          lastSeen: 2,
          flashcard: { reviews: 3, consecutiveCorrect: 1, lastReviewed: 1000 + i },
        };
      }
      return stats;
    }

    it('keeps the most recently reviewed words when the deck alone fills the cap', async () => {
      const written = await flush(reviewedDeck(MAX_TRACKED_WORDS + 100));

      expect(Object.keys(written)).toHaveLength(MAX_TRACKED_WORDS);
      expect(written[`字${MAX_TRACKED_WORDS + 99}`]).toBeDefined();
      expect(written['字0']).toBeUndefined();
    });

    it('ranks a reviewed word above an unreviewed one', async () => {
      const stats = crowdedStatistics();
      stats['造句'] = {
        count: 1,
        firstSeen: 1,
        lastSeen: 2,
        flashcard: { reviews: 2, consecutiveCorrect: 1, lastReviewed: 5000 },
      };

      const written = await flush(stats);

      expect(written['造句']).toBeDefined();
    });

    it('keeps a retired word ahead of words known only from hovering', async () => {
      const stats = crowdedStatistics();
      stats['退休'] = { count: 1, firstSeen: 1, lastSeen: 2, suppressed: true };

      const written = await flush(stats);

      expect(written['退休']).toBeDefined();
    });
  });

  describe('decisions', () => {
    /** Run `act` against a record, and return what its one batch wrote. */
    async function written(existing: Statistics, act: (client: PopupStorageClient) => void) {
      const { client, local } = setup(existing);
      act(client);
      await vi.runAllTimersAsync();
      await vi.waitFor(() => expect(local.mocks.set).toHaveBeenCalled());

      return local.words() as Statistics;
    }

    it('records a word marked known without counting it as a sighting', async () => {
      const stats = await written({}, client => {
        void client.setStatus('謝謝', { suppressed: true }, { rank: 312 });
      });

      expect(stats['謝謝']).toMatchObject({ count: 0, suppressed: true, rank: 312 });
    });

    it('keeps a word retired when a dwell lands after Known', async () => {
      const stats = await written({}, client => {
        void client.setStatus('謝謝', { suppressed: true });
        void client.updateStatistics('謝謝');
      });

      expect(stats['謝謝']).toMatchObject({ count: 1, suppressed: true });
    });

    it('lets the later of Study and Known decide', async () => {
      const known = await written({}, client => {
        void client.updateStatistics('謝謝', { pinned: true });
        void client.setStatus('謝謝', { suppressed: true });
      });
      expect(known['謝謝']).toMatchObject({ count: 1, suppressed: true });
      expect(known['謝謝']!.pinned).toBeUndefined();

      const studied = await written({}, client => {
        void client.setStatus('謝謝', { suppressed: true });
        void client.updateStatistics('謝謝', { pinned: true });
      });
      expect(studied['謝謝']).toMatchObject({ count: 1, pinned: true });
      expect(studied['謝謝']!.suppressed).toBeUndefined();
    });

    it('pins a word when Study follows a dwell in the same batch', async () => {
      const stats = await written({}, client => {
        void client.updateStatistics('謝謝', { context: '真的很謝謝你' });
        void client.updateStatistics('謝謝', { pinned: true });
      });

      expect(stats['謝謝']).toMatchObject({
        count: 2,
        pinned: true,
        contexts: [{ text: '真的很謝謝你' }],
      });
    });

    it('puts a retired word back without a sighting', async () => {
      const stats = await written(
        { 謝謝: { count: 3, firstSeen: 1, lastSeen: 2, suppressed: true } },
        client => client.setStatus('謝謝', { suppressed: false }),
      );

      expect(stats['謝謝']).toEqual({ count: 3, firstSeen: 1, lastSeen: 2, statusAt: expect.any(Number) });
    });

    it('records nothing for a Known taken back before the word was ever tracked', async () => {
      const stats = await written({}, client => {
        void client.setStatus('謝謝', { suppressed: true });
        void client.setStatus('謝謝', { suppressed: false });
        void client.updateStatistics('好');
      });

      expect(stats['謝謝']).toBeUndefined();
    });
  });

  it('tells every caller in a batch when it could not be written', async () => {
    const { client, local } = setup();
    local.mocks.set.mockRejectedValue(new Error('disk full'));

    const calls = Promise.allSettled([
      client.updateStatistics('好'),
      client.setStatus('謝謝', { suppressed: true }),
    ]);
    await vi.runAllTimersAsync();

    expect((await calls).map(call => call.status)).toEqual(['rejected', 'rejected']);
  });

  it('settles a call only once its batch is written', async () => {
    const { client, local } = setup();
    let wordsWhenSettled: Statistics = {};
    const call = client.updateStatistics('好').then(() => { wordsWhenSettled = local.words() as Statistics; });

    await vi.runAllTimersAsync();
    await call;

    expect(wordsWhenSettled['好']).toMatchObject({ count: 1 });
  });

  describe('lookups of reviewed words', () => {
    const DAY_MS = 86_400_000;

    function card(state: number) {
      const now = Date.now();
      return {
        reviews: 3,
        consecutiveCorrect: 3,
        lastReviewed: now - DAY_MS,
        srs: { due: now + 30 * DAY_MS, stability: 30, difficulty: 5, scheduledDays: 31, learningSteps: 0, lapses: 0, state },
      };
    }

    async function dwelled(stat: Statistics[string]) {
      const { client, local } = setup({ 謝謝: stat });
      void client.updateStatistics('謝謝');
      await vi.runAllTimersAsync();
      await vi.waitFor(() => expect(local.mocks.set).toHaveBeenCalled());
      return (local.words() as Statistics)['謝謝']!;
    }

    it('makes a word in review due now when it is dwelled on', async () => {
      const stat = await dwelled({ count: 1, firstSeen: 1, lastSeen: 2, flashcard: card(2) });

      expect(stat.flashcard!.srs!.due).toBeLessThanOrEqual(Date.now());
      expect(stat.flashcard!.srs!.stability).toBe(30);
    });

    it('leaves a word still in its learning steps on its schedule', async () => {
      const learning = card(1);
      const stat = await dwelled({ count: 1, firstSeen: 1, lastSeen: 2, flashcard: learning });

      expect(stat.flashcard!.srs!.due).toBe(learning.srs.due);
    });
  });

  describe('sentences', () => {
    async function sighted(existing: Statistics, context: string, url = 'https://example.com/a') {
      const { client, local } = setup(existing);
      void client.updateStatistics('謝謝', { context, source: { url, title: '新聞' } });
      await vi.runAllTimersAsync();
      await vi.waitFor(() => expect(local.mocks.set).toHaveBeenCalled());
      return (local.words() as Statistics)['謝謝']!;
    }

    it('records the sentence with the page it was read on, query and fragment dropped', async () => {
      const stat = await sighted({}, '真的很謝謝你', 'https://example.com/news/1?session=abc#top');

      expect(stat.contexts).toEqual([
        { text: '真的很謝謝你', source: { url: 'https://example.com/news/1', title: '新聞' }, seen: expect.any(Number) },
      ]);
    });

    it('adds a sentence the word has not been met in', async () => {
      const stat = await sighted(
        { 謝謝: { count: 1, firstSeen: 1, lastSeen: 2, contexts: [{ text: '真的很謝謝你', seen: 1 }] } },
        '謝謝你的幫忙',
      );

      expect(stat.contexts!.map(c => c.text)).toEqual(['真的很謝謝你', '謝謝你的幫忙']);
    });

    it('counts a sighting of a sentence already held without adding it again', async () => {
      const stat = await sighted(
        { 謝謝: { count: 1, firstSeen: 1, lastSeen: 2, contexts: [{ text: '真的很謝謝你', seen: 1 }] } },
        '真的很謝謝你！',
      );

      expect(stat.count).toBe(2);
      expect(stat.contexts).toHaveLength(1);
    });

    it('folds a sentence stored in the old single form into the list', async () => {
      const stat = await sighted(
        { 謝謝: { count: 1, firstSeen: 1, lastSeen: 2, context: '真的很謝謝你' } },
        '謝謝你的幫忙',
      );

      expect(stat.context).toBeUndefined();
      expect(stat.contexts!.map(c => c.text)).toEqual(['真的很謝謝你', '謝謝你的幫忙']);
      expect(stat.contexts![0]!.seen).toBe(1);
    });
  });

  describe('statusOf', () => {
    const record: Statistics = { 謝謝: { count: 3, firstSeen: 1, lastSeen: 2, pinned: true } };

    it('reports the stored decisions about a word', () => {
      const client = setup().client;

      expect(client.statusOf('謝謝', record)).toEqual({ pinned: true });
      expect(client.statusOf('好', record)).toEqual({});
    });

    it('reports a decision still waiting for its batch', () => {
      const client = setup().client;
      void client.setStatus('謝謝', { suppressed: true });

      expect(client.statusOf('謝謝', record)).toEqual({ suppressed: true });
    });
  });
});
