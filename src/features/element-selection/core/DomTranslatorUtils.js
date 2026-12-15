/**
 * Utility functions for DOM analysis and manipulation
 * Specifically for the "Select Element" feature
 */

import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { SELECT_ELEMENT_BLOCK_TAGS } from '@/utils/dom/DomTranslatorConstants.js';
import { DOM_FILTERS } from '@/utils/dom/DomFilters.js';
import { TranslationUnit } from '@/features/translation/ir/TranslationUnit.js';
import { detectDirectionFromContent } from '@/utils/dom/DomDirectionManager.js';
import { isSelectElementTraversable, SelectElementReason } from '@/features/element-selection/core/SelectElementPolicy.js';
import {
  getSelectRenderedPath,
  iterateSelectExclusionAncestors,
  iterateSelectRenderedElementAncestors,
  iterateSelectRenderedNodes,
} from '../utils/shadowDom.js';

const logger = getScopedLogger(LOG_COMPONENTS.ELEMENT_SELECTION, 'DomTranslatorUtils');
const detectionSeparators = new WeakMap();

function recordDetectionSeparator(capture, node) {
  if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'BR') {
    if (!hasHiddenAncestor(node)) capture.pending += '\n';
  } else if (node.nodeType === Node.TEXT_NODE && /^\s*$/u.test(node.nodeValue || '')) {
    capture.pending += node.nodeValue || '';
  }
}

/**
 * Finds the closest block-level parent for a node based on context boundaries
 * @param {Node} node - The DOM node to check
 * @returns {HTMLElement|null} - The block-level ancestor, or null at a shadow boundary
 */
function findClosestBlockParent(node) {
  let parent = node.parentElement;
  while (parent) {
    if (SELECT_ELEMENT_BLOCK_TAGS.has(parent.tagName)) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return node.getRootNode?.()?.host ? null : document.body;
}

function getBlockOwner(node) {
  return findClosestBlockParent(node) || node.getRootNode();
}

function getBlockId(owner, blockMap, blockCounter, prefix, avoidAuthorIds = false) {
  if (!avoidAuthorIds && owner?.nodeType === Node.ELEMENT_NODE && owner.dataset) {
    if (!owner.dataset.blockId) owner.dataset.blockId = `b${Math.random().toString(36).substr(2, 4)}`;
    return owner.dataset.blockId;
  }

  let blockId = blockMap.get(owner);
  if (!blockId) {
    blockCounter.value++;
    blockId = `${prefix}${blockCounter.value}`;
    blockMap.set(owner, blockId);
  }
  return blockId;
}

function walkSelectTree(root, filter, onNode, options = {}) {
  if (options.includeOpenShadowRoots) {
    const isRoot = options.selectedRoot || root;
    const shouldPrune = node => node.nodeType === Node.ELEMENT_NODE
      && filter(node, node === isRoot) === NodeFilter.FILTER_REJECT;
    for (const node of iterateSelectRenderedNodes(root, shouldPrune)) {
      if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.TEXT_NODE) continue;
      const result = filter(node, node === isRoot);
      if (result === NodeFilter.FILTER_ACCEPT) onNode(node);
      else if (result !== NodeFilter.FILTER_REJECT && node.nodeType === Node.ELEMENT_NODE) onNode(node);
    }
    return;
  }
  const seenNodes = options.seenNodes || new WeakSet();
  const seenRoots = options.seenRoots || new WeakSet();
  const nestedRoots = [];

  if (options.includeOpenShadowRoots && root.nodeType === Node.ELEMENT_NODE && root.shadowRoot) {
    seenRoots.add(root.shadowRoot);
    nestedRoots.push(root.shadowRoot);
  }

  const traversalFilter = (node) => {
    const result = filter(node);
    if (
      result !== NodeFilter.FILTER_REJECT
      && options.includeOpenShadowRoots
      && node.nodeType === Node.ELEMENT_NODE
      && node.shadowRoot
      && !seenRoots.has(node.shadowRoot)
    ) {
      seenRoots.add(node.shadowRoot);
      nestedRoots.push(node.shadowRoot);
    }
    return result;
  };
  traversalFilter.acceptNode = traversalFilter;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, traversalFilter);
  let node;
  while ((node = walker.nextNode())) {
    if (seenNodes.has(node)) continue;
    seenNodes.add(node);
    onNode(node);

  }

  for (const shadowRoot of nestedRoots) {
    walkSelectTree(shadowRoot, filter, onNode, { ...options, seenNodes, seenRoots });
  }
}

