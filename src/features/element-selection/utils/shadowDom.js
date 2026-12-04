/**
 * Select Element-only Shadow DOM helpers.
 * These helpers intentionally do not alter global event or DOM traversal APIs.
 */

import { DOM_FILTERS } from '@/utils/dom/DomFilters.js';
import { SelectElementExtractionMode, isSelectElementTraversable } from '../core/SelectElementPolicy.js';

const isElement = (value) => value?.nodeType === Node.ELEMENT_NODE;
const isSlot = (value) => isElement(value) && value.tagName === 'SLOT';

/**
 * Walk only nodes rendered under a selected root. Shadow hosts expose their
 * open root instead of their light children; slots expose assigned content or
 * fallback content, never both.
 */
function* iterateRenderedNodes(root, shouldPrune) {
  if (!root) return;
  const seen = new Set();
  const visit = function* (node) {
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (shouldPrune?.(node)) return;
    yield node;
    if (isSlot(node)) {
      const assigned = node.assignedNodes?.() || [];
      const children = assigned.length ? assigned : node.childNodes;
      for (const child of children) yield* visit(child);
      return;
    }
    if (isElement(node) && node.shadowRoot) {
      yield* visit(node.shadowRoot);
      return;
    }
    for (const child of node.childNodes || []) yield* visit(child);
  };
  yield* visit(root);
}

export function* iterateSelectRenderedNodes(root, shouldPrune) {
  yield* iterateRenderedNodes(root, shouldPrune);
}

function isSelectNodeVisible(node) {
  if (!isElement(node)) return true;
  try {
    const style = window.getComputedStyle(node);
    return style.display !== 'none';
  } catch {
    return true;
  }
}

/** True when candidate is owned by root in the selected rendered subtree. */
export function isSelectRenderedDescendant(root, candidate) {
  return getSelectRenderedPath(root, candidate) !== null;
}

/** Return the candidate-to-root identity path plus rendered ownership ancestry. */
function getRenderedPath(root, candidate, stopAtRoot = false) {
  if (!root || !candidate) return null;
  const seen = new Set();
  const path = [];
  let node = candidate;
  let reachedRoot = false;
  while (node && !seen.has(node)) {
    path.push(node);
    if (node === root) {
      reachedRoot = true;
      if (stopAtRoot) return path;
    }
    seen.add(node);
    if (node.assignedSlot) {
      const assigned = node.assignedSlot.assignedNodes?.() || [];
      if (!assigned.includes(node)) return null;
      node = node.assignedSlot;
      continue;
    }
    const parent = node.parentElement;
    if (parent) {
      // Fallback children are not rendered while the slot has assigned content.
      if (isSlot(parent) && (parent.assignedNodes?.().length || 0) > 0) return null;
      // A host with a shadow root renders its root, not unassigned light children.
      if (isElement(parent) && parent.shadowRoot) return null;
      node = parent;
      continue;
    }
    node = node.getRootNode?.()?.host || null;
  }
  return reachedRoot ? path : null;
}

/** Return the full current rendered path, or null when candidate is unowned. */
export function getSelectRenderedPath(root, candidate) {
  return getRenderedPath(root, candidate);
}

export function isSelectRenderedPathCurrent(root, candidate, capturedPath) {
  if (!Array.isArray(capturedPath)) return false;
  const current = getSelectRenderedPath(root, candidate);
  return Boolean(current && current.length === capturedPath.length
    && current.every((node, index) => node === capturedPath[index]));
}

function* iterateSelectRenderedText(element) {
  if (!element) return;
  if (!getRenderedPath(element, element)) return;
  const canTraverse = node => !isElement(node) || (
    isSelectNodeVisible(node)
    && isSelectElementTraversable(node, {
      isRoot: node === element,
      extractionMode: SelectElementExtractionMode.V3,
    }).traversable
  );
  for (const node of iterateRenderedNodes(element, node => !canTraverse(node))) {
    if (node.nodeType !== Node.TEXT_NODE || !node.nodeValue?.trim()) continue;
    if (!isSelectRenderedTextVisible(node)) continue;
    const text = node.nodeValue.trim();
    if (
      DOM_FILTERS.isTechnicalPattern(text)
      || DOM_FILTERS.isFormattingOnly(text)
      || DOM_FILTERS.NUMERIC_REGEX.test(text)
      || /^[\d\s\p{P}\p{S}]+$/u.test(text)
    ) continue;
    yield text;
  }
}

