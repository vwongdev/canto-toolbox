import { describe, it, expect, vi } from 'vitest';
import { ensureOffscreenDocument } from '../offscreen-document.js';

describe('ensureOffscreenDocument', () => {
  it('waits for a document Chrome already lists but is still loading', async () => {
    let finishLoading: () => void = () => {};
    const contexts: unknown[] = [];
    Object.assign(chrome.runtime, {
      getContexts: vi.fn(async () => [...contexts]),
      ContextType: { OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT' },
    });
    Object.assign(chrome, {
      offscreen: {
        Reason: { WORKERS: 'WORKERS' },
        createDocument: vi.fn(() => {
          contexts.push({});
          return new Promise<void>(resolve => { finishLoading = resolve; });
        }),
      },
    });

    const first = ensureOffscreenDocument();
    await vi.waitFor(() => expect(contexts).toHaveLength(1));

    let ready = false;
    const second = ensureOffscreenDocument().then(() => { ready = true; });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(ready).toBe(false);

    finishLoading();
    await Promise.all([first, second]);
    expect(ready).toBe(true);
    expect(chrome.offscreen.createDocument).toHaveBeenCalledTimes(1);
  });
});
