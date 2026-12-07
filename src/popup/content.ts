import type {
  DefinitionResult,
  HoverSegment,
  WordStatus,
} from '../shared/types.js';
import { createElement } from '../shared/dom-element.js';
import { CHEVRON_SVG, createIcon } from '../shared/icons.js';
import { popupClient, type PopupClient } from './popup-client.js';
import popupStyles from './popup.scss?inline';
import { createEtymologySection } from '../shared/etymology-section.js';
import { createDefinitionSections, headwordFor } from '../shared/definition-section.js';
import { DEFAULT_SETTINGS, watchSettings, type DisplaySettings } from '../shared/settings.js';
import { MAX_CONTEXT_CHARS } from '../shared/context-sentence.js';
import { mediaOcrManager } from '../ocr/media-controller.js';
import { DistractionGate } from './distraction-gate.js';
import { pageCoverageManager } from './page-coverage.js';

const CHINESE_REGEX = /[\u4e00-\u9fff]+/g;

/**
 * How long the popup must stay on a word before it counts as studied. The
 * popup follows the cursor, so without a dwell the statistics record every
 * word scrolled past rather than the ones actually read.
 */
const DWELL_MS = 400;

const STUDY_LABEL = '+ Study';
const STUDY_ADDED_LABEL = 'Added';
const KNOWN_LABEL = 'Known';

const SENTENCE_BOUNDARY = /[\u3002\uff01\uff1f\uff1b\uff1a\u3001\n.!?;]/;
const SELECTION_HIDE_DELAY_MS = 200;
const SELECTION_TRACKING_DELAY_MS = 300;
const POPUP_OFFSET_PX = 15;
const SELECTION_PADDING_PX = 10;
const VIEWPORT_MARGIN_PX = 10;

/** What each pending timer is waiting to do. */
type TimerName = 'selection' | 'track';

/** A word the popup has shown, kept so the back control can restore it. */
interface ShownWord {
  word: string;
  definition: DefinitionResult;
  context?: string;
  /**
   * The reader's decisions about the word, updated in place as its buttons
   * are pressed so that stepping back to it shows what was last chosen.
   */
  status: WordStatus;
  /** Words the reader has mistaken this one for in review, most often first. */
  confusedWith?: string[];
}

interface CursorResult {
  /** The contiguous run of Chinese characters under the cursor. */
  run: string;
  /** Index of the hovered character within `run`. */
  runOffset: number;
  textNode: Text;
  offset: number;
}

export class ChineseHoverPopupManager {
  private readonly document: Document;
  private readonly client: PopupClient;
  /**
   * The pending timers, keyed by what each one is waiting to do. One record
   * rather than a field apiece, so setting and clearing a timer are the same
   * two lines whichever timer it is.
   */
  private readonly timers: Record<TimerName, ReturnType<typeof setTimeout> | null> = {
    selection: null,
    track: null,
  };
  private lastHoveredWord: string | null = null;
  private lastHoveredOffset = -1;
  private currentPopup: HTMLElement | null = null;
  /**
   * The words followed through to reach the one on screen, oldest first. A
   * fresh hover clears it; following a component pushes onto it.
   */
  private trail: ShownWord[] = [];
  private currentSelection: DOMRect | null = null;
  /**
   * Where the popup sits in page coordinates. It is positioned against the
   * viewport, so without this a scroll would leave it behind while the word it
   * describes moves off under it.
   */
  private popupAnchor: { left: number; top: number } | null = null;
  /** The cursor the popup was placed against, in page coordinates. */
  private popupCursor: { x: number; y: number } | null = null;
  /**
   * Opening the character breakdown grows the popup after it is placed, which
   * would push it past the edge of the screen unless it is placed again.
   */
  private readonly popupResizeObserver = new ResizeObserver(() => {
    if (!this.currentPopup || !this.popupCursor) return;
    this.placePopup(
      this.currentPopup,
      this.popupCursor.x - window.scrollX,
      this.popupCursor.y - window.scrollY,
    );
  });
  private isHoveringChinese = false;
  private lastHoveredElement: Node | null = null;
  /**
   * The block of text the hovered word sits in. The gaps between its lines and
   * characters are not a word, but crossing them is not leaving either, so the
   * popup is kept until the cursor leaves the block itself.
   */
  private hoveredBlock: Element | null = null;
  private mousemoveThrottle: number | null = null;
  /** The newest move seen since the frame was scheduled. */
  private pendingMouseMove: MouseEvent | null = null;
  /**
   * Bumped at the start of every lookup and when the popup is hidden, so a
   * reply for a word the cursor has left cannot paint over the current one.
   */
  private lookupGeneration = 0;
  private readonly boundMouseMove: (e: MouseEvent) => void;
  private readonly boundMouseOut: (e: MouseEvent) => void;
  private readonly boundMouseUp: (e: MouseEvent) => void;
  private readonly boundScroll: () => void;
  private readonly boundKeyDown: (e: KeyboardEvent) => void;
  /** Read afresh by every popup, so a change applies from the next word on. */
  private display: DisplaySettings = DEFAULT_SETTINGS;

