/**
 * ElementAttachment - Manages icon lifecycle and positioning updates
 * 
 * Handles the attachment of text field icons to their target elements,
 * automatically updating position on scroll/resize and managing cleanup.
 */

import { getScopedLogger } from "@/shared/logging/logger.js";
import { LOG_COMPONENTS } from "@/shared/logging/logConstants.js";
import { PositionCalculator } from "./PositionCalculator.js";
import ResourceTracker from '@/core/memory/ResourceTracker.js';
import { textFieldIconConfig } from '../config/positioning.js';

export class ElementAttachment extends ResourceTracker {
  constructor(iconId, targetElement, iconUpdateCallback, positioningMode = null, initialPosition = undefined) {
    super(`element-attachment-${iconId}`);

    this.iconId = iconId;
    this.targetElement = targetElement;
    this.iconUpdateCallback = iconUpdateCallback; // Function to update icon position
    this.positioningMode = positioningMode || textFieldIconConfig.positioning.defaultPositioningMode;
    this.initialPosition = initialPosition;
    this.hasInitialPosition = initialPosition !== undefined;
    this.isAttached = false;

    this.lastIconPosition = null;

    

    // Observers and listeners
    this.resizeObserver = null;
    this.intersectionObserver = null;
    this.mutationObserver = null;

    this.logger = getScopedLogger(LOG_COMPONENTS.TEXT_FIELD_INTERACTION, 'ElementAttachment');

    this.logger.debug('ElementAttachment created for icon:', iconId, {
      positioningMode: this.positioningMode
    });
  }

  /**
   * Attach icon to target element
   */
  attach() {
    if (this.isAttached) {
      this.logger.warn('ElementAttachment already attached for icon:', this.iconId);
      return;
    }

    if (!this.targetElement || !this.targetElement.isConnected) {
      this.logger.warn('Cannot attach: target element is invalid or not connected');
      return;
    }

    this.logger.debug('Attaching icon to element:', {
      iconId: this.iconId,
      elementTag: this.targetElement.tagName
    });

    // Setup observers and listeners
    this.setupResizeObserver();
    this.setupIntersectionObserver();
    this.setupMutationObserver();
    this.setupLayoutShiftObserver();
    this.setupSmoothScrollFollowing();

    this.isAttached = true;
    if (this.hasInitialPosition) {
      this.lastIconPosition = this.initialPosition;
      this.isVisible = false;
      if (!this.intersectionObserver && this.initialPosition) {
        this.isVisible = true;
        this.notifyIconUpdate({
          position: this.initialPosition,
          visible: true,
          positioningMode: this.positioningMode,
          reason: 'initial-position'
        });
      }
    } else {
      this.updatePosition();
    }
    this.logger.debug('ElementAttachment attached successfully');
  }

  /**
   * Detach icon from element and cleanup resources
   */
  detach() {
    if (!this.isAttached) {
      return;
    }

    this.logger.debug('Detaching ElementAttachment for icon:', this.iconId);

    this.removeScrollListeners();
    if (this.scrollThrottleId != null) {
      (this.targetElement?.ownerDocument?.defaultView || window).cancelAnimationFrame(this.scrollThrottleId);
      this.scrollThrottleId = null;
    }
    this._scheduleVersion = (this._scheduleVersion || 0) + 1;
    // Cleanup will be handled by ResourceTracker.cleanup()
    super.cleanup();
    
    this.isAttached = false;
    this.targetElement = null;
    this.iconUpdateCallback = null;
    
    this.logger.debug('ElementAttachment detached');
  }

