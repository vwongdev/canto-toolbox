// Type definitions for the extension

export type EtymologyType = 'pictophonetic' | 'ideographic' | 'pictographic';

export interface CharacterEtymology {
  character: string;
  definition?: string;
  decomposition: string;
  radical: string;
  etymologyType?: EtymologyType;
  hint?: string;
  phonetic?: string;
  semantic?: string;
  componentDefinitions?: Record<string, string>;
  /**
   * Components the dictionaries hold an entry for, added at lookup time. These
   * are the parts a breakdown can be followed into; the rest are labels.
   */
  componentsWithEntries?: string[];
  /**
   * Common characters built the same way but for one part, added at lookup
   * time — the ones a reader is likeliest to mistake this one for.
   */
  lookalikes?: Lookalike[];
}

/**
 * A character that differs from another in a single part, with the two parts
 * that tell them apart and what each means.
 */
export interface Lookalike {
  character: string;
  definition?: string;
  /** The looked-up character's part where the two differ. */
  ownPart: string;
  ownPartDefinition?: string;
  /** This character's part in the same place. */
  otherPart: string;
  otherPartDefinition?: string;
}

export type EtymologyDictionary = Record<string, CharacterEtymology>;

export interface DictionaryEntry {
  traditional: string;
  simplified: string;
  romanisation: string; // Pinyin for Mandarin, Jyutping for Cantonese
  definitions: string[];
}

export type Dictionary = Record<string, DictionaryEntry[]>;

/**
 * On-disk form of {@link Dictionary}. Each unique entry is stored once in
 * `rows`; `index` maps both the simplified and traditional forms to the row
 * (or rows) they share. A single hit is a number rather than a one-element
 * array, which is the common case. `longestFrom` gives, for each character, the
 * length in characters of the longest word a lookup can reach that starts with
 * it, so a scan need not try longer candidates.
 */
export type CompactDictionaryEntry = [
  traditional: string,
  simplified: string,
  romanisation: string,
  definitions: string[],
];

export interface CompactDictionary {
  rows: CompactDictionaryEntry[];
  index: Record<string, number | number[]>;
  longestFrom: Record<string, number>;
}

/** Word → its rank in the SUBTLEX-CH corpus, 1 being the commonest. */
export type FrequencyRanks = Record<string, number>;

export type FrequencyBand = 'core' | 'common' | 'frequent' | 'uncommon' | 'rare';

export type FlashcardRating = 'again' | 'hard' | 'good' | 'easy';
export type FlashcardStage = 'candidate' | 'new' | 'learning' | 'familiar' | 'mastered';

/**
 * Compact projection of an FSRS card. Dates are epoch milliseconds and reals
 * are rounded, because every tracked word's progress shares one storage item.
 */
export interface SrsState {
  /** Epoch ms at which the word is next due for review. */
  due: number;
  /** Days the memory is expected to last from the last review. */
  stability: number;
  difficulty: number;
  scheduledDays: number;
  learningSteps: number;
  lapses: number;
  /** FSRS `State`: 0 New, 1 Learning, 2 Review, 3 Relearning. */
  state: number;
}

export interface FlashcardProgress {
  reviews: number;
  /** Reviews answered Hard, Good or Easy, for the accuracy the stats page reports. */
  correct?: number;
  consecutiveCorrect: number;
  lastRating?: FlashcardRating;
  lastReviewed?: number;
  /** Absent until the word's first review. */
  srs?: SrsState;
}

/**
 * The page a sentence was read on — only as much of it as is safe to keep.
 * `sourceFrom` decides what that is.
 */
export interface ContextSource {
  url: string;
  title?: string;
}

/** One sentence a word was met in. */
export interface ContextSighting {
  text: string;
  /** Absent for a page not worth linking back to, or not safe to record. */
  source?: ContextSource;
  /** When it was met. */
  seen: number;
}

