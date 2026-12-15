# Background

## Service Worker (`src/service-worker.ts`)

- **Purpose**: MV3 background entry point. It does not contain handler logic
  itself — it imports each feature's `background-handler.ts` and calls their
  `register()` to attach `chrome.runtime.onMessage` listeners.

## Background Handlers (`*/background-handler.ts`)

- Each handler registers through `registerHandlers()`
  (`src/shared/message-router.ts`), which owns the parts every listener would
  otherwise repeat: the async response channel (`return true`), passing an
  unrecognised message through (`return false`) so another feature's listener
  can answer it, and turning a thrown error into an `ErrorResponse`.
- A new message is one entry in `Protocol` (`src/shared/types.ts`): its
  request fields and its success-response fields. `BackgroundMessage`,
  `BackgroundResponse` and `ResponseFor` are derived from it, so `request()`
  and `registerHandlers()` are typed for the new message with no other edit.
- Fitting FSRS weights (`optimise_schedule`) is forwarded as `fsrs_train`:
  the service worker cannot start a Web Worker, and the optimiser blocks on
  threads, which only a worker may. `src/stats/offscreen-optimiser.ts`
  starts one per fit and terminates it after.
- Lookups, segmentation, search and confusables are forwarded to the
  offscreen document, which holds the parsed maps. The worker adds what only
  the record knows: a `withStatus` lookup (the popup's alone — the pages
  already hold the record) reads the word's `status` and `confusedWith` once
  the dictionary hop has named the match. It reads only the matched word's
  and its lookalikes' items (`StatisticsStore.readWords`), so a hover costs
  the same however large the record grows; a failed read costs the reply its
  status, not its definition. A tracked word records its corpus rank, since
  the pages that build sessions cannot look it up. `search_words` carries the
  record's words from the page, so the worker reads no record per keystroke.
- Message passing is plain functions, not a class. The typed send helper is
  `request()` in `src/shared/message-manager.ts`, which resolves with the
  success response or rejects with its error; each feature has a thin
  `*-client.ts` object over it whose methods resolve with the payload.
