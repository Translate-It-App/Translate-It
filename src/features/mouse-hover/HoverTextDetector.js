import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';

const logger = getScopedLogger(LOG_COMPONENTS.ON_HOVER, 'HoverTextDetector');

// Hit-test tolerance in pixels - small buffer for better UX when mouse is near text edges
const HIT_TEST_TOLERANCE = 5;
const MAX_FALLBACK_NODES = 8;
const MAX_FALLBACK_ANCESTORS = 20;
const MAX_FALLBACK_GRAPHEMES = 64;
const MAX_FALLBACK_COARSE_RANGES = 128;
const MAX_FALLBACK_COARSE_RECTS = 32;
const FALLBACK_COARSE_CHUNK_SIZE = 16;

const hasExcludedAncestor = (element) => {
  for (let current = element, depth = 0; current && depth < MAX_FALLBACK_ANCESTORS;
    current = current.parentElement, depth++) {
    if (current.isContentEditable ||
      current.matches('[contenteditable],[role="textbox"],input,textarea,select,button')) return true;
  }
  return false;
};

const hasSafeFallbackStyle = (style, allowOuterContain = false, allowAncestorIsolation = false) =>
  style.opacity === '1' && style.visibility === 'visible' &&
  style.contentVisibility === 'visible' && style.mixBlendMode === 'normal' &&
  style.clip === 'auto' && style.willChange === 'auto' &&
  (allowAncestorIsolation || style.isolation === 'auto') &&
  (style.contain === 'none' ||
    (allowOuterContain && style.contain.split(' ').every((value) => ['layout', 'style'].includes(value)))) &&
  ['filter', 'backdropFilter', 'clipPath', 'maskImage', 'perspective', 'transform', 'translate', 'rotate', 'scale']
    .every((key) => style[key] === 'none');

const isPaintless = (style) => style.backgroundColor === 'rgba(0, 0, 0, 0)' &&
  style.outlineStyle === 'none' && style.appearance === 'none' &&
  ['backgroundImage', 'borderImageSource', 'boxShadow', 'textShadow'].every((key) => style[key] === 'none') &&
  ['Top', 'Right', 'Bottom', 'Left'].every((side) => style[`border${side}Width`] === '0px');

const containsPoint = (x, y, rect) => Number.isFinite(rect?.left) &&
  x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;

const hasSafeAncestorChain = (element, x, y, stopAt = null) => {
  let current = element.parentElement;
  let depth = 0;
  while (current && current !== stopAt &&
    (depth < MAX_FALLBACK_ANCESTORS || current === document.documentElement)) {
    const style = getComputedStyle(current);
    if (!hasSafeFallbackStyle(style) ||
      style.zIndex !== 'auto' ||
      (style.position !== 'static' && style.position !== 'relative') ||
      !['visible', 'hidden'].includes(style.overflowX) ||
      !['visible', 'hidden'].includes(style.overflowY)) return false;
    if (style.overflowX === 'hidden' || style.overflowY === 'hidden') {
      const rect = current.getBoundingClientRect();
      const left = rect.left + current.clientLeft;
      const top = rect.top + current.clientTop;
      if ((style.overflowX === 'hidden' && (x < left || x >= left + current.clientWidth)) ||
        (style.overflowY === 'hidden' && (y < top || y >= top + current.clientHeight))) return false;
    }
    current = current.parentElement;
    depth++;
  }
  return current === stopAt || !current;
};

/**
 * HoverTextDetector - Utility for extracting text under the mouse cursor
 * Supports 'word', 'sentence', and 'container' scopes.
 */