export interface WordStatistics {
  count: number;
  firstSeen: number;
  lastSeen: number;
  /** Review progress: the word shown, its meaning recalled. */
  flashcard?: FlashcardProgress;
  /**
   * The sentences the word was met in, oldest first, each with the page it
   * came from. The strongest memory hook available and free to capture, so it
   * is kept for recall; `word-contexts.ts` decides how many and which.
   */
  contexts?: ContextSighting[];
  /**
   * The one sentence a word was first met in, from when every tracked word
   * shared a single storage item and could afford no more. Read as the first
   * of `contexts`, and folded into them the next time the word is written.
   */
  context?: string;
  /** SUBTLEX-CH rank recorded at track time, so study order can follow it. */
  rank?: number;
  /**
   * Words the reader took this one for in review, each with how many times.
   * Kept on both words of a pair when both are tracked.
   */
  confusedWith?: Record<string, number>;
  /** Retired by the reader, or buried automatically as a leech. */
  suppressed?: boolean;
  /**
   * The card's lapse count when the reader last put the word back after it
   * was buried as a leech, so `isLeech` counts only the lapses since.
   */
  leechBase?: number;
  /** Added deliberately, so it skips the exposure gate new words wait behind. */
  pinned?: boolean;
  /**
   * Epoch ms of the last retire or study decision, undoing one included. Two
   * devices can each hold a decision about the same word, and only the time
   * says which the reader made last.
   */
  statusAt?: number;
  /**
   * Epoch ms the word was last restored from a backup. Counts as activity, so
   * a restore made after clearing the record is not dropped as part of the
   * clear — here or on the reader's other devices.
   */
  restoredAt?: number;
}

export interface Statistics {
  [word: string]: WordStatistics;
}

/** Local calendar day (`YYYY-MM-DD`) → cards answered that day. */
export type ReviewLog = Record<string, number>;

/**
 * One answered review: the word, minutes since the epoch, the FSRS grade
 * (1 Again … 4 Easy), whole days since the word's previous review (-1 for
 * its first), and its FSRS `State` before the review. Entries logged before
 * the state was recorded have only four fields.
 */
export type ReviewHistoryEntry =
  [word: string, minute: number, grade: number, elapsedDays: number, state?: number];

export type ReviewHistory = ReviewHistoryEntry[];

/** What one saved review changed, so it can be taken back. */
export interface ReviewUndo {
  /** The word's progress before the review; absent for its first. */
  before?: FlashcardProgress;
  /** The `lastReviewed` the review left, which says whether it is still the latest. */
  reviewedAt: number;
  /** When it was counted in the review log. */
  loggedAt: number;
  entry: ReviewHistoryEntry;
  /** Set when the review buried the word as a leech, with whether that dropped a pin. */
  buried?: { pinned: boolean };
}

/**
 * The review history as fsrs-browser's optimiser takes it: every item's
 * ratings and day gaps end to end, and each item's length.
 */
export interface TrainingSet {
  ratings: number[];
  deltaTs: number[];
  lengths: number[];
}

/** How a fit of the reader's FSRS weights went. */
export interface ScheduleFit {
  reviews: number;
  logLossBefore: number;
  logLossAfter: number;
  /** False when the fitted weights predicted no better, and were not kept. */
  applied: boolean;
}

export interface WordFrequency {
  /** 1 is the commonest word in the corpus. */
  rank: number;
  band: FrequencyBand;
}

export interface DefinitionResult {
  word: string;
  mandarin: {
    entries: DictionaryEntry[];
  };
  cantonese: {
    entries: DictionaryEntry[];
  };
  etymology?: CharacterEtymology[];
  /** Absent when the word is rarer than the corpus cap. */
  frequency?: WordFrequency;
  /**
   * Characters of a compound the dictionaries hold an entry for, added at
   * lookup time. These are the parts of the headword a reader can follow into;
   * a single-character word has none.
   */
  charactersWithEntries?: string[];
  /** The Mandarin words a colloquial Cantonese word stands for (冇 → 沒有), added at lookup time. */
  mandarinEquivalents?: ScriptForms[];
  /**
   * Where the matched word sits in the run looked up, in characters, end
   * exclusive. The content script keeps the popup up without another lookup
   * while the cursor stays inside it.
   */
  span?: { start: number; end: number };
}

export type ScriptForms = Pick<DictionaryEntry, 'traditional' | 'simplified'>;

/** A word or character that contains the one looked up. */
export interface ContainingForms extends ScriptForms {
  /** The form that holds the word as it was looked up; the traditional one if both do. */
  written: string;
  /** Absent for a character the dictionaries give no sense for. */
  gloss?: string;
}

/** What a word goes on to form, each list commonest first. */
export interface Containing {
  words: ContainingForms[];
  /** Characters built from a single character; empty for a longer word. */
  characters: ContainingForms[];
}

