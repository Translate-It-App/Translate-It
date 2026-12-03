import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';

const logger = getScopedLogger(LOG_COMPONENTS.ON_HOVER, 'HoverTextDetector');

// Hit-test tolerance in pixels - small buffer for better UX when mouse is near text edges
const HIT_TEST_TOLERANCE = 5;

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
  static detect(x, y, scope = 'sentence') {
    const hit = this.getHitTestInfo(x, y);
    if (!hit) return null;
    const range = this._getRangeAt(x, y, hit);
    if (!range) {
      // logger.debug('No range found at point');
      return null;
    }

    const node = range.startContainer;
    if (!node) return null;

    if (node.nodeType !== Node.TEXT_NODE) {
      logger.debug(`Range found but container is not a text node (type: ${node.nodeType}, tag: ${node.tagName})`);
      return null;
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
        return null;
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
