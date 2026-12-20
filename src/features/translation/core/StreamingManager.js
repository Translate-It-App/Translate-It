/**
 * Streaming Manager - Coordinates streaming translation across all providers
 * Manages streaming lifecycle, sender tracking, and real-time result delivery
 */

import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import { MessageFormat } from '@/shared/messaging/core/MessagingCore.js';
import { matchErrorToType } from '@/shared/error-management/ErrorMatcher.js';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';
import browser from 'webextension-polyfill';
import ResourceTracker from '@/core/memory/ResourceTracker.js';
import { statsManager } from '@/features/translation/core/TranslationStatsManager.js';
import { getTextInfo } from '@/features/translation/providers/utils/TraditionalTextProcessor.js';

const logger = getScopedLogger(LOG_COMPONENTS.TRANSLATION, 'StreamingManager');

export class StreamingManager extends ResourceTracker {
  constructor() {
    super('streaming-manager')
    
    // Track active streaming sessions
    this.activeStreams = new Map(); // messageId -> streamInfo
    this.senderInfo = new Map(); // messageId -> sender details
    this.streamingResults = new Map(); // messageId -> accumulated results
    
    // Statistics
    this.stats = {
      totalSessions: 0,
      activeSessions: 0,
      completedSessions: 0,
      errorSessions: 0
    };

    // Set up periodic cleanup using ResourceTracker
    this.trackInterval(() => this.cleanupOldStreams(), 5 * 60 * 1000); // 5 minutes
  }

  /**
   * Initialize streaming session
   * @param {string} messageId - Message ID
   * @param {object} sender - Sender information from message
   * @param {object} provider - Translation provider instance
   * @param {string[]} segments - Text segments to translate
   * @param {string|null} sessionId - Conversation/session identifier
   * @param {boolean} conversationAcceptanceRegistered - Whether Background registered an acceptance handle
   * @param {string|null} mode - Effective translation mode for this request
   * @returns {object} - Stream session info
   */
  initializeStream(messageId, sender, provider, segments, sessionId = null, conversationAcceptanceRegistered = false, mode = null) {
    if (this.activeStreams.has(messageId)) {
      logger.debug(`[StreamingManager] Stream already exists for messageId: ${messageId}`);
      return this.activeStreams.get(messageId);
    }

    const streamInfo = {
      messageId,
      sessionId: sessionId || messageId,
      providerName: provider.providerName,
      totalSegments: segments.length,
      processedSegments: 0,
      startTime: Date.now(),
      status: 'active',
      batches: [],
      results: [],
      conversationAcceptanceRegistered: conversationAcceptanceRegistered === true,
      mode
    };

    // Store sender information for streaming updates
    if (sender) {
      this.senderInfo.set(messageId, {
        tab: sender.tab,
        frameId: sender.frameId,
        url: sender.url
      });
    } else {
      logger.warn(`[StreamingManager] No sender info provided for messageId: ${messageId}`);
    }

    // Initialize streaming session
    this.activeStreams.set(messageId, streamInfo);
    this.streamingResults.set(messageId, []);
    
    this.stats.totalSessions++;
    this.stats.activeSessions++;

    logger.debug(`[StreamingManager] Initialized stream for ${messageId}: ${segments.length} segments via ${provider.providerName}`);
    return streamInfo;
  }

  /**
   * Check if streaming is supported and beneficial for this request
   * @param {object} provider - Provider instance
   * @param {string[]} segments - Text segments
   * @param {string} messageId - Message ID
   * @returns {boolean} - Whether to use streaming
   */
  shouldUseStreaming(provider, segments, messageId) {
    // Check if provider supports streaming
    if (!provider.constructor.supportsStreaming) {
      return false;
    }

    // Must have messageId for streaming coordination
    if (!messageId) {
      return false;
    }

    // Only stream for multiple segments or complex content
    const totalComplexity = segments.reduce((sum, seg) => 
      sum + this._calculateTextComplexity(getTextInfo(seg).text), 0
    );

    return segments.length > 1 || totalComplexity > 100;
  }