function isSelectRenderedTextVisible(node) {
  let visibility = null;
  for (const ancestor of iterateSelectRenderedElementAncestors(node)) {
    try {
      const style = window.getComputedStyle(ancestor);
      if (style.display === 'none') return false;
      if (visibility === null) visibility = style.visibility;
    } catch { /* retain permissive behavior when styles are unavailable */ }
  }
  return visibility !== 'hidden';
}

/**
 * Summarize selectable rendered text without reading textContent from inactive branches.
 * Counts are based on the accepted text nodes joined with a single space.
 */
export function getSelectRenderedTextStats(element) {
  const textParts = [...iterateSelectRenderedText(element)];
  const text = textParts.join(' ');
  return {
    text,
    characterCount: text.length,
    wordCount: text ? text.split(/\s+/u).length : 0,
    hasText: textParts.length > 0,
  };
}

/** Test rendered text without reading textContent from inactive branches. */
export function hasSelectRenderedText(element) {
  for (const _text of iterateSelectRenderedText(element)) return true;
  return false;
}

// Production support is enabled for open roots; see SELECT_ELEMENT_SYSTEM.md for current limits.
export const SELECT_ELEMENT_SHADOW_DOM_ENABLED = true;

/**
 * Return composed-path elements from deepest to shallowest.
 * @param {Event|null} event
 * @returns {Element[]}
 */
export function getSelectEventElements(event) {
  const path = typeof event?.composedPath === 'function'
    ? event.composedPath()
    : [event?.target];

  return path.filter(isElement);
}

/**
 * Resolve the deepest page element visible through an event's composed path.
 * Closed roots naturally expose only their retargeted host.
 * @param {Event|null} event
 * @param {(element: Element) => boolean} [isExcluded]
 * @param {Object} [options]
 * @param {boolean} [options.allowShadowDom=true]
 * @returns {Element|null}
 */
export function resolveSelectInteractionElement(event, isExcluded = () => false, options = {}) {
  const elements = getSelectEventElements(event);
  if (elements.some(isExcluded)) return null;
  if (options.allowShadowDom === false) {
    return isElement(event?.target) && !isExcluded(event.target) ? event.target : null;
  }
  if (elements.length > 0) return elements[0];
  return isElement(event?.target) && !isExcluded(event.target) ? event.target : null;
}

/**
 * Iterate element ancestry while crossing available open ShadowRoot boundaries.
 * @param {Node|null} start
 * @returns {Generator<Element>}
 */
export function* iterateSelectRenderedElementAncestors(start) {
  const seen = new Set();
  let current = isElement(start) ? start : start?.assignedSlot || start?.parentElement || start?.parentNode?.host || null;
  while (current && !seen.has(current)) {
    seen.add(current);
    yield current;
    current = current.assignedSlot || current.parentElement || current.getRootNode?.()?.host || null;
  }
}

/** Physical ancestry, crossing a ShadowRoot only through its host. */
export function* iterateSelectElementAncestors(start) {
  const seen = new Set();
  let current = isElement(start) ? start : start?.parentElement || start?.parentNode?.host || null;
  while (current && !seen.has(current)) {
    seen.add(current);
    yield current;
    current = current.parentElement || current.getRootNode?.()?.host || null;
  }
}

/** Combined exclusion ownership without changing rendered target-selection traversal. */
export function* iterateSelectExclusionAncestors(start) {
  const seen = new Set();
  for (const ancestors of [
    iterateSelectElementAncestors(start),
    iterateSelectRenderedElementAncestors(start),
  ]) {
    for (const ancestor of ancestors) {
      if (seen.has(ancestor)) continue;
      seen.add(ancestor);
      yield ancestor;
    }
  }
}

/** True for a node inside light-DOM content assigned through any ancestor slot. */
export function isSelectSlottedNode(node) {
  const seen = new Set();
  let current = node;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (current.assignedSlot) return true;
    current = current.parentElement || current.parentNode;
    if (current?.nodeType === Node.DOCUMENT_FRAGMENT_NODE && current.host) break;
  }
  return false;
}

/**
 * Check rendered-composed ownership, including assigned-slot and host ancestry.
 * @param {Node|null} root
 * @param {Node|null} candidate
 * @returns {boolean}
 */
export function isComposedDescendant(root, candidate) {
  if (!root || !candidate) return false;
  for (const ancestor of iterateSelectRenderedElementAncestors(candidate)) {
    if (ancestor === root) return true;
  }
  return root === candidate;
}

/**
 * Return true when node belongs to a ShadowRoot rather than document light DOM.
 * @param {Node|null} node
 * @returns {boolean}
 */
export function isSelectShadowNode(node) {
  return Boolean(node?.getRootNode?.()?.host);
}
