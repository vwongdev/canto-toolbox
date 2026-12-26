# Statistics Page (`src/stats/`)

- **Key class**: `StatsManager` (`stats.ts`) — data loading and event wiring.
  All DOM construction lives in the view modules: `stats-view.ts` draws the
  page (overview, filter pills, list, pager, empty state) and owns the element
  ids the page's HTML and its tests share; `stat-row.ts` builds a word's row
  and its expanded panel, shared by the list and search; `search-view.ts`
  draws search results; `list-view.ts` holds the filter state and which words
  it lets through.
- Renders the frequency list with lazily-expanded definitions (rendered by the
  shared `definition-section`), every sentence each word was met in — each
  linking to its page in a new tab (`rel="noopener"`) where one was kept, all
  under a **Seen in** disclosure that follows the definition closed, as the
  character breakdown does — and look-up counts. Each row's readings and short
  gloss sit under the word before it is opened: the record holds neither, so
  every drawn row asks `lookup_word` for its own, which writes nothing.
- Above the list, `overview.ts` summarises the whole record — cards due now,
  due today, review accuracy and retired count — deliberately unaffected by the
  list's own filters. `ordering.ts` supplies the frequency-band filter and the
  sort (most looked up, most common, due soonest, recently seen).
- The list draws `PAGE_SIZE` rows at a time, with Prev/Next under it. A filter,
  sort or clear starts it over at the first page. A status change keeps the
  page, held to the last one when a retire shrinks the list.
- Below the overview, four collapsible **insights** (`insights.ts` for the
  logic, `insights-view.ts` for the DOM), closed by default with a headline in
  each summary line so the popup stays compact. Like the overview they read
  the whole record and leave retired words' schedules out:
  - **Review forecast** — cards due on each of the next `FORECAST_DAYS` local
    days, overdue cards counted on today, as CSS bars.
  - **Activity** — the current streak and a calendar heatmap of the review
    log over `ACTIVITY_WEEKS`. The log starts empty for existing users, so an
    empty log is reported as such rather than drawn as months of rest days.
    A streak survives until the end of a day not yet studied.
  - **Retention** — true retention over `RETENTION_DAYS` (30) from the review
    history (`get_review_history`): the share of reviews of cards in FSRS's
    Review state that were not rated Again, beside the reader's
    `desiredRetention` setting, redrawn when it changes. First reviews and
    learning or relearning steps are left out, as in Anki's true retention;
    entries logged before the state was recorded skip same-day reviews
    instead. An empty history is reported as such, since reviews before it
    existed were never kept.
    Under it, **Optimise schedule** fits FSRS's weights to the history
    (`optimise_schedule`), offered once `countFittable` reaches
    `MIN_FIT_REVIEWS` (400) repeat reviews of cards whose history starts at
    their first review (`schedule-fit.ts`). The worker builds fsrs-rs's
    training items, has the offscreen document train them
    (`fsrs_train`, `offscreen-optimiser.ts`), scores the result and the
    weights it would replace by log loss, replayed through the scheduler the
    deck uses, and keeps the new weights only if they score lower. Training
    leaves out one card in five (`splitHoldout`) and the score is taken on
    those: scored in-sample, a fit nearly always wins, so the check could
    never turn one down. The panel shows the stored fit's before/after, says
    when a fit was not kept, and offers **Use default schedule**, which
    removes the stored weights.
  - **Known by frequency** — known words per band against `BAND_SIZES`.
    *Known* means the word's card is familiar or mastered, or the reader
    retired the word; a word buried as a leech is retired but not known.
    The rule is `isKnown` in `statistics-utils.ts`, shared with the page's
    unknown-word marks so a word counts the same way on both.
- Each row can retire a word or pin it for study, through `set_word_status`.
  The press is drawn at once and taken back if its message fails, unless the
  word was pressed again since. Study in search results does the same.
