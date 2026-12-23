// src/managers/content/windows/crossframe/MessageRouter.js

import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { WindowsConfig } from "../core/WindowsConfig.js";
import { isDescendantFrame, isParentFrame } from '@/utils/messaging/frameSource.js';

const { CROSS_FRAME } = WindowsConfig;

// Requests travel up from embedded frames, state comes down from the parent.
const EXPECTED_SENDER = new Map([
  [CROSS_FRAME.REGISTER_FRAME, isDescendantFrame],
  [CROSS_FRAME.SET_BROADCAST_REQUEST, isDescendantFrame],
  [CROSS_FRAME.SET_BROADCAST_APPLY, isParentFrame],
  [CROSS_FRAME.OUTSIDE_CLICK, (source) => isParentFrame(source) || isDescendantFrame(source)],
]);

/**
 * Routes and handles cross-frame messages for WindowsManager
 */
export class MessageRouter {
  constructor(frameRegistry, options = {}) {
  this.logger = getScopedLogger(LOG_COMPONENTS.WINDOWS, 'MessageRouter');
    this.frameRegistry = frameRegistry;
    this.onOutsideClick = options.onOutsideClick;
    
    this._boundHandleMessage = this._handleCrossFrameMessage.bind(this);
    window.addEventListener('message', this._boundHandleMessage);
  }

  /**
   * Main message handler for cross-frame communication
   */
  _handleCrossFrameMessage(event) {
    if (!event.data || !event.data.type) return;

    const { data } = event;
    if (!EXPECTED_SENDER.get(data.type)?.(event.source)) return;

    switch (data.type) {
      case WindowsConfig.CROSS_FRAME.REGISTER_FRAME:
        this._handleFrameRegistration(event);
        break;
        
      case WindowsConfig.CROSS_FRAME.SET_BROADCAST_REQUEST:
        this._handleBroadcastRequest(event);
        break;
        
      case WindowsConfig.CROSS_FRAME.SET_BROADCAST_APPLY:
        this._handleBroadcastApply(event);
        break;
        
      case WindowsConfig.CROSS_FRAME.OUTSIDE_CLICK:
        this._handleOutsideClick(event);
        break;
    }
  }

  /**
   * Handle iframe registration
   */
  _handleFrameRegistration(event) {
    this.frameRegistry.handleFrameRegistration(event);
  }

  /**
   * Handle broadcast request (main document only)
   */
  _handleBroadcastRequest(event) {
    if (this.frameRegistry.isInIframe) return;

    // Extract enable outside try block so it's accessible in catch
    const enable = !!event.data.enabled;

    try {
      // Initialize ref counter on top window
      if (typeof window.translateItBroadcastCount !== 'number') {
        window.translateItBroadcastCount = 0;
      }
      
      // Update counter
      if (enable) {
        window.translateItBroadcastCount += 1;
      } else {
        window.translateItBroadcastCount -= 1;
        if (window.translateItBroadcastCount < 0) {
          window.translateItBroadcastCount = 0;
        }
      }

      const shouldEnable = window.translateItBroadcastCount > 0;
      
      // Apply locally on main document
      if (this.onBroadcastStateChange) {
        this.onBroadcastStateChange(shouldEnable);
      }

      // Fan out apply message to all iframes
      this._broadcastToAllIframes({
        type: WindowsConfig.CROSS_FRAME.SET_BROADCAST_APPLY,
        enabled: shouldEnable,
        timestamp: Date.now()
      });

      this.logger.info(`[MessageRouter] Broadcast state changed: ${shouldEnable ? 'enabled' : 'disabled'} (count: ${window.translateItBroadcastCount})`);
      this.logger.debug('Broadcast request details', {
        requestedEnable: enable,
        actualEnable: shouldEnable,
        broadcastCount: window.translateItBroadcastCount
      });
    } catch (error) {
      this.logger.error('[MessageRouter] Failed broadcast request handling', {
        error: error.message,
        enable
      });
    }
  }

  /**
   * Handle broadcast apply (all frames)
   */
  _handleBroadcastApply(event) {
    const enabled = !!event.data.enabled;
    
    if (this.onBroadcastStateChange) {
      this.onBroadcastStateChange(enabled);
    }

    // Forward to child iframes
    this._broadcastToAllIframes({
      type: WindowsConfig.CROSS_FRAME.SET_BROADCAST_APPLY,
      enabled,
      timestamp: Date.now()
    });
  }

