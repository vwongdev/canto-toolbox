import { it, expect, vi } from 'vitest';
import { register } from '../offscreen-handler.js';
import type { BackgroundMessage, BackgroundResponse } from '../../shared/types.js';

type Listener = (
  message: BackgroundMessage,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: BackgroundResponse) => void,
) => boolean;

it('loads the dictionaries again for the lookup after a failed load', async () => {
  Object.assign(chrome.runtime, { getURL: (path: string) => path });
  let failing = true;
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (failing) throw new TypeError('Failed to fetch');
    return { json: async () => (/mandarin|cantonese/.test(path) ? { rows: [], index: {}, longestFrom: {} } : {}) };
  }));

  register();
  const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.lastCall![0] as unknown as Listener;
  const lookup = () => new Promise<BackgroundResponse>(resolve => {
    listener({ type: 'dict_lookup', word: '好', allowMissing: true }, {}, resolve);
  });

  expect((await lookup()).success).toBe(false);
  failing = false;
  expect((await lookup()).success).toBe(true);
});