  constructor(document: Document, client: PopupClient) {
    this.document = document;
    this.client = client;
    this.boundMouseMove = (e) => this.handleMouseMove(e);
    this.boundMouseOut = (e) => this.handleMouseOut(e);
    this.boundMouseUp = (e) => this.handleSelection(e);
    this.boundScroll = () => this.followScroll();
    this.boundKeyDown = (e) => this.handleKeyDown(e);
  }

  applySettings(settings: DisplaySettings): void {
    this.display = settings;
  }

  init(): void {
    this.injectStyles();
    this.document.addEventListener('mousemove', this.boundMouseMove, true);
    this.document.addEventListener('mouseout', this.boundMouseOut, true);
    this.document.addEventListener('mouseup', this.boundMouseUp, true);
    this.document.addEventListener('scroll', this.boundScroll, { passive: true });
    this.document.addEventListener('keydown', this.boundKeyDown, true);
  }

  destroy(): void {
    this.document.removeEventListener('mousemove', this.boundMouseMove, true);
    this.document.removeEventListener('mouseout', this.boundMouseOut, true);
    this.document.removeEventListener('mouseup', this.boundMouseUp, true);
    this.document.removeEventListener('scroll', this.boundScroll);
    this.document.removeEventListener('keydown', this.boundKeyDown, true);
    if (this.mousemoveThrottle !== null) {
      cancelAnimationFrame(this.mousemoveThrottle);
      this.mousemoveThrottle = null;
    }
    this.pendingMouseMove = null;
    this.hidePopup();
  }

  /**
   * Act on the move at once, then coalesce the rest of the frame into a single
   * follow-up with the newest position. A frame is the finest resolution the
   * popup can act on, so this costs one caret lookup per frame however fast
   * the pointer moves — the previous pairing of a millisecond gate with a
   * frame callback was two mechanisms doing that one job.
   */
  private handleMouseMove(event: MouseEvent): void {
    if (this.mousemoveThrottle !== null) {
      this.pendingMouseMove = event;
      return;
    }

    this.handleMouseMoveThrottled(event);

    this.mousemoveThrottle = requestAnimationFrame(() => {
      this.mousemoveThrottle = null;
      const pending = this.pendingMouseMove;
      this.pendingMouseMove = null;
      if (pending) this.handleMouseMove(pending);
    });
  }

