# Content Script (`src/popup/content.ts`)

- **Purpose**: Detect Chinese text under the cursor / in a selection and show a popup.
- **Key class**: `ChineseHoverPopupManager` — popup display and selection logic.
- **Responsibilities**: listen for `mousemove`/`mouseout`/`mouseup`
  (and `keyup`/`pointerdown`/`selectionchange` for keyboard and touch
  selections)
  (throttled on the animation frame alone, cancelled on `destroy()`); skip
  hit-testing replaced elements that cannot hold a caret; ignore lookup
  replies for a word the cursor has already left; detect Chinese with
  `\p{Script=Han}+`, which takes in the Cantonese characters outside the basic
  block (㩒, 𨋢); take the whole run at the caret
  (`document.caretRangeFromPoint`, with a realm-safe `nodeType` check so
  frames work) and send it with the hovered offset, in whole
  characters where the caret's is in UTF-16 units, leaving segmentation to
  the dictionary; request a lookup via `popup-client` (`request`); render
  the popup with the shared section components. The page-reading helpers
  (run under the caret, sentence context, text block, Shift-hold) live in
  `page-text.ts`, and viewport placement in `popup-position.ts`.
- **Instant show and hide**: a word is looked up the moment the cursor lands
  on it, and the popup goes the moment the cursor leaves the word's text
  block — the nearest ancestor whose `display` is not `inline`, never the
  body. Gaps inside the block (between lines, over punctuation or other
  script) keep the popup, so reading down a paragraph does not flicker it.
  The popup is positioned against the viewport, so its place on the *page* is
  kept and a document scroll moves it by hand — otherwise it would hang over
  whatever scrolled into the word's place.
- **Shift holds the popup**: while Shift is held, moves neither replace nor
  hide a popup on screen, so the cursor can cross other words to reach its
  audio or **+ Study** button. Once inside, the popup stays until the cursor
  leaves it. Shift is read from each move's `shiftKey`, so a keyup lost to a
  window switch cannot leave the popup stuck. It is ignored while a mouse
  button is down (Shift-drag extends a selection) and while a text field or
  `contenteditable` has focus, where Shift is typing.
- **Keyboard and touch selections**: a selection made without a mouse —
  Shift+arrows, caret browsing (F7), a touch long-press — ends with no
  `mouseup`, so it is looked up from `selectionchange` once the selection
  pauses (`SELECTION_LOOKUP_DELAY_MS`), and at once when Shift is released.
  `selectionchange`, and the Shift release, are acted on only after a caret
  key (arrows, Home/End, Page Up/Down) or a touch `pointerdown`. Any other
  key turns it off, as do Ctrl/Cmd with a caret key and any key in a text
  field or `contenteditable`: Ctrl+A or Ctrl+Shift+End would look up the
  whole page, and a field's selection is editing. A mouse `pointerdown` turns
  it off too, so a mouse selection keeps its single lookup on `mouseup`. A selection already on screen is not
  looked up again, so a Shift-click followed by releasing Shift costs one
  lookup. Releasing Shift with nothing selected does nothing, which leaves
  Shift-hold alone.
- **Presses inside the popup** leave the page's selection standing, so a
  `mouseup` whose press began in the popup is not a selection. Looking the
  selection up again replaced a word followed from it.
- **One lookup per word**: a segmented lookup's reply carries the matched
  word's `span` in its run. While the cursor stays on a character inside it,
  the popup is moved to the cursor without another lookup, which would make
  the round trip through the worker and the offscreen document for the same
  answer. Moving within the span also bumps the lookup generation, so a reply
  still out for a character outside it cannot replace the word.
- **Escape closes it**, cancelling any pending lookup and the dwell with it —
  a word dismissed was not studied. The key is not consumed, since the page
  may use Escape too.
- **Study signal**: showing a popup is not studying. After `DWELL_MS` with the
  popup still on the same word, the script sends `track_word` — once per word,
  along with `extractContext`'s snippet of the sentence it was met in and the
  page's `location.href` and `document.title` (added by `popup-client.ts`, and
  sent whole — the write path decides what of them is kept). The popup's
  **+ Study** button sends the same message at once, with `pin` set.
- **Known**: beside **+ Study**, a toggle that sends `mark_known` — the same
  retirement `set_word_status` makes (`suppressed`, progress kept, the pin
  cleared), but it records a word not yet tracked so the retirement has an
  entry to stick to, and it is not a sighting: the count is untouched and the
  pending dwell is cancelled. The lookup is sent with `withStatus`, so the reply
  carries the word's `status` and the button shows as pressed on a word
  already retired; pressing it again puts the word back. The two buttons
  redraw each other, since each decision clears the other.
- **Failed presses**: Study and Known are drawn at once and taken back if the
  message fails. The worker replies once the batch is written, so a storage
  write that fails takes the press back too.
- **Failed lookups**: a character with no entry fails its lookup, which closes
  the popup of the word the cursor left. A component that fails keeps the word
  it was followed from.
- **What un-retires a word**: only a decision — Known pressed again, **+
  Study**, or the stats and flashcard pages' own controls. A dwell is a
  sighting, so it never undoes a Known pressed a moment earlier.
- **A dwell on a word in review brings it forward**: when the word's card is
  in FSRS's Review state and not yet due, the write sets its `due` to now
  (`pullForward`, in `popup-storage.ts`). No rating reaches FSRS — a hover is
  not a graded answer — so the next session's answer reschedules it. Learning
  and Relearning cards are left alone; they come due within days anyway.
- **Following a component**: a chip in the character breakdown whose glyph the
  dictionaries hold an entry for is a button, and pressing it puts that entry
  in the popup with a back control to the word it came from. The trail is the
  popup's alone — a fresh hover starts a new one — and the definitions on it
  are the ones already fetched, so stepping back costs no lookup. Only the
  popup passes `onFollowComponent`; the stats and flashcard surfaces render the
  same breakdown with its chips as labels.
- **Lookalikes and mix-ups**: each character of the breakdown lists up to four
  lookalikes with the part that differs ("日 sun not 氵 water"), and each
  follows like a component. Under the senses, the words the reader mixed this
  one up with in review are listed and follow the same way.
- **Words and characters with this one**: a second dropdown under the
  breakdown, **Used in**, closed like it, lists the words and characters that
  contain this one, drawn in the script the headword leads with. They are asked
  for when it is first opened (`lookupContaining`), so the dropdown is always
  there and says "None" when it turns out empty. A failed request is made again
  on the next opening. Each follows like a component.
  The stats and flashcard surfaces do not show them.
- **Following a character**: the headword itself splits the same way. Each
  character of a compound the dictionaries hold an entry for
  (`charactersWithEntries`, added by the lookup) is a button in the popup's
  heading and joins the same trail — a compound is read through its parts as
  much as a character is read through its components. A single-character word
  stays a plain heading, since it leads nowhere.
- **Shadow root**: the popup is drawn in an open shadow root on a
  `.chinese-hover-popup-host` element in the body, with `popup.scss` as a
  `<style>` inside it. Host pages style their own buttons and text, and those
  rules reached the popup when it sat in the page DOM. `:host { all: initial
  !important }` stops inherited properties and rules aimed at the host itself.
  Page events from inside the popup arrive retargeted to the host, so
  `isInPopup` accepts the host or any node of the shadow tree. Unit tests
  reach popup elements through `popupRoot()` in `src/popup/__tests__/`;
  Playwright locators pierce the open root unaided.
