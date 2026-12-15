/**
 * Provider Coordinator - Centralized orchestration hub for translation requests
 * Manages language normalization, JSON detection, streaming decisions, and post-processing.
 */

import { TRANSLATION_CONSTANTS, ResponseFormat } from "@/shared/config/translationConstants.js";
import { ProviderTypes, nameToRegistryId } from "@/features/translation/providers/ProviderConstants.js";
import { findProviderById } from "@/features/translation/providers/ProviderManifest.js";
import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { LanguageSwappingService, readBilingualEnabledForMode } from "@/features/translation/providers/LanguageSwappingService.js";
import { LanguageDetectionService, isTrustedSourceDetection } from "@/shared/services/LanguageDetectionService.js";
import { isStructuredBatchMode } from "@/features/translation/utils/translationModeHelper.js";
import { AIResponseParser } from "@/features/translation/providers/utils/AIResponseParser.js";
import { TranslationMode } from "@/shared/config/config.js";
import { getProviderConfiguration } from "@/features/translation/core/ProviderConfigurations.js";
import { isFatalError, isTransientError, matchErrorToType } from "@/shared/error-management/ErrorMatcher.js";
import { ErrorTypes } from "@/shared/error-management/ErrorTypes.js";
import { AUTO_DETECT_VALUE } from "@/shared/constants/core.js";
import { createOperationAbortError } from "@/features/translation/providers/utils/ProviderRequestEngine.js";
import { queueManager } from "./QueueManager.js";
import { TranslationPriority } from "./RateLimitManager.js";
import { streamingManager } from "./StreamingManager.js";

const logger = getScopedLogger(LOG_COMPONENTS.TRANSLATION, 'ProviderCoordinator');
const DOMINANT_RECOVERY_MODES = new Set([
  TranslationMode.Popup_Translate, TranslationMode.Sidepanel_Translate, TranslationMode.Field,
  TranslationMode.Selection, TranslationMode.MouseHover, TranslationMode.ScreenCapture, TranslationMode.Mobile_Translate,
]);