export class HoverTextDetector {
  /**
   * Main entry point to detect text at a point
   * @param {number} x - Client X coordinate
   * @param {number} y - Client Y coordinate
   * @param {string} scope - 'word', 'sentence', or 'container'
   * @returns {Object|null} { text, element, rect } or null
   */
  static detect(x, y, scope = 'sentence', hit = this.getHitTestInfo(x, y)) {
    if (!hit) return null;
    if (!['word', 'sentence', 'container'].includes(scope)) return null;
    const range = this._getRangeAt(x, y, hit);
    if (!range) {
      // logger.debug('No range found at point');
      return null;
    }

    const node = range.startContainer;
    if (!node) return null;

    if (node.nodeType !== Node.TEXT_NODE) {
      logger.debug(`Range found but container is not a text node (type: ${node.nodeType}, tag: ${node.tagName})`);
      return this._detectTransparentOverlay(x, y, scope, hit, range);
    }

    // Check if the node is empty or just whitespace
    if (!node.textContent.trim()) {
      // logger.debug('Detected text node is empty or whitespace');
      return null;
    }

    logger.debug(`Detected text node: "${node.textContent.substring(0, 20)}..."`);

    let result = null;
    switch (scope) {
      case 'word':
        result = this._detectWord(range);
        break;
      case 'sentence':
        result = this._detectSentence(range);
        break;
      case 'container':
        result = this._detectContainer(node);
        break;
    }

    if (!result && scope !== 'container') {
      return this._detectTransparentOverlay(x, y, scope, hit, range, true);
    }

    // Ensure we always return the most stable block container for the element property,
    // while keeping the rect specific to the detection scope (word/sentence/container).
    if (result && result.element) {
      result.element = this._getClosestBlockContainer(result.element);
    }
    if (result) result.sourceNode = node;

    // Hit-test: Ensure the mouse is actually over the bounding box of the detected text
    // with a small tolerance for better UX.
    // Also verify using elementFromPoint to handle potential CSS transforms correctly.
    if (result && result.rect) {
      const tolerance = HIT_TEST_TOLERANCE;
      const isOverRect = (
        x >= result.rect.left - tolerance &&
        x <= result.rect.right + tolerance &&
        y >= result.rect.top - tolerance &&
        y <= result.rect.bottom + tolerance
      );

      if (!isOverRect) {
        logger.debug('Mouse is not directly over the detected text bounding box, skipping.');
        return this._detectTransparentOverlay(x, y, scope, hit, range, true);
      }

      // Verify the element at the point is actually our target or its descendant
      // This helps with CSS transforms where getBoundingClientRect might be misleading
      if (hit?.element && !this._isInHitBranch(range.startContainer, hit)) {
        logger.debug('Hit-test failed: caret is not in the current hit branch');
        return null;
      }
    }

    return result;
  }

