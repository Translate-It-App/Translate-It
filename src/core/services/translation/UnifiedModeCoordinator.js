/**
 * Unified Mode Coordinator - Manages mode-specific translation behaviors
 * Coordinates between the Unified Service and the Translation Engine for different UI modes.
 */

import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { TranslationMode } from '@/shared/config/config.js';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import { MessageFormat } from '@/shared/messaging/core/MessagingCore.js';
import { RequestStatus } from './TranslationRequestTracker.js';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';
import { AUTO_DETECT_VALUE } from '@/shared/constants/core.js';
import { TRANSLATION_BATCH_EXECUTION_TIMEOUT_MS } from '@/shared/constants/translation.js';
import { appendTranslationDiagnostic } from '@/features/translation/ir/TranslationOperation.js';
import { resolveOperationSourceLanguage } from '@/features/translation/core/OperationSourceLanguageResolver.js';
import { nameToRegistryId } from '@/features/translation/providers/ProviderConstants.js';
import { findProviderById } from '@/features/translation/providers/ProviderManifest.js';

const logger = getScopedLogger(LOG_COMPONENTS.TRANSLATION, 'UnifiedModeCoordinator');

function createBatchAbortError(signal) {
  const error = new Error('Batch translation aborted');
  error.name = 'AbortError';
  if (['user-cancelled', 'user_cancelled'].includes(signal?.reason)) {
    error.type = ErrorTypes.USER_CANCELLED;
  } else {
    error.operationAborted = true;
    error.cancellationReason = typeof signal?.reason === 'string' && signal.reason && signal.reason !== 'timeout'
      ? signal.reason : 'operation-abort';
  }
  return error;
}

export class UnifiedModeCoordinator {
  /**
   * Process a translation request based on its mode.
   * 
   * @param {object} request - The request record from Tracker
   * @param {object} deps - { translationEngine, backgroundService }
   */
  async processRequest(request, { translationEngine, executionContext }) {
    const { mode } = request;
    request.status = RequestStatus.PROCESSING;
    request.data.priority = await this._resolvePriority(mode);

    switch (mode) {
      case TranslationMode.Field:
        return await this.processFieldTranslation(request, { translationEngine, executionContext });
      case TranslationMode.Page:
        return await this.processPageTranslation(request, { translationEngine, executionContext });
      case TranslationMode.PDF:
        return await this.processPdfTranslation(request, { translationEngine, executionContext });
      case TranslationMode.Subtitle:
        return await this.processSubtitleTranslation(request, { translationEngine, executionContext });
      case TranslationMode.Select_Element:
        return await this.processSelectElementTranslation(request, { translationEngine, executionContext });
      default:
        return await this.processStandardTranslation(request, { translationEngine, executionContext });
    }
  }

  /**
   * Resolve translation priority based on UI mode.
   * @private
   */
  async _resolvePriority(mode) {
    const { TranslationPriority } = await import('@/features/translation/core/RateLimitManager.js');
    
    // Mapping priorities to modes
    const highPriorityModes = new Set([
      TranslationMode.Field, TranslationMode.Selection, TranslationMode.Dictionary_Translation,
      TranslationMode.Popup_Translate, TranslationMode.Sidepanel_Translate, TranslationMode.Mobile_Translate,
    ]);
    
    if (highPriorityModes.has(mode)) {
      return TranslationPriority.HIGH;
    }
    
    if ([TranslationMode.Page, TranslationMode.Select_Element, TranslationMode.PDF].includes(mode)) {
      return TranslationPriority.LOW;
    }

    return TranslationPriority.NORMAL;
  }

