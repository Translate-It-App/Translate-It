import { INPUT_TYPES } from '@/shared/constants/detection.js';
import { UI_HOST_IDS } from '@/shared/constants/ui.js';

const SENSITIVE_AUTOCOMPLETE_TOKENS = new Set([
  'current-password', 'new-password', 'one-time-code',
  'cc-name', 'cc-given-name', 'cc-additional-name', 'cc-family-name',
  'cc-number', 'cc-exp', 'cc-exp-month', 'cc-exp-year', 'cc-csc', 'cc-type',
]);

export function isSensitiveTextField(element) {
  if (!element || element.nodeType !== 1) return false;
  return (element.getAttribute('autocomplete') || '')
    .toLowerCase()
    .split(/\s+/)
    .some((token) => SENSITIVE_AUTOCOMPLETE_TOKENS.has(token));
}

export function isSensitiveTextSelection(selection, ...additionalNodes) {
  const sensitiveNode = (node) => isSensitiveTextField(findTextField(node));
  if ([selection?.anchorNode, selection?.focusNode, ...additionalNodes].some(sensitiveNode)) return true;
  if (!selection?.rangeCount || typeof selection.getRangeAt !== 'function') return false;

  let outerRange;
  try {
    outerRange = selection.getRangeAt(0);
  } catch {
    return false;
  }
  if (sensitiveNode(outerRange.commonAncestorContainer)) return true;

  const intersects = (range, node) => {
    try {
      return range.intersectsNode(node);
    } catch {
      return false;
    }
  };
  const isBoundaryHost = (range, node) => (
    range.startContainer === node.parentNode &&
      (node.parentNode?.childNodes[range.startOffset] === node ||
        node.parentNode?.childNodes[range.startOffset - 1] === node) ||
    range.endContainer === node.parentNode &&
      (node.parentNode?.childNodes[range.endOffset] === node ||
        node.parentNode?.childNodes[range.endOffset - 1] === node)
  );
  const roots = new Set();
  const hasSensitiveInOpenRoots = (root) => {
    if (root.nodeType === 1 && isSensitiveTextField(root) && findTextField(root) === root) return true;
    const fields = root.querySelectorAll?.('input, textarea, [contenteditable]') || [];
    for (const field of fields) {
      if (isSensitiveTextField(field) && findTextField(field) === field) return true;
      if (field.shadowRoot?.mode === 'open' && hasSensitiveInOpenRoots(field.shadowRoot)) return true;
    }
    const elements = root.querySelectorAll?.('*') || [];
    return [...elements].some((element) => {
      if (element.tagName === 'SLOT' && [...(element.assignedElements?.({ flatten: true }) || [])]
        .some((assigned) => hasSensitiveInOpenRoots(assigned))) return true;
      return element.shadowRoot?.mode === 'open' && hasSensitiveTextInRoot(element.shadowRoot);
    });
  };
  const hasSensitiveTextInRoot = (root) => hasSensitiveInOpenRoots(root);
  const visitRoot = (root, range) => {
    const doc = root.ownerDocument || root;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (node) => intersects(range, node) || isBoundaryHost(range, node)
        ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
    });
    let node = root.nodeType === 1 ? root : walker.nextNode();
    while (node) {
      const field = findTextField(node);
      if (field === node && isSensitiveTextField(node) && intersects(range, node)) return true;

      const shadowRoot = node.shadowRoot;
      if (shadowRoot?.mode === 'open') {
        const hostInRange = intersects(range, node);
        const boundaryHost = isBoundaryHost(range, node);
        if (hostInRange || boundaryHost) {
          roots.add(shadowRoot);
          const scopedSelection = shadowRoot.getSelection?.();
          if (scopedSelection && scopedSelection.type === 'Range' &&
              isSensitiveTextSelection(scopedSelection)) return true;
          // A range from the containing root cannot be intersected against
          // descendants in this shadow root. Refine it with composed ranges.
          if (selection.type === 'Range' && typeof selection.getComposedRanges !== 'function') {
            // shortcut: legacy engines cannot resolve exact shadow intervals; block only this implicated host.
            if (hasSensitiveInOpenRoots(shadowRoot)) return true;
          }
        }
      }
      node = walker.nextNode();
    }
    return false;
  };

  if (visitRoot(outerRange.commonAncestorContainer, outerRange)) return true;
  if (roots.size && typeof selection.getComposedRanges === 'function') {
    const unresolvedRoots = new Set(roots);
    const coveredRoots = new Set();
    let composedRanges;
    try {
      // Refinement can reveal nested hosts, which require another API pass.
      for (let pass = 0; pass <= roots.size; pass++) {
        const previousRootCount = roots.size;
        composedRanges = selection.getComposedRanges({ shadowRoots: [...roots] });
        if (!Array.isArray(composedRanges) || !composedRanges.length) break;
        for (const range of composedRanges) {
          const startRoot = range.startContainer?.getRootNode?.();
          const endRoot = range.endContainer?.getRootNode?.();
          if (!startRoot || !endRoot) continue;
          const localRoots = startRoot === endRoot ? [startRoot] : [...roots];
          for (const root of localRoots) {
            if (!roots.has(root)) continue;
            const localRange = root?.ownerDocument?.createRange?.();
            if (!localRange) continue;
            if (startRoot === root) localRange.setStart(range.startContainer, range.startOffset);
            else localRange.setStart(root, 0);
            if (endRoot === root) localRange.setEnd(range.endContainer, range.endOffset);
            else localRange.setEnd(root, root.childNodes.length);
            unresolvedRoots.delete(root);
            coveredRoots.add(root);
            if (sensitiveNode(localRange.commonAncestorContainer) ||
                visitRoot(localRange.commonAncestorContainer, localRange)) return true;
          }
        }
        for (const root of roots) {
          if (!coveredRoots.has(root)) unresolvedRoots.add(root);
        }
        if (roots.size === previousRootCount) break;
      }
    } catch {
      // A malformed/unsupported result leaves implicated roots ambiguous.
      composedRanges = null;
    }
    if (!composedRanges?.length || unresolvedRoots.size) {
      for (const root of unresolvedRoots) {
        if (hasSensitiveInOpenRoots(root)) return true;
      }
    }
  }
  return false;
}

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
    element = element.parentElement || element.getRootNode?.()?.host || null;
  }
  return null;
}

export function isTextFieldIconEligible(node) {
  const isEligibleInput = (input) =>
    INPUT_TYPES.DOUBLE_CLICK_ICON_ELIGIBLE.includes((input.type || '').toLowerCase());
  if (node?.nodeType === 1 && node.tagName === 'INPUT') {
    return isEligibleInput(node) && !isSensitiveTextField(node);
  }
  const field = findTextField(node);
  if (!field) return false;
  if (isSensitiveTextField(field)) return false;
  if (field.tagName === 'INPUT') return isEligibleInput(field);
  const contentEditable = (field.getAttribute('contenteditable') ?? field.contentEditable ?? '').toLowerCase();
  return field.tagName === 'TEXTAREA' || field.isContentEditable === true ||
    ['true', 'plaintext-only'].includes(contentEditable);
}