/**
 * The run of Chinese text under the cursor and the hovered index within it.
 * Segmentation needs the dictionary, which lives in the service worker, so the
 * content script sends the raw run and lets the lookup pick the word.
 */
export interface HoverSegment {
  run: string;
  offset: number;
}

/** A rectangle in the source image's own (natural) pixel coordinates. */
export interface OcrBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One recognised run of text and where it sits in the image. */
export interface OcrItem {
  text: string;
  box: OcrBox;
}

/**
 * What an image turned out to say. The boxes are natural pixels, so the
 * overlay can scale them to whatever size the page happens to render the
 * image at without re-reading it.
 */
export interface OcrResult {
  width: number;
  height: number;
  items: OcrItem[];
}

/**
 * One dictionary word found in a run of text, as UTF-16 offsets into the run
 * so the page can build a `Range` over it directly.
 */
export interface SegmentedWord {
  start: number;
  end: number;
  /**
   * The word's other script forms. A word is recorded in the script it was
   * hovered in, so a reader who learnt 學習 on one page still knows 学习 on
   * the next.
   */
  variants?: string[];
  /** A proper noun the corpus does not rank: a name to read past, not vocabulary. */
  name?: true;
}

/** A word a search found, with enough to tell it apart from the others in a list. */
export interface SearchHit {
  /** The form the query was written in; the traditional form for a query in English or romanisation. */
  word: string;
  traditional: string;
  simplified: string;
  /** Each Mandarin reading, as CC-CEDICT spells it (`hao3`). */
  pinyin: string[];
  jyutping: string[];
  gloss: string;
  rank?: number;
}

/**
 * A word on the page, and the forms of it the reader's record says they know:
 * none for an unknown word. The page keeps both lists, so it can tell what one
 * form becoming known or unknown means for the word.
 */
export interface PageWord {
  start: number;
  end: number;
  /** Its other script forms. */
  variants?: string[];
  knownAs: string[];
}

/** The reader's own decisions about a word, as opposed to what was observed. */
export interface WordStatus {
  suppressed?: boolean;
  pinned?: boolean;
}

/** Each word that has any, mapped to the words it could be taken for. */
export type Confusables = Record<string, string[]>;

/**
 * Every message the extension's contexts exchange, keyed by its `type`: the
 * fields the request carries, then the fields its success response carries.
 */
