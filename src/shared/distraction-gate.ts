/**
 * Sites the reader asked to be held at until they review. The content script
 * lays the flashcards page over a listed site; finishing that session records
 * when it ended, and the site stays open for the reader's chosen minutes.
 *
 * The unlock lives in local storage: it is about this browser's tabs, and a
 * session finished on one machine should not open a site on another.
 */

export const GATE_UNLOCKED_AT_KEY = 'distractionUnlockedAt';

/** The query flag that tells the flashcards page it is standing in front of a site. */
export const GATE_QUERY_FLAG = 'gate';

/**
 * Posted by the framed flashcards page once it has cards to show. Until then
 * the cover stays invisible, so a deck with nothing due opens the site again
 * without the cover ever being seen.
 */
export const GATE_READY_MESSAGE = 'canto-toolbox:gate-ready';

/** `https://www.Reddit.com/r/x` and `reddit.com` both name `reddit.com`. */
export function normaliseSite(entry: string): string {
  return entry
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/[/?#:].*$/, '')
    .replace(/^www\./, '')
    .replace(/\.$/, '');
}

/** A listed site covers its subdomains: `reddit.com` holds `old.reddit.com`. */
export function isDistractionSite(hostname: string, sites: readonly string[]): boolean {
  const host = normaliseSite(hostname);
  return sites.some(site => site !== '' && (host === site || host.endsWith(`.${site}`)));
}

export function unlockedUntil(unlockedAt: number | undefined, minutes: number): number {
  return unlockedAt === undefined ? 0 : unlockedAt + minutes * 60_000;
}

export async function readUnlockedAt(): Promise<number | undefined> {
  const value = (await chrome.storage.local.get([GATE_UNLOCKED_AT_KEY]))[GATE_UNLOCKED_AT_KEY];
  return typeof value === 'number' ? value : undefined;
}

export async function recordUnlock(now = Date.now()): Promise<void> {
  await chrome.storage.local.set({ [GATE_UNLOCKED_AT_KEY]: now });
}
