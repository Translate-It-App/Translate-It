import { INPUT_TYPES } from '@/shared/constants/detection.js';
import { UI_HOST_IDS } from '@/shared/constants/ui.js';

export function getDeepActiveElement(root = document) {
  let activeElement = root.activeElement;
  while (activeElement?.shadowRoot?.activeElement) {
    activeElement = activeElement.shadowRoot.activeElement;
  }
  return activeElement;
}

export function getEventOrigin(event, composedPath = null) {
  const path = composedPath || (typeof event?.composedPath === 'function' ? event.composedPath() : null);
  return path?.[0] || event?.target || null;
}

export function getOpenShadowRoots(event) {
  if (typeof event?.composedPath !== 'function') return [];
  try {
    return [...new Set(event.composedPath().filter((node) => node?.host && node.mode === 'open'))];
  } catch {
    return [];
  }
}

export function isExtensionShadowUiEvent(event, origin) {
  if (!origin || origin === event?.target || typeof event?.composedPath !== 'function') return false;
  try {
    return event.composedPath().some((node) =>
      node?.id === UI_HOST_IDS.MAIN || node?.id === UI_HOST_IDS.IFRAME);
  } catch {
    return false;
  }
}

function isDirectTextField(element) {
  if (!element || element.nodeType !== 1) return false;
  if (element.tagName === 'INPUT') return INPUT_TYPES.ALL_TEXT_FIELDS.includes((element.type || '').toLowerCase());
  if (element.tagName === 'TEXTAREA') return true;
  const attribute = element.getAttribute('contenteditable');
  const contentEditable = (attribute ?? element.contentEditable ?? '').toLowerCase();
  return (attribute !== null && (contentEditable === '' || contentEditable === 'true' || contentEditable === 'plaintext-only')) ||
    contentEditable === 'true' || contentEditable === 'plaintext-only' ||
    (element.ownerDocument?.designMode === 'on' && element.isContentEditable === true);
}

export function findTextField(node) {
  let element = node?.nodeType === 1 ? node : node?.parentElement;
  while (element) {
    if (isDirectTextField(element)) return element;
    if ((element.getAttribute('contenteditable') ?? element.contentEditable ?? '').toLowerCase() === 'false') return null;
    element = element.parentElement;
  }
  return null;
}

export function isTextFieldIconEligible(node) {
  const isEligibleInput = (input) =>
    INPUT_TYPES.DOUBLE_CLICK_ICON_ELIGIBLE.includes((input.type || '').toLowerCase());
  if (node?.nodeType === 1 && node.tagName === 'INPUT') {
    return isEligibleInput(node);
  }
  const field = findTextField(node);
  if (!field) return false;
  if (field.tagName === 'INPUT') return isEligibleInput(field);
  const contentEditable = (field.getAttribute('contenteditable') ?? field.contentEditable ?? '').toLowerCase();
  return field.tagName === 'TEXTAREA' || field.isContentEditable === true ||
    ['true', 'plaintext-only'].includes(contentEditable);
}
