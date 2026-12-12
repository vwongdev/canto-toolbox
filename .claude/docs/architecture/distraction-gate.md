# Distraction Gate (`src/popup/distraction-gate.ts`, `src/shared/distraction-gate.ts`)

- **What it does**: a site listed in `distractionSites` is covered by a
  flashcard session the moment the content script has read the settings and
  the last unlock. Finishing the session — or opening it with nothing to
  review — opens the site for `distractionUnlockMinutes`, after which an open
  tab is covered again.
- **The review is framed, not ported**: the overlay is an `<iframe>` of
  `flashcards.html?gate=1`, so every card, shortcut and grade is the
  flashcards page's own, and the site's scripts cannot reach into it. That is
  why `src/flashcards/flashcards.html` is a `web_accessible_resource`.
- **How the frame says it is done**: `FlashcardManager` takes an
  `onSessionDone` callback, called on the finished screen and on both empty
  states. With `?gate=1` the page passes `recordUnlock`, which writes
  `GATE_UNLOCKED_AT_KEY` to `chrome.storage.local`; every gated tab hears it
  through `storage.onChanged` and drops its overlay. No message passes through
  the worker. The frame also hides the stats links (`.gated`), since the stats
  page is not web-accessible and would fail to load inside it.
- **Why local**: an unlock is about this browser's tabs; a session finished on
  one machine should not open a site on another.
- **Matching**: `normaliseSite` reduces a pasted address to its host, without
  `www.`; a listed host covers its subdomains (`reddit.com` holds
  `old.reddit.com`, not `notreddit.com`). The settings store the normalised
  hosts, so the options page shows what will be matched.
- **Invisible until there are cards**: the frame goes in at opacity 0, already
  taking clicks, and the page keeps its scrollbar. Once the session has cards,
  before the lookalikes it waits on are found, the frame posts
  `GATE_READY_MESSAGE` to the page; only then does the cover show and the
  scroll lock apply. A deck with nothing due unlocks without the cover ever
  being seen, which matters because every expired unlock covers the tab again.
  The message is believed only from the extension's origin and the gate's own
  frame, so the site's scripts cannot fake it.
- **Known limits**: the content script runs at `document_idle`, so the site
  shows briefly before the overlay lands, and stays visible but unclickable
  while the frame reads the statistics; media on the page keeps playing
  behind it.