  private handleSelection(_event: MouseEvent): void {
    const selection = window.getSelection();
    if (!selection?.toString().trim()) {
      if (this.currentSelection) {
        this.currentSelection = null;
        this.scheduleSelectionHide();
      }
      return;
    }

    const chineseWords = extractChineseWordsFromText(selection.toString().trim());
    if (chineseWords.length === 0 || selection.rangeCount === 0) {
      return;
    }

    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    this.currentSelection = rect;

    const anchorText = selection.anchorNode?.textContent;
    const context = anchorText ? extractContext(anchorText, selection.anchorOffset) : undefined;

    this.lookupAndShowWord(
      chineseWords.join(''),
      rect.left + rect.width / 2,
      rect.top - 10,
      { ...(context && { context }) },
    );
  }

  private handleMouseOut(event: MouseEvent): void {
    if (this.currentSelection) return;

    const relatedTarget = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
    if (relatedTarget?.closest('#chinese-hover-popup')) return;
    if (isHoldingPopup(event, this.document)) return;

    if (!this.isHoveringChinese && this.currentPopup && !this.currentPopup.matches(':hover')) {
      this.leave();
    }
  }

  private handleMouseMoveThrottled(event: MouseEvent): void {
    const target = event.target;
    if (!target) return;

    if (this.currentSelection) {
      this.handleSelectionTracking(event);
      return;
    }

    const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
    if (element?.closest('#chinese-hover-popup')) {
      this.isHoveringChinese = true;
      return;
    }

    if (hasActiveSelection()) return;
    // Held, the popup stays as it is while the cursor crosses the page to it.
    if (this.currentPopup && isHoldingPopup(event, this.document)) return;

    const result = canHoldText(target) ? getChineseWordAtCursor(this.document, event) : null;
    if (!result) {
      if (this.isHoveringChinese || this.currentPopup) this.leaveUnlessInBlock(event);
      return;
    }

    const { run, runOffset, textNode, offset } = result;
    this.isHoveringChinese = true;
    if (textNode !== this.lastHoveredElement) this.hoveredBlock = textBlockOf(textNode);

    // Caret offsets are whole characters, so any difference at all is a move
    // to another character.
    const characterChanged = textNode !== this.lastHoveredElement ||
                            offset !== this.lastHoveredOffset;
    this.lastHoveredElement = textNode;
    this.lastHoveredOffset = offset;

    const key = `${run}@${runOffset}`;
    if (key !== this.lastHoveredWord || characterChanged) {
      this.lastHoveredWord = key;
      this.lookupAndShowWord(run, event.clientX, event.clientY, {
        segment: { run, offset: runOffset },
        context: extractContext(textNode.textContent ?? '', offset),
      });
    }
  }

  private handleKeyDown(event: KeyboardEvent): void {
    // The page may use Escape too, so the key is not consumed.
    if (event.key === 'Escape') this.hidePopup();
  }

  private handleSelectionTracking(event: MouseEvent): void {
    const { clientX: mouseX, clientY: mouseY } = event;
    const rect = this.currentSelection!;
    const popup = this.currentPopup;

    const overSelection = isMouseOverSelection(mouseX, mouseY, rect);
    const overPopup = popup && isMouseOverPopup(mouseX, mouseY, popup);

    if (!overSelection && !overPopup) {
      this.setTimer('selection', () => {
        if (!hasActiveSelection()) {
          this.currentSelection = null;
          this.hidePopup();
        }
      }, SELECTION_TRACKING_DELAY_MS);
    } else {
      this.clearTimer('selection');
    }
  }

  private lookupAndShowWord(
    word: string,
    x: number,
    y: number,
    { segment, context, from }: {
      segment?: HoverSegment;
      context?: string;
      /** The word this one was reached from, when a component was followed. */
      from?: ShownWord;
    } = {},
  ): void {
    const generation = ++this.lookupGeneration;
    this.client.lookupWord(word, segment).then(
      ({ definition, status, confusedWith }) => {
        if (generation !== this.lookupGeneration) return;

        const matched = definition.word || word;
        if (this.currentPopup?.dataset.word === matched) {
          // Same word, new cursor position: reposition without restarting the
          // dwell, so moving across one word still counts as a single study.
          this.placePopup(this.currentPopup, x, y);
          return;
        }

        // A component keeps the word it was followed from underneath it. A word
        // reached by hovering starts its own trail instead, since the trail
        // under it leads back to text the cursor has already left.
        if (from) this.trail.push(from);
        else this.trail = [];
        this.showPopup({
          word: matched,
          definition,
          ...(context && { context }),
          status: status ?? {},
          ...(confusedWith && { confusedWith }),
        }, x, y);
        this.scheduleTracking(matched, context);
      },
      (error: unknown) => {
        if (generation !== this.lookupGeneration) return;
        console.error('[Content] Lookup failed:', error);
      },
    );
  }