/**
 * Helper to determine if a node or any of its ancestors are preformatted (pre/code/textarea/etc.)
 * or have pre-computed white-space styling.
 * @param {Node} node - The DOM node to check
 * @returns {boolean}
 */
function isPreformatted(node) {
  for (const parent of iterateSelectRenderedElementAncestors(node)) {
    const tagName = parent.tagName.toUpperCase();
    if (['PRE', 'CODE', 'TEXTAREA', 'SAMP', 'KBD'].includes(tagName)) {
      return true;
    }
    try {
      const style = window.getComputedStyle(parent);
      if (['pre', 'pre-wrap', 'pre-line'].includes(style.whiteSpace)) {
        return true;
      }
    } catch {
      // computed style check failed, traverse parent
    }
  }
  return false;
}

/**
 * Resolves the computed layout direction for a text node, inheriting parent attributes
 * before falling back to statistical content detection.
 * @param {Node} node - The text node to check
 * @returns {'rtl'|'ltr'|null}
 */
function getDirectionHint(node) {
  for (const parent of iterateSelectRenderedElementAncestors(node)) {
    const dir = parent.getAttribute('dir');
    if (dir === 'rtl' || dir === 'ltr') {
      return dir;
    }
  }
  const text = node.textContent || '';
  try {
    return detectDirectionFromContent(text);
  } catch {
    // Simple fallback if service is unavailable
    const rtlRegex = /[\u0591-\u07FF\uFB1D-\uFDFD\uFE70-\uFEFC]/;
    return rtlRegex.test(text) ? 'rtl' : 'ltr';
  }
}

/**
 * Collects an ordered array of inline ancestor tag names between the node and block parent.
 * @param {Node} node - The text node
 * @param {HTMLElement} blockParent - The block-level parent
 * @returns {string[]}
 */
function getInlineParentTags(node, blockParent) {
  const tags = [];
  let parent = node.parentElement;
  while (parent && parent !== blockParent) {
    tags.push(parent.tagName.toLowerCase());
    parent = parent.parentElement;
  }
  return tags;
}

/**
 * Extracts page and heading context to enrich translation requests (especially for AI)
 * @param {HTMLElement} element - The selected element
 * @returns {Object} - Metadata including page title, heading context and element role
 */
export function extractContextMetadata(element, selectedText = null) {
  const metadata = {
    pageTitle: document.title,
    heading: '',
    role: element.tagName.toLowerCase(),
    contextSummary: ''
  };

  // Find the nearest preceding heading to provide semantic context
  try {
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    if (headings.length > 0) {
      const elementRect = element.getBoundingClientRect();
      let closestHeading = null;
      let minDistance = Infinity;

      for (const h of headings) {
        const hRect = h.getBoundingClientRect();
        const distance = elementRect.top - hRect.bottom;
        
        if (distance >= 0 && distance < minDistance) {
          minDistance = distance;
          closestHeading = h;
        }
      }
      
      if (closestHeading) {
        metadata.heading = closestHeading.textContent.trim().substring(0, 100);
      }
    }

    // Build context summary for providers like DeepL
    const parts = [];
    if (metadata.pageTitle) parts.push(`Page: ${metadata.pageTitle}`);
    if (metadata.heading) parts.push(`Section: ${metadata.heading}`);
    if (metadata.role) parts.push(`Role: ${metadata.role}`);
    
    // Add full text of the element for better phrase translation
    const fullText = (selectedText ?? element.textContent).trim().substring(0, 300);
    if (fullText) parts.push(`Full context: ${fullText}`);
    
    // Add parent context if available
    const parent = element.parentElement;
    if (parent && parent.tagName !== 'BODY') {
      parts.push(`Parent: ${parent.tagName.toLowerCase()}`);
    }

    metadata.contextSummary = parts.join(' | ').substring(0, 1000);

  } catch (e) {
    logger.debug('Failed to extract heading context', e);
  }

  return metadata;
}

