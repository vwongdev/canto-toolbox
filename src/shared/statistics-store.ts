import { lastReviewedAt, mergeStatistics, reconcileStatistics } from './statistics-utils.js';
import { LEGACY_WORD_KEY_PREFIX, WORD_KEY_PREFIX, encodeWord, isWordKey, storedWord, wordItems } from './stored-word.js';
import type { Statistics, WordStatistics } from './types.js';

/**
 * Where statistics live. The popup (write), stats (read/clear) and flashcard
 * (review progress) features all address the same record, so the layout and
 * the sync/local policy live here rather than being re-declared per feature.
 * Each feature still owns its own access policy on top — what to cap, what to
 * increment.
 *
 * Each word is its own item (`stored-word.ts`). The record used to be one item,
 * which every write rewrote whole: at a few thousand words that is hundreds of
 * kilobytes serialised to record one hover. One item per word means a write
 * costs what it changes, and `chrome.storage` has no per-item overhead worth
 * trading that for — a sharded layout would still rewrite a whole shard.
 */

/** The single item the whole record was held in before it was split per word. */
export const LEGACY_STATISTICS_KEY = 'wordStatistics';

/**
 * Epoch ms of the last time the reader cleared their statistics, kept in both
 * areas. Removing the words is not enough: another device still holds them
 * locally and would write them straight back to sync. With the time on
 * record, every device drops what it holds from before it.
 */
export const CLEARED_AT_KEY = 'statisticsClearedAt';

/**
 * How many words the record holds before the least valuable are evicted. Both
 * the write path that enforces it and the stats page that warns about it read
 * it from here, so the number the reader is shown is the one actually applied.
 *
 * `unlimitedStorage` lifts local's quota, so this is not a storage limit: it
 * bounds what every write reads back, since a transform is handed the whole
 * record. Twenty thousand is years of reading, and the cap on the frequency
 * data too — past it a word is rare enough that forgetting its hover count
 * costs nothing.
 */
export const MAX_TRACKED_WORDS = 20_000;

/**
 * What `chrome.storage.sync` is allowed to hold of the record. Its quotas are
 * 102,400 bytes and 512 items in all; the margin is headroom for the byte
 * count being Chrome's, not ours.
 */
export const SYNC_BUDGET_BYTES = 90_000;
export const SYNC_BUDGET_ITEMS = 480;

/**
 * Eviction tiers, ordered by what is lost when the entry goes. Each tier is
 * far enough above the last that the value ranking within it — a timestamp, a
 * hover count — can never carry an entry into the tier above.
 */
const REVIEWED_TIER = 4e15;
const PINNED_TIER = 2e15;
const SUPPRESSED_TIER = 1e15;

/**
 * Study count decides which words get evicted when the cap is hit, but a word
 * that has been reviewed carries progress that cannot be recovered by reading
 * it again — so anything in the flashcard deck outranks every unreviewed word
 * regardless of how rarely it is studied.
 *
 * Within the deck the tie-break is the last review: ranking every reviewed
 * word identically left the order among them to chance, which threw away real
 * FSRS history once the deck alone filled the cap. A word the reader retired
 * or asked for is a decision rather than progress, so it sits between the two.
 *
 * The same order decides which words sync carries, for the same reason.
 */
export function evictionRank(entry: WordStatistics): number {
  const reviewed = lastReviewedAt(entry);
  if (reviewed !== undefined) return REVIEWED_TIER + reviewed;
  if (entry.pinned) return PINNED_TIER + entry.count;
  if (entry.suppressed) return SUPPRESSED_TIER + entry.count;
  return entry.count;
}

/**
 * Only these carry anything another device could not rebuild by reading. An
 * undone decision leaves no flag, only its time, and has to be carried too: a
 * device still holding the flag would otherwise sync it back.
 */
function worthSyncing(entry: WordStatistics): boolean {
  return entry.pinned === true
    || entry.suppressed === true
    || entry.statusAt !== undefined
    || lastReviewedAt(entry) !== undefined;
}

const encoder = new TextEncoder();

/**
 * The part of the record sync carries: the words with review progress or a
 * decision on them, best first, until the budget runs out. The sentences a word
 * was met in stay behind — they are the largest field and the only one a device
 * can do without, since merging pools whatever each area has.
 */