  /**
   * Statistics are written only once the popup has held on a word — a lookup
   * alone is as likely to be the cursor passing over text as it is a reader
   * stopping to read it.
   */
  private scheduleTracking(word: string, context?: string): void {
    this.setTimer('track', () => {
      this.client.trackWord(word, context).catch((error: unknown) => {
        console.error('[Content] Track word failed:', error);
      });
    }, DWELL_MS);
  }

  /**
   * The two decisions a reader can make about a word from the popup. They
   * answer the same question opposite ways, so each redraws the other: a
   * Study pressed on a retired word puts it back, and Known takes a chosen
   * word out of the deck.
   *
   * Study adds the word on the spot. Dwelling is a good guess at what a reader
   * is studying, but it is only a guess: a word met once and known to matter
   * should not have to be hovered twice more to be drilled. Known is the
   * opposite — a word the reader already has should not wait for the deck to
   * find that out one review at a time. Neither is a dwell, so pressing either
   * cancels the one pending.
   */
  private createActions(shown: ShownWord): HTMLElement {
    const { word, context } = shown;
    const report = (label: string) => (error: unknown) => {
      console.error(`[Content] ${label} failed:`, error);
    };

    const study = createElement<HTMLButtonElement>({
      tag: 'button',
      className: 'popup-study',
      attributes: { type: 'button', title: 'Add this word to your flashcards' },
      listeners: {
        click: (event: Event) => {
          event.stopPropagation();
          this.clearTimer('track');
          shown.status = { pinned: true };
          render();
          this.client.pinWord(word, context).catch(report('Study word'));
        },
      },
    });

    const known = createElement<HTMLButtonElement>({
      tag: 'button',
      className: 'popup-known',
      textContent: KNOWN_LABEL,
      attributes: { type: 'button' },
      listeners: {
        click: (event: Event) => {
          event.stopPropagation();
          this.clearTimer('track');
          const retire = !shown.status.suppressed;
          shown.status = retire ? { suppressed: true } : {};
          render();
          this.client.markKnown(word, retire, context).catch(report('Mark known'));
        },
      },
    });

    const render = (): void => {
      const pinned = shown.status.pinned === true;
      study.textContent = pinned ? STUDY_ADDED_LABEL : STUDY_LABEL;
      study.disabled = pinned;

      const retired = shown.status.suppressed === true;
      known.setAttribute('aria-pressed', String(retired));
      known.title = retired
        ? 'Put this word back into review'
        : 'You know this word: retire it from review';
    };
    render();

    return createElement({ className: 'popup-actions', children: [known, study] });
  }

  private createBackButton(previous: ShownWord, x: number, y: number): HTMLElement {
    return createElement<HTMLButtonElement>({
      tag: 'button',
      className: 'popup-back',
      attributes: { type: 'button', title: `Back to ${previous.word}` },
      children: [
        createIcon(CHEVRON_SVG, { tag: 'span', className: 'popup-back-chevron' }),
        createElement({ tag: 'span', className: 'popup-back-word', textContent: previous.word }),
      ],
      listeners: {
        click: (event: Event) => {
          event.stopPropagation();
          this.goBack(x, y);
        },
      },
    });
  }