/**
 * Checks if a single element should be excluded based on its tags, classes, or attributes.
 * Does NOT check ancestors.
 *
 * The eligibility taxonomy is owned by SelectElementPolicy (traversal axis);
 * this wrapper maps the structural reason back to the extractor's log messages.
 *
 * @param {Element} el - The element to check
 * @param {boolean} isRoot - Whether this is the root element being translated
 * @returns {boolean}
 */
function isExcludedElement(el, isRoot = false, options = {}) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;

  const { traversable, reason } = isSelectElementTraversable(el, {
    isRoot,
    extractionMode: options.extractionMode,
  });

  if (traversable) return false;

  switch (reason) {
    case SelectElementReason.EXCLUDED_TAG:
    case SelectElementReason.UNSUPPORTED_MODE:
      logger.debug(`[isExcludedElement] Rejected by tag: ${el.tagName.toUpperCase()}`, el);
      break;
    case SelectElementReason.NOTRANSLATE:
      logger.debug(`[isExcludedElement] Rejected by exclusion marker (class or attr)`, el);
      break;
    case SelectElementReason.CODE_CLASS:
      logger.debug(`[isExcludedElement] Rejected by code-related class`, el);
      break;
    case SelectElementReason.EDITABLE:
      logger.debug(`[isExcludedElement] Rejected by contenteditable`, el);
      break;
    case SelectElementReason.EXCLUDED_ROLE:
      logger.debug(`[isExcludedElement] Rejected by role: ${el.getAttribute?.('role')?.toLowerCase()}`, el);
      break;
    default:
      logger.debug(`[isExcludedElement] Rejected: ${reason}`, el);
  }

  return true;
}

/**
 * Recursively checks if a node or any of its ancestors should be excluded from translation.
 * 
 * @param {Node} node - The DOM node to check
 * @param {boolean} isRoot - Whether this is the root element
 * @returns {boolean} True if the node should be excluded
 */
export function isExcludedAncestor(node, isRoot = false) {
  return isExcludedAncestorWithOptions(node, isRoot);
}

function isExcludedAncestorWithOptions(node, isRoot = false, options = {}) {
  if (!node) return false;
  
  // The collection root is validated once by the entry check with isRoot=true.
  // rootElement prevents descendant leaf checks from re-classifying it as a
  // nested descendant (which would reject the selected root's own text, e.g.
  // an explicitly selected interactive root).
  const { rootElement = null, ...checkOptions } = options;

  // Start from the node itself if it's an element, or its parent if it's text
  const ancestors = [...iterateSelectExclusionAncestors(node)];
  for (const curr of ancestors) {
    const nodeIsRoot = (isRoot && curr === node) || (rootElement && curr === rootElement);
    if (isExcludedElement(curr, nodeIsRoot, checkOptions)) return true;
  }
  return false;
}

function hasHiddenAncestor(node) {
  let visibility = null;
  let displayNone = false;
  for (const parent of iterateSelectRenderedElementAncestors(node)) {
    try {
      const style = window.getComputedStyle(parent);
      if (style.display === 'none') displayNone = true;
      if (visibility === null) visibility = style.visibility;
    } catch {
      // Computed style is unavailable; retain existing permissive behavior.
    }
  }
  return displayNone || visibility === 'hidden';
}