  /**
   * Build tabs.sendMessage arguments with frame targeting when the originating
   * frame identity is available. Keeps the legacy broadcast call (2 args) when
   * frameId is absent so extension-page and non-tab flows are unchanged.
   * @param {number} tabId - Target tab ID
   * @param {object} message - Message payload
   * @param {object|null} senderInfo - Stored sender details
   * @returns {Array} - sendMessage arguments
   * @private
   */
  _createTabSendArgs(tabId, message, senderInfo) {
    const args = [tabId, message];
    if (typeof senderInfo?.frameId === 'number') {
      args.push({ frameId: senderInfo.frameId });
    }
    return args;
  }

  /**
   * Stream batch results to content script
   * @param {string} messageId - Message ID
   * @param {string[]} batchResults - Results for this batch
   * @param {string[]} originalBatch - Original texts for this batch
   * @param {number} batchIndex - Index of this batch
   * @param {string} sourceLanguage - Actual source language
   * @param {string} targetLanguage - Actual target language
   * @param {number} charCount - Actual network character count from provider
   * @param {number} originalCharCount - Original text character count
   */
  async streamBatchResults(messageId, batchResults, originalBatch, batchIndex, sourceLanguage = null, targetLanguage = null, charCount = null, originalCharCount = null) {
    const streamInfo = this.activeStreams.get(messageId);
    const senderInfo = this.senderInfo.get(messageId);

    if (!streamInfo || streamInfo.status !== 'active' || !senderInfo) {
      logger.warn(`[StreamingManager] Cannot stream - missing info for messageId: ${messageId}`);
      return;
    }

    // Ensure results are in array format for the contract
    const resultsArray = Array.isArray(batchResults) ? batchResults : [batchResults];

    // Update stream info
    streamInfo.processedSegments += resultsArray.length;
    
    // Accumulate results
    const accumulatedResults = this.streamingResults.get(messageId) || [];
    accumulatedResults.push(...resultsArray);
    this.streamingResults.set(messageId, accumulatedResults);

    try {
      // Create stream update message
      const streamMessage = MessageFormat.create(
        MessageActions.TRANSLATION_STREAM_UPDATE,
        {
          success: true,
          data: resultsArray,
          originalData: Array.isArray(originalBatch) ? originalBatch : [originalBatch],
          batchIndex: batchIndex,
          provider: streamInfo.providerName,
          mode: streamInfo.mode,
          processedSegments: streamInfo.processedSegments,
          totalSegments: streamInfo.totalSegments,
          sourceLanguage,
          targetLanguage,
          timestamp: Date.now(),
          ...(streamInfo.conversationAcceptanceRegistered && { conversationAcceptance: true })
        },
        'background-streaming',
        messageId
      );

      // Send to content script or internal extension page (popup, sidepanel, options)
      if (senderInfo.tab?.id) {
        await browser.tabs.sendMessage(...this._createTabSendArgs(senderInfo.tab.id, streamMessage, senderInfo));
      } else {
        // Broadcast to internal extension pages
        await browser.runtime.sendMessage(streamMessage);
      }

      // Log individual batch stats using both counts
      const networkChars = charCount !== null ? charCount : (originalBatch.reduce((sum, t) => sum + getTextInfo(t).length, 0) || 0);
      const originalChars = originalCharCount !== null ? originalCharCount : (originalBatch.reduce((sum, t) => sum + getTextInfo(t).length, 0) || 0);
      
      statsManager.printSummary(streamInfo.sessionId, {
        status: 'Batch',
        batchChars: networkChars,
        batchOriginalChars: originalChars
      });
    } catch (error) {
      logger.error(`[StreamingManager] Failed to stream batch ${batchIndex}:`, error.message);
    }
  }