  /**
   * Specialized handler for Whole Page Translation (Batch processing).
   * Now simplified to delegate orchestration to ProviderCoordinator.
   */
  async processPageTranslation(request, deps) {
    const { data } = request;
    
    // Explicitly check for missing text to match legacy error message
    if (!data.text) {
      throw new Error('No text provided for translation');
    }

    const items = typeof data.text === 'string' ? JSON.parse(data.text) : data.text;
    
    const result = await this._processGenericBatch(request, deps, {
      mode: TranslationMode.Page,
      items,
      useRawItems: false, // Page mode expects array of strings for traditional providers
      transformOutput: (results) => ({
        success: true,
        translatedText: JSON.stringify(results),
        actualCharCount: results.reduce((sum, r) => sum + (r.text?.length || 0), 0),
        originalCharCount: items.reduce((sum, i) => sum + (i.text?.length || i.length || 0), 0),
        error: null
      }),
      handleError: async (error, items) => {
        const { isFatalError, matchErrorToType } = await import('@/shared/error-management/ErrorMatcher.js');
        const errorType = error?.type || matchErrorToType(error);
        const classificationError = error && typeof error === 'object'
          ? { type: errorType, statusCode: error.statusCode }
          : errorType;
        const fallbackResults = items.map(item => ({ text: item.text || item }));
        return {
          success: false,
          translatedText: JSON.stringify(fallbackResults),
          actualCharCount: 0,
          originalCharCount: items.reduce((sum, i) => sum + (i.text?.length || i.length || 0), 0),
          hasError: true,
          error: error.message,
          errorDetails: MessageFormat.serializeTranslationError(error, { type: errorType }),
          errorType,
          isFatal: isFatalError(classificationError)
        };
      }
    });

    return result;
  }

  /**
   * Handler for Text Field (Input) translations.
   */
  async processFieldTranslation(request, { translationEngine, executionContext }) {
    const messageForEngine = {
      action: MessageActions.TRANSLATE,
      messageId: request.messageId,
      context: request.context || 'content', 
      data: { ...request.data, mode: TranslationMode.Field, enableDictionary: false }
    };
    return executionContext
      ? await translationEngine.handleTranslateMessage(messageForEngine, request.sender, executionContext)
      : await translationEngine.handleTranslateMessage(messageForEngine, request.sender);
  }

  /**
   * Handler for Select Element translations.
   */
  async processSelectElementTranslation(request, { translationEngine, executionContext }) {
    const enhancedData = {
      ...request.data,
      enableDictionary: false,
      options: { ...request.data.options, forceStreaming: true, enableDictionary: false }
    };
    const message = {
      action: MessageActions.TRANSLATE,
      messageId: request.messageId,
      context: request.context || 'content', 
      data: enhancedData
    };
    return executionContext
      ? await translationEngine.handleTranslateMessage(message, request.sender, executionContext)
      : await translationEngine.handleTranslateMessage(message, request.sender);
  }

  /**
   * Handler for PDF translation batches.
   */
  async processPdfTranslation(request, { translationEngine, executionContext }) {
    const enhancedData = {
      ...request.data,
      mode: TranslationMode.PDF,
      enableDictionary: false,
      options: {
        ...request.data.options,
        rawJsonPayload: true,
        pdfTranslation: true,
        enableDictionary: false
      }
    };

    const message = {
      action: MessageActions.TRANSLATE,
      messageId: request.messageId,
      context: request.context || 'pdf-translation',
      data: enhancedData
    };
    return executionContext
      ? await translationEngine.handleTranslateMessage(message, request.sender, executionContext)
      : await translationEngine.handleTranslateMessage(message, request.sender);
  }

  /**
   * Default handler for standard translations (Selection, Popup, etc.).
   */
  async processStandardTranslation(request, { translationEngine, executionContext }) {
    const message = {
      action: MessageActions.TRANSLATE,
      messageId: request.messageId,
      context: request.context || 'content',
      data: request.data
    };
    return executionContext
      ? await translationEngine.handleTranslateMessage(message, request.sender, executionContext)
      : await translationEngine.handleTranslateMessage(message, request.sender);
  }

  /**
   * Specialized handler for Subtitle Translation (Batch processing).
   * Similar to Page translation but optimized for Subtitle cues.
   */
  async processSubtitleTranslation(request, deps) {
    return await this._processGenericBatch(request, deps, {
      mode: TranslationMode.Subtitle,
      items: request.data.items,
      useRawItems: true, // Subtitles need IDs and context for AI providers
      transformOutput: (results, totalChars) => ({
        success: true,
        results, // SubtitleCoordinator expects 'results'
        actualCharCount: totalChars,
        originalCharCount: totalChars
      })
    });
  }