  /**
   * The headword, with each character the dictionaries hold an entry for made
   * a control of its own. A compound is read through its parts as much as a
   * character is read through its components, and the part is right there at
   * the top of the popup — so it is followed the same way, and a word of one
   * character stays a label because it leads nowhere.
   */
  private createHeadword(
    displayWord: string,
    follow: (character: string) => void,
    charactersWithEntries: string[] | undefined,
  ): HTMLElement {
    const followable = new Set(charactersWithEntries ?? []);
    if (followable.size === 0) {
      return createElement({ className: 'popup-word', textContent: displayWord, attributes: { lang: 'zh' } });
    }

    return createElement({
      className: 'popup-word',
      attributes: { lang: 'zh' },
      children: [...displayWord].map(character => {
        if (!followable.has(character)) {
          return createElement({ tag: 'span', className: 'popup-word-char', textContent: character });
        }

        return createElement<HTMLButtonElement>({
          tag: 'button',
          className: 'popup-word-char popup-word-char--link',
          textContent: character,
          attributes: { type: 'button', title: `Look up ${character}` },
          listeners: {
            click: (event: Event) => {
              event.stopPropagation();
              follow(character);
            },
          },
        });
      }),
    });
  }

  /**
   * Return to the word the one on screen was followed from. Its definition is
   * the one already shown, so stepping back costs no lookup.
   */
  private goBack(x: number, y: number): void {
    const previous = this.trail.pop();
    if (!previous) return;

    this.showPopup(previous, x, y);
  }

  private showPopup(shown: ShownWord, x: number, y: number): void {
    const { word, definition } = shown;
    const previous = this.trail[this.trail.length - 1];
    this.hidePopup();

    const popup = createElement({
      tag: 'div',
      id: 'chinese-hover-popup',
      className: 'chinese-hover-popup',
      dataset: { word },
      listeners: {
        mouseenter: () => {
          this.isHoveringChinese = true;
        },
        // Only a move onto something that is not the word dismisses the popup,
        // and the move handler already does that. A bare mouseleave also
        // arrives when the page loses the pointer entirely - switching tab or
        // window - which must not count as leaving, since the hide would land
        // before the dwell and cancel the study with it.
        mouseleave: () => {
          if (!this.isHoveringChinese) this.leave();
        }
      }
    });

    // A character or component is looked up as deliberately as a word is
    // hovered, so it goes through the same path — dwell, tracking and all —
    // with the word it was reached from left underneath it.
    const follow = (character: string): void => this.lookupAndShowWord(character, x, y, {
      from: shown,
    });

    const headword = headwordFor(definition, this.display.script) || word;

    popup.appendChild(
      createElement({
        className: 'popup-header',
        children: [
          ...(previous ? [this.createBackButton(previous, x, y)] : []),
          this.createHeadword(
            headword,
            follow,
            followableIn(headword, definition.word || word, definition.charactersWithEntries),
          ),
          this.createActions(shown),
        ],
      }),
    );

    // The reader stopped on this word to find out what it means, so the
    // readings come first and the breakdown follows, closed.
    popup.appendChild(createDefinitionSections(definition, this.display, headword));

    if (shown.confusedWith?.length) {
      popup.appendChild(this.createMixups(shown.confusedWith, follow));
    }

    if (definition.etymology?.length) {
      popup.appendChild(createEtymologySection(definition.etymology, {
        onFollowComponent: follow,
      }));
    }

    this.document.body.appendChild(popup);
    this.currentPopup = popup;
    this.placePopup(popup, x, y);
    this.popupResizeObserver.observe(popup);
  }

  /**
   * The words the reader has taken this one for in review. Meeting the word
   * again is the moment the warning is worth having, and each can be looked
   * up to compare.
   */
  private createMixups(words: string[], follow: (word: string) => void): HTMLElement {
    return createElement({
      className: 'popup-mixups',
      children: [
        createElement({ tag: 'span', className: 'popup-mixups-label', textContent: 'Mixed up with' }),
        ...words.map(word =>
          createElement({
            tag: 'button',
            className: 'popup-mixup',
            textContent: word,
            attributes: { type: 'button', lang: 'zh', title: `Look up ${word}` },
            listeners: { click: () => follow(word) },
          }),
        ),
      ],
    });
  }