  static _detectTransparentOverlay(x, y, scope, hit, range, geometryFailed = false) {
    const owner = hit?.element;
    const caretNode = range?.startContainer;
    const exactOwnerCaret = caretNode === owner;
    const sameOriginalBranch = caretNode?.nodeType === Node.TEXT_NODE && this._isInHitBranch(caretNode, hit);
    if ((!exactOwnerCaret && !(geometryFailed && sameOriginalBranch)) ||
      hit.shadowHit || hit.unsupported || owner?.getRootNode() !== document ||
      owner.namespaceURI !== 'http://www.w3.org/1999/xhtml') return null;
    if (!owner.matches?.('a[href]')) {
      return exactOwnerCaret ? this._detectHitElementText(x, y, scope, hit) : null;
    }

    const pointWithin = (rect, positive = false) => Number.isFinite(rect?.left) &&
      (!positive || (rect.width > 0 && rect.height > 0)) &&
      x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
    const ownerRects = owner.getClientRects();
    if (ownerRects.length > 32) return null;
    const insideOwner = [...ownerRects].some((rect) => pointWithin(rect));
    if (insideOwner && !exactOwnerCaret) return null;

    const stack = document.elementsFromPoint?.(x, y);
    const candidate = stack?.[1];
    const nestedUnderlay = candidate && candidate !== owner &&
      !owner.contains(candidate) && !candidate.contains(owner) &&
      candidate.parentElement !== owner.parentElement;
    if (stack?.[0] !== owner || !candidate ||
      (insideOwner
        ? !nestedUnderlay && candidate !== owner &&
          !owner.contains(candidate) && !candidate.contains(owner)
        : !nestedUnderlay &&
          (!candidate.matches?.('span,p,div') || candidate.parentElement !== owner.parentElement)) ||
      candidate.getRootNode() !== document ||
      candidate.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
      hasExcludedAncestor(owner) || hasExcludedAncestor(candidate)) return null;
    if (!insideOwner && candidate.childNodes.length > 8) return null;

    const unclipped = (style) => style.overflowX === 'visible' && style.overflowY === 'visible';
    const ownerStyle = getComputedStyle(owner);
    if (ownerStyle.position !== 'static' || !hasSafeFallbackStyle(ownerStyle) ||
      !isPaintless(ownerStyle) || !unclipped(ownerStyle)) return null;

    let containingBlock = null;
    let ancestor = owner.parentElement;
    let steps = 0;
    // Inspect at most 20 non-root ancestors, then the root itself as a fixed endpoint.
    for (; ancestor && (steps < 20 || ancestor === document.documentElement);
      ancestor = ancestor.parentElement, steps++) {
      const style = getComputedStyle(ancestor);
      if (!hasSafeFallbackStyle(style, Boolean(containingBlock), true) ||
        style.zIndex !== 'auto') return null;
      if (!unclipped(style)) {
        if (!containingBlock ||
          !['visible', 'hidden', 'auto', 'scroll'].includes(style.overflowX) ||
          !['visible', 'hidden', 'auto', 'scroll'].includes(style.overflowY)) return null;
        const rect = ancestor.getBoundingClientRect();
        const left = rect.left + ancestor.clientLeft;
        const top = rect.top + ancestor.clientTop;
        if ((style.overflowX !== 'visible' && (x < left || x >= left + ancestor.clientWidth)) ||
          (style.overflowY !== 'visible' && (y < top || y >= top + ancestor.clientHeight))) return null;
      }
      if (!containingBlock && style.position !== 'static') {
        if (style.position !== 'relative' || steps > 2 ||
          !pointWithin(ancestor.getBoundingClientRect())) return null;
        containingBlock = ancestor;
      }
    }
    if (!containingBlock || ancestor ||
      (nestedUnderlay && (!containingBlock.contains(candidate) ||
        !hasSafeAncestorChain(candidate, x, y, containingBlock)))) return null;

    let activeProxies = 0;
    for (const pseudo of ['::before', '::after']) {
      const style = getComputedStyle(owner, pseudo);
      if (['none', 'normal'].includes(style.content) || style.display === 'none') continue;
      if (style.content !== '""' || style.display !== 'block' ||
        style.position !== 'absolute' || !hasSafeFallbackStyle(style) ||
        !isPaintless(style) || !unclipped(style) ||
        !['top', 'right', 'bottom', 'left', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft']
          .every((key) => style[key] === '0px')) return null;
      if (style.pointerEvents === 'auto') {
        if (!(Number(style.zIndex) > 0)) return null;
        activeProxies++;
      } else if (style.pointerEvents !== 'none') return null;
    }
    if (activeProxies !== 1) return null;

    if (insideOwner) {
      if (!pointWithin(owner.getBoundingClientRect())) return null;
    } else {
      const candidateStyle = getComputedStyle(candidate);
      if (!hasSafeFallbackStyle(candidateStyle) || !unclipped(candidateStyle) ||
        candidateStyle.position !== 'static' || candidateStyle.zIndex !== 'auto' ||
        !pointWithin(candidate.getBoundingClientRect())) return null;
    }
    const blockSelectors = 'p, div, li, h1, h2, h3, h4, h5, h6, article, section, blockquote, td, th';
    let hasBoundedBlock = false;
    for (let current = candidate, depth = 0; current && depth < 20; current = current.parentElement, depth++) {
      if (current.matches(blockSelectors)) {
        hasBoundedBlock = true;
        break;
      }
    }
    if (!hasBoundedBlock) return null;
    if (!insideOwner || nestedUnderlay) {
      for (const pseudo of ['::before', '::after']) {
        if (!['none', 'normal'].includes(getComputedStyle(candidate, pseudo).content)) return null;
      }
    }
    const isSafeAnchorTextElement = (element) => {
      const style = getComputedStyle(element);
      const hasHiddenClip = style.overflowX === 'hidden' || style.overflowY === 'hidden';
      if (!hasSafeFallbackStyle(style) ||
        (!unclipped(style) && (!['visible', 'hidden'].includes(style.overflowX) ||
          !['visible', 'hidden'].includes(style.overflowY)))) return false;
      if (hasHiddenClip) {
        const rect = element.getBoundingClientRect();
        const left = rect.left + element.clientLeft;
        const top = rect.top + element.clientTop;
        if ((style.overflowX === 'hidden' && (x < left || x >= left + element.clientWidth)) ||
          (style.overflowY === 'hidden' && (y < top || y >= top + element.clientHeight)) ||
          (style.overflowY === 'hidden' && element.scrollHeight > element.clientHeight + 1) ||
          (style.overflowX === 'hidden' && element.scrollWidth > element.clientWidth &&
            style.textOverflow !== 'clip')) return false;
      }
      return !hasExcludedAncestor(element) && style.position === 'static' && style.zIndex === 'auto' &&
        ['::before', '::after'].every((pseudo) =>
          ['none', 'normal'].includes(getComputedStyle(element, pseudo).content));
    };
    const budget = { visitedNodes: 0, remainingProbes: MAX_FALLBACK_GRAPHEMES };
    const ownerScan = insideOwner
      ? this._findUniqueTextPosition(owner, x, y, true, isSafeAnchorTextElement, candidate, budget)
      : null;
    let found = ownerScan?.found;
    if (!found && (!insideOwner || (nestedUnderlay && ownerScan?.complete && !ownerScan.hasText))) {
      if (nestedUnderlay &&
        (!isSafeAnchorTextElement(candidate) || !pointWithin(candidate.getBoundingClientRect()))) return null;
      found = this._findUniqueTextPosition(
        candidate, x, y, nestedUnderlay, isSafeAnchorTextElement, candidate, budget
      )?.found;
    }
    if (found && candidate !== owner && candidate.contains(owner) &&
      !owner.contains(found.node)) return null;
    if (!found) return null;

    const detected = scope === 'word'
      ? this._detectWord({ startContainer: found.node, startOffset: found.index })
      : scope === 'sentence'
        ? this._detectSentence({ startContainer: found.node, startOffset: found.index })
        : this._detectContainer(found.node);
    if (!detected?.rect || !pointWithin(detected.rect, true)) return null;
    detected.element = this._getClosestBlockContainer(detected.element);
    detected.sourceNode = found.node;
    detected.proxyOwner = owner;
    return detected;
  }

  static _detectHitElementText(x, y, scope, hit) {
    const owner = hit.element;
    const hasSafeClip = (element, style) => {
      if (!['visible', 'hidden'].includes(style.overflowX) ||
        !['visible', 'hidden'].includes(style.overflowY)) return false;
      if (style.overflowX === 'visible' && style.overflowY === 'visible') return true;
      const rect = element.getBoundingClientRect();
      const left = rect.left + element.clientLeft;
      const top = rect.top + element.clientTop;
      return !(style.overflowX === 'hidden' && (x < left || x >= left + element.clientWidth)) &&
        !(style.overflowY === 'hidden' && (y < top || y >= top + element.clientHeight)) &&
        !(style.overflowY === 'hidden' && element.scrollHeight > element.clientHeight + 1) &&
        !(style.overflowX === 'hidden' && element.scrollWidth > element.clientWidth &&
          style.textOverflow !== 'clip');
    };
    const stack = document.elementsFromPoint?.(x, y);
    const ownerStyle = getComputedStyle(owner);
    if ((stack && stack[0] !== owner) || hasExcludedAncestor(owner) ||
      owner.getClientRects().length > 32 || !containsPoint(x, y, owner.getBoundingClientRect()) ||
      !hasSafeFallbackStyle(ownerStyle) || ownerStyle.display === 'none' ||
      ownerStyle.zIndex !== 'auto' || ownerStyle.isolation !== 'auto' ||
      !['static', 'relative'].includes(ownerStyle.position) ||
      !hasSafeClip(owner, ownerStyle) || !hasSafeAncestorChain(owner, x, y)) return null;

    for (const pseudo of ['::before', '::after']) {
      const style = getComputedStyle(owner, pseudo);
      if (['none', 'normal'].includes(style.content) || style.display === 'none') continue;
      if (style.content !== '""' || style.display !== 'block' ||
        style.position !== 'absolute' || !hasSafeFallbackStyle(style) || !isPaintless(style) ||
        style.pointerEvents !== 'auto' || !(Number(style.zIndex) > 0) ||
        !['top', 'right', 'bottom', 'left', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft']
          .every((key) => style[key] === '0px')) return null;
    }

    const isSafeTextElement = (element, blockers) => {
      const style = getComputedStyle(element);
      if (hasExcludedAncestor(element) || !hasSafeFallbackStyle(style) || !hasSafeClip(element, style) ||
        !hasSafeAncestorChain(element, x, y, owner) ||
        style.position !== 'static' || style.zIndex !== 'auto' ||
        !['::before', '::after'].every((pseudo) =>
          ['none', 'normal'].includes(getComputedStyle(element, pseudo).content))) return false;
      const tag = element.localName;
      const replaced = ['img', 'canvas', 'video', 'iframe', 'object', 'embed', 'svg'].includes(tag);
      if (containsPoint(x, y, element.getBoundingClientRect()) &&
        (replaced || !isPaintless(style))) blockers.push(element);
      return true;
    };
    const blockers = [];
    const ownerScan = this._findUniqueTextPosition(owner, x, y, true,
      (element) => isSafeTextElement(element, blockers), owner);
    const found = ownerScan?.found;
    if (!found) return null;
    if (blockers.some((blocker) => !blocker.contains(found.node))) return null;
    let detected = scope === 'word'
      ? this._detectWord({ startContainer: found.node, startOffset: found.index })
      : scope === 'sentence'
        ? this._detectSentence({ startContainer: found.node, startOffset: found.index })
        : this._detectContainer(found.node);
    if (!detected?.rect || !containsPoint(x, y, detected.rect)) return null;
    detected.element = this._getClosestBlockContainer(detected.element);
    detected.sourceNode = found.node;
    detected.proxyOwner = owner;
    return detected;
  }

  static _findUniqueTextPosition(candidate, x, y, includeNested = false,
    isSafeElement = () => true, hitBranch = candidate,
    budget = { visitedNodes: 0, remainingProbes: MAX_FALLBACK_GRAPHEMES }) {
    if (typeof Intl.Segmenter !== 'function') return null;
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    const range = document.createRange();
    const isAtPoint = (rect) => Number.isFinite(rect?.left) && rect.width > 0 && rect.height > 0 &&
      x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
    budget.coarseRanges ??= 0;
    let found = null;
    let hasText = false;
    let text = '';
    const visit = (node) => {
      if (++budget.visitedNodes > MAX_FALLBACK_NODES) return false;
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.length > 256) return false;
        hasText ||= Boolean(node.data.trim());
        text += node.data;
        const graphemes = [...segmenter.segment(node.data)].filter(({ segment }) => segment.trim());
        const needsNarrowing = graphemes.length > budget.remainingProbes;
        const parentStyle = needsNarrowing && node.parentElement ? getComputedStyle(node.parentElement) : null;
        const writingMode = parentStyle?.writingMode;
        const writingModeKnown = typeof writingMode === 'string' && writingMode.length > 0;
        const verticalWriting = writingMode?.startsWith('vertical') || writingMode?.startsWith('sideways');
        const spacingIsNonnegative = (spacing) => spacing === 'normal' ||
          (Number.isFinite(parseFloat(spacing)) && parseFloat(spacing) >= 0);
        const inlineGeometrySafe = spacingIsNonnegative(parentStyle?.letterSpacing) &&
          spacingIsNonnegative(parentStyle?.wordSpacing);
        for (let start = 0; start < graphemes.length;) {
          let end = graphemes.length;
          if (needsNarrowing) {
            end = Math.min(start + FALLBACK_COARSE_CHUNK_SIZE, graphemes.length);
            if (++budget.coarseRanges > MAX_FALLBACK_COARSE_RANGES) return false;
            range.setStart(node, graphemes[start].index);
            const last = graphemes[end - 1];
            range.setEnd(node, last.index + last.segment.length);
            const coarseRects = range.getClientRects();
            if (!coarseRects.length || coarseRects.length > MAX_FALLBACK_COARSE_RECTS) return false;
            const rectList = [...coarseRects];
            if (rectList.some((rect) => !Number.isFinite(rect?.left) || !Number.isFinite(rect?.top) ||
              !Number.isFinite(rect?.right) || !Number.isFinite(rect?.bottom) ||
              rect.width <= 0 || rect.height <= 0)) return false;
            // Negative letter or word spacing can make inline advances nonmonotonic.
            const mayContain = !writingModeKnown || rectList.some((rect) =>
              (verticalWriting ? x >= rect.left && x < rect.right : y >= rect.top && y < rect.bottom) &&
              (!inlineGeometrySafe || (verticalWriting
                ? y >= rect.top && y < rect.bottom
                : x >= rect.left && x < rect.right)));
            if (!mayContain) {
              start = end;
              continue;
            }
          }
          for (let index = start; index < end; index++) {
            const { segment, index: offset } = graphemes[index];
            if (--budget.remainingProbes < 0) return false;
            range.setStart(node, offset);
            range.setEnd(node, offset + segment.length);
            const rects = range.getClientRects();
            if (rects.length > 4) return false;
            if ([...rects].some(isAtPoint)) {
              if (found) return false;
              found = { node, index: offset };
            }
          }
          start = end;
        }
      } else if (includeNested && node.nodeType === Node.ELEMENT_NODE) {
        if (!isSafeElement(node)) return false;
        for (const child of node.childNodes) {
          if (!visit(child)) return false;
        }
      }
      return true;
    };
    let complete = true;
    for (const child of candidate.childNodes) {
      if (!visit(child)) {
        complete = false;
        break;
      }
    }
    if (found && !this._isInHitBranch(found.node, { element: hitBranch })) found = null;
    if (!complete) found = null;
    return { found, hasText, text, complete };
  }