/**
 * Collect all visible text nodes with unique structural IDs for accurate batch mapping
 * @param {HTMLElement} element - Root element to crawl
 * @param {Object} [options] - Collection options
 * @param {string} [options.extractionMode] - Resolved extraction mode ('v2'|'v3')
 * @param {boolean} [options.includeOpenShadowRoots=false] - Include open roots when true; production adapter passes the enabled support gate
 * @returns {Object[]} Array of objects { node, text, uid, blockId, role }
 */
export function collectTextNodes(element, options = {}) {
  // 1. Entry check: If the starting element is already excluded, return empty
  if (isExcludedAncestorWithOptions(element, true, { extractionMode: options.extractionMode })) {
    return [];
  }

  const textNodesData = [];
  const blockMap = new WeakMap();
  const blockCounter = { value: 0 };
  const separatorCapture = { pending: '', before: [] };
  
  // 2. High-performance filter that rejects entire branches
  const filter = (node) => {
    // Branch Filtering (Elements)
    if (node.nodeType === Node.ELEMENT_NODE) {
      // Business logic exclusions (Tags, Class, Attributes, Editable, Roles)
      if (isExcludedElement(node, node === element, { extractionMode: options.extractionMode })) return NodeFilter.FILTER_REJECT;
      
      // Visibility check
      try {
        const style = window.getComputedStyle(node);
        if (style.display === 'none') {
          return NodeFilter.FILTER_REJECT;
        }
      } catch {
        // Skip current element but visit children if style check fails
      }

      return node.tagName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    }

    // Leaf Filtering (Text Nodes)
    if (node.nodeType === Node.TEXT_NODE) {
      if (isExcludedAncestorWithOptions(node, false, { extractionMode: options.extractionMode, rootElement: element }) || hasHiddenAncestor(node)) {
        return NodeFilter.FILTER_REJECT;
      }

      const trimmed = node.textContent.trim();
      if (!trimmed) return NodeFilter.FILTER_ACCEPT;
      if (DOM_FILTERS.isTechnicalPattern(trimmed) || DOM_FILTERS.isFormattingOnly(trimmed)) {
        return NodeFilter.FILTER_REJECT;
      }
      
      // Skip pure numbers, symbols, or whitespace (Line numbers, etc.)
      if (DOM_FILTERS.NUMERIC_REGEX.test(trimmed) || /^[\d\s\p{P}\p{S}]+$/u.test(trimmed)) {
        return NodeFilter.FILTER_REJECT;
      }

      return NodeFilter.FILTER_ACCEPT;
    }

    return NodeFilter.FILTER_SKIP;
  };

  // Necessary for cross-browser compatibility with TreeWalker
  filter.acceptNode = filter;

  let nodeCounter = 0;
  walkSelectTree(element, filter, (node) => {
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.tagName === 'BR' && !hasHiddenAncestor(node)) recordDetectionSeparator(separatorCapture, node);
      return;
    }
    if (!node.textContent.trim()) {
      recordDetectionSeparator(separatorCapture, node);
      return;
    }

    const blockOwner = getBlockOwner(node);
    const blockId = getBlockId(blockOwner, blockMap, blockCounter, 'sb', options.includeOpenShadowRoots);

    nodeCounter++;
    separatorCapture.before.push(separatorCapture.pending);
    separatorCapture.pending = '';
    textNodesData.push({
      node,
      text: node.textContent || '',
      renderedPath: getSelectRenderedPath(element, node),
      uid: `n${nodeCounter}`,
      blockId,
      role: blockOwner?.tagName?.toLowerCase() || 'shadow-root'
    });
  }, { ...options, selectedRoot: element });

  separatorCapture.trailing = separatorCapture.pending;
  detectionSeparators.set(textNodesData, separatorCapture);
  logger.debug(`Collected ${textNodesData.length} text nodes with structural data.`);
  
  // Diagnostic Ancestor Path Logging
  textNodesData.forEach((d, idx) => {
    let path = [];
    let curr = d.node.parentElement || d.node.parentNode;
    let depth = 0;
    while (curr && depth < 5) {
      const tag = curr.tagName || 'ShadowRoot';
      const cls = curr.className || '';
      const id = curr.id || '';
      const role = curr.getAttribute?.('role') || '';
      const editable = curr.isContentEditable ? 'true' : 'false';
      path.push(`${tag}[class="${cls}", id="${id}", role="${role}", editable="${editable}"]`);
      curr = curr.parentElement || curr.parentNode?.host;
      depth++;
    }
    logger.debug(`  Node #${idx + 1}: "${d.text.trim().substring(0, 40)}" | Path: ${path.join(' -> ')}`);
  });

  return textNodesData;
}