export function syncSelection(record: Statistics): Statistics {
  const candidates = Object.entries(record)
    .filter(([, entry]) => worthSyncing(entry))
    .sort(([, a], [, b]) => evictionRank(b) - evictionRank(a));

  const selected: Statistics = {};
  let bytes = 0;
  let items = 0;

  for (const [word, entry] of candidates) {
    const carried = { ...entry };
    delete carried.context;
    delete carried.contexts;

    const key = WORD_KEY_PREFIX + word;
    bytes += encoder.encode(key).length + encoder.encode(JSON.stringify(encodeWord(carried))).length;
    if (bytes > SYNC_BUDGET_BYTES || ++items > SYNC_BUDGET_ITEMS) break;

    selected[word] = carried;
  }

  return selected;
}

/**
 * The words an area holds. A word still under the legacy prefix is reconciled
 * with its compact item as the sync side, the way the legacy record was: an
 * older version on another device can write it back after this one moved it.
 */
function wordsIn(items: Record<string, unknown>): Statistics {
  const current: Statistics = {};
  const legacy: Statistics = {};
  for (const [key, value] of Object.entries(items)) {
    const held = storedWord(key, value);
    if (!held) continue;
    const [word, entry] = held;
    if (key.startsWith(WORD_KEY_PREFIX)) current[word] = entry;
    else legacy[word] = entry;
  }
  return Object.keys(legacy).length === 0 ? current : reconcileStatistics(legacy, current);
}

/**
 * Every word item an area holds, as serialised text. Taken from what storage
 * returned rather than from the decoded words, which a transform is free to
 * edit in place.
 */
function heldItems(items: Record<string, unknown>): Map<string, string> {
  return new Map(
    Object.entries(items)
      .filter(([key]) => isWordKey(key))
      .map(([key, value]) => [key, JSON.stringify(value)]),
  );
}

/**
 * The items an area holds, or undefined if it could not be read. A caller about
 * to write must tell that from an empty area: taking one for the other
 * overwrites what the area still holds.
 */
async function readAll(
  area: chrome.storage.StorageArea,
  name: string,
  keys: string[] | null = null,
): Promise<Record<string, unknown> | undefined> {
  try {
    return (await area.get(keys)) ?? {};
  } catch (error) {
    console.warn(`[Storage] Failed to read from ${name} storage:`, error);
    return undefined;
  }
}

/**
 * Bring `area` to hold exactly `words`, touching only the items that differ
 * from `held`. Legacy items are never in `words`' layout, so the first write
 * after an upgrade moves every word to the compact one. `removeFirst` is for
 * sync, which refuses a write that would take it past its quota, as both
 * layouts held at once during that move could. Local writes first, so a write
 * that fails has not already removed the words it was moving.
 */
async function writeDifference(
  area: chrome.storage.StorageArea,
  held: Map<string, string>,
  words: Statistics,
  { removeFirst = false } = {},
): Promise<void> {
  const items = wordItems(words);
  const changed = Object.fromEntries(
    Object.entries(items).filter(([key, value]) => held.get(key) !== JSON.stringify(value)),
  );
  const gone = [...held.keys()].filter(key => !(key in items));

  if (removeFirst && gone.length > 0) await area.remove(gone);
  if (Object.keys(changed).length > 0) await area.set(changed);
  if (!removeFirst && gone.length > 0) await area.remove(gone);
}

/** The last time anything happened to the word: a sighting, a review, a decision or a restore. */
export function lastActivity(entry: WordStatistics): number {
  return Math.max(entry.lastSeen, lastReviewedAt(entry) ?? 0, entry.statusAt ?? 0, entry.restoredAt ?? 0);
}

/**
 * The words with activity since the reader last cleared the record. Each
 * device's clock decides its own words' times, so a clear only reaches words
 * whose device agrees it came after them — a skew of minutes, not a hole.
 */
function sinceCleared(words: Statistics, clearedAt: number): Statistics {
  if (clearedAt === 0) return words;
  return Object.fromEntries(
    Object.entries(words).filter(([, entry]) => lastActivity(entry) >= clearedAt),
  );
}

