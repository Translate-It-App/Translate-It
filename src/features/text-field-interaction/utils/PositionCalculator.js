/**
 * PositionCalculator - Smart positioning utility for text field icons
 * 
 * Keeps icons inside the visible field and avoids viewport and control collisions.
 */

import { getScopedLogger } from "@/shared/logging/logger.js";
import { LOG_COMPONENTS } from "@/shared/logging/logConstants.js";
import { textFieldIconConfig } from '../config/positioning.js';
import { UI_HOST_IDS } from '@/shared/constants/ui.js';

export class PositionCalculator {
  static logger = getScopedLogger(LOG_COMPONENTS.TEXT_FIELD_INTERACTION, 'PositionCalculator');
  
  // Default icon size - from config
  static get DEFAULT_ICON_SIZE() {
    return textFieldIconConfig.appearance.sizes[textFieldIconConfig.appearance.defaultSize];
  }
  
  // Distance from target element - from config
  static get ELEMENT_MARGIN() {
    return textFieldIconConfig.positioning.elementMargin;
  }
  
  /**
   * Calculate optimal position for text field icon
   * @param {Element} element - Target input element
   * @param {Object} iconSize - Icon dimensions {width, height}
   * @param {Object} options - Additional options
   * @returns {Object} Optimal position with placement info
   */
  static calculateOptimalPosition(element, iconSize = null, options = {}) {
    if (!element?.getBoundingClientRect || !element.isConnected) return null;
    const doc = element.ownerDocument;
    const win = doc?.defaultView;
    if (!doc || !win) return null;
    const presentationWidth = this.getPresentationViewportWidth(win);
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const fieldStyle = win.getComputedStyle(element);
    if (fieldStyle.display === 'none' || fieldStyle.visibility === 'hidden' ||
        fieldStyle.contentVisibility === 'hidden' || fieldStyle.opacity === '0') return null;
    const visualViewport = win.visualViewport;
    const documentElement = doc.documentElement;
    const viewport = {
      left: visualViewport?.offsetLeft || 0,
      top: visualViewport?.offsetTop || 0,
      width: Math.min(visualViewport?.width || win.innerWidth, documentElement.clientWidth || win.innerWidth),
      height: Math.min(visualViewport?.height || win.innerHeight, documentElement.clientHeight || win.innerHeight),
      scrollX: win.scrollX,
      scrollY: win.scrollY
    };
    const visible = { left: viewport.left, top: viewport.top, right: viewport.left + viewport.width, bottom: viewport.top + viewport.height };
    let node = element;
    const visited = new Set();
    while (node && !visited.has(node)) {
      visited.add(node);
      if (node.nodeType === 1 && node !== element) {
        const style = win.getComputedStyle(node);
        if (style.display === 'none' || style.contentVisibility === 'hidden' || style.opacity === '0') return null;
        const clipsX = /^(auto|scroll|hidden|clip)$/.test(style.overflowX);
        const clipsY = /^(auto|scroll|hidden|clip)$/.test(style.overflowY);
        if (clipsX || clipsY) {
          const box = node.getBoundingClientRect();
          const scaleX = box.width / (node.offsetWidth || box.width || 1);
          const scaleY = box.height / (node.offsetHeight || box.height || 1);
          const left = box.left + (node.clientLeft || 0) * scaleX;
          const top = box.top + (node.clientTop || 0) * scaleY;
          if (clipsX) {
            visible.left = Math.max(visible.left, left);
            visible.right = Math.min(visible.right, left + node.clientWidth * scaleX);
          }
          if (clipsY) {
            visible.top = Math.max(visible.top, top);
            visible.bottom = Math.min(visible.bottom, top + node.clientHeight * scaleY);
          }
        }
      }
      if (node.assignedSlot) node = node.assignedSlot;
      else if (node.parentElement) node = node.parentElement;
      else {
        const root = node.getRootNode?.();
        node = root?.host || null;
      }
    }
    visible.left = Math.max(visible.left, rect.left);
    visible.top = Math.max(visible.top, rect.top);
    visible.right = Math.min(visible.right, rect.right);
    visible.bottom = Math.min(visible.bottom, rect.bottom);
    const fieldScaleX = rect.width / (element.offsetWidth || rect.width || 1);
    const fieldScaleY = rect.height / (element.offsetHeight || rect.height || 1);
    const clientWidth = element.clientWidth * fieldScaleX;
    const clientHeight = element.clientHeight * fieldScaleY;
    if (clientWidth > 0 && clientHeight > 0) {
      visible.left = Math.max(visible.left, rect.left + element.clientLeft * fieldScaleX);
      visible.top = Math.max(visible.top, rect.top + element.clientTop * fieldScaleY);
      visible.right = Math.min(visible.right, rect.left + element.clientLeft * fieldScaleX + clientWidth);
      visible.bottom = Math.min(visible.bottom, rect.top + element.clientTop * fieldScaleY + clientHeight);
    }
    if (element.matches?.('input[type="search"]')) {
      const reserve = Math.min(20, (visible.right - visible.left) / 2);
      if (win.getComputedStyle(element).direction === 'rtl') visible.left += reserve;
      else visible.right -= reserve;
    }
    this.clipToAccessibleParentFrame(element, visible);
    if (visible.right <= visible.left || visible.bottom <= visible.top) return null;
    const baseSize = iconSize || (presentationWidth <= textFieldIconConfig.responsive.mobileBreakpoint
      ? { width: 32, height: 32 }
      : this.DEFAULT_ICON_SIZE);
    const fallback = () => !iconSize && presentationWidth > textFieldIconConfig.responsive.mobileBreakpoint && options.allowCompactFallback !== false
      ? this.calculateOptimalPosition(element, { width: 24, height: 24 }, { ...options, allowCompactFallback: false })
      : null;
    if (visible.right - visible.left < baseSize.width || visible.bottom - visible.top < baseSize.height) return fallback();
    const actualSize = baseSize;
    const marginX = Math.min(this.ELEMENT_MARGIN, (visible.right - visible.left - actualSize.width) / 2);
    const marginY = Math.min(this.ELEMENT_MARGIN, (visible.bottom - visible.top - actualSize.height) / 2);
    const rtl = fieldStyle.direction === 'rtl';
    const multiline = this.isMultilineElement(element);
    const bottomAlign = multiline && visible.bottom - visible.top >= actualSize.height + this.ELEMENT_MARGIN * 2;
    const inlineEnd = rtl ? visible.left + marginX : visible.right - actualSize.width - marginX;
    const inlineStart = rtl ? visible.right - actualSize.width - marginX : visible.left + marginX;
    const centerTop = visible.top + (visible.bottom - visible.top - actualSize.height) / 2;
    const positions = bottomAlign
      ? [
          { top: visible.bottom - actualSize.height - marginY, left: inlineEnd, placement: rtl ? 'inside-bottom-left' : 'inside-bottom-right' },
          { top: visible.bottom - actualSize.height - marginY, left: inlineStart, placement: rtl ? 'inside-bottom-right' : 'inside-bottom-left' },
          { top: visible.top + marginY, left: inlineEnd, placement: rtl ? 'inside-top-left' : 'inside-top-right' },
          { top: visible.top + marginY, left: inlineStart, placement: rtl ? 'inside-top-right' : 'inside-top-left' }
        ]
      : [
          { top: centerTop, left: inlineEnd, placement: rtl ? 'inside-left' : 'inside-right' },
          { top: centerTop, left: inlineStart, placement: rtl ? 'inside-right' : 'inside-left' }
        ];
    const fit = positions.find(pos => pos.left >= viewport.left && pos.top >= viewport.top &&
      pos.left + actualSize.width <= viewport.left + viewport.width && pos.top + actualSize.height <= viewport.top + viewport.height &&
      (!options.checkCollisions || !textFieldIconConfig.positioning.collision.enabled || !this.hasCollision(pos, actualSize, element)));
    if (!fit) return fallback();
    const position = { ...fit, width: actualSize.width, height: actualSize.height };
    if ((options.positioningMode || textFieldIconConfig.positioning.defaultPositioningMode) === 'absolute') {
      position.top += viewport.scrollY;
      position.left += viewport.scrollX;
    }
    return position;
  }

