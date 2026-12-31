# Storage

- **Statistics**: one item per word, `w:<word>`, in `chrome.storage.local`,
  held by a `StatisticsStore` in `src/shared/statistics-store.ts`. The layout,
  the store and the `MAX_TRACKED_WORDS` cap live there so the write path, the
  stats page's warning and the flashcard handler all address the same record.
  Every writer goes through `mutateStatistics`, which transforms the whole
  reconciled record but writes back only the words whose serialised form
  changed and removes the ones the transform dropped — so a hover costs one
  item, not the record. The record used to be a single item that every write
  rewrote whole; one item per word was chosen over shards because a shard would
  still be rewritten for one word, and `chrome.storage` charges nothing per item
  that shards would save. Mutations in one context run one at a time, since each
  reads what the last wrote.
- **Words are stored compact, in both areas.** `stored-word.ts` encodes each
  `WordStatistics` with one-letter field names, cards and sentences as
  positional arrays and flags as 1/0 — under half of plain JSON's bytes,
  which more than doubles the words sync's byte budget carries. It is
  lossless: a field without a short form is kept under its own name, and a
  card or sentence holding one is kept whole. The one exception is the
  schedules and flags of card types the deck no longer has (`RETIRED_FIELDS`):
  they are dropped on the way through, so their short names are never reused.
  Local uses the same encoding so one codec serves both areas; it saves local
  nothing that matters.
- **Plain items are migrated by the next write.** Words written before the
  compact layout sit under `word:<word>` as plain JSON. Reads decode both
  prefixes, reconciling a word held under both with the plain one as the sync
  side — a device still on an older version writes plain items back to sync —
  and every write removes the plain items, since they are never in the layout
  it writes. In sync, removals go before writes so it never holds both layouts
  at once past its quota; in local they go after, so a failed write has not
  already removed the words it was moving. Older versions read only `word:` items, so they stop
  receiving synced words until updated.
- **Local is the authority.** `unlimitedStorage` lifts its quota, so it is the
  area every write reaches. `mutateStatistics` rejects when local cannot be
  read or written, or the legacy item cannot be migrated, so a rating is
  reported unsaved and the flashcard page offers a retry. An unreadable area is
  never taken for an empty one: a write over a failed local read would replace
  whole words with sync's trimmed copies. When sync cannot be read, local is
  written and sync is left for the next write.
- **Decisions are timed.** Retiring or choosing a word, or undoing either,
  stamps it with `statusAt` (`applyWordStatus`), and a merge takes the flags
  of whichever side decided last. Letting local decide regardless meant a
  retirement made on one device never reached another that held the word: that
  device kept its own flags and wrote them back to sync, undoing the decision
  everywhere. A flag recorded before decisions were timed has no stamp and
  loses to one that has; two unstamped sides go to local. A word's
  `leechBase` (below) travels with the same decision.
- **Sync carries a share, deliberately.** Its quotas (8 KB an item, 100 KB and
  512 items in all, and a write rate) cannot hold a reader's record: the old
  single item passed 8 KB at a few dozen studied words, after which sync kept a
  fossil and silently dropped every retirement and rating made since. Now
  `syncSelection` picks the words another device could not rebuild by reading —
  those with review progress, pinned or retired, or with such a decision
  undone, which another device still holding the flag would otherwise sync
  back — ranked by the same order
  eviction uses (most recent review first) and cut off at
  `SYNC_BUDGET_BYTES` / `SYNC_BUDGET_ITEMS`, with the met-in sentences left
  behind. Every write brings sync to exactly that share, one item per word,
  removing what fell out of it. Past the budget a device receives the most
  recent reviews, never a months-old snapshot. Reads reconcile both areas with
  `reconcileStatistics`, unchanged: counts take the higher, the later review
  wins, the later decision wins; a word another device synced is written into
  local by the next write. A sync write refused by the rate limit is logged and
  dropped — the next write carries the change. The exception is an undone
  review: if sync refuses that write, sync's copy is the later review and wins
  the next read, until the word is rated again.
- **Clearing is recorded, not just performed.** `clear` removes every word
  and writes `CLEARED_AT_KEY` to both areas. Removing the words alone was
  undone by the reader's other devices, which still held them locally and
  synced them straight back. Every read now drops words with no sighting,
  review or decision since the latest clear either area records, and the next
  write removes them from storage and brings local's own record of the clear
  up to date. Each device's clock times its own words, so a skewed clock
  shifts the cut-off by the skew. A restore stamps each word it brings in
  that predates the latest clear with `restoredAt` (short name `o`, merged as the later of the two), which
  counts as activity: words from a backup made before a clear survive it,
  on every device.
- **Migration**: the first read or write in each context folds the legacy
  `wordStatistics` item — local's and sync's, reconciled as before — into the
  per-word layout, then removes it. Concurrent first calls share that one
  migration. The legacy record is merged in as the *sync* side, so a run
  interrupted after moving some words simply runs again without undoing
  anything done since; the legacy item is removed only once local holds every
  word. A device still on an older version that writes the legacy item to sync
  again has it folded in at the next service-worker start.