- **Search** (the field beside Sort, above the list): typing pauses 150 ms, then
  `search_words` asks the dictionary. While a query stands, `body.is-searching`
  hides the list, its filters, backup and insights, and the results show
  instead: **Your words** first, drawn as list rows with stage and controls,
  then **Dictionary**. Each row carries its readings and a short gloss. A
  result is shown in the form the record holds, else the script setting's,
  else the query's. A dictionary row's **Study this** sends `track_word` with
  `pin` — the popup's Study path, so the word is described (its rank) and
  enrolled — and the button turns to a disabled **Added to deck**:
  the write is batched in the worker, so there is no record yet to undo.
- **Retired words are left out of the list** unless the **Show retired** pill is
  pressed — the one filter that is on by default, since a retired word was taken
  out of the deck deliberately. The stage and band counts follow it, so a pill
  never promises rows the list will not show; the retired pill's own count
  always reports the whole retired set, because it says what pressing it would
  reveal. With the pill pressed, each retired row carries its own **Retired**
  badge beside the stage badge — retirement is not a stage, and the only other
  sign of it was a button inside the row's own panel. A word buried as a leech
  (`isBuriedLeech`) carries a **Leech** badge instead, since it was retired for
  being forgotten, not known.
- The **Leeches** pill beside it narrows the list to buried leeches, whether
  or not retired words are shown; its count is the whole leech set. A leech's
  row opens with its character breakdown expanded, under the "Mixed up with"
  line every row with recorded mix-ups carries.
- The **Candidates** stage pill is where words enter the deck by hand: it holds
  every word seen too rarely to have enrolled itself, ranked by the default
  "most looked up" sort, so the ones nearest the threshold are the ones offered
  first and each row's **Study this** is one click.
- **Clear Statistics** is folded away with backup and export, apart at the end
  of that panel and outlined in the danger colour, since it alone cannot be
  undone. It asks twice through the button itself. It removes the review
  history too, since that names every word reviewed; the per-day review log
  holds no words and stays for the calendar.
- **Backup and export** (`transfer-controls.ts`, folded under the filters):
  **Back up** downloads the whole record and the review history as
  versioned JSON (`backup.ts`); the history merges on restore, a review both
  hold kept once (`mergeReviewHistory`), and a backup without one restores
  none;
  **Restore** validates such a file and merges it through `mutateStatistics`
  with the backup in the sync area's place — counts, dates and schedules
  resolve as they do between the two areas, including a word's retire and
  study decisions, where the later one wins. Nothing is replaced, so an
  old file cannot wipe newer progress. A file picker closes the action popup,
  so Restore in the popup opens the page in a tab (`#restore`) instead.
  **Import from Pleco** reads a Pleco flashcard backup (`.pqb`, a SQLite
  file) with sql.js, whose module and WASM (`pleco-database.ts`) load only
  when an import starts (`#import-pleco` from the popup). `pleco-import.ts`
  takes the cards with a score row in Pleco's first score file, strips its
  `@` syllable marks, and replays each card's review digits through
  `reviewCard`, with the reader's `desiredRetention` and fitted weights
  (`Scheduling`, read by `importPleco`) as a review here would use: Pleco
  keeps only the first and last review times, so the reviews between are
  spread evenly. Its 1–6 grades are undocumented; 6, the
  commonest, is read as Good, 3–5 as Hard, 1–2 as Again. Each word is filed
  under the form the record already holds, else in the reader's `script`
  setting (`inScript` asks the dictionary which of Pleco's two forms is
  traditional; `as-written` or an unplaced card keeps Pleco's headword). A
  placed card's word held only in the other script is first moved into the
  chosen one (`moveToScript`), so re-importing after changing the setting
  converts an earlier import; a word held in both forms is left alone. Each is pinned
  — with a fresh `statusAt` where the record holds it unpinned, so the merge
  takes the pin — except a word retired here. The result merges as a
  restore does; no review history is written, since its dates are invented.
  **Anki** and **Pleco** export the deck (enrolled or scheduled, not retired)
  or every tracked word as text (`card-export.ts`). Readings and definitions
  are not in the record, so each word is looked up through `lookup_word`, a
  few at a time, with progress shown. A card has one sentence field, which
  takes the first sentence the word was met in.
- Backups validate `contexts` and still accept the single `context` string of
  older ones; a source that is not an http(s) address is refused, since the
  page renders it as a link. The format version is unchanged: an older restore
  carries fields it does not know, so it can still read a newer file.