  static getPresentationViewportWidth(win) {
    const width = win.innerWidth;
    try {
      return win.top?.innerWidth ?? width;
    } catch {
      // Cross-origin ancestors cannot be inspected; retain the field viewport fallback.
      return width;
    }
  }

  /**
   * Check if element is multiline (textarea, contenteditable, or WYSIWYG editor)
   * @param {Element} element - Element to check
   * @returns {boolean} Whether element is multiline
   */
  static isMultilineElement(element) {
    if (!element) return false;
    
    // Check for textarea
    if (element.tagName === 'TEXTAREA') {
      return true;
    }
    
    // Check for contenteditable
    if (element.isContentEditable || element.getAttribute('contenteditable') === 'true') {
      return true;
    }
    
    // Check for WYSIWYG editors (from config)
    const wysiwygSelectors = textFieldIconConfig.detection.wysiwyg.selectors;
    if (element.closest(wysiwygSelectors.join(', '))) {
      return true;
    }
    
    return false;
  }

  static clipToAccessibleParentFrame(element, visible) {
    let win = element.ownerDocument.defaultView;
    let scaleX = 1, scaleY = 1, offsetX = 0, offsetY = 0;
    while (win) {
      let frame;
      try { frame = win.frameElement; } catch { return; }
      if (!frame) break;
      const parentWin = frame.ownerDocument.defaultView;
      if (!parentWin) break;
      const frameRect = frame.getBoundingClientRect();
      const frameStyle = parentWin.getComputedStyle(frame);
      const sx = frameRect.width / (frame.offsetWidth || frameRect.width || 1);
      const sy = frameRect.height / (frame.offsetHeight || frameRect.height || 1);
      const paddingLeft = parseFloat(frameStyle.paddingLeft) || 0;
      const paddingTop = parseFloat(frameStyle.paddingTop) || 0;
      const contentLeft = frameRect.left + (frame.clientLeft + paddingLeft) * sx;
      const contentTop = frameRect.top + (frame.clientTop + paddingTop) * sy;
      const contentWidth = (frame.clientWidth - paddingLeft - (parseFloat(frameStyle.paddingRight) || 0)) * sx;
      const contentHeight = (frame.clientHeight - paddingTop - (parseFloat(frameStyle.paddingBottom) || 0)) * sy;
      // iframe content dimensions map to the child layout viewport (including
      // its scrollbar), not the root element's scrollport client dimensions.
      const childWidth = win.innerWidth;
      const childHeight = win.innerHeight;
      const visual = parentWin.visualViewport;
      const viewportLeft = visual?.offsetLeft || 0;
      const viewportTop = visual?.offsetTop || 0;
      const clip = {
        left: Math.max(viewportLeft, contentLeft),
        top: Math.max(viewportTop, contentTop),
        right: Math.min(contentLeft + contentWidth, viewportLeft + (visual?.width || parentWin.document.documentElement.clientWidth || parentWin.innerWidth)),
        bottom: Math.min(contentTop + contentHeight, viewportTop + (visual?.height || parentWin.document.documentElement.clientHeight || parentWin.innerHeight))
      };
      if (frameStyle.display === 'none' || frameStyle.visibility === 'hidden' || frameStyle.contentVisibility === 'hidden' || frameStyle.opacity === '0') clip.right = clip.left;
      let node = frame.assignedSlot || frame.parentElement || frame.getRootNode?.().host;
      const seen = new Set();
      while (node && !seen.has(node)) {
        seen.add(node);
        if (node.nodeType === 1) {
          const style = parentWin.getComputedStyle(node);
          if (style.display === 'none' || style.contentVisibility === 'hidden' || style.opacity === '0') clip.right = clip.left;
          const clipsX = /^(auto|scroll|hidden|clip)$/.test(style.overflowX);
          const clipsY = /^(auto|scroll|hidden|clip)$/.test(style.overflowY);
          if (clipsX || clipsY) {
            const rect = node.getBoundingClientRect();
            const nx = rect.width / (node.offsetWidth || rect.width || 1);
            const ny = rect.height / (node.offsetHeight || rect.height || 1);
            if (clipsX) {
              clip.left = Math.max(clip.left, rect.left + node.clientLeft * nx);
              clip.right = Math.min(clip.right, rect.left + (node.clientLeft + node.clientWidth) * nx);
            }
            if (clipsY) {
              clip.top = Math.max(clip.top, rect.top + node.clientTop * ny);
              clip.bottom = Math.min(clip.bottom, rect.top + (node.clientTop + node.clientHeight) * ny);
            }
          }
        }
        node = node.assignedSlot || node.parentElement || node.getRootNode?.().host || null;
      }
      if (!(contentWidth > 0 && contentHeight > 0 && childWidth > 0 && childHeight > 0)) {
        visible.right = visible.left;
        return;
      }
      // Compose into the parent's layout-viewport coordinates before mapping its clip back.
      const tx = contentWidth / childWidth;
      const ty = contentHeight / childHeight;
      offsetX = contentLeft + offsetX * tx;
      offsetY = contentTop + offsetY * ty;
      scaleX *= tx;
      scaleY *= ty;
      visible.left = Math.max(visible.left, (clip.left - offsetX) / scaleX);
      visible.right = Math.min(visible.right, (clip.right - offsetX) / scaleX);
      visible.top = Math.max(visible.top, (clip.top - offsetY) / scaleY);
      visible.bottom = Math.min(visible.bottom, (clip.bottom - offsetY) / scaleY);
      win = parentWin;
    }
  }