  /**
   * Internal helper to get browser range at point
   * @private
   */
  static getHitTestInfo(x, y) {
    if (typeof document.elementFromPoint !== 'function') {
      return { element: null, elements: [], roots: [], shadowHit: false };
    }
    let element = document.elementFromPoint(x, y);
    if (!element) return null;
    const roots = [];
    const elements = [element];
    const visited = new Set(elements);
    while (element.shadowRoot?.mode === 'open') {
      const root = element.shadowRoot;
      if (typeof root.elementFromPoint !== 'function') {
        return { element, elements, roots, shadowHit: true, unsupported: true };
      }
      const inner = root.elementFromPoint(x, y);
      if (!inner) return { element, elements, roots, shadowHit: true, unsupported: true };
      if (visited.has(inner)) return { element, elements, roots, shadowHit: true, unsupported: true };
      roots.push(root);
      element = inner;
      elements.push(element);
      visited.add(element);
    }
    return { element, elements, roots, shadowHit: roots.length > 0 };
  }

  static _getRangeAt(x, y, hit = this.getHitTestInfo(x, y)) {
    try {
      if (hit?.unsupported) return null;
      if (hit?.shadowHit) {
        const hasSlotHit = hit.elements.some((element) => element.localName === 'slot');
        let pos;
        if (document.caretPositionFromPoint) {
          try {
            pos = document.caretPositionFromPoint(x, y, { shadowRoots: hit.roots });
          } catch (error) {
            if (!hasSlotHit) throw error;
          }
        }
        if (pos && this._isInHitBranch(pos.offsetNode, hit)) {
          return this._rangeFromCaretPosition(pos);
        }
        if (!hasSlotHit) return null;
        const range = this._getLegacyRangeAt(x, y);
        return range && this._isInHitBranch(range.startContainer, hit) ? range : null;
      }
      if (document.caretRangeFromPoint) {
        return document.caretRangeFromPoint(x, y);
      } else if (document.caretPositionFromPoint) {
        const pos = document.caretPositionFromPoint(x, y);
        if (!pos) return null;
        const range = document.createRange();
        range.setStart(pos.offsetNode, pos.offset);
        range.setEnd(pos.offsetNode, pos.offset);
        return range;
      }
    } catch (e) {
      logger.error('Error getting range at point:', e);
    }
    return null;
  }