/**
 * Collect visible text nodes grouped and enriched into TranslationUnit objects.
 * Employs a session-scoped WeakMap context to track blockIds cleanly without DOM mutation.
 *
 * @param {HTMLElement} element - Root element to crawl
 * @param {Object} [sessionContext={}] - Session-scoped context to track block IDs across calls
 * @param {WeakMap} [sessionContext.blockMap] - Maps elements to blockIds
 * @param {Object} [sessionContext.blockCounter] - Sequential counter object { value: number }
 * @param {Object} [options] - Collection options
 * @param {string} [options.extractionMode] - Resolved extraction mode ('v2'|'v3').
 *   Required for preformatted traversal (V3); absent mode conservatively rejects
 *   preformatted categories.
 * @param {boolean} [options.includeOpenShadowRoots=false] - Include open roots when true; production adapter passes the enabled support gate
 * @returns {TranslationUnit[]} Array of enriched TranslationUnits
 */
export function collectBlockGroups(element, sessionContext = {}, options = {}) {
  // 1. Entry check: If the starting element is already excluded, return empty
  if (isExcludedAncestorWithOptions(element, true, { extractionMode: options.extractionMode })) {
    return [];
  }

  if (!sessionContext.blockMap) {
    sessionContext.blockMap = new WeakMap();
  }
  if (!sessionContext.blockCounter) {
    sessionContext.blockCounter = { value: 0 };
  }

  const units = [];
  const separatorCapture = { pending: '', before: [] };

  // 2. High-performance filter that rejects entire branches
  const filter = (node) => {
    // Branch Filtering (Elements)
    if (node.nodeType === Node.ELEMENT_NODE) {
      // Business logic exclusions (Tags, Class, Attributes, Editable, Roles)
      if (isExcludedElement(node, node === element, { extractionMode: options.extractionMode })) return NodeFilter.FILTER_REJECT;
      
      // Visibility check
      try {
        const style = window.getComputedStyle(node);
        if (style.display === 'none') {
          return NodeFilter.FILTER_REJECT;
        }
      } catch {
        // Skip current element but visit children if style check fails
      }

      return node.tagName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    }

    // Leaf Filtering (Text Nodes)
    if (node.nodeType === Node.TEXT_NODE) {
      if (isExcludedAncestorWithOptions(node, false, { extractionMode: options.extractionMode, rootElement: element }) || hasHiddenAncestor(node)) {
        return NodeFilter.FILTER_REJECT;
      }

      const trimmed = node.textContent.trim();
      if (!trimmed) return NodeFilter.FILTER_ACCEPT;
      if (DOM_FILTERS.isTechnicalPattern(trimmed) || DOM_FILTERS.isFormattingOnly(trimmed)) {
        return NodeFilter.FILTER_REJECT;
      }

      return NodeFilter.FILTER_ACCEPT;
    }

    return NodeFilter.FILTER_SKIP;
  };

  // Necessary for cross-browser compatibility with TreeWalker
  filter.acceptNode = filter;

  let nodeCounter = 0;
  walkSelectTree(element, filter, (node) => {
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.tagName === 'BR' && !hasHiddenAncestor(node)) recordDetectionSeparator(separatorCapture, node);
      return;
    }
    if (!node.textContent.trim()) {
      recordDetectionSeparator(separatorCapture, node);
      return;
    }

    const blockOwner = getBlockOwner(node);
    
    // Assign blockId using WeakMap session context (no DOM writes)
    let blockId = sessionContext.blockMap.get(blockOwner);
    if (!blockId) {
      sessionContext.blockCounter.value++;
      blockId = `g${sessionContext.blockCounter.value}`;
      sessionContext.blockMap.set(blockOwner, blockId);
    }

    nodeCounter++;
    const uid = `n${nodeCounter}`;
    const rawText = node.textContent || '';
    separatorCapture.before.push(separatorCapture.pending);
    separatorCapture.pending = '';
    
    // Boundary strip-and-restore model
    const leadingWS = (rawText.match(/^(\s*)/) || [''])[0];
    const trailingWS = (rawText.match(/(\s*)$/) || [''])[0];
    const trimmedText = rawText.trim();

    // Reversible escaping: escape sequence "[--SEG:" to "[--ESCAPED_SEG:"
    const escapedText = trimmedText.replace(/\[--SEG:/g, '[--ESCAPED_SEG:');

    // Preformatted preWhitespace tag & CSS checks
    const preWhitespace = isPreformatted(node);

    // Direction Hint extraction
    const directionHint = getDirectionHint(node);

    // Inline parent tags collection
    const inlineParentTags = getInlineParentTags(node, blockOwner);

    // Build the unit using the TranslationUnit class
    const unit = new TranslationUnit({
      id: uid,
      blockId,
      text: escapedText,
      leadingWS,
      trailingWS,
      preWhitespace,
      directionHint,
      inlineParentTags,
      mode: preWhitespace ? 'V2_PASSTHROUGH' : 'standard'
    });
    unit.node = node;
    unit.sourceText = rawText;
    unit.renderedPath = getSelectRenderedPath(element, node);

    units.push(unit);
  }, { ...options, selectedRoot: element });

  separatorCapture.trailing = separatorCapture.pending;
  detectionSeparators.set(units, separatorCapture);
  logger.debug(`[collectBlockGroups] Collected ${units.length} units cleanly in session.`);
  
  // Diagnostic Ancestor Path Logging
  units.forEach((u, idx) => {
    let path = [];
    let curr = u.node?.parentElement || u.node?.parentNode;
    let depth = 0;
    while (curr && depth < 5) {
      const tag = curr.tagName || 'ShadowRoot';
      const cls = curr.className || '';
      const id = curr.id || '';
      const role = curr.getAttribute?.('role') || '';
      const editable = curr.isContentEditable ? 'true' : 'false';
      path.push(`${tag}[class="${cls}", id="${id}", role="${role}", editable="${editable}"]`);
      curr = curr.parentElement || curr.parentNode?.host;
      depth++;
    }
    logger.debug(`  Unit #${idx + 1}: "${u.text.substring(0, 40)}" | Path: ${path.join(' -> ')}`);
  });

  return units;
}

export function buildSelectElementDetectionInput(units, maxChars) {
  let input = '';
  let previousBlockId;
  const separators = detectionSeparators.get(units);
  for (const [index, unit] of units.entries()) {
    const text = unit?.sourceText ?? unit?.text ?? unit?.t ?? '';
    if (typeof text !== 'string' || !text) continue;
    const blockId = unit?.blockId ?? unit?.b;
    let separator = separators?.before[index] || '';
    if (input
      && blockId !== undefined
      && previousBlockId !== undefined
      && blockId !== previousBlockId
      && !/\s$/u.test(input)
      && !/^\s/u.test(text)
      && !separator.includes('\n')) {
      separator = `\n${separator}`;
    }
    if (input.length + separator.length + text.length > maxChars) return null;
    input += separator + text;
    previousBlockId = blockId;
  }
  const trailing = input ? separators?.trailing || '' : '';
  if (input.length + trailing.length > maxChars) return null;
  input += trailing;
  return input;
}

/**
 * Generates a unique ID for element tracking during translation sessions
 * @returns {string} Unique ID
 */
export function generateElementId() {
  return `element-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}