  /**
   * Setup ResizeObserver to monitor element size changes
   */
  setupResizeObserver() {
    const win = this.targetElement.ownerDocument.defaultView;
    if (!textFieldIconConfig.attachment.resizeObserver.enabled || !win.ResizeObserver) {
      return;
    }

    this.resizeObserver = new win.ResizeObserver(() => {
      this.throttledUpdatePosition();
    });

    let node = this.targetElement;
    const seen = new Set();
    while (node && !seen.has(node)) {
      seen.add(node);
      if (node.nodeType === 1) this.resizeObserver.observe(node);
      if (node.assignedSlot) node = node.assignedSlot;
      else if (node.parentElement) node = node.parentElement;
      else node = node.getRootNode?.().host || null;
    }
    
    // Track with ResourceTracker for automatic cleanup
    this.trackResource('resizeObserver', () => this.resizeObserver?.disconnect());
  }

  /**
   * Setup IntersectionObserver to monitor element visibility
   */
  setupIntersectionObserver() {
    const win = this.targetElement.ownerDocument.defaultView;
    if (!textFieldIconConfig.attachment.intersectionObserver.enabled || !win.IntersectionObserver) {
      this.logger.warn('IntersectionObserver disabled or not supported');
      return;
    }

    this.isIntersectionPending = true;
    this.intersectionObserver = new win.IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === this.targetElement) {
          this.handleVisibilityChange(entry.isIntersecting && entry.intersectionRatio > 0, entry.time);
          break;
        }
      }
    }, {
      threshold: [0, 0.01, 1],
      rootMargin: '0px'
    });

    this.intersectionObserver.observe(this.targetElement);

    // Track with ResourceTracker for automatic cleanup
    this.trackResource('intersectionObserver', () => this.intersectionObserver?.disconnect());
  }

  setupMutationObserver() {
    const win = this.targetElement.ownerDocument.defaultView;
    if (!win.MutationObserver) return;
    this.mutationObserver = new win.MutationObserver(() => {
      if (!this.targetElement?.isConnected) {
        this.notifyIconUpdate({ dismiss: true, reason: 'target-detached' });
        return;
      }
      this.throttledUpdatePosition();
    });
    const seen = new Set();
    const documents = new Set();
    const transitionTargets = new Set();
    const transitionRoots = new Set();
    let doc = this.targetElement.ownerDocument;
    let frameElement = null;
    while (doc && !documents.has(doc)) {
      documents.add(doc);
      transitionRoots.add(doc);
      const observedRoots = new Set();
      let node = frameElement || this.targetElement;
      while (node && !seen.has(node)) {
        seen.add(node);
        if (node.nodeType === 1) {
          transitionTargets.add(node);
          this.mutationObserver.observe(node, {
            attributes: true,
            attributeFilter: ['class', 'style', 'hidden', 'dir', 'slot', 'name'],
            childList: true
          });
        }
        const root = node.getRootNode?.();
        if (root?.host && root.mode === 'open' && !observedRoots.has(root)) {
          observedRoots.add(root);
          transitionRoots.add(root);
          this.mutationObserver.observe(root, { childList: true });
        }
        if (node.assignedSlot) node = node.assignedSlot;
        else if (node.parentElement) node = node.parentElement;
        else node = root?.host || null;
      }
      try {
        frameElement = doc.defaultView.frameElement;
        doc = frameElement?.ownerDocument || null;
      } catch {
        frameElement = null;
        doc = null;
      }
    }
    this._visibilityTransitionRoots = [...transitionRoots];
    this._visibilityTransitionHandler = (event) => {
      if (!['opacity', 'visibility', 'content-visibility'].includes(event.propertyName) ||
        event.pseudoElement) return;
      const originalTarget = event.composedPath?.()[0] || event.target;
      if (!transitionTargets.has(originalTarget)) return;
      this._handledVisibilityTransitions ||= new WeakSet();
      if (this._handledVisibilityTransitions.has(event)) return;
      this._handledVisibilityTransitions.add(event);
      this.throttledUpdatePosition();
    };
    for (const root of transitionRoots) {
      root.addEventListener('transitionend', this._visibilityTransitionHandler, true);
      root.addEventListener('transitioncancel', this._visibilityTransitionHandler, true);
    }
    this.trackResource('visibilityTransitionListeners', () => {
      for (const root of this._visibilityTransitionRoots || []) {
        root.removeEventListener('transitionend', this._visibilityTransitionHandler, true);
        root.removeEventListener('transitioncancel', this._visibilityTransitionHandler, true);
      }
      this._visibilityTransitionRoots = [];
      this._visibilityTransitionHandler = null;
      this._handledVisibilityTransitions = null;
    });
    this.trackResource('mutationObserver', () => this.mutationObserver?.disconnect());
  }

  setupLayoutShiftObserver(target = this.targetElement, level = 0) {
    const win = target.ownerDocument.defaultView;
    const Observer = win.PerformanceObserver;
    if (Observer?.supportedEntryTypes?.includes('layout-shift')) {
      let observer;
      try {
        observer = new Observer((entries) => {
          if (this.isAttached && target.isConnected && entries.getEntries().length) this.throttledUpdatePosition();
        });
        observer.observe({ type: 'layout-shift', buffered: false });
        this.trackResource(`layoutShiftObserver-${level}`, () => observer.disconnect());
        return;
      } catch {
        observer?.disconnect();
      }
    }
    const refreshDocument = this.setupPositionObserver(target, level);
    if (level > 0) {
      const parent = this.getPositionObserverClip(target, win);
      if (parent) {
        // The document intersection can stay unchanged when the iframe moves behind an overflow clip.
        const refreshClip = this.setupPositionObserver(target, `${level}-clip`, parent);
        return () => {
          refreshDocument?.();
          refreshClip?.();
        };
      }
    }
    return refreshDocument;
  }

  getPositionObserverClip(target, win) {
    for (let parent = target.parentElement; parent; parent = parent.parentElement) {
      const { overflowX, overflowY } = win.getComputedStyle(parent);
      if (/^(auto|scroll|hidden|clip)$/.test(overflowX) || /^(auto|scroll|hidden|clip)$/.test(overflowY)) return parent;
    }
    return null;
  }

  setupPositionObserver(target, level, root = target.ownerDocument) {
    const win = target.ownerDocument.defaultView;
    if (!win.IntersectionObserver) return;
    const thresholds = Array.from({ length: 201 }, (_, index) => index / 200);
    let lastMargin;
    const observeAtCurrentRect = (force = false) => {
      if (!target.isConnected) return;
      const rect = target.getBoundingClientRect();
      const { clientWidth, clientHeight } = win.document.documentElement;
      const bounds = root.nodeType === 9
        ? { left: 0, top: 0, right: clientWidth || win.innerWidth, bottom: clientHeight || win.innerHeight }
        : root.getBoundingClientRect();
      const margin = `${bounds.top - rect.top}px ${rect.right - bounds.right}px ${rect.bottom - bounds.bottom}px ${bounds.left - rect.left}px`;
      if (!force && observer && margin === lastMargin) return;
      lastMargin = margin;
      observer?.disconnect();
      let baseline;
      const currentObserver = new win.IntersectionObserver((entries) => {
        if (observer !== currentObserver || !this.isAttached) return;
        const entry = entries.find((item) => item.target === target);
        if (!entry) return;
        const box = entry.boundingClientRect;
        const moved = box && (box.left !== rect.left || box.top !== rect.top ||
          box.width !== rect.width || box.height !== rect.height);
        if (baseline === undefined && !moved) {
          baseline = entry.intersectionRatio;
        } else if (moved || entry.intersectionRatio !== baseline) {
          this.throttledUpdatePosition();
          observeAtCurrentRect(true);
        }
      }, { root, threshold: thresholds, rootMargin: margin });
      observer = currentObserver;
      observer.observe(target);
    };
    let observer;
    observeAtCurrentRect();
    this.trackResource(`positionObserver-${level}`, () => {
      observer?.disconnect();
      observer = null;
    });
    return observeAtCurrentRect;
  }

  /**
   * Setup smooth scroll following listener with RequestAnimationFrame
   */
  setupSmoothScrollFollowing() {
    const scrollHandler = () => {
      this.throttledUpdatePosition();
    };

    // Store scroll handler reference for removal
    this._scrollHandler = scrollHandler;

    // Use passive listener for better performance
    const doc = this.targetElement.ownerDocument;
    let win = doc.defaultView;
    this._scrollTargets = [
      [win, 'scroll', { capture: true, passive: true }],
      [win, 'resize', { passive: true }]
    ];
    if (win.visualViewport) {
      this._scrollTargets.push(
        [win.visualViewport, 'scroll', { passive: true }],
        [win.visualViewport, 'resize', { passive: true }]
      );
    }

    // Scroll does not cross shadow boundaries; listen on only roots in the target's composed ancestry.
    this._shadowScrollRoots = this._getTargetShadowRoots();
    this._shadowScrollRoots.forEach((root) => {
      this._scrollTargets.push([root, 'scroll', { capture: true, passive: true }]);
    });
    // A parent scroll or layout shift can change the visible slice without moving the field locally.
    const seenWindows = new Set([win]);
    while (win) {
      let frame;
      try { frame = win.frameElement; } catch { break; }
      if (!frame) break;
      const parentWin = frame.ownerDocument.defaultView;
      if (!parentWin || seenWindows.has(parentWin)) break;
      seenWindows.add(parentWin);
      const refreshPosition = this.setupLayoutShiftObserver(frame, seenWindows.size - 1);
      this._scrollTargets.push(
        [parentWin, 'scroll', { capture: true, passive: true }],
        [parentWin, 'resize', { passive: true }]
      );
      if (parentWin.visualViewport) {
        this._scrollTargets.push(
          [parentWin.visualViewport, 'scroll', { passive: true }],
          [parentWin.visualViewport, 'resize', { passive: true }]
        );
      }
      for (const root of this._getTargetShadowRoots(frame)) this._scrollTargets.push([root, 'scroll', { capture: true, passive: true }]);
      if (parentWin.ResizeObserver) {
        const observer = new parentWin.ResizeObserver(() => {
          if (!this.isAttached) return;
          refreshPosition?.();
          scrollHandler();
        });
        let ancestor = frame;
        while (ancestor) {
          observer.observe(ancestor);
          ancestor = ancestor.assignedSlot || ancestor.parentElement || ancestor.getRootNode?.().host;
        }
        this.trackResource(`parentFrameResizeObserver-${seenWindows.size}`, () => observer.disconnect());
      }
      win = parentWin;
    }
    this._scrollTargets.forEach(([target, event, options]) => target.addEventListener(event, scrollHandler, options));
  }

  /**
   * Remove scroll listeners after icon dismissal
   */
  removeScrollListeners() {
    if (this._scrollHandler) {
      this._scrollTargets?.forEach(([target, event, options]) => target.removeEventListener(event, this._scrollHandler, options));
      this._scrollTargets = [];
      this._shadowScrollRoots = [];
      this._scrollHandler = null;
    }
  }

  _getTargetShadowRoots(target = this.targetElement) {
    const roots = new Set();
    const visited = new Set();
    let node = target;
    while (node && !visited.has(node)) {
      visited.add(node);
      if (node.assignedSlot) {
        node = node.assignedSlot;
        continue;
      }
      if (node.parentElement) {
        node = node.parentElement;
        continue;
      }
      const root = node.getRootNode?.();
      if (root?.host && root.mode === 'open') {
        roots.add(root);
        node = root.host;
      } else {
        node = null;
      }
    }
    return [...roots];
  }


  /**
   * Handle element visibility changes
   * @param {boolean} isVisible - Whether element is visible
   */
  handleVisibilityChange(isVisible, time = -Infinity) {
    if (!this.targetElement?.isConnected) {
      this.notifyIconUpdate({ dismiss: true, reason: 'target-detached' });
      return;
    }
    if (time < (this.lastIntersectionTime ?? -Infinity)) return;
    this.lastIntersectionTime = time;
    this.lastIntersectionVisible = isVisible;
    this.isIntersectionPending = false;
    this.throttledUpdatePosition();
  }

  /**
   * Update icon position with throttling (for resize events)
   */
  throttledUpdatePosition() {
    if (!this.isAttached || !this.targetElement || this.scrollThrottleId != null) {
      return;
    }

    const win = this.targetElement?.ownerDocument?.defaultView || window;
    const version = this._scheduleVersion || 0;
    this.scrollThrottleId = win.requestAnimationFrame(() => {
      this.scrollThrottleId = null;
      if (this.isAttached && this.targetElement && version === (this._scheduleVersion || 0)) this.updatePosition();
    });
  }

  
  /**
   * Check if rendered coordinates or placement have changed.
   * @param {Object} newPosition - New position to compare
   * @returns {boolean} Whether position changed
   */
  hasPositionChanged(newPosition) {
    if (!this.lastIconPosition) {
      return true;
    }

    return (
      newPosition.top !== this.lastIconPosition.top ||
      newPosition.left !== this.lastIconPosition.left ||
      newPosition.placement !== this.lastIconPosition.placement ||
      newPosition.width !== this.lastIconPosition.width ||
      newPosition.height !== this.lastIconPosition.height
    );
  }

  /**
   * Update icon position
   */
  updatePosition() {
    if (!this.isAttached || !this.targetElement) {
      return;
    }
    if (!this.targetElement.isConnected) {
      this.notifyIconUpdate({ dismiss: true, reason: 'target-detached' });
      return;
    }
    if (this.isIntersectionPending || this.lastIntersectionVisible === false) {
      if (this.isVisible !== false) {
        this.isVisible = false;
        this.notifyIconUpdate({ visible: false, reason: 'viewport-exit' });
      }
      return;
    }

    try {
      // Calculate new optimal position with positioning mode
      const newPosition = PositionCalculator.calculateOptimalPosition(
        this.targetElement,
        null, // Use default icon size
        {
          checkCollisions: true,
          positioningMode: this.positioningMode
        }
      );
      const position = newPosition;

      if (!position) {
        if (this.isVisible !== false) {
          this.isVisible = false;
          this.notifyIconUpdate({ visible: false, reason: 'not-visible-or-no-fit' });
        }
      } else if (this.hasPositionChanged(position) || this.isVisible !== true) {
        this.lastIconPosition = position;
        this.isVisible = true;
        this.logger.debug('Updating icon position:', {
          iconId: this.iconId,
          positioningMode: this.positioningMode,
          placement: position.placement,
          position: { top: position.top, left: position.left }
        });

        // Notify the icon component to update
        this.notifyIconUpdate({
          position,
          visible: true,
          positioningMode: this.positioningMode,
          reason: 'position-update'
        });
      }
    } catch (error) {
      this.logger.warn('Error updating icon position:', error);
    }
  }


  /**
   * Notify icon component of updates
   * @param {Object} updateData - Update information
   */
  notifyIconUpdate(updateData) {
    if (typeof this.iconUpdateCallback === 'function') {
      this.iconUpdateCallback({
        iconId: this.iconId,
        ...updateData
      });
    }
  }

  /**
   * Get current attachment status and debug info
   * @returns {Object} Status information
   */
  getStatus() {
    return {
      iconId: this.iconId,
      isAttached: this.isAttached,
      targetElement: {
        exists: !!this.targetElement,
        connected: this.targetElement?.isConnected,
        tag: this.targetElement?.tagName
      },
      observers: {
        resizeObserver: !!this.resizeObserver,
        intersectionObserver: !!this.intersectionObserver
      },
      lastPosition: this.lastIconPosition,
    };
  }

  /**
   * Force position recalculation
   */
  forceUpdate() {
    this.logger.debug('Force updating position for icon:', this.iconId);
    this.lastIconPosition = null; // Force position change detection
    this.throttledUpdatePosition();
  }

  }