  static _getLegacyRangeAt(x, y) {
    if (document.caretRangeFromPoint) {
      const range = document.caretRangeFromPoint(x, y);
      if (range) return range;
    }
    if (document.caretPositionFromPoint) {
      const pos = document.caretPositionFromPoint(x, y);
      if (pos) return this._rangeFromCaretPosition(pos);
    }
    return null;
  }

  static _rangeFromCaretPosition(pos) {
    const range = document.createRange();
    range.setStart(pos.offsetNode, pos.offset);
    range.setEnd(pos.offsetNode, pos.offset);
    return range;
  }

  static _isInHitBranch(node, hit) {
    if (!node || !hit?.element) return false;
    const ancestors = new Set();
    for (let current = node.nodeType === Node.ELEMENT_NODE ? node : (node.assignedSlot || node.parentElement);
      current; current = current.assignedSlot || current.parentElement) {
      ancestors.add(current);
      if (current === hit.element) return true;
    }
    // Light DOM content assigned to a slot remains in the document tree; the
    // composed ancestor walk above verifies that exact slot branch.
    return ancestors.has(hit.element);
  }

  /**
   * Extract the word at the given range
   * @private
   */
  static _detectWord(range) {
    const node = range.startContainer;
    const offset = range.startOffset;
    const text = node.textContent;

    // 1. Primary approach: Use Intl.Segmenter (Modern, supports all languages including CJK)
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      try {
        const lang = document.documentElement.lang || 'en';
        const segmenter = new Intl.Segmenter(lang, { granularity: 'word' });
        const segments = segmenter.segment(text);
        
        for (const segment of segments) {
          if (offset >= segment.index && offset < segment.index + segment.segment.length) {
            // Only accept word-like segments (skips whitespace/punctuation)
            if (!segment.isWordLike) return null;
            
            const word = segment.segment.trim();
            if (!word) return null;

            const wordRange = document.createRange();
            wordRange.setStart(node, segment.index);
            wordRange.setEnd(node, segment.index + segment.segment.length);
            
            return {
              text: word,
              element: node.parentElement,
              rect: wordRange.getBoundingClientRect()
            };
          }
        }
      } catch (e) {
        logger.debug('Intl.Segmenter failed, falling back to manual detection', e);
      }
    }

