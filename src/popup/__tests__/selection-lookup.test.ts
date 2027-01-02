// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChineseHoverPopupManager } from '../content.js';
import type { PopupClient } from '../popup-client.js';
import { popupRoot } from './popup-root.js';
import type { DefinitionResult } from '../../shared/types.js';

const DEFINITION: DefinitionResult = {
  word: '好字',
  mandarin: { entries: [] },
  cantonese: { entries: [] },
};

/** Longer than the pause `selectionchange` waits for. */
const SETTLE_MS = 300;

describe('selection lookup without a mouse', () => {
  let client: PopupClient;
  let manager: ChineseHoverPopupManager;

  function select(start: number, end: number): void {
    const text = document.querySelector('p')!.firstChild as Text;
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, end);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  }

  function key(
    type: 'keydown' | 'keyup',
    name: string,
    init: KeyboardEventInit = {},
    target: Element = document.body,
  ): void {
    target.dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, ...init }));
  }

  function pointerDown(pointerType: string): void {
    document.body.dispatchEvent(new PointerEvent('pointerdown', { pointerType, bubbles: true }));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    const paragraph = document.createElement('p');
    paragraph.textContent = '好字上山 abc';
    document.body.replaceChildren(paragraph);
    client = {
      lookupWord: vi.fn(async () => ({ definition: DEFINITION })),
      lookupContaining: vi.fn(async () => ({ words: [], characters: [] })),
      trackWord: vi.fn(async () => {}),
      pinWord: vi.fn(async () => {}),
      markKnown: vi.fn(async () => {}),
    };
    manager = new ChineseHoverPopupManager(document, client);
    manager.init();
  });

  afterEach(() => {
    manager.destroy();
    window.getSelection()?.removeAllRanges();
    vi.useRealTimers();
  });

  it('looks up a Shift+arrow selection once Shift is released', async () => {
    key('keydown', 'Shift');
    key('keydown', 'ArrowRight', { shiftKey: true });
    select(0, 1);
    key('keydown', 'ArrowRight', { shiftKey: true });
    select(0, 2);
    key('keyup', 'Shift');
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(client.lookupWord).toHaveBeenCalledTimes(1);
    expect(client.lookupWord).toHaveBeenCalledWith('好字', undefined);
  });

  it('looks up a caret-browsing selection after it settles', async () => {
    key('keydown', 'ArrowRight');
    select(0, 1);
    select(0, 2);
    expect(client.lookupWord).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(client.lookupWord).toHaveBeenCalledTimes(1);
    expect(client.lookupWord).toHaveBeenCalledWith('好字', undefined);
  });

  it('looks up a touch long-press selection', async () => {
    pointerDown('touch');
    select(0, 2);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(client.lookupWord).toHaveBeenCalledWith('好字', undefined);
  });

  it('leaves a mouse selection to its mouseup', async () => {
    key('keydown', 'Shift');
    pointerDown('mouse');
    select(0, 2);
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    key('keyup', 'Shift');
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(client.lookupWord).toHaveBeenCalledTimes(1);
  });

  // The page's selection outlasts a press inside the popup, whose mouseup used
  // to look it up again over the word the reader had followed.
  it('keeps the popup as it is when pressed with text still selected', async () => {
    pointerDown('mouse');
    select(0, 2);
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);

    const study = popupRoot().querySelector('.popup-study')!;
    study.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', bubbles: true, composed: true }));
    study.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, composed: true }));
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(client.lookupWord).toHaveBeenCalledTimes(1);
  });

  it('does nothing when Shift is released with nothing selected', async () => {
    key('keydown', 'Shift');
    key('keyup', 'Shift');
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(client.lookupWord).not.toHaveBeenCalled();
  });

  it('ignores a Ctrl+A select-all', async () => {
    key('keydown', 'Control');
    key('keydown', 'a', { ctrlKey: true });
    select(0, 7);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(client.lookupWord).not.toHaveBeenCalled();
  });

  it('ignores a Ctrl+Shift+End selection when Shift is released', async () => {
    key('keydown', 'Shift');
    key('keydown', 'End', { ctrlKey: true, shiftKey: true });
    select(0, 7);
    key('keyup', 'Shift', { ctrlKey: true });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(client.lookupWord).not.toHaveBeenCalled();
  });

  it('ignores a selection made inside a text field', async () => {
    const field = document.createElement('div');
    field.contentEditable = 'true';
    document.body.append(field);
    key('keydown', 'Shift', {}, field);
    key('keydown', 'Home', { shiftKey: true }, field);
    select(0, 2);
    key('keyup', 'Shift', {}, field);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(client.lookupWord).not.toHaveBeenCalled();
  });
});