  /** Place the popup and remember where that is on the page, not the screen. */
  private placePopup(popup: HTMLElement, x: number, y: number): void {
    const { left, top } = positionPopup(popup, x, y);
    this.popupAnchor = { left: left + window.scrollX, top: top + window.scrollY };
    this.popupCursor = { x: x + window.scrollX, y: y + window.scrollY };
  }

  /**
   * Carry the popup along with the text. It is placed where the word is, so
   * scrolling the word away has to take the popup with it — the alternative is
   * a definition hanging over whatever scrolled into its place.
   */
  private followScroll(): void {
    if (!this.currentPopup || !this.popupAnchor) return;

    this.currentPopup.style.left = `${this.popupAnchor.left - window.scrollX}px`;
    this.currentPopup.style.top = `${this.popupAnchor.top - window.scrollY}px`;
  }

  private hidePopup(): void {
    // A word the reader moved off before the dwell elapsed was never studied.
    this.clearTimer('track');
    this.lookupGeneration++;

    if (this.currentPopup) {
      this.popupResizeObserver.unobserve(this.currentPopup);
      this.currentPopup.remove();
      this.currentPopup = null;
      this.popupAnchor = null;
      this.popupCursor = null;
      this.lastHoveredWord = null;
      this.lastHoveredElement = null;
      this.lastHoveredOffset = -1;
    }
  }

  private clearTimer(name: TimerName): void {
    const pending = this.timers[name];
    if (pending !== null) clearTimeout(pending);
    this.timers[name] = null;
  }

  /** Replace whatever was pending for `name` with a fresh delay. */
  private setTimer(name: TimerName, run: () => void, delayMs: number): void {
    this.clearTimer(name);
    this.timers[name] = setTimeout(() => {
      this.timers[name] = null;
      run();
    }, delayMs);
  }

  private resetHoverState(): void {
    this.isHoveringChinese = false;
    this.lastHoveredElement = null;
    this.hoveredBlock = null;
    this.lastHoveredOffset = -1;
  }

  /** The cursor has left the word, so the popup and any lookup for it go. */
  private leave(): void {
    this.resetHoverState();
    this.hidePopup();
  }

  private leaveUnlessInBlock(event: MouseEvent): void {
    const block = this.currentPopup ? this.hoveredBlock?.getBoundingClientRect() : undefined;
    const inBlock = block &&
      event.clientX >= block.left && event.clientX <= block.right &&
      event.clientY >= block.top && event.clientY <= block.bottom;
    if (!inBlock) this.leave();
  }

  private scheduleSelectionHide(): void {
    this.setTimer('selection', () => {
      if (!this.currentSelection) this.hidePopup();
    }, SELECTION_HIDE_DELAY_MS);
  }

  private injectStyles(): void {
    if (this.document.getElementById('chinese-hover-styles')) return;

    const style = createElement<HTMLStyleElement>({ tag: 'style', id: 'chinese-hover-styles' });
    style.textContent = popupStyles;
    this.document.head.appendChild(style);
  }
}

export const popupManager = new ChineseHoverPopupManager(document, popupClient);

const distractionGate = new DistractionGate(document);

function start(): void {
  popupManager.init();
  distractionGate.init();
  // Content scripts can read sync storage directly, so a change on the options
  // page reaches every open tab without a round trip through the worker.
  watchSettings(settings => {
    popupManager.applySettings(settings);
    pageCoverageManager.applySettings(settings);
    distractionGate.applySettings(settings);
  });
  // Text in images and video frames becomes ordinary hoverable text, which is
  // why this starts alongside the popup rather than knowing anything about it.
  mediaOcrManager.init();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start);
} else {
  start();
}