  /**
   * Stream batch error to content script
   * @param {string} messageId - Message ID
   * @param {Error} error - The error that occurred
   * @param {number} batchIndex - Index of the failed batch
   */
  async streamBatchError(messageId, error, batchIndex) {
    const streamInfo = this.activeStreams.get(messageId);
    const senderInfo = this.senderInfo.get(messageId);

    if (!streamInfo || streamInfo.status !== 'active' || !senderInfo) {
      logger.warn(`[StreamingManager] Cannot stream error - missing info for messageId: ${messageId}`);
      return;
    }

    if (error?.operationAborted === true) {
      logger.debug(`[StreamingManager] Suppressed operation abort for batch ${batchIndex}`);
      return;
    }

    try {
      // Create stream error message
      const serializedError = MessageFormat.serializeTranslationError(error, {
        type: error?.type ?? matchErrorToType(error) ?? 'TRANSLATION_ERROR',
        providerName: error?.providerName ?? streamInfo.providerName
      });
      const streamErrorMessage = MessageFormat.create(
        MessageActions.TRANSLATION_STREAM_UPDATE,
        {
          success: false,
          error: serializedError,
          errorDetails: serializedError,
          batchIndex: batchIndex,
          provider: streamInfo.providerName,
          timestamp: Date.now()
        },
        'background-streaming',
        messageId
      );

      // Send to content script or internal extension page
      if (senderInfo.tab?.id) {
        await browser.tabs.sendMessage(...this._createTabSendArgs(senderInfo.tab.id, streamErrorMessage, senderInfo));
        logger.debug(`[StreamingManager] Streamed error for batch ${batchIndex} to tab ${senderInfo.tab.id}`);
      } else {
        await browser.runtime.sendMessage(streamErrorMessage);
        logger.debug(`[StreamingManager] Broadcast error for batch ${batchIndex} to internal pages`);
      }
    } catch (sendError) {
      logger.error(`[StreamingManager] Failed to stream error for batch ${batchIndex}:`, sendError);
    }
  }

  /**
   * Complete streaming session
   * @param {string} messageId - Message ID
   * @param {boolean} success - Whether translation was successful
   * @param {object} additionalData - Additional completion data; terminalStatus is internal lifecycle metadata
   */
  async completeStream(messageId, success = true, additionalData = {}, finalizeCancelled = false) {
    const streamInfo = this.activeStreams.get(messageId);
    const senderInfo = this.senderInfo.get(messageId);

    const isCancelled = streamInfo?.status === 'cancelled';
    if (!streamInfo || streamInfo.status === 'completed' || streamInfo.status === 'error' || (isCancelled && !finalizeCancelled)) {
      return;
    }

    const wasActive = streamInfo.status === 'active' || isCancelled;
    
    const { terminalStatus, ...completionData } = additionalData;

    // Cancellation owns its terminal state; completion only publishes its final event and cleanup.
    if (!isCancelled) {
      streamInfo.status = terminalStatus || (success ? 'completed' : 'error');
    }
    streamInfo.endTime = Date.now();
    streamInfo.duration = streamInfo.endTime - streamInfo.startTime;

    // Update statistics
    if (wasActive) {
      this.stats.activeSessions--;
      if (success) {
        this.stats.completedSessions++;
      } else {
        this.stats.errorSessions++;
      }
    }

    try {
      // Send stream end message
      delete completionData.conversationAcceptance;
      const streamEndMessage = MessageFormat.create(
        MessageActions.TRANSLATION_STREAM_END,
        {
          success,
          completed: true,
          provider: streamInfo.providerName,
          processedSegments: streamInfo.processedSegments,
          totalSegments: streamInfo.totalSegments,
          duration: streamInfo.duration,
          timestamp: Date.now(),
          ...completionData,
          ...(streamInfo.mode && { mode: streamInfo.mode, translationMode: streamInfo.mode }),
          ...(success && streamInfo.conversationAcceptanceRegistered && { conversationAcceptance: true })
        },
        'background-streaming',
        messageId
      );

      if (senderInfo && senderInfo.tab?.id) {
        await browser.tabs.sendMessage(...this._createTabSendArgs(senderInfo.tab.id, streamEndMessage, senderInfo));
        
        // Log Session Summary for streaming
        statsManager.printSummary(streamInfo.sessionId, { 
          status: 'Streaming', 
          success, 
          clear: true 
        });
      } else if (senderInfo) {
        // Broadcast to internal extension pages
        await browser.runtime.sendMessage(streamEndMessage);
        
        // Log Session Summary
        statsManager.printSummary(streamInfo.sessionId, { 
          status: 'Streaming', 
          success, 
          clear: true 
        });
      }
    } catch (error) {
      logger.debug(`[StreamingManager] Failed to send stream end for ${messageId}:`, error.message);
    }

    // Cleanup after delay
    this._cleanupStream(messageId);
  }