    // 2. Fallback approach: Manual boundary detection using Unicode-aware regex
    let start = offset;
    while (start > 0 && !this._isSeparator(text[start - 1])) {
      start--;
    }

    let end = offset;
    while (end < text.length && !this._isSeparator(text[end])) {
      end++;
    }

    const word = text.substring(start, end).trim();
    if (!word) return null;

    const wordRange = document.createRange();
    wordRange.setStart(node, start);
    wordRange.setEnd(node, end);

    return {
      text: word,
      element: node.parentElement,
      rect: wordRange.getBoundingClientRect()
    };
  }

  /**
   * Extract the sentence at the given range
   * @private
   */
  static _detectSentence(range) {
    const node = range.startContainer;
    const offset = range.startOffset;
    const text = node.textContent;

    // Sentence separators including Persian/Arabic (؟ and ؛)
    const separators = /[.!?\n\r؟؛]/;

    // Find sentence boundaries within the same text node
    let start = offset;
    while (start > 0 && !separators.test(text[start - 1])) {
      start--;
    }

    let end = offset;
    while (end < text.length && !separators.test(text[end])) {
      end++;
    }

    const sentence = text.substring(start, end).trim();
    if (!sentence) return null;

    const sentenceRange = document.createRange();
    sentenceRange.setStart(node, start);
    sentenceRange.setEnd(node, end);

    return {
      text: sentence,
      element: node.parentElement,
      rect: sentenceRange.getBoundingClientRect()
    };
  }

  /**
   * Extract text from the nearest container
   * @private
   */
  static _detectContainer(node) {
    const element = node.parentElement;
    if (!element) return null;

    // Find the closest meaningful block container
    const blockSelectors = 'p, div, li, h1, h2, h3, h4, h5, h6, article, section, blockquote, td, th';
    const container = element.closest(blockSelectors) || element;

    const text = container.textContent.trim();
    if (!text) return null;

    return {
      text: text,
      element: container,
      rect: container.getBoundingClientRect()
    };
  }

  /**
   * Helper to find the nearest meaningful block container.
   * Helps in providing stable event targets.
   * @private
   */
  static _getClosestBlockContainer(element) {
    if (!element) return null;
    const blockSelectors = 'p, div, li, h1, h2, h3, h4, h5, h6, article, section, blockquote, td, th';
    return element.closest(blockSelectors) || element;
  }

  /**
   * Helper to check for word separators.
   * Improved to support Unicode and correctly handle Persian ZWNJ (\u200C).
   * @private
   */
  static _isSeparator(char) {
    // A separator is anything that is NOT a Letter, Mark (accents), or Number.
    // Note: \u200C (ZWNJ) is technically a 'Format' character, not a letter, 
    // so we explicitly exclude it from being a separator.
    if (char === '\u200C') return false; 
    
    // Using Unicode property escapes for broad language support
    // L: Letter, M: Mark (diacritics/accents), N: Number
    return !/[\p{L}\p{M}\p{N}]/u.test(char);
  }
}
