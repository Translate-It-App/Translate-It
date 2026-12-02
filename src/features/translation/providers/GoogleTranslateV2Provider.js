import { BaseTranslateProvider } from "@/features/translation/providers/BaseTranslateProvider.js";
import { getScopedLogger } from '@/shared/logging/logger.js';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { ProviderNames } from "@/features/translation/providers/ProviderConstants.js";
import { TraditionalTextProcessor, getTextInfo } from "./utils/TraditionalTextProcessor.js";
import { isolateNewlineChunks } from "./utils/NewlineChunkIsolation.js";
import { normalizeGoogleSlashDashArtifact } from "./utils/GoogleSlashDashNormalization.js";
import { TRANSLATION_CONSTANTS } from "@/shared/config/translationConstants.js";
import {
  getProviderLanguageCode
} from "@/shared/config/languageConstants.js";
import { AUTO_DETECT_VALUE } from "@/shared/constants/core.js";
import { getBrowserInfoSync } from "@/utils/browser/compatibility.js";
import {
  TranslationMode,
  getGoogleTranslateV2UrlAsync,
} from "@/shared/config/config.js";
import { formatGoogleDictionaryMarkdown } from "./utils/GoogleDictionaryMarkdownFormatter.js";

const logger = getScopedLogger(LOG_COMPONENTS.PROVIDERS, 'GoogleTranslateV2');

const GOOGLE_V2_DELIMITER = '[[---]]';
const GOOGLE_V2_DELIMITER_PATTERN = /\s*\[\[---\]\]\s*/gu;

function countV2Delimiters(value) {
  return typeof value === 'string' ? [...value.matchAll(GOOGLE_V2_DELIMITER_PATTERN)].length : 0;
}