  /**
   * Handle streaming error
   * @param {string} messageId - Message ID
   * @param {Error} error - Error that occurred
   */
  async handleStreamError(messageId, error) {
    const streamInfo = this.activeStreams.get(messageId);
    if (!streamInfo) return; // Already cleaned up

    // Log cancellation as debug instead of error using proper error management
    const errorType = matchErrorToType(error);
    if (errorType === ErrorTypes.USER_CANCELLED) {
      logger.debug(`[StreamingManager] Stream cancelled for ${messageId}`);
    } else {
      logger.error(`[StreamingManager] Stream error for ${messageId}:`, error.message);
    }
    
    streamInfo.error = error.message;

    const serializedError = {
      ...MessageFormat.serializeTranslationError(error, {
        type: error?.type ?? errorType ?? 'STREAMING_ERROR',
        providerName: error?.providerName ?? streamInfo.providerName
      }),
      timestamp: Date.now()
    };

    // Complete stream with error - status will be updated to 'error' inside completeStream
    await this.completeStream(messageId, false, {
      error: serializedError,
      errorDetails: serializedError
    });
  }

  /**
   * Cancel streaming session
   * @param {string} messageId - Message ID
   * @param {string} reason - Cancellation reason
   * @param {boolean} timeout - Whether cancellation follows a timeout
   */
  async cancelStream(messageId, reason = 'User cancelled', timeout = false, timeoutType) {
    const streamInfo = this.activeStreams.get(messageId);
    if (!streamInfo || streamInfo.status !== 'active') {
      return; // Already finished or not found
    }

    logger.debug(`[StreamingManager] Cancelling stream ${messageId}: ${reason}`);

    if (timeout) {
      await this.completeStream(messageId, false, {
        timedOut: true,
        cancelled: false,
        type: ErrorTypes.TRANSLATION_TIMEOUT,
        timeoutType,
        error: {
          type: ErrorTypes.TRANSLATION_TIMEOUT,
          message: reason
        }
      });
      return;
    }

    streamInfo.status = 'cancelled';
    streamInfo.cancellationReason = reason;

    await this.completeStream(messageId, false, {
      cancelled: true,
      reason: reason
    }, true);
  }

  /**
   * Get sender information for a streaming message
   * @param {string} messageId - Message ID
   * @returns {object|null} - Sender information
   */
  getStreamingSender(messageId) {
    return this.senderInfo.get(messageId) || null;
  }

  /**
   * Get streaming session info
   * @param {string} messageId - Message ID
   * @returns {object|null} - Stream information
   */
  getStreamInfo(messageId) {
    return this.activeStreams.get(messageId) || null;
  }

  /**
   * Get accumulated results for a streaming session
   * @param {string} messageId - Message ID
   * @returns {string[]} - Accumulated results
   */
  getStreamResults(messageId) {
    return this.streamingResults.get(messageId) || [];
  }

  /**
   * Check if streaming session is active
   * @param {string} messageId - Message ID
   * @returns {boolean} - Whether stream is active
   */
  isStreamActive(messageId) {
    const streamInfo = this.activeStreams.get(messageId);
    return streamInfo && streamInfo.status === 'active';
  }

