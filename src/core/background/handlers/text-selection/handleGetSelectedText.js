// src/background/handlers/text-selection/handleGetSelectedText.js
import browser from 'webextension-polyfill';
import { ErrorHandler } from '@/shared/error-management/ErrorHandler.js';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';
import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import ExtensionContextManager from '@/core/extensionContext.js';

const logger = getScopedLogger(LOG_COMPONENTS.CORE, 'handleGetSelectedText');

const errorHandler = new ErrorHandler();

/**
 * Handles the 'getSelectedText' message action.
 * This retrieves selected text from a tab.
 * @param {Object} message - The message object.
 * @param {Object} sender - The sender object.
 * @param {Function} sendResponse - The function to send a response back.
 * @returns {boolean} - True if sendResponse will be called asynchronously.
 */
export async function handleGetSelectedText(message, sender, sendResponse) {
  logger.debug('[Handler:getSelectedText] Processing text selection request:', message.data);
  
  try {
    const { tabId } = message.data || {};
    const targetTabId = tabId || sender.tab?.id;
    
    if (!targetTabId) {
      throw new Error('Tab ID is required for text selection');
    }
    
    // Send message to content script to get selected text
    let response;
    try {
      response = await browser.tabs.sendMessage(targetTabId, {
        action: MessageActions.GET_SELECTED_TEXT,
        data: {
          timestamp: Date.now()
        }
      });
    } catch (sendError) {
      // Use centralized context error detection
      if (ExtensionContextManager.isPermanentContextInvalidation(sendError)) {
        ExtensionContextManager.handleContextError(sendError, 'text-selection-handler');
        throw new Error('Content script not available');
      }
      // Pages without a content script (browser pages, restricted URLs, tabs
      // opened before install) have no selection to report.
      logger.debug(`Could not get selected text from tab ${targetTabId}:`, sendError);
    }
    
    const selectedText = response?.selectedText || '';
    
    logger.debug('[getSelectedText] Selected text retrieved', {
      tabId: targetTabId,
      textLength: selectedText.length
    });
    
    sendResponse({ 
      success: true, 
      message: 'Selected text retrieved successfully',
      data: {
        selectedText,
        hasSelection: selectedText.length > 0,
        tabId: targetTabId
      }
    });
    return true;
  } catch (error) {
    errorHandler.handle(error, {
      type: ErrorTypes.TEXT_SELECTION,
      context: "handleGetSelectedText",
      messageData: message
    });
    sendResponse({ 
      success: false, 
      error: error.message || 'Text selection retrieval failed',
      data: { selectedText: '', hasSelection: false }
    });
    return false;
  }
}