/**
 * Replaced elements and void tags cannot hold a caret, so a hit test there is
 * wasted layout work. Unknown targets (including Text and Document) still go
 * through caretRangeFromPoint — only the elements that never contain Chinese
 * are skipped.
 */
const SKIP_HIT_TEST_TAGS = new Set([
  'IMG', 'VIDEO', 'AUDIO', 'CANVAS', 'IFRAME', 'EMBED', 'OBJECT',
  'INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'HR', 'BR', 'SCRIPT', 'STYLE',
  'NOSCRIPT', 'LINK', 'META', 'HEAD', 'HTML', 'COL', 'WBR', 'SOURCE',
  'TRACK', 'AREA', 'MAP', 'PICTURE', 'PROGRESS', 'METER',
]);

export function canHoldText(target: EventTarget | null): boolean {
  if (target instanceof Text) return true;
  if (!(target instanceof Element)) return true;
  if (target instanceof SVGElement) return false;
  return !SKIP_HIT_TEST_TAGS.has(target.tagName);
}

/**
 * The content script runs on arbitrary pages, where a caret can land in
 * another realm (a frame's document), and `instanceof Text` is false across
 * realms. `nodeType` is the check that survives that.
 */
function getTextNodeAtCursor(
  document: Document,
  event: MouseEvent,
): { textNode: Text; offset: number } | null {
  const range = document.caretRangeFromPoint(event.clientX, event.clientY);
  const container = range?.startContainer;

  if (container && container.nodeType === Node.TEXT_NODE) {
    return { textNode: container as Text, offset: range.startOffset };
  }
  return null;
}

/**
 * The whole run of Chinese under the cursor, plus where in it the cursor sits.
 * Which word that is depends on the dictionary, so the choice is deferred to
 * the service worker — hovering the middle of 中國人 should find 中國人 rather
 * than the 國人 a forward-only scan from the cursor would give.
 */
export function findChineseRunAt(
  text: string,
  offset: number,
): { run: string; runOffset: number } | null {
  CHINESE_REGEX.lastIndex = 0;
  let match;

  while ((match = CHINESE_REGEX.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;

    if (offset >= start && offset < end) {
      return { run: match[0], runOffset: offset - start };
    }

    if (start > offset) break;
  }

  return null;
}

/** The sentence around the cursor, windowed so a long one stays readable. */
export function extractContext(text: string, offset: number): string {
  let start = offset;
  while (start > 0 && !SENTENCE_BOUNDARY.test(text[start - 1]!)) start--;

  let end = offset;
  while (end < text.length && !SENTENCE_BOUNDARY.test(text[end]!)) end++;

  const sentence = text.slice(start, end).trim();
  if (sentence.length <= MAX_CONTEXT_CHARS) return sentence;

  // Centre the window on the hovered character so the word survives the trim.
  const within = offset - start;
  const from = Math.max(0, Math.min(within - MAX_CONTEXT_CHARS / 2, sentence.length - MAX_CONTEXT_CHARS));
  return sentence.slice(from, from + MAX_CONTEXT_CHARS).trim();
}

function getChineseWordAtCursor(document: Document, event: MouseEvent): CursorResult | null {
  const cursorData = getTextNodeAtCursor(document, event);
  if (!cursorData?.textNode.textContent || cursorData.offset < 0) return null;

  const found = findChineseRunAt(cursorData.textNode.textContent, cursorData.offset);
  if (!found) return null;

  return {
    run: found.run,
    runOffset: found.runOffset,
    textNode: cursorData.textNode,
    offset: cursorData.offset,
  };
}

/** Text entry, where Shift is typing rather than asking. */
function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return target instanceof HTMLInputElement ||
         target instanceof HTMLTextAreaElement ||
         target instanceof HTMLSelectElement;
}

