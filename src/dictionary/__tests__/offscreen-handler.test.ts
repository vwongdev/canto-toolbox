import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../dictionary.js', () => ({
  findContaining: vi.fn(),
  initDictionaries: vi.fn(() => Promise.resolve()),
  lookupWordAt: vi.fn(),
  lookupWordInDictionaries: vi.fn(),
  searchDictionary: vi.fn(),
  segmentRun: vi.fn(),
}));

import { register } from '../offscreen-handler.js';
import {
  findContaining,
  initDictionaries,
  lookupWordAt,
  lookupWordInDictionaries,
  searchDictionary,
  segmentRun,
} from '../dictionary.js';
import type { BackgroundMessage, BackgroundResponse, DefinitionResult } from '../../shared/types.js';

type Listener = (
  message: BackgroundMessage,
  sender: chrome.runtime.MessageSender,
  sendResponse: (r: BackgroundResponse) => void,
) => boolean;

const DEFINITION: DefinitionResult = {
  word: '好',
  mandarin: { entries: [] },
  cantonese: { entries: [] },
};

function registerAndGetListener(): Listener {
  register();
  const calls = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls;
  return calls[calls.length - 1]![0] as unknown as Listener;
}

describe('dictionary offscreen-handler register()', () => {
  beforeEach(() => {
    vi.mocked(chrome.runtime.onMessage.addListener).mockClear();
    vi.mocked(initDictionaries).mockResolvedValue(undefined);
    vi.mocked(lookupWordAt).mockReset();
    vi.mocked(lookupWordInDictionaries).mockReset();
    vi.mocked(lookupWordInDictionaries).mockReturnValue(DEFINITION);
  });

  it('answers a dict_lookup message', async () => {
    vi.mocked(lookupWordAt).mockReturnValue(DEFINITION);
    const listener = registerAndGetListener();
    const sendResponse = vi.fn();

    const keptOpen = listener({ type: 'dict_lookup', word: '好' }, {}, sendResponse);
    expect(keptOpen).toBe(true);

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse).toHaveBeenCalledWith({
      success: true,
      type: 'dict_lookup',
      definition: DEFINITION,
    });
    expect(lookupWordAt).toHaveBeenCalledWith('好', undefined);
  });

  it('answers a dict_containing message', async () => {
    const containing = { words: [{ traditional: '好人', simplified: '好人', written: '好人' }], characters: [] };
    vi.mocked(findContaining).mockReturnValue(containing);
    const listener = registerAndGetListener();
    const sendResponse = vi.fn();

    listener({ type: 'dict_containing', word: '好' }, {}, sendResponse);

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(findContaining).toHaveBeenCalledWith('好');
    expect(sendResponse).toHaveBeenCalledWith({ success: true, type: 'dict_containing', containing });
  });

  it('segments from the hovered run when one is supplied', async () => {
    vi.mocked(lookupWordAt).mockReturnValue(DEFINITION);
    const listener = registerAndGetListener();
    const sendResponse = vi.fn();

    listener(
      { type: 'dict_lookup', word: '中國人', segment: { run: '中國人', offset: 1 } },
      {},
      sendResponse,
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(lookupWordAt).toHaveBeenCalledWith('中國人', 1);
  });

  it('returns an empty definition when missing is allowed', async () => {
    vi.mocked(lookupWordInDictionaries).mockReturnValue(DEFINITION);
    const listener = registerAndGetListener();
    const sendResponse = vi.fn();

    listener({ type: 'dict_lookup', word: '好', allowMissing: true }, {}, sendResponse);

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(lookupWordInDictionaries).toHaveBeenCalledWith('好');
    expect(lookupWordAt).not.toHaveBeenCalled();
  });

  it('reports an error response when lookup throws', async () => {
    vi.mocked(lookupWordAt).mockImplementation(() => {
      throw new Error('boom');
    });
    const listener = registerAndGetListener();
    const sendResponse = vi.fn();

    listener({ type: 'dict_lookup', word: '好' }, {}, sendResponse);

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse).toHaveBeenCalledWith({
      success: false,
      error: 'boom',
      errorName: 'Error',
    });
  });

  it('segments every run of a dict_segment in one reply', async () => {
    vi.mocked(segmentRun).mockImplementation(run => [{ start: 0, end: run.length }]);
    const listener = registerAndGetListener();
    const sendResponse = vi.fn();

    listener({ type: 'dict_segment', runs: ['我', '學習'] }, {}, sendResponse);

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse).toHaveBeenCalledWith({
      success: true,
      type: 'dict_segment',
      words: [[{ start: 0, end: 1 }], [{ start: 0, end: 2 }]],
    });
  });

  it('answers a dict_search with the words the reader has met passed through', async () => {
    const hits = [{ word: '好', traditional: '好', simplified: '好', pinyin: ['hao3'], jyutping: ['hou2'], gloss: 'good' }];
    vi.mocked(searchDictionary).mockReturnValue(hits);
    const listener = registerAndGetListener();
    const sendResponse = vi.fn();

    listener({ type: 'dict_search', query: 'good', seen: ['好'] }, {}, sendResponse);

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(searchDictionary).toHaveBeenCalledWith('good', ['好']);
    expect(sendResponse).toHaveBeenCalledWith({ success: true, type: 'dict_search', hits });
  });

  it('reports a load failure when dictionary init rejects', async () => {
    vi.mocked(initDictionaries).mockRejectedValue(new Error('no data'));
    const listener = registerAndGetListener();
    const sendResponse = vi.fn();

    listener({ type: 'dict_lookup', word: '好' }, {}, sendResponse);

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse).toHaveBeenCalledWith({
      success: false,
      error: 'Dictionary failed to load',
      errorName: 'Error',
    });
  });
});