  /**
   * Handle outside click message
   */
  _handleOutsideClick(event) {
    // Don't process our own messages
    if (event.data.frameId === this.frameRegistry.frameId ||
        event.data.forwardedFrom === this.frameRegistry.frameId) {
      return;
    }

    this.logger.debug('[MessageRouter] Received outside click message', {
      sourceFrameId: event.data.frameId,
      isInIframe: event.data.isInIframe,
      targetFrame: event.data.targetFrame,
      forwardedFrom: event.data.forwardedFrom
    });

    // Forward from main document to other iframes
    if (!this.frameRegistry.isInIframe && event.data.isInIframe && !event.data.forwardedFrom) {
      this._forwardMessageToIframes(event.data);
    }

    // Notify handler
    if (this.onOutsideClick) {
      this.onOutsideClick(event);
    }
  }

  /**
   * Broadcast outside click to other frames
   *
   * `gestureIdentity` (optional, from CrossFrameManager's local pointer
   * observation) carries bounded gesture identity for the OUTGOING payload:
   * `{ pointerId, fromCrossDocumentGesture }`. The incoming side never parses
   * beyond these two fields.
   */
  broadcastOutsideClick(originalEvent, gestureIdentity = null, selectionContinuationToken = null) {
    try {
      selectionContinuationToken ||= window.__translateItClickContinuationRelayToken || null;
      window.__translateItClickContinuationRelayToken = null;
      const message = {
        type: WindowsConfig.CROSS_FRAME.OUTSIDE_CLICK,
        frameId: this.frameRegistry.frameId,
        targetFrame: 'all',
        timestamp: Date.now(),
        isInIframe: this.frameRegistry.isInIframe,
        relayed: !!originalEvent?.__translateItRelay,
        // Bounded gesture identity (unmatched value defaults to false: an
        // unknown flag must never suppress a dismissal).
        pointerId: gestureIdentity?.pointerId ?? originalEvent?.pointerId ?? null,
        fromCrossDocumentGesture: gestureIdentity
          ? gestureIdentity.fromCrossDocumentGesture === true
          : false,
        ...(selectionContinuationToken ? { selectionContinuationToken } : {})
      };

      // Broadcast to parent/top if in iframe
      if (this.frameRegistry.isInIframe) {
        this._sendToParent(message);
      }

      // Broadcast to all child frames
      this._broadcastToAllIframes(message);
    } catch (error) {
      this.logger.debug('[MessageRouter] Cross-frame communication error', {
        error: error.message,
        operation: 'broadcastOutsideClick'
      });
      // Silently ignore errors in cross-frame communication
    }
  }

  /**
   * Request broadcast state change
   */
  requestBroadcastChange(enable) {
    const message = {
      type: WindowsConfig.CROSS_FRAME.SET_BROADCAST_REQUEST,
      enabled: !!enable,
      timestamp: Date.now()
    };

    if (this.frameRegistry.isInIframe) {
      this._sendToParent(message);
    } else {
      // Handle directly if we're main document
      this._handleBroadcastRequest({ data: message, source: window });
    }
  }

  /**
   * Send message to parent frames
   */
  _sendToParent(message) {
    try {
      if (window.parent) {
        window.parent.postMessage(message, '*');
      }
      if (window.top && window.top !== window.parent) {
        window.top.postMessage(message, '*');
      }
    } catch {
      // Silently ignore CORS errors
    }
  }

  /**
   * Broadcast message to all iframe children
   */
  _broadcastToAllIframes(message) {
    const frames = document.querySelectorAll('iframe');
    frames.forEach((frame) => {
      try {
        frame.contentWindow?.postMessage(message, '*');
      } catch {
        // Silently ignore CORS errors
      }
    });
  }

  /**
   * Forward message to all iframes with forwarding marker
   */
  _forwardMessageToIframes(originalMessage) {
    const forwardedMessage = {
      ...originalMessage,
      type: WindowsConfig.CROSS_FRAME.OUTSIDE_CLICK,
      forwardedFrom: this.frameRegistry.frameId,
      originalSender: originalMessage.frameId
    };

    this._broadcastToAllIframes(forwardedMessage);
  }

  /**
   * Set callback handlers
   */
  setHandlers(handlers) {
    this.onOutsideClick = handlers.onOutsideClick;
    this.onBroadcastStateChange = handlers.onBroadcastStateChange;
  }

  /**
   * Clean up message router
   */
  cleanup() {
    this.logger.info('[MessageRouter] Cleaning up message router');
    window.removeEventListener('message', this._boundHandleMessage);
    this.onOutsideClick = null;
    this.onBroadcastStateChange = null;
    this.logger.info('[MessageRouter] Cleanup completed');
  }
}
