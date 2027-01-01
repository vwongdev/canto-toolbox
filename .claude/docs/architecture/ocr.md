# Media OCR (`src/ocr/`)

- **Purpose**: make Chinese baked into a picture — an image, or the frame a
  video is paused on — readable by everything that already reads Chinese on
  the page. It is a text *source*, not a second lookup path: `overlay.ts` turns
  recognised boxes into transparent, positioned text nodes, and from there the
  content script's own `caretRangeFromPoint` handling finds them exactly as it
  finds text the page wrote itself. `ChineseHoverPopupManager`, `dictionary/`,
  `stats/` and `flashcards/` do not know pictures exist; the one wire between
  the two is `content.ts` starting `mediaOcrManager` alongside `popupManager`,
  since both run in the content script and one entry point has to bootstrap
  the other.
- **Trigger**: `media-controller.ts` shows a badge on hovering an image or
  video at least `MIN_MEDIA_SIDE_PX` on both sides; clicking it reads it. The
  model loads on the first click, never on page load. A video is only offered
  **while paused** — a frame the reader is still watching is one they have
  already left, and the badge would fight the player's own controls for the
  same corner. What is on offer is reconsidered on `play` and `pause` as well
  as on hover, since every way a reader pauses (space, `k`, a click on the
  picture) leaves the cursor where it was and fires no pointer event.
- **Following playback**: once a frame is read, `play` clears the overlay (text
  read off one frame is wrong for every frame after it) while `pause` and
  `seeked` read the new frame, so stepping between subtitles needs no further
  clicks. A pause on the frame already read is ignored, and so is a reply for a
  frame since sought past. A new frame that cannot be read clears the old
  frame's text and offers the badge again.
- **A picture that changes**: manga readers and carousels turn the page by
  giving the same `<img>` a new address. On its `load`, text read off the old
  one is dropped and the badge offered again. `contentKey` compares `src` and
  `srcset`, leaving out `currentSrc`: the browser moves that between sizes of
  one image. A read whose picture changed before it finished is discarded, and
  its outcome only reaches the badge while that is still on the same picture.
- **Capturing a frame** (`capture.ts`): drawing the element is tried first —
  free, no permission, and it yields the video's own resolution. On a 1080p
  stream in an 822px-wide player that is over twice the linear resolution a
  screenshot of the tab would give, which is most of the difference between
  reading subtitles and guessing at them. Media-Source video (what every
  streaming player uses, YouTube included) is fed by the page itself and so is
  *not* tainted, which is why this works where re-fetching a URL cannot. Only a
  `SecurityError` falls back to `chrome.tabs.captureVisibleTab`, which sees
  composited pixels and is blind to nothing but DRM; the crop back to the
  video's rect derives its scale from the screenshot rather than trusting
  `devicePixelRatio`, which lies on a zoomed page. The frame is encoded as JPEG
  at 0.92, since encoding blocks the page being read: over 20 synthetic 1080p
  frames of text it misread 1 character in 1,420 more than PNG, in 12 ms
  against 31 ms and a sixth of the bytes. WebP took over 200 ms.
- Note that **captions a site renders as DOM text need none of this** — the
  popup already reads them. YouTube's own captions are `<span>` text nodes, so
  OCR is only for subtitles burned into the picture.
- **Where it runs**: the shared offscreen document (`src/offscreen/offscreen.html`).
  The service worker has no DOM and is torn down on idle, which would discard
  the loaded weights between one image and the next; `requestOffscreen()`
  (`src/shared/offscreen-document.ts`) starts the document if needed and
  forwards. Once the document is seen, the worker stops asking Chrome for its
  contexts on every request; a failed request clears that, so the next one
  checks again. `src/ocr/offscreen.ts` serialises requests behind one queue — a
  single inference session cannot usefully be contended for — and caches
  results by image URL in a `BoundedMap`. Inference runs in onnxruntime's
  proxy worker on up to four threads (half the cores), which the document's
  cross-origin isolation allows: on the document's own thread it held up
  every dictionary lookup for the whole read. On a 1200×1700 panel of 14
  lines, that took a warm read from ~650 ms to ~250 ms, and the longest
  lookup during one from ~690 ms to ~100 ms. A `data:` source is never cached: the
  key would be the whole picture, megabytes of string per entry, and a hit
  would need byte-identical pixels twice, which a video frame never produces.
  The engine module is dynamically
  imported on the first `ocr_run`, so hosting dictionaries in the same
  document does not load the model on hover.
- **Engine**: `engine.ts` runs PP-OCRv6 tiny through `ppu-paddle-ocr/web` over
  `onnxruntime-web`. Models and the runtime are fetched from
  `chrome.runtime.getURL('ocr/…')`, so no network access is involved. It must
  *overwrite* `ort.env.wasm.wasmPaths` rather than fill it in, since the
  library points it at a CDN from its own module body. The image is decoded
  once, into a canvas that gives its size and goes to `recognize` with
  `noCache`: the library's cache keys a canvas on a few thousand sampled bytes,
  so two frames differing only in their subtitle could share a result.
- **Placement**: `overlay.ts` puts the *i*th character in the *i*th slot of its
  box rather than reproducing the image's typography — that is what the caret
  needs. For Chinese it is exact, since every glyph is full width. Overlays
  live in the body and are positioned in page coordinates, so an ancestor's
  `overflow` or stacking context cannot clip them, and they are re-laid from
  the held result when a responsive page redraws the image at a new size.
- The badge carries no text. A label legible enough to mean "read this" would
  have to be Chinese, and Chinese on the page is something the popup looks up.