  /**
   * Get the status and results of a streaming session.
   * Used by handleCheckTranslationStatus to prevent redundant fallbacks.
   * 
   * @param {string} messageId - Message ID to check
   * @returns {object|null} - Status info or null if not found
   */
  getStreamStatus(messageId) {
    const streamInfo = this.activeStreams.get(messageId);
    if (!streamInfo) return null;

    const results = this.streamingResults.get(messageId) || [];
    
    return {
      status: streamInfo.status,
      hasResults: results.length > 0,
      results: results,
      processedSegments: streamInfo.processedSegments,
      totalSegments: streamInfo.totalSegments,
      isComplete: streamInfo.status === 'completed'
    };
  }

  /**
   * Get streaming statistics
   * @returns {object} - Streaming statistics
   */
  getStreamingStats() {
    return {
      ...this.stats,
      activeStreams: Array.from(this.activeStreams.keys()),
      streamCount: this.activeStreams.size
    };
  }

  /**
   * Cleanup streaming session
   * @param {string} messageId - Message ID
   * @private
   */
  _cleanupStream(messageId) {
    // Clean up after a delay to allow late messages
    setTimeout(() => {
      this.activeStreams.delete(messageId);
      this.senderInfo.delete(messageId);
      this.streamingResults.delete(messageId);
      logger.debug(`[StreamingManager] Cleaned up stream: ${messageId}`);
    }, 30000); // 30 second delay
  }

  /**
   * Immediate cleanup for errors/cancellations to prevent state corruption
   * @param {string} messageId - Message ID
   * @private
   */
  _immediateCleanup(messageId) {
    this.activeStreams.delete(messageId);
    this.senderInfo.delete(messageId);
    this.streamingResults.delete(messageId);
    logger.debug(`[StreamingManager] Immediately cleaned up stream: ${messageId}`);
  }

  /**
   * Calculate text complexity (simplified version)
   * @param {string} text - Text to analyze
   * @returns {number} - Complexity score
   * @private
   */
  _calculateTextComplexity(text) {
    if (!text || typeof text !== 'string') return 0;
    
    const length = text.length;
    const sentences = (text.match(/[.!?]+/g) || []).length;
    const words = text.trim().split(/\s+/).length;
    
    let complexity = Math.min(length * 0.5, 100);
    complexity += sentences * 2;
    complexity += Math.min(words * 0.5, 20);
    
    return Math.round(complexity);
  }

  /**
   * Cleanup old inactive streams periodically
   */
  cleanupOldStreams() {
    const now = Date.now();
    const maxAge = 10 * 60 * 1000; // 10 minutes
    let cleanedCount = 0;

    for (const [messageId, streamInfo] of this.activeStreams) {
      if (streamInfo.status !== 'active' && streamInfo.endTime) {
        const age = now - streamInfo.endTime;
        if (age > maxAge) {
          this._cleanupStream(messageId);
          cleanedCount++;
        }
      }
    }

    if (cleanedCount > 0) {
      logger.debug(`[StreamingManager] Cleaned up ${cleanedCount} old streams`);
    }
  }

  /**
   * Cleanup all resources
   */
  cleanup() {
    logger.debug('[StreamingManager] Performing comprehensive cleanup');
    
    // Cancel all active streams
    for (const [messageId] of this.activeStreams) {
      this._immediateCleanup(messageId);
    }
    
    // Clear all maps
    this.activeStreams.clear();
    this.senderInfo.clear();
    this.streamingResults.clear();
    
    // Reset statistics
    this.stats = {
      totalSessions: 0,
      activeSessions: 0,
      completedSessions: 0,
      errorSessions: 0
    };
    
    // Use ResourceTracker cleanup for automatic resource management
    super.cleanup();
    
    logger.debug('[StreamingManager] Cleanup completed');
  }
}

// Create singleton instance
export const streamingManager = new StreamingManager();

// Remove manual setInterval since ResourceTracker handles it
logger.debug('[StreamingManager] Initialized with ResourceTracker cleanup');