  /**
   * Check for collision with other elements
   * @param {Object} position - Position to check
   * @param {Object} iconSize - Icon dimensions  
   * @param {Element} targetElement - Target element to ignore
   * @returns {boolean} Whether there's a collision
   */
  static hasCollision(position, iconSize, targetElement) {
    // Create temporary element to test for collision
    const testRect = {
      left: position.left,
      top: position.top,
      right: position.left + iconSize.width,
      bottom: position.top + iconSize.height
    };

    // Get elements at the potential icon position
    const doc = targetElement.ownerDocument;
    const x = position.left + iconSize.width / 2;
    const y = position.top + iconSize.height / 2;
    const ancestors = new Set([targetElement]);
    const slotHostRepresentatives = new Set();
    const stacks = [];
    const queriedRoots = new Set();
    let documentAnchor = targetElement;
    for (let node = targetElement; node;) {
      const root = node.getRootNode?.();
      if (root?.host && root.mode === 'open' && !queriedRoots.has(root)) {
        queriedRoots.add(root);
        stacks.push({ hits: root.elementsFromPoint?.(x, y) || [], anchor: node });
      }
      if (node.assignedSlot) slotHostRepresentatives.add(node.assignedSlot);
      node = node.assignedSlot || node.parentElement || root?.host;
      if (!node || ancestors.has(node)) break;
      ancestors.add(node);
      if (root?.host && node === root.host) slotHostRepresentatives.add(node);
      if (root?.host && node === root.host && node.ownerDocument === doc && targetElement.getRootNode?.() !== doc) documentAnchor = node;
    }
    // Each hit-test stack has its own paint order; never merge them.
    stacks.unshift({ hits: doc.elementsFromPoint?.(x, y) || [], anchor: documentAnchor });

    // Filter out the target element and document/body
    const inExtensionHost = (element) => {
      let node = element;
      const visited = new Set();
      while (node && !visited.has(node)) {
        visited.add(node);
        if (node.id === UI_HOST_IDS.MAIN || node.id === UI_HOST_IDS.IFRAME) return true;
        node = node.parentElement || node.getRootNode?.().host || null;
      }
      return false;
    };
    const collidingElements = stacks.flatMap(({ hits, anchor }) => {
      const anchorIndex = hits.indexOf(anchor);
      if (anchorIndex >= 0) return hits.slice(0, anchorIndex + 1);

      const targetIndex = hits.indexOf(targetElement);
      const composedAncestorIndex = targetIndex >= 0
        ? targetIndex
        : hits.findIndex(element => slotHostRepresentatives.has(element));
      return composedAncestorIndex < 0 ? hits : hits.slice(0, composedAncestorIndex + 1);
    }).filter(el =>
      !ancestors.has(el) && el !== doc.documentElement && el !== doc.body && !inExtensionHost(el) &&
      !(targetElement.contains(el) && !el.matches?.('button,input,select,textarea,[role="button"],[contenteditable]')) &&
      !el.contains?.(targetElement)
    );

    // Check if any colliding element has significant overlap
    for (const element of collidingElements) {
      const elementRect = element.getBoundingClientRect();
      
      // Calculate overlap area
      const overlapWidth = Math.max(0, Math.min(testRect.right, elementRect.right) - Math.max(testRect.left, elementRect.left));
      const overlapHeight = Math.max(0, Math.min(testRect.bottom, elementRect.bottom) - Math.max(testRect.top, elementRect.top));
      const overlapArea = overlapWidth * overlapHeight;
      
      // If overlap is more than 30% of icon area, consider it a collision
      const iconArea = iconSize.width * iconSize.height;
      if (overlapArea > iconArea * textFieldIconConfig.positioning.collision.overlapThreshold) {
        this.logger.debug('Collision detected with element:', element.tagName);
        return true;
      }
    }

    return false;
  }

