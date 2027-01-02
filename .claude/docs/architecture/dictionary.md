# Dictionary (`src/dictionary/dictionary.ts`)

- **Purpose**: Load and search the dictionaries.
- **Where it runs**: the offscreen document (`src/offscreen/`), via
  `offscreen-handler.ts`. The service worker is torn down on idle, which would
  discard the parsed maps between one hover and the next; Chrome allows only
  one offscreen document, so dictionaries share the host already used for OCR.
  The worker's `lookup_word` handler starts that document (if needed) and
  forwards. The OCR engine is imported only when an image is read, so a hover
  does not pay for the model.
- **Loading**: `initDictionaries()` lazily `fetch`es
  `chrome.runtime.getURL('data/{mandarin,cantonese,etymology,frequency}.json')`
  (the JSON is packaged under `public/data/`, **not** statically
  imported/bundled, and not web-accessible: only the offscreen document, an
  extension page, reads it) and parses it **once**. Mandarin and Cantonese arrive as a
  compact `rows`+`index` form so each unique entry is stored once; both script
  forms share a row. `longestFrom` gives the longest word starting with each
  character, so a scan tries no candidate longer than one that could exist; it
  is built with the data, since deriving it on load took ~100 ms. Etymology and
  frequency stay keyed maps.
- **Lookup**: after the one-time async load, `lookupWordAt` is synchronous —
  the longest word covering the given offset (0 by default), over up to
  `MAX_WORD_LENGTH` (the longest entry in Chinese characters alone),
  Cantonese-marker filtering, and
  `lookupEtymology` for character breakdown.
- **Cantonese senses in CC-CEDICT**: the Mandarin column drops senses marked
  `(Cantonese)` and the dictionaries' equivalent notes ("Mandarin equivalent:
  在[zai4]", "Cantonese particle equivalent to 了[le5]"). When that leaves the
  word with no senses in either column — CC-Canto gives none for 喺 or 屋企 —
  the Mandarin senses stay, less any sense that is only the equivalent note,
  so the word can still be looked up.
- **Enrichment**: the longest-match scan tries a candidate per length and start
  offset and throws away all but one, so the parts not needed to judge a
  candidate — the character breakdown and the corpus rank — are added by
  `enrich` to the winner alone. `lookupEtymology` memoises into a capped cache,
  since the same characters recur as the cursor moves. The breakdown also
  carries `componentsWithEntries` — the parts that are words in their own right —
  because only the document holding the maps can say which components are
  worth following. `charactersWithEntries` says the same of a compound's own
  characters, for the same reason. `mandarinEquivalents` is the Mandarin word
  either dictionary names for a colloquial Cantonese one (冇 → 沒有), read
  from the raw senses before filtering and resolved through CC-CEDICT to both
  script forms, since CC-Canto names only the simplified.
- **Lookalikes** (`lookalikes.ts`): the breakdown also carries `lookalikes` —
  common characters laid out the same way that differ in exactly one part,
  each with the two parts that tell them apart. The index is built on first
  use (~20 ms) by blanking each part of every ranked character's decomposition
  in turn: characters sharing the blanked key are one family. A family of more
  than `MAX_FAMILY_SIZE` shares little beyond a radical (氵 heads hundreds) and
  is dropped; smaller families lead. A character's own other-script form is
  never its lookalike, and a script-specific character keeps only lookalikes
  in its own script. Characters the decomposition cannot tell apart (己 已 巳,
  whose parts are unknown) have none.
- **Containing words and characters** (`containing.ts`): the reverse of the
  breakdown. `findContaining` returns `words` (學 → 學校) and, for a single
  character, `characters` (青 → 請), commonest first. It answers a message of
  its own (`lookup_containing`, forwarded as `dict_containing`), sent only when
  the reader opens the popup's **Used in** section: scanning both dictionaries'
  rows and every breakdown takes up to ~60 ms for a common character, which
  would hold up every hover on the one thread, and an index would
  slow the first hover. Each carries a `gloss` for its chip. Unranked words follow the ranked ones, as most
  Cantonese words (喺度) have no rank; unranked characters are dropped. Each
  result names its `written` form, the one holding the word looked up, so the
  popup can keep to the page's script. Where both forms hold it, as with 青,
  nothing says which script the page uses and `written` is the traditional.
  Components match as written: 人 does not find the 亻 characters.
- **Confusables**: `findConfusables` pairs a list of words through their
  characters' lookalikes, for the mix-ups a flashcard answer lists
  (`dict_confusables`).
- **Segmentation**: `segmentRun` walks a run left to right taking the longest
  word from each point — `lookupWordAt`'s scan from offset 0, repeated — and steps over a
  character no entry starts with. It checks the index before decoding a row and
  enriches nothing, so it leaves the hover path untouched. Each word carries
  its other script forms and whether it is an unranked proper noun.
  `dict_segment` answers many runs per message.
- **Search** (`search.ts`, through `searchDictionary`, `dict_search`): a
  query holding a Chinese character matches headwords (exact, then prefix,
  then contains); any other query is tried as English and as pinyin or
  Jyutping at once, since "he" and "man" are both. Romanisation matches with
  or without tones and spaces, ü folded to `u`; pinyin with tone marks matches
  as if it had none. English matches a whole
  synonym (`;`-separated, a leading "to"/"a"/"the" dropped), then a prefix,
  then whole words anywhere. Within a tier, ranked words beat unranked ones,
  then a match on the word's first sense beats a later one (吃 before 用 for
  "eat"), then corpus rank. The words the page says the reader has met lead,
  capped separately from the rest. A word is found only if either dictionary
  defines it — 你好's CC-Canto row has no English, but `nei5 hou2` still
  finds it — and only up to `MAX_WORD_LENGTH`, since a longer word can never
  be looked up as itself. The per-row text is built on the first
  search (~200 ms); later ones scan it in ~15 ms.