- **Settings**: one `chrome.storage.sync` item, `SETTINGS_KEY` (`settings`),
  written whole by `saveSettings`. It is a few dozen bytes, well inside sync's
  quotas in the headroom the statistics share's budget leaves. Saves run one at
  a time, so two controls changed together both keep their change. Preferences
  are what a reader expects to follow them between machines. The statistics
  store only touches word keys, so clearing statistics keeps the settings.
- **Fitted schedule**: one `chrome.storage.sync` item, `scheduleParameters`
  (`schedule-parameters.ts`): FSRS-6's 21 weights fitted to the reader's
  reviews, with when, on how many reviews, and the log loss before and after.
  Sync, beside the settings, because a review on any device must be
  scheduled by the same weights; the fit needs the local review history, so
  it runs on one device and the result follows. A record that is not whole
  (wrong weight count, a missing figure) reads as absent: default weights.
- **Write batching**: `popup-storage.ts` accumulates counts with
  `createBatchedDebounce` and writes them through a `BoundedMap` capped at
  `MAX_TRACKED_WORDS` (20,000 — not a storage limit, but a bound on what every
  write reads back). Study and Known decisions ride the same batch, so they
  cannot race the sightings written beside them; the latest decision per word
  wins, and a Known is taken back out of the count. Each call returns a promise
  that settles with its batch, which the worker awaits before replying.
  `statusOf` overlays a
  decision still waiting for its batch, so re-hovering a word just marked
  Known shows it pressed. Eviction (`evictionRank`) is tiered rather than by
  study count alone —
  reviewed words (tie-broken by last review) outrank pinned, which outrank
  retired, which outrank the merely-seen — so pruning cannot throw away FSRS
  history.
- **Met-in sentences** (`word-contexts.ts`): each word keeps up to
  `MAX_CONTEXTS` (5) in `contexts`, oldest first, each `{ text, source?, seen }`.
  A sighting adds one only if the word holds no near-identical sentence —
  same letters once punctuation and spacing are dropped, one inside the other,
  or ≥ 0.8 Dice similarity over character pairs, which catches a long sentence
  windowed a few characters apart. A full list keeps its first sentence (the
  hook the word was learned on, and the one export uses) and drops the oldest
  of the rest. `sourceFrom` keeps only http(s) pages, as origin + path — query,
  fragment and credentials dropped — and keeps no page at all for a local or
  private-network host or a path segment that looks like a token. Words
  recorded before this hold one `context` string: `contextsOf` reads it as the
  first sentence, and it is folded into `contexts` when the word next gains a
  sentence or is merged. `mergeStatistics` pools both sides' sentences in the
  order they were met, so areas and backups never lose one to the other.
- **Mix-ups**: `confusedWith` on a word maps each word it was mistaken for in
  review to how many times, written on both words of a pair the record holds.
  A merge takes the higher tally per word, as `count` does, since each side is
  a snapshot. Backups check it is a word → number map.
- **Distraction unlock**: `GATE_UNLOCKED_AT_KEY` in `chrome.storage.local`
  only — when a gated session last ended (see `distraction-gate.md`).
- **Review log**: `REVIEW_LOG_KEY` in `chrome.storage.local` only
  (`src/shared/review-log.ts`) — local calendar day → cards answered, pruned
  to `REVIEW_LOG_DAYS`. Kept apart from the statistics record because the
  record holds only each card's latest review, so past days cannot be
  recovered from it, and a log growing by the day has no place in sync's
  8 KB item. Writes are serialised so ratings in quick succession all count.
- **Review history**: chunks of `HISTORY_CHUNK_SIZE` (500) reviews under
  `reviewHistory:<n>`, their number under `reviewHistoryChunks`, in
  `chrome.storage.local` only (`src/shared/review-history.ts`). A rating
  writes only the last chunk: as one array, each rewrote the whole history
  and `storage.onChanged` handed both copies to every tab listening. The
  one-array `reviewHistory` key of older versions is read first and moved
  into chunks by the next write. Restores and clears rewrite every chunk. An
  undone review rewrites the last alone, or every chunk if it is in an earlier
  one. One
  `[word, minutesSinceEpoch, grade 1–4, elapsedDays, state]` tuple per
  review, appended by `update_flashcard`, `elapsedDays` −1 on a card's first
  review and `state` the card's FSRS state before it (entries from before
  that field have four). Cleared with the statistics and carried in backups.
  Another device's clear reaches the history when the stats page asks for
  it (`get_review_history`): reviews from before it are dropped once, and
  `reviewHistoryClearedAt` records the clear applied, so a backup restored
  afterwards keeps its older reviews.
  About 150 KB per 10,000 reviews and never pruned. The review log counts
  days and the record keeps only the latest review, so neither can give the
  true retention the stats page shows or the review history FSRS parameters
  would be fitted from. A separate key from the review log, so a calendar
  read never pulls the whole history. Appends are serialised like the log's.
- **Dictionaries**: generated JSON under `public/data/`, fetched at runtime
  by the offscreen document — never written. Not `web_accessible_resources`,
  for the reason the OCR assets are not.
- **OCR assets**: the models and ONNX runtime under `public/ocr/`, fetched at
  runtime by the offscreen document. Not `web_accessible_resources`: an
  extension page reaches its own `chrome-extension://` files without them.
