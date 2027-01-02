// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChineseHoverPopupManager } from '../content.js';
import type { PopupClient } from '../popup-client.js';
import { popupRoot } from './popup-root.js';
import type { DefinitionResult } from '../../shared/types.js';
import { DEFAULT_SETTINGS, type Settings } from '../../shared/settings.js';

const WORD: DefinitionResult = {
  word: '学习',
  mandarin: {
    entries: [
      { traditional: '學習', simplified: '学习', romanisation: 'xue2 xi2', definitions: ['to learn'] }
    ]
  },
  cantonese: {
    entries: [
      { traditional: '學習', simplified: '学习', romanisation: 'hok6 zaap6', definitions: ['to learn'] }
    ]
  },
  charactersWithEntries: ['学'],
};

function createClient(): PopupClient {
  return {
    lookupWord: vi.fn(async () => ({ definition: WORD })),
    lookupContaining: vi.fn(async () => ({ words: [], characters: [] })),
    trackWord: vi.fn(async () => {}),
    pinWord: vi.fn(async () => {}),
    markKnown: vi.fn(async () => {}),
  };
}

describe('the popup drawn with the reader\'s settings', () => {
  let manager: ChineseHoverPopupManager;

  async function showWith(settings: Partial<Settings>): Promise<void> {
    manager.applySettings({ ...DEFAULT_SETTINGS, ...settings });

    const textNode = document.body.firstChild as Text;
    document.caretRangeFromPoint = vi.fn(() => ({
      startContainer: textNode,
      startOffset: 0,
    })) as unknown as Document['caretRangeFromPoint'];
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 10, clientY: 10, bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
  }

  const labels = () =>
    Array.from(popupRoot().querySelectorAll('.definition-label'), el => el.textContent);

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.replaceChildren(document.createTextNode('学习'));
    manager = new ChineseHoverPopupManager(document, createClient());
    manager.init();
  });

  afterEach(() => {
    manager.destroy();
    vi.useRealTimers();
  });

  it('leads with Mandarin by default', async () => {
    await showWith({});
    expect(labels()).toEqual(['Mandarin', 'Cantonese']);
  });

  it('leads with Cantonese when the reader asks for it', async () => {
    await showWith({ primaryLanguage: 'cantonese' });
    expect(labels()).toEqual(['Cantonese', 'Mandarin']);
  });

  it('heads the popup in the reader\'s script, naming the page\'s form beside it', async () => {
    await showWith({ script: 'traditional' });

    expect(popupRoot().querySelector('.popup-word')!.textContent).toBe('學習');
    expect(popupRoot().querySelector('.definition-variant')!.textContent).toBe('Simplified学习');
  });

  it('keeps the characters that have entries followable in the other script', async () => {
    await showWith({ script: 'traditional' });

    const characters = Array.from(popupRoot().querySelectorAll('.popup-word-char'));
    expect(characters.map(node => node.tagName)).toEqual(['BUTTON', 'SPAN']);
  });

  it('withholds the readings until asked for', async () => {
    await showWith({ hideRomanisation: true });

    expect(popupRoot().querySelector('.definition-pinyin')).toBeNull();
    expect(popupRoot().querySelectorAll('.romanisation-reveal')).toHaveLength(2);
  });
});