  /**
   * Generic handler for batch translation operations (Page, Subtitle).
   * Implements common logic for lifecycle management, character counting, and provider coordination.
   * 
   * @private
   */
  async _processGenericBatch(request, { translationEngine, executionContext }, options) {
    const { messageId, data } = request;
    const { provider, priority, promptTemplate, instruction } = data;
    const { mode, items, transformOutput, handleError, useRawItems = false } = options;
    
    const sourceLanguage = data.sourceLanguage || data.sourceLang || 'auto';
    let targetLanguage = data.targetLanguage || data.targetLang;

    // Validate that items is an array.
    if (!items || !Array.isArray(items)) {
      throw new Error(`No items provided for ${mode} translation`);
    }

    // Empty batches are valid terminal successes and require no runtime resources.
    if (items.length === 0) {
      if (transformOutput) return transformOutput([], 0);
      return { success: true, results: [], actualCharCount: 0, originalCharCount: 0 };
    }
    
    const totalOriginalChars = items.reduce((sum, item) => {
      const text = typeof item === 'string' ? item : (item.text || '');
      return sum + (text?.length || 0);
    }, 0);

    const sampleText = (items[0]?.text || items[0] || '').substring(0, 100);
    const abortController = translationEngine.lifecycleRegistry.registerRequest(messageId, sampleText, mode.toLowerCase());
    if (!abortController) {
      const cancellationReason = translationEngine.lifecycleRegistry.getCancellationReason?.(messageId)
        || 'operation-abort';
      const isUserCancellation = cancellationReason === 'user-cancelled';
      return {
        success: false,
        cancelled: true,
        error: isUserCancellation
          ? { type: ErrorTypes.USER_CANCELLED, message: 'Translation cancelled before execution' }
          : {
              operationAborted: true,
              cancellationReason,
              message: 'Translation operation aborted before execution',
            }
      };
    }

    let timeoutId;
    let onAbort;
    let sessionId = null;
    let acquiringProvider = true;

    try {
      const providerInstance = await translationEngine.getProvider(provider);
      if (!providerInstance) throw new Error(`Provider '${provider}' initialization failed`);
      acquiringProvider = false;

      sessionId = request.sessionId || data.sessionId || messageId;
      if (abortController.signal.aborted) throw createBatchAbortError(abortController.signal);

      // One deadline covers per-batch source-language resolution and the provider call.
      const BATCH_TIMEOUT_MS = TRANSLATION_BATCH_EXECUTION_TIMEOUT_MS;
      const terminalPromise = new Promise((_, reject) => {
        onAbort = () => {
          clearTimeout(timeoutId);
          reject(createBatchAbortError(abortController.signal));
        };
        abortController.signal.addEventListener('abort', onAbort, { once: true });
        timeoutId = setTimeout(() => {
          const timeoutError = new Error(`Batch translation timed out after ${BATCH_TIMEOUT_MS}ms`);
          timeoutError.type = ErrorTypes.TRANSLATION_TIMEOUT;
          appendTranslationDiagnostic(executionContext, {
            type: 'BATCH_TIMEOUT',
            stage: 'mode-coordinator',
            reason: timeoutError.message,
            code: timeoutError.type,
          });
          reject(timeoutError);
          abortController.abort('timeout');
        }, BATCH_TIMEOUT_MS);
      });

      // Resolve Page AUTO source language per batch from its own bounded sample so
      // multilingual pages never inherit an earlier batch's detected source language.
      // Providers declaring per-item Page AUTO bypass local resolution and keep AUTO.
      let effectiveSourceLanguage = sourceLanguage;
      let languagePairResolved = false;
      let mixedLanguageRisk = false;
      const providerId = nameToRegistryId(provider) || provider;
      const providerManifest = findProviderById(providerId);
      const pagePerItemAutoDetection = mode === TranslationMode.Page
        && sourceLanguage === AUTO_DETECT_VALUE
        && providerManifest?.supportsPagePerItemAutoDetection === true;

      if (mode === TranslationMode.Page && sourceLanguage === AUTO_DETECT_VALUE && !pagePerItemAutoDetection) {
        const supportsBilingual = providerManifest?.features?.includes('bilingual') ?? true;
        const candidate = await Promise.race([
          resolveOperationSourceLanguage({
            items,
            sourceLanguage: AUTO_DETECT_VALUE,
            originalSourceLanguage: AUTO_DETECT_VALUE,
            targetLanguage,
            mode: TranslationMode.Page,
            providerName: provider,
            supportsBilingual,
            checkCancellation: () => {
              if (abortController.signal.aborted) throw createBatchAbortError(abortController.signal);
            },
          }).catch((error) => {
            if (error?.name === 'AbortError' || error?.type === ErrorTypes.USER_CANCELLED || error?.operationAborted) {
              throw error;
            }
            return null;
          }),
          terminalPromise,
        ]);

        if (abortController.signal.aborted) throw createBatchAbortError(abortController.signal);

        // Pass languagePairResolved so ProviderCoordinator skips redundant detection
        // on this batch whether local resolution produced a concrete source or kept AUTO.
        languagePairResolved = true;
        mixedLanguageRisk = candidate?.mixedLanguageRisk === true;
        const hasConcretePair = !mixedLanguageRisk
          && candidate?.canBypassSequentialGate === true
          && typeof candidate.effectiveSourceLanguage === 'string'
          && candidate.effectiveSourceLanguage.trim() !== ''
          && candidate.effectiveSourceLanguage !== AUTO_DETECT_VALUE
          && typeof candidate.effectiveTargetLanguage === 'string'
          && candidate.effectiveTargetLanguage.trim() !== ''
          && candidate.effectiveTargetLanguage !== AUTO_DETECT_VALUE;
        if (hasConcretePair) {
          effectiveSourceLanguage = candidate.effectiveSourceLanguage;
          targetLanguage = candidate.effectiveTargetLanguage;
        }
      }

      logger.debug(`[UnifiedCoordinator] ${mode} batch source: ${effectiveSourceLanguage}`);

      // Determine what to pass to the provider
      const translationPayload = useRawItems 
        ? items 
        : items.map(item => (typeof item === 'string' ? item : item.text) || '');

      if (abortController.signal.aborted) throw createBatchAbortError(abortController.signal);
      const response = await Promise.race([
        providerInstance.translate(translationPayload, effectiveSourceLanguage, targetLanguage, {
          mode,
          abortController,
          messageId,
          sessionId,
          priority,
          promptTemplate,
          instruction,
          rawJsonPayload: true,
          executionContext,
          // Page batches without history dependency may use provider-declared parallel execution.
          ...(mode === TranslationMode.Page && (providerInstance.constructor.isAI
            || providerManifest?.supportsPageParallelExecution === true) && { parallelExecution: true }),
          ...(languagePairResolved && { languagePairResolved: true }),
          ...(mixedLanguageRisk && { mixedLanguageRisk: true }),
        }),
        terminalPromise
      ]);

      const translatedSegments = (response && typeof response === 'object' && response.translatedText !== undefined) 
        ? response.translatedText 
        : response;

      const resultsArray = Array.isArray(translatedSegments) ? translatedSegments : [translatedSegments];
      
      const finalResults = items.map((item, idx) => {
        const translated = resultsArray[idx];
        const isMissingResult = translated === undefined;
        const translatedText = !isMissingResult
          ? (typeof translated === 'object' ? translated.text : translated)
          : (typeof item === 'string' ? item : item.text);

        if (typeof item === 'string') {
          return { text: translatedText, ...(isMissingResult ? { isSkipped: true } : {}) };
        }

        // Results carry an explicit unresolved marker so
        // downstream consumers never mistake the source fallback for real output.
        return { ...item, text: translatedText, ...(isMissingResult ? { isSkipped: true } : {}) };
      });

      if (transformOutput) {
        return transformOutput(finalResults, totalOriginalChars);
      }

      return {
        success: true,
        results: finalResults,
        actualCharCount: totalOriginalChars,
        originalCharCount: totalOriginalChars
      };
    } catch (error) {
      if (acquiringProvider) throw error;
      if (error?.operationAborted === true) {
        logger.debug(`[UnifiedCoordinator] ${mode} batch stopped: operation abort`);
        return {
          success: false,
          suppressed: true,
          messageId
        };
      }
      if (handleError) {
        return await handleError(error, items);
      }
      logger.error(`[UnifiedCoordinator] ${mode} batch failed:`, error);
      throw error;
    } finally {
      clearTimeout(timeoutId);
      if (onAbort) abortController.signal.removeEventListener('abort', onAbort);
      translationEngine.lifecycleRegistry.unregisterRequest(messageId);
    }
  }
}
