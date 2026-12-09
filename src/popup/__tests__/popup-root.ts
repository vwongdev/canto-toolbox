/**
 * The popup is drawn in a shadow root, out of reach of `document` queries.
 * With no popup host yet, an empty fragment answers every query with nothing.
 */
export function popupRoot(): ShadowRoot | DocumentFragment {
  return document.querySelector('.chinese-hover-popup-host')?.shadowRoot ?? document.createDocumentFragment();
}
