// src/core/providers/GoogleTranslateProvider.js
import { BaseTranslateProvider } from "@/features/translation/providers/BaseTranslateProvider.js";
import { 
  getGoogleTranslateUrlAsync,
} from "@/shared/config/config.js";
import { getScopedLogger } from '@/shared/logging/logger.js';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { TranslationMode } from "@/shared/config/config.js";
import { TRANSLATION_CONSTANTS } from "@/shared/config/translationConstants.js";
import { getProviderLanguageCode } from "@/shared/config/languageConstants.js";
import { ProviderNames } from "@/features/translation/providers/ProviderConstants.js";
import { TraditionalTextProcessor, getTextInfo } from "./utils/TraditionalTextProcessor.js";
import { isolateNewlineChunks } from "./utils/NewlineChunkIsolation.js";
import { normalizeGoogleSlashDashArtifact } from "./utils/GoogleSlashDashNormalization.js";
import { formatGoogleDictionaryMarkdown } from "./utils/GoogleDictionaryMarkdownFormatter.js";
import { AUTO_DETECT_VALUE } from "@/shared/constants/core.js";

const logger = getScopedLogger(LOG_COMPONENTS.PROVIDERS, 'GoogleTranslate');

export class GoogleTranslateProvider extends BaseTranslateProvider {
  static type = "translate";
  static description = "Free Google Translate service";
  static displayName = "Google Translate (Classic)";
  static reliableJsonMode = false;
  static supportsDictionary = true;

  // BaseTranslateProvider capabilities (Default values)
  // NOTE: Character limits and chunk sizes are now dynamically managed 
  // by ProviderConfigurations.js based on the active Optimization Level.
  static supportsStreaming = TRANSLATION_CONSTANTS.SUPPORTS_STREAMING.GOOGLE;
  static chunkingStrategy = TRANSLATION_CONSTANTS.CHUNKING_STRATEGIES.GOOGLE;
  static characterLimit = TRANSLATION_CONSTANTS.CHARACTER_LIMITS.GOOGLE;
  static maxChunksPerBatch = TRANSLATION_CONSTANTS.MAX_CHUNKS_PER_BATCH.GOOGLE;

  constructor() {
    super(ProviderNames.GOOGLE_TRANSLATE);
  }

  async _createChunks(texts) {
    const chunks = await super._createChunks(texts);
    return isolateNewlineChunks(chunks);
  }

  _getLangCode(lang) {
    if (!lang || lang === AUTO_DETECT_VALUE) return "auto";
    return getProviderLanguageCode(lang, 'GOOGLE');
  }

