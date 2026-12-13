/**
 * Whether the page is the action popup rather than a tab. A popup has no tab
 * of its own.
 */
export async function isActionPopup(): Promise<boolean> {
  if (!chrome.tabs?.getCurrent) return false;
  return (await chrome.tabs.getCurrent()) === undefined;
}

/** Tags the root with `popup`, so the styles can size the page for one. */
export async function markActionPopup(document: Document): Promise<void> {
  if (await isActionPopup()) document.documentElement.classList.add('popup');
}
