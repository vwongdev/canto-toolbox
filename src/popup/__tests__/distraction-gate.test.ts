// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DistractionGate } from '../distraction-gate.js';
import { GATE_READY_MESSAGE, GATE_UNLOCKED_AT_KEY } from '../../shared/distraction-gate.js';

type StorageListener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => void;

const SETTINGS = { distractionSites: ['reddit.com'], distractionUnlockMinutes: 5 };
const NOW = 1_700_000_000_000;

describe('DistractionGate', () => {
  let listeners: StorageListener[];

  function frame(): HTMLIFrameElement | null {
    return document.querySelector('iframe');
  }

  async function start(unlockedAt?: number, host = 'www.reddit.com'): Promise<DistractionGate> {
    (chrome.storage.local.get as ReturnType<typeof vi.fn>).mockResolvedValue(
      unlockedAt === undefined ? {} : { [GATE_UNLOCKED_AT_KEY]: unlockedAt },
    );
    const gate = new DistractionGate(document, host);
    gate.init();
    gate.applySettings(SETTINGS);
    // Let the stored unlock's read land.
    await Promise.resolve();
    await Promise.resolve();
    return gate;
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    listeners = [];
    vi.mocked(chrome.storage.onChanged.addListener).mockImplementation(listener => {
      listeners.push(listener as StorageListener);
    });
    document.documentElement.innerHTML = '<head></head><body></body>';
  });

  afterEach(() => {
    vi.useRealTimers();
    document.querySelectorAll('iframe').forEach(el => el.remove());
  });

  it('covers a listed site with the flashcards page', async () => {
    await start();
    expect(frame()?.src).toBe('chrome-extension://test/src/flashcards/flashcards.html?gate=1');
  });

  it('leaves an unlisted site alone', async () => {
    await start(undefined, 'example.com');
    expect(frame()).toBeNull();
  });

  it('opens the site when a session ends, and covers it again once the minutes run out', async () => {
    await start();
    listeners.forEach(listener =>
      listener({ [GATE_UNLOCKED_AT_KEY]: { newValue: Date.now() } }, 'local'),
    );
    expect(frame()).toBeNull();

    vi.advanceTimersByTime(5 * 60_000);
    expect(frame()).not.toBeNull();
  });

  it('keeps the cover invisible and the page scrollable until the frame has cards', async () => {
    await start();
    expect(frame()?.style.getPropertyValue('opacity')).toBe('0');
    expect(document.documentElement.style.overflow).toBe('');

    window.dispatchEvent(new MessageEvent('message', {
      data: GATE_READY_MESSAGE,
      origin: 'chrome-extension://test',
      source: frame()!.contentWindow,
    }));

    expect(frame()?.style.getPropertyValue('opacity')).toBe('1');
    expect(document.documentElement.style.overflow).toBe('hidden');
  });

  it('ignores a ready message the site posts itself', async () => {
    await start();
    window.dispatchEvent(new MessageEvent('message', {
      data: GATE_READY_MESSAGE,
      origin: 'https://www.reddit.com',
      source: window,
    }));
    expect(frame()?.style.getPropertyValue('opacity')).toBe('0');
  });

  it('stays open while an earlier unlock is still running', async () => {
    await start(NOW - 60_000);
    expect(frame()).toBeNull();
  });
});