export class ProviderCoordinator {
  /**
   * Orchestrates the translation process for a given provider and text.
   */
  async execute(provider, text, sourceLang, targetLang, options = {}) {
    const providerName = provider.providerName;
    const { messageId, engine, sessionId, mode } = options;
    const translateMode = mode || TranslationMode.Selection;
    const autoSource = sourceLang === AUTO_DETECT_VALUE;
    const languagePairResolved = options.languagePairResolved === true;
    const mixedLanguageRisk = options.mixedLanguageRisk === true;
    const jsonInfo = this._detectJsonStructure(text);
    const recoveryScope = autoSource && !languagePairResolved && !mixedLanguageRisk
      && mode != null && DOMINANT_RECOVERY_MODES.has(mode)
      // Neither a Dictionary upgrade nor a downgrade is an ordinary interaction.
      && (options.originalMode == null || options.originalMode === mode)
      && !options.rawJsonPayload
      && typeof text === 'string' && !jsonInfo.isJson;
    // Keep the registered signal across detection awaits, even if the request is unregistered.
    const lifecycleSignal = recoveryScope ? engine?.getAbortController?.(messageId)?.signal : null;
    const checkCancellation = () => {
      const signal = options.abortController?.signal?.aborted ? options.abortController.signal : lifecycleSignal;
      const terminalReason = options.executionContext?.getCancellationReason?.();
      if (!terminalReason && !signal?.aborted && !engine?.isCancelled?.(messageId)) return;
      const reason = terminalReason ?? signal?.reason ?? engine?.getCancellationReason?.(messageId);
      if (reason === 'timeout') {
        const error = new Error('Translation timed out');
        error.type = ErrorTypes.TRANSLATION_TIMEOUT;
        error.retryable = false;
        throw error;
      }
      throw createOperationAbortError({ reason });
    };
    if (recoveryScope) checkCancellation();

    // 1. Language Detection & Swapping (Bilingual logic / Auto-detect swap)
    // Perform this BEFORE normalization to use standard codes
    let processedSourceLang = sourceLang;
    let processedTargetLang = targetLang;
    
    // We only swap if we have original languages (usually from TranslationEngine)
    // If not provided, we assume current source/target are the "original" ones
    const originalSource = options.originalSourceLang || sourceLang;

    try {
      let sampleText = '';
      if (Array.isArray(text)) {
        // Extract text from objects (V3) or use the string directly (V2)
        const extractedTexts = text.map(item => {
          if (typeof item === 'object' && item !== null) {
            return item.t || item.text || '';
          }
          return typeof item === 'string' ? item : '';
        });
        
        // Keep the legacy detection cap for batches and ineligible requests.
        sampleText = extractedTexts.join(' ').substring(0, 500);
      } else if (typeof text === 'string') {
        sampleText = text.substring(0, 500);
      } else {
        sampleText = '';
      }

      // Check if provider supports bilingual swapping (e.g. specialized dictionaries like Vajehyab may not)
      const providerId = nameToRegistryId(providerName) || providerName;
      const manifest = findProviderById(providerId);
      const supportsBilingual = manifest?.features?.includes('bilingual') ?? true;
      const pagePerItemAutoDetection = translateMode === TranslationMode.Page
        && autoSource
        && manifest?.supportsPagePerItemAutoDetection === true;

      // Only AUTO uses detection for source resolution. For explicit inputs the
      // swap service may detect solely to choose interactive direction.
      let bilingualEnabled;
      if (recoveryScope && supportsBilingual) {
        try {
          bilingualEnabled = await readBilingualEnabledForMode(options.originalMode || mode);
        } catch {
          // A settings error disables swapping, but does not prevent ordinary AUTO resolution.
          logger.warn('[Coordinator] Could not read Bilingual settings');
          bilingualEnabled = false;
        }
        checkCancellation();
        if (bilingualEnabled) sampleText = text;
      }
      let nativeLanguages;
      const canTryRecovery = bilingualEnabled === true;
      const detection = !pagePerItemAutoDetection && !mixedLanguageRisk && !languagePairResolved && autoSource
        ? await LanguageDetectionService.detectDetailed(sampleText, {
          url: options.url,
          ...(canTryRecovery && { onNativeLanguages: (languages) => { nativeLanguages = languages; } }),
        })
        : null;
      if (recoveryScope) checkCancellation();
      const trustedDetectedLanguage = isTrustedSourceDetection(detection) ? detection.language : null;
      const structured = isStructuredBatchMode(translateMode) || isStructuredBatchMode(options.originalMode);
      const subtitle = translateMode === TranslationMode.Subtitle;
      if (detection?.mixedLanguage) options.mixedLanguageRisk = true;

      // 1a. Apply Language Swapping (Bilingual Logic)
      // Only direction recovery can consider a mixed primary; ordinary AUTO trust is unchanged.
      if (!pagePerItemAutoDetection && (!options.mixedLanguageRisk || canTryRecovery) && supportsBilingual && !languagePairResolved
        && (autoSource || (!structured && !subtitle))) {
        const [swappedSource, swappedTarget] = await LanguageSwappingService.applyLanguageSwapping(
          sampleText,
          sourceLang,
          targetLang,
          originalSource,
          { 
            providerName, 
            mode: translateMode,
            originalMode: options.originalMode, // Prioritize original interaction mode
            bilingualEnabled,
            ...(autoSource && { detection }),
            ...(subtitle && { requireTrustedDetection: true }),
            ...(canTryRecovery && { recovery: { text, nativeLanguages, checkCancellation } }),
          }
        );

        if (recoveryScope) checkCancellation();
        processedSourceLang = swappedSource;
        processedTargetLang = swappedTarget;
      }

      // 1b. Auto-Detection Fallback
      // If swapping left the source at AUTO, use only trusted detection to provide
      // a concrete provider source; weak, mixed, or unknown results remain AUTO.
      if (!pagePerItemAutoDetection && !mixedLanguageRisk && !languagePairResolved && processedSourceLang === AUTO_DETECT_VALUE) {
        const detectedLanguage = trustedDetectedLanguage;
        if (detectedLanguage) {
          logger.debug(`[Coordinator] Using detected source language: ${detectedLanguage} (instead of auto)`);

          // FIX: In Whole Page mode OR Select Element mode, if detected source is same as target,
          // we force it back to 'auto' for traditional providers.
          // This allows Google/Bing to handle per-item detection within the batch,
          // preventing the skipping of English items in a "mostly Farsi" batch.
          if (structured && detectedLanguage === processedTargetLang) {
            logger.debug(`[Coordinator] Source matches target in ${translateMode} mode (${detectedLanguage}). Forcing auto to prevent skipping.`);
            processedSourceLang = AUTO_DETECT_VALUE;
          } else {
            processedSourceLang = detectedLanguage;
          }
        }
      }

      if (processedSourceLang !== sourceLang || processedTargetLang !== targetLang) {
        logger.debug(`[Coordinator] Final language resolution: ${processedSourceLang} → ${processedTargetLang}`);
      }
    } catch (e) {
      if (recoveryScope) checkCancellation();
      logger.warn(`[Coordinator] Language swapping failed:`, e);
    }

    // 2. Language Normalization (Conversion to Provider-specific formats)
    const { source: providerSourceLang, target: providerTargetLang } = this._normalizeLanguages(provider, processedSourceLang, processedTargetLang);

    // 3. Metadata Awareness
    const inputCount = Array.isArray(text) ? text.length : (jsonInfo.isJson ? jsonInfo.parsed.length : 1);
    
    // FIX: Correctly calculate total character length for arrays, strings, and JSON structures
    if (typeof text === 'string') {
      options.textLength = text.length;
    } else if (Array.isArray(text)) {
      options.textLength = text.reduce((sum, s) => sum + (typeof s === 'string' ? s.length : (s?.t?.length || s?.text?.length || 0)), 0);
    } else if (jsonInfo.isJson) {
      options.textLength = JSON.stringify(jsonInfo.parsed).length;
    } else {
      options.textLength = 0;
    }

    // 4. Resolve strategy and expected format
    const strategy = this._resolveExecutionStrategy(provider, jsonInfo.isJson, options);
    const expectedFormat = options.expectedFormat || (jsonInfo.isJson ? ResponseFormat.JSON_OBJECT : (Array.isArray(text) ? ResponseFormat.JSON_ARRAY : ResponseFormat.STRING));
    options.expectedFormat = expectedFormat;
    
    logger.debug(`[Coordinator] Start: ${providerName} | Mode: ${translateMode} | Segments: ${inputCount} | Format: ${expectedFormat}`);

    // 5. Initialize Streaming if needed
    // Only enable coordinator-level streaming if not already handled by an orchestrator (rawJsonPayload)
    if (strategy.useStreaming && expectedFormat !== ResponseFormat.JSON_OBJECT && !options.rawJsonPayload) {
      // FIX: Ensure both StreamingManager AND LifecycleRegistry (for AIStreamManager) have sender info
      if (engine && typeof engine.registerStreamingSender === 'function') {
        engine.registerStreamingSender(messageId, options.sender);
      }
      const streamingArgs = [provider, text, messageId, engine, sessionId, options.sender];
      if (options.executionContext?.conversationAcceptanceRegistered === true) streamingArgs.push(true);
      await this._initializeStreaming(...streamingArgs);
    }
    if (recoveryScope) checkCancellation();

    // 6. Execute based on strategy via QueueManager for retry and priority support
    try {
      // Map string priorities to numeric values recognized by QueueManager
      let numericPriority = options.priority;
      if (typeof numericPriority === 'string') {
        const pMap = { 
          'high': TranslationPriority.HIGH, 
          'normal': TranslationPriority.NORMAL, 
          'low': TranslationPriority.LOW 
        };
        numericPriority = pMap[numericPriority.toLowerCase()] || TranslationPriority.NORMAL;
      } else if (numericPriority === undefined || numericPriority === null) {
        numericPriority = TranslationPriority.NORMAL;
      }

      const executeTask = async () => {
        if (recoveryScope) checkCancellation();
        if (jsonInfo.isJson && !options.rawJsonPayload) {
          logger.debug(`[Coordinator] Strategy: JSON Wrapped`);
          return await this._executeJsonWrapped(provider, jsonInfo.parsed, providerSourceLang, providerTargetLang, translateMode, options);
        } else {
          return await this._executeStandard(provider, text, providerSourceLang, providerTargetLang, translateMode, options);
        }
      };

      const queueProviderName = options.parallelExecution ? `${providerName}::parallel` : providerName;
      const providerConfig = getProviderConfiguration(providerName);
      const configuredMaxExecutions = providerConfig?.queueRetryPolicy?.maxExecutions;
      const queueRetryPolicy = configuredMaxExecutions
        ? { maxExecutions: { ...configuredMaxExecutions } }
        : undefined;

      // Enqueue the task - QueueManager handles retries and prioritization
      const result = await queueManager.enqueue(queueProviderName, executeTask, numericPriority, translateMode, {
         messageId: options.messageId,
         abortController: options.abortController,
         uiContext: options.uiContext,
         parallelExecution: !!options.parallelExecution,
         executionContext: options.executionContext,
         ...(queueRetryPolicy && { queueRetryPolicy }),
      });

      // 7. Post-processing & Normalization
      // Use the strict Response Contract to determine cleaning strategy
      let finalResult = result;
      if (strategy.type === ProviderTypes.AI) {
        finalResult = this._cleanResult(result, expectedFormat);
      } else {
        // Traditional providers normalization: If the provider correctly returned an array matching the input count, preserve it.
        if (Array.isArray(result) && result.length === inputCount) {
          finalResult = inputCount === 1 ? result[0] : result;
        } else {
          finalResult = this._ensureString(result);
          
          // CRITICAL for Select Element/Page Translate: If result is a single string but we had multiple inputs, split it
          if (typeof finalResult === 'string' && inputCount > 1) {
            const { TranslationSegmentMapper } = await import("@/utils/translation/TranslationSegmentMapper.js");
            const segments = Array.isArray(text) ? text : [text];
            try {
              finalResult = TranslationSegmentMapper.mapTranslationToOriginalSegments(
                finalResult,
                segments,
                TranslationSegmentMapper.STANDARD_DELIMITER,
                providerName,
                { requireDeterministic: true }
              );
            } catch (mappingError) {
              if (mappingError.type === TranslationSegmentMapper.INCOMPLETE_CARDINALITY
                  || mappingError.type === TranslationSegmentMapper.AMBIGUOUS_MAPPING) {
                const invalidResponse = new Error(`[${providerName}] Invalid deterministic segment mapping: ${mappingError.message}`);
                invalidResponse.type = ErrorTypes.API_RESPONSE_INVALID;
                invalidResponse.cause = mappingError;
                throw invalidResponse;
              }
              throw mappingError;
            }
          }
        }
      }

      // If we are in coordinator-level streaming mode, we return a status object
      // FIX: Also include the translatedText as a final fallback so the UI can resolve immediately
      if (strategy.useStreaming && expectedFormat !== ResponseFormat.JSON_OBJECT && !options.rawJsonPayload) {
        return { 
          success: true, 
          streaming: true, 
          messageId, 
          translatedText: finalResult,
          provider: providerName,
          sourceLanguage: processedSourceLang,
          targetLanguage: processedTargetLang
        };
      }

      // Provider-reported detection is stored in request/operation-scoped metadata.
      // This public field intentionally remains the effective processed source
      // language; provider metadata is not promoted into its semantic contract.
      const detectedLanguage = processedSourceLang;

      // Return unified response object
      return {
        translatedText: finalResult,
        detectedLanguage: detectedLanguage,
        provider: providerName,
        sourceLanguage: processedSourceLang,
        targetLanguage: processedTargetLang
      };
    } catch (error) {
      if (error?.operationAborted === true) {
        logger.debug(`[Coordinator] Execution stopped for ${providerName}: operation abort`);
        throw error;
      }

      const errorType = error?.type || matchErrorToType(error);
      const classificationError = error && typeof error === 'object'
        ? { type: errorType, message: error.message, statusCode: error.statusCode }
        : errorType;
      
      // Treat UNKNOWN errors from Error instances as transient to trigger retries/proper failure reporting
      const isTransient = isTransientError(classificationError)
        || (errorType === ErrorTypes.UNKNOWN && error instanceof Error);
      
      if (errorType === ErrorTypes.USER_CANCELLED) {
        logger.debug(`[Coordinator] Execution cancelled by user for ${providerName}`);
      } else {
        logger.debug(`[Coordinator] Execution failed for ${providerName}:`, error.message);
      }

      // Throw if it's a recognized fatal/transient error or a generic system Error
      if (isFatalError(classificationError) || isTransient) throw error;

      // Non-fatal, non-transient: previously fell back to returning the original text
      // wrapped in a "successful" result. That is silent success - the caller believes
      // the text was translated when it was not. Throw so the failure surfaces loudly.
      throw error;
    }
  }

