import { MAX_CONTEXT_CHARS } from '../shared/context-sentence.js';

/**
 * By script, since Cantonese is written with characters outside the basic
 * block: 㩒 and 㗎 are in Extension A, 𨋢 beyond the BMP.
 */
export const CHINESE_REGEX = /\p{Script=Han}+/gu;

const SENTENCE_BOUNDARY = /[\u3002\uff01\uff1f\uff1b\uff1a\u3001\n.!?;]/;

export interface CursorResult {
  /** The contiguous run of Chinese characters under the cursor. */
  run: string;
  /** Index of the hovered character within `run`, in whole characters. */
  runOffset: number;
  textNode: Text;
  offset: number;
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
 * The whole run of Chinese under the cursor, plus where in it the cursor sits.
 * Which word that is depends on the dictionary, so the choice is deferred to
 * the service worker — hovering the middle of 中國人 should find 中國人 rather
 * than the 國人 a forward-only scan from the cursor would give.
 */
export function findChineseRunAt(
  text: string,
  offset: number,
): { run: string; runOffset: number } | null {
  for (const match of text.matchAll(CHINESE_REGEX)) {
    const start = match.index;
    const end = start + match[0].length;

    if (offset >= start && offset < end) {
      // The caret counts UTF-16 units and the dictionary whole characters,
      // which differ after a character outside the BMP.
      return { run: match[0], runOffset: [...text.slice(start, offset)].length };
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

/**
 * The content script runs on arbitrary pages, where a caret can land in
 * another realm (a frame's document), and `instanceof Text` is false across
 * realms. `nodeType` is the check that survives that.
 */
export function getChineseWordAtCursor(document: Document, event: MouseEvent): CursorResult | null {
  const range = document.caretRangeFromPoint(event.clientX, event.clientY);
  const textNode = range?.startContainer;
  if (!range || textNode?.nodeType !== Node.TEXT_NODE || !textNode.textContent || range.startOffset < 0) {
    return null;
  }

  const offset = range.startOffset;
  const found = findChineseRunAt(textNode.textContent, offset);
  return found && { ...found, textNode: textNode as Text, offset };
}

/** Text entry, where Shift is typing rather than asking. */
export function isEditable(target: EventTarget | null): boolean {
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
export function isHoldingPopup(event: MouseEvent, document: Document): boolean {
  return event.shiftKey && event.buttons === 0 && !isEditable(document.activeElement);
}

/**
 * The nearest element that lays its text out as a block of its own. Inline
 * elements only wrap part of a line, so the lines of one paragraph can belong
 * to several of them. The body is no block: it spans the page, so the popup
 * would never leave.
 */
export function textBlockOf(node: Node): Element | null {
  const body = node.ownerDocument?.body;
  let element = node.parentElement;
  while (element && element !== body && getComputedStyle(element).display === 'inline') {
    element = element.parentElement;
  }
  return element === body ? null : element;
}

export function hasActiveSelection(): boolean {
  const selection = window.getSelection();
  return selection ? selection.toString().trim().length > 0 : false;
}