/**
 * Shift held keeps the popup in place, so the cursor can cross other words to
 * reach it. Not while a button is down — Shift with a drag is extending a
 * selection — and not while a field has focus, where Shift is held for typing.
 */
function isHoldingPopup(event: MouseEvent, document: Document): boolean {
  return event.shiftKey && event.buttons === 0 && !isEditable(document.activeElement);
}

/**
 * The nearest element that lays its text out as a block of its own. Inline
 * elements only wrap part of a line, so the lines of one paragraph can belong
 * to several of them. The body is no block: it spans the page, so the popup
 * would never leave.
 */
function textBlockOf(node: Node): Element | null {
  const body = node.ownerDocument?.body;
  let element = node.parentElement;
  while (element && element !== body && getComputedStyle(element).display === 'inline') {
    element = element.parentElement;
  }
  return element === body ? null : element;
}

/**
 * Which characters of the headword can be followed, when the headword is drawn
 * in a script other than the one the lookup matched. The two forms of an entry
 * are the same length and line up character for character, and both scripts
 * are indexed, so a character has an entry wherever its counterpart does.
 */
function followableIn(
  headword: string,
  matched: string,
  charactersWithEntries: string[] | undefined,
): string[] | undefined {
  if (!charactersWithEntries || headword === matched) return charactersWithEntries;

  const followable = new Set(charactersWithEntries);
  const matchedCharacters = [...matched];
  return [...headword].filter((_, index) => followable.has(matchedCharacters[index] ?? ''));
}

function extractChineseWordsFromText(text: string): string[] {
  return text.match(CHINESE_REGEX) || [];
}

function isMouseOverSelection(mouseX: number, mouseY: number, rect: DOMRect): boolean {
  return mouseX >= rect.left - SELECTION_PADDING_PX &&
         mouseX <= rect.right + SELECTION_PADDING_PX &&
         mouseY >= rect.top - SELECTION_PADDING_PX &&
         mouseY <= rect.bottom + SELECTION_PADDING_PX;
}

function isMouseOverPopup(mouseX: number, mouseY: number, popup: HTMLElement): boolean {
  const rect = popup.getBoundingClientRect();
  return mouseX >= rect.left &&
         mouseX <= rect.right &&
         mouseY >= rect.top &&
         mouseY <= rect.bottom;
}

function hasActiveSelection(): boolean {
  const selection = window.getSelection();
  return selection ? selection.toString().trim().length > 0 : false;
}

function calculatePopupPosition(x: number, y: number, popupRect: DOMRect): { left: number; top: number } {
  // innerWidth and innerHeight count the scrollbars, which the popup would sit
  // under. A quirks-mode root reports the document's height, hence the min.
  const root = document.documentElement;
  const viewportWidth = Math.min(window.innerWidth, root.clientWidth || Infinity);
  const viewportHeight = Math.min(window.innerHeight, root.clientHeight || Infinity);

  let left = x + POPUP_OFFSET_PX;
  if (left + popupRect.width > viewportWidth) {
    left = x - popupRect.width - POPUP_OFFSET_PX;
  }

  let top = y - popupRect.height - POPUP_OFFSET_PX;
  if (top < VIEWPORT_MARGIN_PX) {
    top = y + POPUP_OFFSET_PX;
    if (top + popupRect.height > viewportHeight) {
      top = Math.max(VIEWPORT_MARGIN_PX, viewportHeight - popupRect.height - VIEWPORT_MARGIN_PX);
    }
  }

  left = Math.max(VIEWPORT_MARGIN_PX, Math.min(left, viewportWidth - popupRect.width - VIEWPORT_MARGIN_PX));
  return { left, top };
}

function positionPopup(popup: HTMLElement, x: number, y: number): { left: number; top: number } {
  const position = calculatePopupPosition(x, y, popup.getBoundingClientRect());
  popup.style.left = `${position.left}px`;
  popup.style.top = `${position.top}px`;
  return position;
}
