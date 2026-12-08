const POPUP_OFFSET_PX = 15;
const VIEWPORT_MARGIN_PX = 10;

export function isPointInRect(x: number, y: number, rect: DOMRect, padding = 0): boolean {
  return x >= rect.left - padding &&
         x <= rect.right + padding &&
         y >= rect.top - padding &&
         y <= rect.bottom + padding;
}

function calculatePopupPosition(x: number, y: number, popupRect: DOMRect): { left: number; top: number } {
  // innerWidth and innerHeight count the scrollbars, which the popup would sit
  // under. A quirks-mode root reports the document's height, hence the min.
  const root = document.documentElement;
  const viewportWidth = Math.min(window.innerWidth, root.clientWidth || Infinity);
  const viewportHeight = Math.min(window.innerHeight, root.clientHeight || Infinity);

  let left = x + POPUP_OFFSET_PX;
  if (left + popupRect.width > viewportWidth) {
    left = x - popupRect.width - POPUP_OFFSET_PX;
  }

  let top = y - popupRect.height - POPUP_OFFSET_PX;
  if (top < VIEWPORT_MARGIN_PX) {
    top = y + POPUP_OFFSET_PX;
    if (top + popupRect.height > viewportHeight) {
      top = Math.max(VIEWPORT_MARGIN_PX, viewportHeight - popupRect.height - VIEWPORT_MARGIN_PX);
    }
  }

  left = Math.max(VIEWPORT_MARGIN_PX, Math.min(left, viewportWidth - popupRect.width - VIEWPORT_MARGIN_PX));
  return { left, top };
}

export function positionPopup(popup: HTMLElement, x: number, y: number): { left: number; top: number } {
  const position = calculatePopupPosition(x, y, popup.getBoundingClientRect());
  popup.style.left = `${position.left}px`;
  popup.style.top = `${position.top}px`;
  return position;
}