  /**
   * Translate a single chunk of texts using Google's API
   * @param {string[]} chunkTexts - Texts in this chunk
   * @param {string} sourceLang - Source language
   * @param {string} targetLang - Target language
   * @param {string} translateMode - Translation mode
   * @param {AbortController} abortController - Cancellation controller
   * @param {number} retryAttempt - Current retry attempt
   * @param {number} segmentCount - Total number of segments in this chunk
   * @param {number} chunkIndex - Current chunk index
   * @param {number} totalChunks - Total number of chunks
   * @param {Object} options - Additional options (sessionId, originalCharCount)
   * @returns {Promise<string[]>} - Translated texts for this chunk
   */
  async _translateChunk(chunkTexts, sourceLang, targetLang, translateMode, abortController, retryAttempt, segmentCount, chunkIndex, totalChunks, options = {}) {
    const context = `${this.providerName.toLowerCase()}-translate-chunk`;
        // Dictionary mode is explicitly requested by the translation engine
    const shouldIncludeDictionary = translateMode === TranslationMode.Dictionary_Translation;

    const apiUrl = await getGoogleTranslateUrlAsync();
    
    const sl = this._getLangCode(sourceLang);
    const tl = this._getLangCode(targetLang);

    const queryParams = new URLSearchParams();
    const params = {
      client: 'gtx',
      sl: sl,
      tl: tl,
      hl: tl,
      dt: ['at', 'bd', 'ex', 'ld', 'md', 'qca', 'rw', 'rm', 'ss', 't'],
      ie: 'UTF-8',
      oe: 'UTF-8',
      otf: '1',
      ssel: '0',
      tsel: '0',
      kc: '7'
    };

    if (shouldIncludeDictionary) {
      params.dj = '1';
    }

    Object.entries(params).forEach(([key, value]) => {
      if (Array.isArray(value)) {
        value.forEach(v => queryParams.append(key, v));
      } else {
        queryParams.set(key, value);
      }
    });

    const textToTranslate = chunkTexts
      .map(item => getTextInfo(item).text)
      .join(TRANSLATION_CONSTANTS.TEXT_DELIMITER);
    const requestBody = `q=${encodeURIComponent(textToTranslate)}`;

    const result = await this._executeRequest({
      url: `${apiUrl}?${queryParams.toString()}`,
      fetchOptions: {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        },
        body: requestBody,
      },
      extractResponse: (data) => {
        if (!data || (!data[0] && !data.sentences)) {
          const error = new Error('Google response has invalid format');
          error.type = ErrorTypes.API_RESPONSE_INVALID;
          throw error;
        }

        const detectedLanguage = data.src || data[2];

        // For single segments, handle JSON and legacy formats
        if (chunkTexts.length === 1) {
          const sourceText = getTextInfo(chunkTexts[0]).text;

          if (data.sentences) {
            const translatedText = normalizeGoogleSlashDashArtifact(
              data.sentences
              .filter(s => s.trans)
              .map(s => s.trans)
              .join(''),
              sourceText
            );

            if (translatedText.trim()) this._setExecutionDetectedLanguage(options, detectedLanguage);

            const response = { translatedText, candidateText: shouldIncludeDictionary ? data : "" };
            return response;
          }

          if (Array.isArray(data[0])) {
            const translatedText = normalizeGoogleSlashDashArtifact(
              data[0].map(segment => segment[0] || "").join(''),
              sourceText
            );

            if (translatedText.trim()) this._setExecutionDetectedLanguage(options, detectedLanguage);
            
            let candidateText = "";
            if (shouldIncludeDictionary && data[1]) {
              candidateText = data[1].map((dict) => {
                const pos = dict[0] || "";
                const terms = dict[1] || [];
                return `${pos}${pos !== "" ? ": " : ""}${terms.join(", ")}\n`;
              }).join("");
            }
            return {
              translatedText,
              candidateText: candidateText.trim(),
            };
          }
        }

        // For multiple segments
        if (Array.isArray(data[0])) {
          const segments = data[0];
          const sourceTexts = chunkTexts.map(item => getTextInfo(item).text);
          const delimiterToken = TRANSLATION_CONSTANTS.TEXT_DELIMITER.trim();
          const sourceParts = [];
          const translatedParts = [];
          let invalidRowOwnership = false;
          for (const segment of segments) {
            if (segment == null) continue;
            if (!Array.isArray(segment)
                || segment.slice(0, 2).some(value => value != null && typeof value !== 'string')) {
              invalidRowOwnership = true;
              continue;
            }
            const translatedPart = segment[0] || '';
            const sourcePart = segment[1] || '';
            const sourceSpans = sourcePart.split(delimiterToken);
            const translatedSpans = translatedPart.split(delimiterToken);
            const sourceBoundaries = sourceSpans.length - 1;
            if (sourceSpans.length !== translatedSpans.length
                || translatedSpans.some((span, index) => !sourceSpans[index].trim() && span.trim())
                || (translatedPart.trim() && !sourcePart.trim())
                || (sourcePart.trim() && !translatedPart.trim() && !sourceBoundaries)) {
              invalidRowOwnership = true;
            }
            sourceParts.push(sourcePart);
            translatedParts.push(translatedPart);
          }
          const echoedSource = sourceParts.join('');
          const translated = translatedParts.join('');
          const echoedBoundaryCount = echoedSource.split(delimiterToken).length - 1;
          const translatedBoundaryCount = translated.split(delimiterToken).length - 1;
          const rowSourceBoundaryCount = sourceParts.reduce(
            (count, part) => count + part.split(delimiterToken).length - 1, 0
          );
          const rowTranslatedBoundaryCount = translatedParts.reduce(
            (count, part) => count + part.split(delimiterToken).length - 1, 0
          );
          const echoedItems = echoedSource.split(delimiterToken);

          // A literal delimiter inside an item or translation makes item ownership ambiguous.
          if (invalidRowOwnership
              || echoedBoundaryCount !== rowSourceBoundaryCount
              || translatedBoundaryCount !== rowTranslatedBoundaryCount
              || sourceTexts.some(text => text.includes(delimiterToken)) ||
              echoedItems.length !== sourceTexts.length ||
              echoedItems.some((text, index) => text.trim() !== sourceTexts[index].trim()) ||
              translatedBoundaryCount !== chunkTexts.length - 1) {
            const error = new Error('Google response has ambiguous translated segment boundaries');
            error.type = ErrorTypes.API_RESPONSE_INVALID;
            throw error;
          }

          const results = translated.split(delimiterToken)
            .map(text => TraditionalTextProcessor.scrubBidiArtifacts(text));
          if (results.length !== chunkTexts.length ||
              results.some((text, index) => !text && sourceTexts[index].trim())) {
            const error = new Error('Google response omitted a translated segment');
            error.type = ErrorTypes.API_RESPONSE_INVALID;
            throw error;
          }

          this._setExecutionDetectedLanguage(options, detectedLanguage);

          return { translatedText: results, candidateText: "" };
        }

        const error = new Error('Google response has no translation data');
        error.type = ErrorTypes.API_RESPONSE_INVALID;
        throw error;
      },
      context,
      abortController,
      charCount: this._calculateTraditionalCharCount(chunkTexts),
      sessionId: options.sessionId,
      originalCharCount: options.originalCharCount || TraditionalTextProcessor.calculateTraditionalCharCount(chunkTexts),
      callPurpose: options.callPurpose
    });

    // Handle dictionary formatting for single segment
    if (chunkTexts.length === 1 && result?.candidateText) {
      const formattedDictionary = await this._formatDictionaryAsMarkdown(result.candidateText);
      const translatedWithDict = `${result.translatedText}\n\n${formattedDictionary}`;
      
      // Add completion log for dictionary case
      logger.info(`[Google] Translation with dictionary completed successfully`);
      return translatedWithDict;
    }

    // Return translated text. Coordinator will handle robust splitting for multiple segments.
    const finalResult = result?.translatedText;
    if ((typeof finalResult !== 'string' && !Array.isArray(finalResult)) ||
        (typeof finalResult === 'string' && !finalResult.trim()) ||
        (Array.isArray(finalResult) && (finalResult.length === 0 || finalResult.some(item => typeof item !== 'string' || !item.trim())))) {
      const error = new Error('Google response has no translation text');
      error.type = ErrorTypes.API_RESPONSE_INVALID;
      throw error;
    }

    // Add completion log for successful translation
    if (finalResult) {
      logger.info(`[Google] Translation completed successfully`);
    }

    return finalResult;
  }
  async _formatDictionaryAsMarkdown(candidateData) {
    return formatGoogleDictionaryMarkdown(candidateData);
  }
}