function normalizeV2SourceEcho(value) {
  return String(value ?? '')
    .replace(/\u00A0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF\u200E\u200F]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * Stable TKK value for Google Translate token generation.
 * This value is relatively stable and Google currently accepts it.
 * https://github.com/translate-tools/linguist-translators/blob/master/translators/generated/GoogleTokenFree.js
 */
const GOOGLE_TKK = '448487.932609646';

/**
 * Robust Google Translate Provider (V2)
 * Uses official-like client 't' with a stable TKK for TK token generation.
 * Similar architecture to MicrosoftEdgeProvider but optimized for stability.
 */
export class GoogleTranslateV2Provider extends BaseTranslateProvider {
  static type = "translate";
  static displayName = "Google Translate";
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
    super(ProviderNames.GOOGLE_TRANSLATE_V2);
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
   * Ported logic for TK generation
   */
  _generateToken(text, tkk) {
    const b = (a, b) => {
      for (let d = 0; d < b.length - 2; d += 3) {
        let c = b.charAt(d + 2);
        c = "a" <= c ? c.charCodeAt(0) - 87 : Number(c);
        c = "+" == b.charAt(d + 1) ? a >>> c : a << c;
        a = "+" == b.charAt(d) ? a + c & 4294967295 : a ^ c;
      }
      return a;
    };

    let d = tkk.split(".");
    let e = Number(d[0]) || 0;
    let f = [];
    for (let g = 0, h = 0; h < text.length; h++) {
      let i = text.charCodeAt(h);
      128 > i ? f[g++] = i : (2048 > i ? f[g++] = i >> 6 | 192 : (55296 == (i & 64512) && h + 1 < text.length && 56320 == (text.charCodeAt(h + 1) & 64512) ? (i = 65536 + ((i & 1023) << 10) + (text.charCodeAt(++h) & 1023), f[g++] = i >> 18 | 240, f[g++] = i >> 12 & 63 | 128) : f[g++] = i >> 12 | 224, f[g++] = i >> 6 & 63 | 128), f[g++] = i & 63 | 128);
    }
    let a = e;
    for (let g = 0; g < f.length; g++) a += f[g], a = b(a, "+-a^+6");
    a = b(a, "+-3^+b+-f");
    a ^= Number(d[1]) || 0;
    0 > a && (a = (a & 2147483647) + 2147483648);
    a %= 1E6;
    return a.toString() + "." + (a ^ e);
  }

  /**
   * Implement translation for a single chunk
   */
  async _translateChunk(chunkTexts, sourceLang, targetLang, translateMode, abortController, retryAttempt, segmentCount, chunkIndex, totalChunks, options = {}) {
    const info = getBrowserInfoSync();
    const isStableClient = info.isFirefox || info.isMobile;
    
    // For Firefox/Mobile, we use client 'gtx' which is more stable and doesn't require complex tokens.
    // For Chrome, we use client 't' which provides richer dictionary data.
    const client = isStableClient ? 'gtx' : 't';
    const tkk = GOOGLE_TKK;
    
    const combinedText = chunkTexts
      .map(item => getTextInfo(item).text)
      .join(TRANSLATION_CONSTANTS.TEXT_DELIMITER);
    const tk = isStableClient ? null : this._generateToken(combinedText, tkk);

    const sl = this._getLangCode(sourceLang);
    const tl = this._getLangCode(targetLang);

        // Dictionary mode is explicitly requested by the translation engine
    const shouldIncludeDictionary = translateMode === TranslationMode.Dictionary_Translation;

    const apiUrl = await getGoogleTranslateV2UrlAsync();
    const url = new URL(apiUrl);
    const params = {
      client: client,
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

    if (tk) params.tk = tk;

    Object.entries(params).forEach(([key, value]) => {
      if (Array.isArray(value)) {
        value.forEach(v => url.searchParams.append(key, v));
      } else {
        url.searchParams.set(key, value);
      }
    });

    const body = new URLSearchParams();
    body.append("q", combinedText);

    const chunkResponse = await this._executeApiCall({
        url: url.toString(),
        fetchOptions: {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
            "Accept": "*/*",
            "Sec-Fetch-Dest": "empty",
            "Sec-Fetch-Mode": "cors",
            "Sec-Fetch-Site": "same-origin",
            "Referer": new URL(apiUrl).origin + "/",
            "Priority": "u=1, i"
          },
          body: body.toString()
        },
        extractResponse: (data) => {
          if (!data || (!data[0] && !data.sentences)) {
            const error = new Error('Google V2 response has invalid format');
            error.type = ErrorTypes.API_RESPONSE_INVALID;
            throw error;
          }

          // dj=1 uses data.src, legacy uses index 2 or index 8
          const detectedLanguage = data.src || data[2] || (data[8] && data[8][0] && data[8][0][0]);

          // For single segments, keep existing stable behavior but add JSON support
          if (chunkTexts.length === 1) {
            const sourceText = getTextInfo(chunkTexts[0]).text;

            // If dj=1 was used, data.sentences will exist
            if (data.sentences) {
              const translatedText = normalizeGoogleSlashDashArtifact(
                data.sentences
                .filter(s => s.trans)
                .map(s => s.trans)
                .join(''),
                sourceText
              );

              if (translatedText.trim()) this._setExecutionDetectedLanguage(options, detectedLanguage);

              // Pass the whole data object for rich markdown formatting
              const response = { translatedText, candidateText: shouldIncludeDictionary ? data : "" };
              return response;
            }

            // Fallback to legacy array format
            if (!Array.isArray(data[0])) {
              const error = new Error('Google V2 response has invalid segment data');
              error.type = ErrorTypes.API_RESPONSE_INVALID;
              throw error;
            }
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
            return { translatedText, candidateText: candidateText.trim() };
          }

          // Reconstruct every requested item from source-verified, ordered boundaries.
          const segments = data[0];
          if (!Array.isArray(segments)) {
            const error = new Error('Google V2 response has invalid segment data');
            error.type = ErrorTypes.API_RESPONSE_INVALID;
            throw error;
          }
          const sourceTexts = chunkTexts.map(item => getTextInfo(item).text);
          const failReconstruction = () => {
            const error = new Error('Google V2 response has invalid multi-item boundaries');
            error.type = ErrorTypes.API_RESPONSE_INVALID;
            throw error;
          };
          if (sourceTexts.some(text => text.includes(GOOGLE_V2_DELIMITER))) failReconstruction();

          const rows = [];
          for (const segment of segments) {
            if (segment == null) continue;
            if (!Array.isArray(segment)) failReconstruction();
            if (segment[0] === null && segment[1] === null) continue;
            if (typeof segment[0] !== 'string' || typeof segment[1] !== 'string') failReconstruction();
            const translated = segment[0];
            const original = segment[1];
            rows.push({ translated, original });
          }

          const rowDelimiterCount = rows.reduce((total, row) =>
            total + countV2Delimiters(row.original) + countV2Delimiters(row.translated), 0);
          const joinedOriginal = rows.map(row => row.original).join('');
          const joinedTranslated = rows.map(row => row.translated).join('');
          if (countV2Delimiters(joinedOriginal) + countV2Delimiters(joinedTranslated) !== rowDelimiterCount) {
            failReconstruction();
          }

          const originalParts = [];
          const translatedParts = [];
          let originalPart = '';
          let translatedPart = '';
          let inStructuralDelimiterZone = false;
          for (const row of rows) {
            const originalDelimiters = countV2Delimiters(row.original);
            const translatedDelimiters = countV2Delimiters(row.translated);
            const structuralDelimiter = row.original.trim() === GOOGLE_V2_DELIMITER;
            if (structuralDelimiter) {
              if (originalDelimiters !== translatedDelimiters || translatedDelimiters !== 1
                || row.translated.replace(GOOGLE_V2_DELIMITER_PATTERN, '').trim()) {
                failReconstruction();
              }
              if (inStructuralDelimiterZone) {
                const nextSourceIndex = originalParts.length;
                if (nextSourceIndex < sourceTexts.length - 1
                  && !normalizeV2SourceEcho(sourceTexts[nextSourceIndex])) {
                  originalParts.push(originalPart);
                  translatedParts.push(translatedPart);
                  originalPart = '';
                  translatedPart = '';
                }
                continue;
              }
              originalParts.push(originalPart);
              translatedParts.push(translatedPart);
              originalPart = '';
              translatedPart = '';
              inStructuralDelimiterZone = true;
              continue;
            }
            inStructuralDelimiterZone = false;
            if (originalDelimiters !== translatedDelimiters) failReconstruction();
            const originals = row.original.split(GOOGLE_V2_DELIMITER_PATTERN);
            const translations = row.translated.split(GOOGLE_V2_DELIMITER_PATTERN);
            if (originals.length !== translations.length) failReconstruction();
            for (let index = 0; index < originals.length; index++) {
              if (!normalizeV2SourceEcho(originals[index]) && translations[index].trim()) failReconstruction();
              originalPart += originals[index];
              translatedPart += translations[index];
              if (index < originals.length - 1) {
                originalParts.push(originalPart);
                translatedParts.push(translatedPart);
                originalPart = '';
                translatedPart = '';
              }
            }
          }
          originalParts.push(originalPart);
          translatedParts.push(translatedPart);
          if (originalParts.length !== chunkTexts.length || translatedParts.length !== chunkTexts.length
            || originalParts.some((part, index) => normalizeV2SourceEcho(part)
              !== normalizeV2SourceEcho(sourceTexts[index]))) failReconstruction();

          const results = translatedParts.map((part, index) => {
            const clean = TraditionalTextProcessor.scrubBidiArtifacts(part);
            if (sourceTexts[index].trim() ? !clean.trim() : clean.trim()) failReconstruction();
            return clean;
          });

          this._setExecutionDetectedLanguage(options, detectedLanguage);

          return { translatedText: results, candidateText: "" };
        },
        context: 'googlev2-translate-chunk',
        abortController,
        sessionId: options.sessionId,
        charCount: this._calculateTraditionalCharCount(chunkTexts),
        originalCharCount: options.originalCharCount || TraditionalTextProcessor.calculateTraditionalCharCount(chunkTexts),
        callPurpose: options.callPurpose
      });

      // Handle dictionary formatting for single segment
      if (chunkTexts.length === 1 && chunkResponse?.candidateText) {
        const formattedDictionary = await this._formatDictionaryAsMarkdown(chunkResponse.candidateText);
        const translatedWithDict = `${chunkResponse.translatedText}\n\n${formattedDictionary}`;

        logger.info(`[GoogleV2] Translation with dictionary completed successfully`);
        return translatedWithDict;
      }

      // Return translated text. Coordinator will handle robust splitting for multiple segments.
      const finalResult = chunkResponse?.translatedText;
      const hasInvalidArrayResult = Array.isArray(finalResult)
        && finalResult.some((item, index) => {
          if (typeof item !== 'string') return true;
          return !item.trim() && getTextInfo(chunkTexts[index]).text.trim();
        });
      if ((typeof finalResult !== 'string' && !Array.isArray(finalResult)) ||
          (typeof finalResult === 'string' && !finalResult.trim()) ||
          (Array.isArray(finalResult) && (finalResult.length === 0 || hasInvalidArrayResult))) {
        const error = new Error('Google V2 response has no translation text');
        error.type = ErrorTypes.API_RESPONSE_INVALID;
        throw error;
      }

      if (finalResult) {
        logger.info(`[GoogleV2] Translation completed successfully`);
      }

      return finalResult;
  }

  async _formatDictionaryAsMarkdown(candidateData) {
    return formatGoogleDictionaryMarkdown(candidateData);
  }
}
