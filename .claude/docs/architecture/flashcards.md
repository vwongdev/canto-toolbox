# Flashcards Page (`src/flashcards/`)

- Spaced review driven by `src/shared/scheduler.ts` (FSRS). Every card asks
  one thing: the word is shown, and the reader recalls its meaning. A word
  carries one schedule, stored under its `flashcard` key. Stored records that
  still hold schedules or flags of the card types the deck used to have
  (production, listening, contrast, components, writing) lose them the next
  time the word is read and written back — `stored-word.ts` drops them.
- **Mix-ups on the answer**: the back lists up to five partners under "Mixed
  it up with" — words the reader has taken this one for, then lookalikes from
  `find_confusables`, which the page asks for once per session over every
  unretired word (`partnersOf`). Retired partners do not count. Pressing one
  records the mix-up and rates Again.
- `flashcards.ts` runs the session; `flashcards-view.ts` renders the screens and
  card faces and owns the element ids.
- `selectSession` (`session.ts`) takes the cards the scheduler says are due,
  lowest retrievability first (ties most overdue first), so a backlog larger
  than the session drops the cards the reader still remembers, then tops the session up with cards not yet introduced —
  ordered by corpus rank, so the commonest word met is taught first — capped at
  the reader's new-card limit within their session size (`SessionLimits`,
  from settings). Retired words are skipped. A card brought forward by a
  lookup while reading (`isPulledForward`: its `due` is earlier than
  `lastReviewed + scheduledDays`, which only `pullForward` produces) is
  ordered as if its retrievability were 0, so it leads the backlog rather
  than trailing it as a card the curve still rates as remembered. With nothing due, the empty
  screen reports when the next review lands.
- A word joins the deck only once `isEnrolled` says so — pressed **+ Study**, or
  met as many times as the reader's threshold (`MIN_COUNT` by default).
  Hovering still records every word; what it no longer
  does is spend a session slot on one. The threshold gates the *first* card a
  word is offered, so raising it never evicts a word already being reviewed.
- Only "Again" re-queues a card within the session; "Hard" is a pass, both to
  FSRS and in the "x / y correct" summary. The scheduler hears each card
  **once per session**: a requeued answer or a "Review Again" round is a drill,
  and rating it again would have FSRS recompute stability over an interval of
  roughly zero. A drill's rating buttons show no intervals, since nothing is
  rescheduled. "I know this" (or `K`) retires the word outright.
- **Progress**: the counter follows the session's cards ("Card 10 of 10 · 2 to
  relearn"), and the bar the answers: given over given plus owed, so an
  "Again" still moves it. An undone answer puts both back.
- **Finished screen**: focus goes to the heading, since the rating pressed last
  is hidden. "Next review: tomorrow, 14 cards" comes from a fresh read of the
  record made once every save has landed (`showNextReview`), and counts the
  cards whose due time reads the same. A failed save holds the line back until
  its retry lands.
- **Fuzz and retention**: the scheduler is built with `enable_fuzz`, so words
  introduced together drift onto different days, and with the reader's
  `desiredRetention` (one cached `FSRS` per value). Fuzz is seeded from the
  review time, so the page notes when it priced a card's buttons and sends
  that as `reviewedAt` with the rating: the worker reviews as of that moment,
  and the word comes due exactly when its button said. A rating sent before
  the buttons were priced is reviewed as of its arrival.
- **Fitted weights**: when the reader has fitted FSRS to their history (stats
  page, `stats.md`), `reviewCard` and `previewSchedule` take the stored
  `scheduleParameters.w`, and `schedulerFor` caches one `FSRS` per retention
  and weights. The worker reads them per rating; the page watches them and
  builds no session until they are read, so a button is never priced with
  weights the worker does not use. `retrievability` — session order,
  `mastered`, known words — still uses the default curve.
- **Leeches**: a card that lapses `LEECH_LAPSES` times buries its word (sets
  `suppressed`, the same flag as retiring it). Lapses never reset, so putting a
  buried leech back — Retired off, or Study this — records the current count
  as `leechBase` (`applyWordStatus`), and `isLeech` then counts only the
  lapses since: half the allowance again buries it, as Anki re-alerts a leech
  at half its threshold. A word with no `leechBase` is judged on its full count.
- **Failed load**: says the words could not be loaded, since the empty deck's
  message would tell a reader with words due that they have none. It still
  counts as done for the distraction gate, which must not hold a site shut.
- **Failed saves**: ratings and retirements go through `save`, keyed per word
  (`rating:` / `status:`). A write that fails is kept and counted in a
  `#save-notice` ("Couldn't save N changes.") with a Retry that resends each.
  The notice sits outside the screens so a failure on the last card shows over
  the finished one. A later write to the same key supersedes a failed one, so
  undoing a retirement whose save failed does not retry the retirement. A
  failed rating stays in `scheduled`: the retry, not a requeued drill, resends it.
- **Undoing an answer**: **Undo** (`Z`) goes back to the last card answered,
  also from the finished screen, until the reader retires a word or restarts.
  `update_flashcard` returns a `ReviewUndo` — the progress before, the log day,
  the history entry, and whether the review buried a leech — and `undo_review`
  applies it, only while that review is still the word's latest, so a repeat or
  a review given since is left alone. The page waits for the rating to land
  before undoing it, and the word's next rating repeats the undo first
  (`revocations`), so an undo that failed is never rated on top of. A mix-up
  that gave the answer is taken back with it; a drill changes the session alone.
- Definitions render via the shared `definition-section`, fetched when the
  answer is revealed and cached for the session.
- The page reads the settings before it builds a session, since they size it.
  A change made mid-session reaches the next card drawn but never resizes the
  session already chosen.
- **Which sentence a card shows** (`contextForReview`): the word's sentences
  taken in turn by the card's review count, so the answer shows a different
  sentence each session rather than the same one every time, with a link to
  its page.
- **Space and Enter** drive the review (show, rate, restart) unless the reader
  has tabbed to a control, which they then press. Focus from a click or from
  the page itself does not count: pressing a speaker button and then Space
  still rates. A held key acts once.
- **Sentence hint on the front**: a card with a sentence shows **Show
  sentence** (`S`) under the word, which swaps in the sentence with the word
  highlighted. Once used, the answer focuses Hard, and Space/Enter rate Hard,
  so prompted recall is not scored as unprompted by default; the reader can
  still press any rating, and FSRS hears only that rating. With
  `sentenceOnFront` on, every front shows its sentence outright and the
  default stays Good: that is the reader's card format, not a hint.
