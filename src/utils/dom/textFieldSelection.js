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
  return checkSelectionFields(selection, additionalNodes, isSensitiveTextField);
}

// Keep the original fields when a later UI action outlives the live selection.
export function captureSelectionSensitivity(selection, ...additionalNodes) {
  const fields = new Set();
  const blocked = checkSelectionFields(selection, additionalNodes, (field) => {
    if (field) fields.add(field);
    return isSensitiveTextField(field);
  });
  if (blocked) return () => true;
  return fields.size ? () => [...fields].some(isSensitiveTextField) : null;
}

function checkSelectionFields(selection, additionalNodes, checkField) {
  const sensitiveNode = (node) => {
    for (let field = findTextField(node); field;
      field = findTextField(field.parentElement || field.getRootNode?.()?.host)) {
      if (checkField(field)) return true;
    }
    return false;
  };
  if ([selection?.anchorNode, selection?.focusNode, ...additionalNodes].some(sensitiveNode)) return true;
  if (!selection?.rangeCount || typeof selection.getRangeAt !== 'function') return false;

  for (let index = 0; index < selection.rangeCount; index++) {
    let range;
    try {
      range = selection.getRangeAt(index);
    } catch {
      continue;
    }
    if (range && isSensitiveSelectionRange(selection, range, sensitiveNode, checkField)) return true;
  }
  return false;
}

function isSensitiveSelectionRange(selection, outerRange, sensitiveNode, checkField) {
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
  const projectBoundary = (node, offset, root, end) => {
    while (node?.getRootNode && node.getRootNode() !== root) {
      const boundaryHost = node.getRootNode().host;
      node = boundaryHost?.parentNode;
      if (node) offset = Array.prototype.indexOf.call(node.childNodes, boundaryHost) + Number(end);
    }
    return node?.getRootNode && [node, offset];
  };
  const hostOutsideComposedRange = ({ host }, range) => {
    // Walk out until the host and both endpoints share a coordinate space.
    for (let candidate = host; candidate; candidate = candidate.getRootNode().host) {
      const root = candidate.getRootNode();
      const start = projectBoundary(range?.startContainer, range?.startOffset, root, false);
      const end = projectBoundary(range?.endContainer, range?.endOffset, root, true);
      if (!start || !end) continue;
      try {
        const projected = candidate.ownerDocument.createRange();
        projected.setStart(...start);
        projected.setEnd(...end);
        if (projected.collapsed && (start[0] !== end[0] || start[1] !== end[1])) return false;
        return !intersects(projected, candidate) &&
          !(projected.collapsed && isBoundaryHost(projected, candidate));
      } catch {
        return false;
      }
    }
    return false;
  };
  const roots = new Set();
  const hasSensitiveInOpenRoots = (root) => {
    if (root.nodeType === 1 && findTextField(root) === root && checkField(root)) return true;
    if (root.shadowRoot?.mode === 'open' && hasSensitiveInOpenRoots(root.shadowRoot)) return true;
    const fields = root.querySelectorAll?.('input, textarea, [contenteditable]') || [];
    for (const field of fields) {
      if (findTextField(field) === field && checkField(field)) return true;
    }
    const elements = root.querySelectorAll?.('*') || [];
    return [...elements].some((element) => {
      if (element.tagName === 'SLOT' && [...(element.assignedElements?.({ flatten: true }) || [])]
        .some((assigned) => hasSensitiveInOpenRoots(assigned))) return true;
      return element.shadowRoot?.mode === 'open' && hasSensitiveInOpenRoots(element.shadowRoot);
    });
  };
  const visitRoot = (root, range) => {
    const doc = root.ownerDocument || root;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (node) => intersects(range, node) || isBoundaryHost(range, node)
        ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
    });
    let node = root.nodeType === 1 ? root : walker.nextNode();
    while (node) {
      const field = findTextField(node);
      if (field === node && intersects(range, node) && checkField(node)) return true;

      const shadowRoot = node.shadowRoot;
      if (shadowRoot?.mode === 'open') {
        const hostInRange = intersects(range, node);
        const boundaryHost = isBoundaryHost(range, node);
        if (hostInRange || boundaryHost) {
          roots.add(shadowRoot);
          // A range from the containing root cannot be intersected against
          // descendants in this shadow root. Refine it with composed ranges.
          if (selection.type === 'Range' && typeof selection.getComposedRanges !== 'function') {
            const scopedSelection = shadowRoot.getSelection?.();
            if (scopedSelection && scopedSelection !== selection && scopedSelection.type === 'Range' &&
                checkSelectionFields(scopedSelection, [], checkField)) return true;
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
            if (!roots.has(root) || hostOutsideComposedRange(root, range)) continue;
            const localRange = root?.ownerDocument?.createRange?.();
            if (!localRange) continue;
            localRange.setStart(...(projectBoundary(range.startContainer, range.startOffset, root, false) || [root, 0]));
            localRange.setEnd(...(projectBoundary(range.endContainer, range.endOffset, root, true) || [root, root.childNodes.length]));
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
        // A multi-range Selection can expose fewer composed ranges than legacy ranges.
        if (composedRanges?.length >= selection.rangeCount &&
            composedRanges.every((range) => hostOutsideComposedRange(root, range))) continue;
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
