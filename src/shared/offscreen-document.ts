/**
 * Chrome allows one offscreen document per extension and rejects a second
 * `createDocument`, so every feature that needs the host goes through here.
 * The document outlives the service worker: that is why the dictionaries and
 * the OCR model both live in it rather than in the worker's heap.
 */
import { request } from './message-manager.js';
import type { BackgroundMessage, ResponseFor } from './types.js';

const OFFSCREEN_PATH = 'src/offscreen/offscreen.html';

let creating: Promise<void> | null = null;

/**
 * Set once the document is known to be up, so a hover does not ask Chrome for
 * its contexts every time. A failed request clears it: the document may be
 * gone, and the next call checks again.
 */
let running = false;

async function hasOffscreenDocument(): Promise<boolean> {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)],
  });
  return contexts.length > 0;
}

export async function ensureOffscreenDocument(): Promise<void> {
  if (running) return;
  // Chrome lists the document from the moment it starts loading, before it can
  // answer anything, so one being created is waited for.
  if ((await hasOffscreenDocument()) && !creating) {
    running = true;
    return;
  }

  creating ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: [chrome.offscreen.Reason.WORKERS],
      justification:
        'Holds the parsed dictionaries and the WebAssembly OCR model across service worker restarts.',
    })
    .finally(() => {
      creating = null;
    });

  await creating;
  running = true;
}

/** Send a message to the offscreen document, starting it first if needed. */
export async function requestOffscreen<M extends BackgroundMessage>(message: M): Promise<ResponseFor<M>> {
  await ensureOffscreenDocument();
  try {
    return await request(message);
  } catch (error) {
    running = false;
    throw error;
  }
}