interface Protocol {
  lookup_word: [
    {
      word: string;
      segment?: HoverSegment;
      /**
       * Also report the reader's decisions about the matched word. Only the popup
       * shows them, so the pages that already hold the record do not pay for
       * reading it again.
       */
      withStatus?: boolean;
    },
    {
      definition: DefinitionResult;
      /** The reader's decisions about the matched word, when `withStatus` asked. */
      status?: WordStatus;
      /** Words the reader has mistaken this one for, most often first, when `withStatus` asked. */
      confusedWith?: string[];
    },
  ];
  /** The words and characters that contain `word`, asked for once the reader wants them. */
  lookup_containing: [{ word: string }, { containing: Containing }];
  /** The reader mistook `word` for `other` in review, or with `undo` takes that back. */
  record_confusion: [{ word: string; other: string; undo?: boolean }, object];
  track_word: [
    {
      word: string;
      /** Sentence the word was met in, recorded when the word holds no sentence like it. */
      context?: string;
      /** The page the sentence was read on, unfiltered; storage keeps only what is safe. */
      source?: ContextSource;
      /** Set when the reader asked for the word outright rather than dwelling on it. */
      pin?: boolean;
    },
    object,
  ];
  get_statistics: [object, { statistics: Statistics }];
  get_review_log: [object, { log: ReviewLog }];
  get_review_history: [object, { history: ReviewHistory }];
  /** Fit FSRS's weights to the review history, and keep them if they predict it better. */
  optimise_schedule: [object, { fit: ScheduleFit }];
  /** Run the optimiser. Handled by the offscreen document, which can start a Web Worker. */
  fsrs_train: [TrainingSet, { weights: number[] }];
  update_flashcard: [
    {
      word: string;
      rating: FlashcardRating;
      /** When the buttons were priced, so the word comes due when they said. */
      reviewedAt?: number;
    },
    {
      /** Absent when the word is not tracked, so nothing was reviewed. */
      undo?: ReviewUndo;
    },
  ];
  /** Take back a review, unless the word has been reviewed again since. */
  undo_review: [{ word: string; undo: ReviewUndo }, object];
  /** Retire a word from review, or put a retired one back. */
  set_word_status: [WordStatus & { word: string }, object];
  /**
   * The popup's Known button. Retires the word as `set_word_status` does, but
   * records a word not yet tracked so the retirement has somewhere to stick —
   * without counting it as a sighting.
   */
  mark_known: [
    {
      word: string;
      /** False puts a word retired by mistake back into review. */
      known: boolean;
      context?: string;
      source?: ContextSource;
    },
    object,
  ];
  ocr_image: [
    {
      /** An http(s) URL to fetch, or a `data:` URL when the source is page-scoped. */
      src: string;
    },
    { result: OcrResult },
  ];
  /**
   * The service worker's hop to the offscreen document. A worker cannot hold a
   * WebAssembly model across its own teardown, so the engine lives in the
   * offscreen document and the worker only forwards to it.
   */
  ocr_run: [{ src: string }, { result: OcrResult }];
  /**
   * Screenshot the visible tab. The last resort for a video frame the page will
   * not let a canvas read: a screenshot sees what was composited, so it works
   * for cross-origin media, but only at the size the frame is drawn on screen.
   */
  capture_tab: [
    object,
    {
      /** PNG data URL of the whole visible viewport, in device pixels. */
      dataUrl: string;
    },
  ];
  /**
   * The service worker's hop to the offscreen document for a dictionary
   * lookup. The parsed maps live there so a discarded worker does not throw
   * them away; the worker only forwards.
   */
  dict_lookup: [
    {
      word: string;
      segment?: HoverSegment;
      /**
       * Return whatever the maps hold, even if empty, instead of throwing.
       * Used when describing a tracked word: a missing rank is not a failed study.
       */
      allowMissing?: boolean;
    },
    { definition: DefinitionResult },
  ];
  /** The worker's hop to the offscreen document for `lookup_containing`. */
  dict_containing: [{ word: string }, { containing: Containing }];
  /**
   * The worker's hop to the offscreen document to split runs of Chinese into
   * words. Many runs travel together, so a page costs a few round trips rather
   * than one per word.
   */
  dict_segment: [
    { runs: string[] },
    {
      /** One list per run, in the order the runs were sent. */
      words: SegmentedWord[][];
    },
  ];
  /**
   * The worker's hop to the offscreen document to pair up the words a reader
   * could take for one another, as `find_confusables` asks.
   */
  dict_confusables: [{ words: string[] }, { confusables: Confusables }];
  /**
   * The flashcards page asking which of its deck's words look alike. The page
   * has no dictionary, and the pairing needs every character's parts.
   */
  find_confusables: [{ words: string[] }, { confusables: Confusables }];
  /**
   * The content script asking which words of some runs of page text the reader
   * knows. The join with the statistics record happens in the worker, so a tab
   * is sent a verdict per word rather than the reader's whole record.
   */
  segment_text: [
    { runs: string[] },
    {
      /**
       * One list per run. Names are left out, and so is any character no entry
       * covers: neither says anything about the reader's vocabulary.
       */
      words: PageWord[][];
    },
  ];
  /**
   * The stats page searching the dictionaries. `seen` is every word the record
   * holds: the page already has it, and a search that knows which words the
   * reader has met can put them first without the worker reading the record on
   * every keystroke.
   */
  search_words: [
    { query: string; seen: string[] },
    {
      /** Words the reader has met first, then the rest of the dictionary, best match first within each. */
      hits: SearchHit[];
    },
  ];
  /** The worker's hop to the offscreen document for `search_words`. */
  dict_search: [{ query: string; seen: string[] }, { hits: SearchHit[] }];
}

type MessageType = keyof Protocol;

type MessageOf<K extends MessageType> = { type: K } & Protocol[K][0];
type SuccessOf<K extends MessageType> = { success: true; type: K } & Protocol[K][1];

export type BackgroundMessage = { [K in MessageType]: MessageOf<K> }[MessageType];

export interface ErrorResponse {
  success: false;
  error: string;
  errorName?: string;
}

// Every non-error response carries a `type` that matches its request, so the
// success response for a given message is derivable from the protocol — no
// hand-written per-call validator needed.
export type SuccessResponse = { [K in MessageType]: SuccessOf<K> }[MessageType];
export type BackgroundResponse = SuccessResponse | ErrorResponse;
export type ResponseFor<M extends BackgroundMessage> = SuccessOf<M['type']>;