  /**
   * Internal helper to normalize languages using the provider's logic.
   * @private
   */
  _normalizeLanguages(provider, source, target) {
    if (typeof provider.convertLanguage === 'function') {
      return {
        source: provider.convertLanguage(source),
        target: provider.convertLanguage(target)
      };
    }
    return { source, target };
  }

  /**
   * Detects if the input string is a valid JSON array of segments.
   * @private
   */
  _detectJsonStructure(text) {
    if (typeof text !== 'string') return { isJson: false };
    
    const trimmed = text.trim();
    if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
      try {
        const parsed = JSON.parse(trimmed);
        return { isJson: true, parsed };
      } catch {
        return { isJson: false };
      }
    }
    return { isJson: false };
  }

  /**
   * Resolves the execution strategy (AI vs Traditional, Streaming, etc.)
   * @private
   */
  _resolveExecutionStrategy(provider, isJsonInput, options) {
    const providerClass = provider.constructor;
    const providerType = providerClass.isAI ? ProviderTypes.AI : ProviderTypes.TRANSLATE;
    const { mode, messageId, engine } = options;

    // Decide if we should use streaming
    const supportsStreaming = providerClass.supportsStreaming !== false;
    const isSelectElement = mode === TranslationMode.Select_Element;
    const isPageBatch = mode === TranslationMode.Page;
    const isPdfBatch = mode === TranslationMode.PDF;
    const expectedFormat = options.expectedFormat;
    
    let useStreaming = false;
    // Don't use coordinator streaming for modes that have their own streaming orchestration (Select Element, Page)
    if (messageId && engine && supportsStreaming && !isSelectElement && !isPageBatch && !isPdfBatch && expectedFormat !== ResponseFormat.JSON_OBJECT) {
      if (providerType === ProviderTypes.AI) {
        useStreaming = (options.textLength > TRANSLATION_CONSTANTS.STREAMING_THRESHOLDS.AI);
      } else {
        useStreaming = (options.textLength > TRANSLATION_CONSTANTS.STREAMING_THRESHOLDS.TRADITIONAL);
      }
    }

    return {
      type: providerType,
      useStreaming,
      isJsonInput
    };
  }

  /**
   * Initializes the streaming session using the global streaming manager.
   * @private
   */
  async _initializeStreaming(provider, text, messageId, engine, sessionId, sender, conversationAcceptanceRegistered = false) {
    if (!messageId || !engine) return;

    try {
      const segments = Array.isArray(text) ? text : [text];
      
      const streamArgs = [messageId, sender, provider, segments, sessionId];
      if (conversationAcceptanceRegistered) streamArgs.push(true);
      streamingManager.initializeStream(...streamArgs);
      logger.debug(`[Coordinator] Streaming initialized for messageId: ${messageId}`);
    } catch (error) {
      logger.error(`[Coordinator] Failed to initialize streaming:`, error.message);
    }
  }

  /**
   * Executes translation for JSON-wrapped content (like Page Translation).
   * @private
   */
  async _executeJsonWrapped(provider, jsonArray, sourceLang, targetLang, mode, options) {
    // Determine the best way to translate the JSON array based on provider type
    // AI providers prefer the whole array, Traditional providers usually need segments
    const response = await provider.translate(jsonArray, sourceLang, targetLang, {
      ...options,
      rawJsonPayload: true // Tell provider not to re-wrap or re-detect JSON
    });

    // Extract the actual translated content from the unified response
    const results = (response && typeof response === 'object' && response.translatedText !== undefined) 
      ? response.translatedText 
      : response;

    const invalidResponse = (reason) => {
      const error = new Error(`[${provider.providerName}] Invalid JSON-wrapped response: ${reason}`);
      error.type = ErrorTypes.API_RESPONSE_INVALID;
      throw error;
    };

    if (!Array.isArray(jsonArray) || !Array.isArray(results) || results.length !== jsonArray.length) {
      invalidResponse(`expected ${jsonArray?.length ?? 0} results, received ${results?.length ?? 0}`);
    }

    for (let idx = 0; idx < jsonArray.length; idx++) {
      const item = jsonArray[idx];
      const sourceText = typeof item === 'object' && item !== null
        ? (item.t ?? item.text ?? '')
        : item;
      const sourceIsBlank = typeof sourceText === 'string' && sourceText.trim() === '';
      const translatedText = results[idx];
      const isValidText = typeof translatedText === 'string'
        && (translatedText.trim() !== '' || sourceIsBlank);

      if (!isValidText) {
        invalidResponse(`invalid result at index ${idx}`);
      }
    }

    // Re-map back to original JSON structure without fabricating source text.
    const translatedJson = jsonArray.map((item, idx) => {
      if (typeof item === 'object' && item !== null) {
        return { ...item, t: results[idx] };
      }
      return results[idx];
    });
    return JSON.stringify(translatedJson, null, 2);
  }

  /**
   * The core execution logic that delegates to the provider's batching or single translation.
   * @private
   */
  async _executeStandard(provider, text, sourceLang, targetLang, mode, options) {
    const { messageId, engine, sessionId, priority } = options;
    const texts = Array.isArray(text) ? text : [text];

    if (typeof provider._batchTranslate === 'function') {
      return await provider._batchTranslate(
        texts,
        sourceLang,
        targetLang,
        mode,
        engine,
        messageId,
        options.abortController || (engine ? engine.getAbortController(messageId) : null),
        priority,
        sessionId,
        options.expectedFormat,
        options // Pass the full options object to support custom prompts and metadata
      );
    }

    // Fallback to single translate
    return await provider.translate(text, sourceLang, targetLang, options);
  }

  /**
   * Cleans the result using the AIResponseParser based on the expected contract.
   * @private
   */
  _cleanResult(result, expectedFormat) {
    if (!result) return "";

    // If result is already an array, clean each element and ENSURE they are strings
    if (Array.isArray(result)) {
      const cleanedArray = result.map(item => {
        const cleaned = AIResponseParser.cleanAIResponse(item, ResponseFormat.STRING);
        return this._ensureString(cleaned);
      });

      // CRITICAL: If we expected a single STRING but got an array (due to internal batching),
      // we must join or unwrap it to satisfy the contract.
      if (expectedFormat === ResponseFormat.STRING) {
        return cleanedArray.length === 1 ? cleanedArray[0] : cleanedArray.join('\n');
      }

      return cleanedArray;
    }

    // Use the contract-aware cleaner
    const cleaned = AIResponseParser.cleanAIResponse(result, expectedFormat);
    
    // If cleaning produced an array (e.g. from JSON_ARRAY), ensure its elements are strings
    if (Array.isArray(cleaned)) {
      const strings = cleaned.map(item => this._ensureString(item));
      
      // Respect the STRING contract even if parser returned an array
      if (expectedFormat === ResponseFormat.STRING) {
        return strings.length === 1 ? strings[0] : strings.join('\n');
      }
      
      return strings;
    }

    return this._ensureString(cleaned);
  }

  /**
   * Ensures the result is a clean string, avoiding [object Object] leaks.
   * @private
   */
  _ensureString(result) {
    if (result === null || result === undefined) return "";
    if (typeof result === 'string') return result;
    if (Array.isArray(result)) return result.join('\n');
    
    // If it's an object from a specialized orchestrator, try to find text
    if (typeof result === 'object') {
      const text = result.t || result.text || result.translatedText;
      // CRITICAL: If no text property found, do NOT JSON.stringify it as it leads to artifacts in the UI.
      // Returning empty string is safer than showing technical JSON data to the user.
      return typeof text === 'string' ? text : "";
    }
    
    return String(result);
  }
}

// Export singleton instance
export const providerCoordinator = new ProviderCoordinator();