  /**
   * Get viewport information
   * @returns {Object} Viewport dimensions and scroll position
   */
  static getViewportInfo(win = window) {
    const doc = win.document;
    return {
      width: win.visualViewport?.width || doc.documentElement.clientWidth || win.innerWidth,
      height: win.visualViewport?.height || doc.documentElement.clientHeight || win.innerHeight,
      scrollX: win.pageXOffset || doc.documentElement.scrollLeft,
      scrollY: win.pageYOffset || doc.documentElement.scrollTop
    };
  }

  /**
   * Convert position from viewport-relative (fixed) to document-relative (absolute)
   * @param {Object} position - Position object to convert
   * @param {Object} viewport - Viewport information
   */
  static convertToAbsolutePosition(position, viewport) {
    if (!position || !viewport) return;

    // Add scroll offsets to convert from fixed to absolute positioning
    position.top += viewport.scrollY;
    position.left += viewport.scrollX;
  }

  /**
   * Get position data for debugging
   * @param {Element} element - Target element
   * @returns {Object} Debug information
   */
  static getDebugInfo(element) {
    if (!element) return { error: 'No element provided' };

    const rect = element.getBoundingClientRect();
    const viewport = this.getViewportInfo(element.ownerDocument.defaultView);
    const position = this.calculateOptimalPosition(element, null, { checkCollisions: true });
    
    return {
      element: {
        tag: element.tagName,
        id: element.id,
        class: element.className
      },
      rect,
      viewport,
      position
    };
  }
}