function clearedAtIn(items: Record<string, unknown>): number {
  const value = items[CLEARED_AT_KEY];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * Local holds the record; sync carries the part of it worth carrying to the
 * reader's other devices.
 *
 * Local is the authority because it is the area every write reaches:
 * `unlimitedStorage` gives it no quota to outgrow. Sync's quotas cannot hold a
 * regular reader's record, so rather than attempting all of it and keeping
 * whatever fossil last fitted, it is given a deliberate share
 * (`syncSelection`) and every write keeps that share current — a device
 * reading it gets the recent reviews and decisions, never a months-old
 * snapshot of everything.
 *
 * Reads reconcile both areas with `reconcileStatistics`: counts take the
 * higher, and the later review and the later retire or study decision win. A
 * word another device synced is written into local by the next write, which is
 * how it arrives for good; a clear made on another device arrives the same way
 * (`CLEARED_AT_KEY`).
 */
export class StatisticsStore {
  private migration: Promise<void> | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly sync: chrome.storage.StorageArea,
    private readonly local: chrome.storage.StorageArea,
  ) {}

  async read(): Promise<Statistics> {
    await this.migrated().catch(() => {});
    const { sync, local, clearedAt } = await this.readAreas(null);
    return reconcileStatistics(sinceCleared(sync, clearedAt), sinceCleared(local, clearedAt));
  }

  /**
   * The reconciled record of just these words. A lookup asks about one word
   * and its lookalikes, and reading every item to answer it made each hover
   * wait on the size of the whole record.
   */
  async readWords(words: Iterable<string>): Promise<Statistics> {
    await this.migrated().catch(() => {});
    const keys = [...new Set(words)].flatMap(word => [WORD_KEY_PREFIX + word, LEGACY_WORD_KEY_PREFIX + word]);
    const { sync, local, clearedAt } = await this.readAreas([...keys, CLEARED_AT_KEY]);
    return reconcileStatistics(sinceCleared(sync, clearedAt), sinceCleared(local, clearedAt));
  }

  /**
   * Read-modify-write over the reconciled record. Mutations run one at a time,
   * since each reads what the last one wrote; without the queue two flushes in
   * flight would each write back the record without the other's words.
   *
   * Rejects, having written nothing to sync, when local cannot be read or
   * written: the change is not saved, and the caller may retry it. Sync failing
   * is logged and swallowed, since it is expected to refuse writes past its rate
   * limits and local holds the record.
   */
  mutate(transform: (existing: Statistics) => Statistics): Promise<void> {
    const run = this.queue.then(() => this.apply(transform));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Empty both areas, the legacy item included — a read reconciles them, so
   * clearing one is not enough — and record when, so the reader's other
   * devices drop their own copies rather than syncing them back.
   */
  async clear(): Promise<number> {
    const clearedAt = Date.now();
    await Promise.all([
      this.clearArea(this.sync, clearedAt),
      this.clearArea(this.local, clearedAt),
    ]);
    return clearedAt;
  }

  /** The latest clear either area records, 0 if none. */
  async clearedAt(): Promise<number> {
    const [sync, local] = await Promise.all([
      this.sync.get(CLEARED_AT_KEY),
      this.local.get(CLEARED_AT_KEY),
    ]);
    return Math.max(clearedAtIn(sync ?? {}), clearedAtIn(local ?? {}));
  }

  private async clearArea(area: chrome.storage.StorageArea, clearedAt: number): Promise<void> {
    const items = await area.get(null);
    const keys = Object.keys(items ?? {}).filter(
      key => isWordKey(key) || key === LEGACY_STATISTICS_KEY,
    );
    if (keys.length > 0) await area.remove(keys);
    await area.set({ [CLEARED_AT_KEY]: clearedAt });
  }

  private async apply(transform: (existing: Statistics) => Statistics): Promise<void> {
    await this.migrated();
    const { sync, local, syncItems, localItems, clearedAt, localClearedAt } = await this.readAreas(null);
    if (!localItems) throw new Error('Could not read the saved statistics');

    // Held before a clear is applied, so the words it drops are removed from storage.
    const existing = reconcileStatistics(sinceCleared(sync, clearedAt), sinceCleared(local, clearedAt));
    await this.persist(syncItems && heldItems(syncItems), heldItems(localItems), transform(existing));

    if (localClearedAt < clearedAt) {
      try {
        await this.local.set({ [CLEARED_AT_KEY]: clearedAt });
      } catch (error) {
        console.error('[Storage] Local write failed:', error);
      }
    }
  }

  /**
   * Both areas' words, and the latest clear either knows of — a clear made on
   * another device arrives through sync, and local keeps it once seen. `keys`
   * null reads every item.
   * An area that could not be read counts as empty, its items undefined.
   */
  private async readAreas(keys: string[] | null): Promise<{
    sync: Statistics;
    local: Statistics;
    syncItems: Record<string, unknown> | undefined;
    localItems: Record<string, unknown> | undefined;
    clearedAt: number;
    localClearedAt: number;
  }> {
    const [syncItems, localItems] = await Promise.all([
      readAll(this.sync, 'sync', keys),
      readAll(this.local, 'local', keys),
    ]);
    const sync = syncItems ?? {};
    const local = localItems ?? {};
    const localClearedAt = clearedAtIn(local);
    return {
      sync: wordsIn(sync),
      local: wordsIn(local),
      syncItems,
      localItems,
      clearedAt: Math.max(clearedAtIn(sync), localClearedAt),
      localClearedAt,
    };
  }

  /** `syncHeld` is undefined when sync could not be read, which leaves it for a later write. */
  private async persist(
    syncHeld: Map<string, string> | undefined,
    localHeld: Map<string, string>,
    next: Statistics,
  ): Promise<void> {
    await writeDifference(this.local, localHeld, next);
    if (!syncHeld) return;

    try {
      await writeDifference(this.sync, syncHeld, syncSelection(next), { removeFirst: true });
    } catch (error) {
      console.warn('[Storage] Sync write failed; local holds the record:', error);
    }
  }

  /**
   * Once per store, before anything reads or writes: fold the legacy single
   * item into the per-word layout, then remove it. Concurrent first calls share
   * the one migration, so none of them reads a half-moved record. Rejects if
   * local could not take the words; a read goes on without them, but a write
   * must not, since its transform would miss them.
   */
  private migrated(): Promise<void> {
    this.migration ??= this.migrate().catch((error: unknown) => {
      // The words are still in the legacy item, so the next call tries again.
      console.error('[Storage] Statistics migration failed:', error);
      this.migration = undefined;
      throw error;
    });
    return this.migration;
  }

  /**
   * A migration interrupted after writing some words and before removing the
   * legacy item is simply run again: the legacy record is merged into the
   * per-word one as the sync side of a reconcile, so the words already moved —
   * and anything changed since — keep their local authority, and nothing is
   * counted twice.
   */
  private async migrate(): Promise<void> {
    const [syncItems, localItems] = await Promise.all([
      readAll(this.sync, 'sync'),
      readAll(this.local, 'local'),
    ]);
    if (!localItems) throw new Error('Could not read the saved statistics');

    const legacySync = syncItems?.[LEGACY_STATISTICS_KEY] as Statistics | undefined;
    const legacyLocal = localItems[LEGACY_STATISTICS_KEY] as Statistics | undefined;
    if (legacySync === undefined && legacyLocal === undefined) return;

    const local = wordsIn(localItems);
    const moved = mergeStatistics(reconcileStatistics(legacySync, legacyLocal), local);

    // Not swallowed: the legacy item goes only once local holds every word.
    await writeDifference(this.local, heldItems(localItems), moved);
    await this.local.remove(LEGACY_STATISTICS_KEY);
    if (!syncItems) return;

    try {
      const share = syncSelection(reconcileStatistics(wordsIn(syncItems), moved));
      await writeDifference(this.sync, heldItems(syncItems), share, { removeFirst: true });
      await this.sync.remove(LEGACY_STATISTICS_KEY);
    } catch (error) {
      console.warn('[Storage] Sync migration failed; local holds the record:', error);
    }
  }
}

export const statisticsStore = new StatisticsStore(chrome.storage.sync, chrome.storage.local);

/**
 * Change the record. Every writer goes through here so none of them can
 * transform a single storage area's partial view of it — which silently
 * dropped a retirement, or a review, for any word the area did not hold.
 */
export function mutateStatistics(
  transform: (existing: Statistics) => Statistics,
): Promise<void> {
  return statisticsStore.mutate(transform);
}
