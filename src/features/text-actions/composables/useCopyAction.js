// src/composables/actions/useCopyAction.js
// Unified copy action composable

import { copyTextFallback, writeClipboardText } from '@/utils/browser/clipboard.js'
import { ref } from 'vue'
import { getScopedLogger } from '@/shared/logging/logger.js'
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js'
import { useResourceTracker } from '@/composables/core/useResourceTracker.js'

const logger = getScopedLogger(LOG_COMPONENTS.TEXT_ACTIONS, 'useCopyAction');

export function useCopyAction() {
  // Use ResourceTracker for automatic cleanup
  useResourceTracker('copy-action')
  
  // State
  const isCopying = ref(false)
  const lastCopiedText = ref('')
  const copyError = ref(null)

  /**
   * Copy text to clipboard with fallback support
   * @param {string} text - Text to copy
   * @returns {Promise<boolean>} Success status
   */
  const copyText = async (text) => {
    if (!text || typeof text !== 'string') {
      logger.warn('[useCopyAction] Invalid text provided for copy')
      return false
    }

    if (isCopying.value) {
      logger.warn('[useCopyAction] Copy operation already in progress')
      return false
    }

    isCopying.value = true
    copyError.value = null

    try {
      await writeClipboardText(text)
      lastCopiedText.value = text
      return true
    } catch (error) {
      logger.error('[useCopyAction] Copy failed:', error)
      copyError.value = error
      return false
    } finally {
      isCopying.value = false
    }
  }

  /**
   * Copy with feedback callback
   * @param {string} text - Text to copy
   * @param {Function} feedbackCallback - Callback for success/error feedback
   * @returns {Promise<boolean>} Success status
   */
  const copyWithFeedback = async (text, feedbackCallback = null) => {
    const success = await copyText(text)
    
    if (feedbackCallback) {
      feedbackCallback(success ? 'success' : 'error', {
        text: success ? text : '',
        error: copyError.value
      })
    }
    
    return success
  }

  /**
   * Get the last copied text
   * @returns {string} Last copied text
   */
  const getLastCopiedText = () => {
    return lastCopiedText.value
  }

  /**
   * Clear copy history and error state
   */
  const clearCopyState = () => {
    lastCopiedText.value = ''
    copyError.value = null
  }

  /**
   * Check if copy is supported
   * @returns {boolean} Whether copy is supported
   */
  const isCopySupported = () => {
    return !!(navigator.clipboard?.writeText || document.execCommand)
  }

  return {
    // State
    isCopying,
    lastCopiedText,
    copyError,
    
    // Methods
    copyText,
    copyWithFeedback,
    copyTextFallback: async (text) => copyTextFallback(text),
    getLastCopiedText,
    clearCopyState,
    isCopySupported
  }
}
