import browser from 'webextension-polyfill';
import {
  ARABIC_SCRIPT_LANGUAGES,
  CHINESE_SCRIPT_LANGUAGES,
  DEVANAGARI_SCRIPT_LANGUAGES,
  shouldApplyRtl,
} from "@/shared/utils/text/textAnalysis.js";
import { getLanguageDetectionPreferencesAsync } from "@/shared/config/config.js";
import {
  getCanonicalCode,
  LANGUAGE_CODE_TO_NAME_MAP,
  LANGUAGE_NAME_TO_CODE_MAP,
  RTL_LANGUAGES
} from "@/shared/config/languageConstants.js";
import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';

const logger = getScopedLogger(LOG_COMPONENTS.PROVIDERS, 'LanguageDetectionService');
const LATIN_SCRIPT_LANGUAGES = ['en', 'fr', 'es', 'de', 'it', 'pt', 'tr', 'nl'];
const WRITING_SCRIPT_PATTERNS = {
  arabic: /\p{Script=Arabic}/u,
  han: /\p{Script=Han}/u,
  hiragana: /\p{Script=Hiragana}/u,
  katakana: /\p{Script=Katakana}/u,
  hangul: /\p{Script=Hangul}/u,
  devanagari: /\p{Script=Devanagari}/u,
  latin: /\p{Script=Latin}/u,
  cyrillic: /\p{Script=Cyrillic}/u,
  hebrew: /\p{Script=Hebrew}/u,
  greek: /\p{Script=Greek}/u,
  bengali: /\p{Script=Bengali}/u,
  kannada: /\p{Script=Kannada}/u,
  malayalam: /\p{Script=Malayalam}/u,
  gurmukhi: /\p{Script=Gurmukhi}/u,
  sinhala: /\p{Script=Sinhala}/u,
  oriya: /\p{Script=Oriya}/u,
  ethiopic: /\p{Script=Ethiopic}/u,
  khmer: /\p{Script=Khmer}/u,
  lao: /\p{Script=Lao}/u,
  myanmar: /\p{Script=Myanmar}/u,
  thai: /\p{Script=Thai}/u,
  tamil: /\p{Script=Tamil}/u,
  telugu: /\p{Script=Telugu}/u,
  armenian: /\p{Script=Armenian}/u,
  georgian: /\p{Script=Georgian}/u,
};
const WRITING_SCRIPT_EXTENSION_PATTERNS = Object.fromEntries(
  Object.entries(WRITING_SCRIPT_PATTERNS).map(([family, pattern]) => [
    family,
    new RegExp(pattern.source.replace('Script=', 'Script_Extensions='), pattern.flags),
  ]),
);
const COMMON_OR_INHERITED_SCRIPT = /[\p{Script=Common}\p{Script=Inherited}]/u;

export const getWritingScriptFamilies = (text) => {
  const families = new Set();
  for (const character of text) {
    if (!/\p{L}/u.test(character)) continue;
    let family = Object.entries(WRITING_SCRIPT_PATTERNS)
      .find(([, pattern]) => pattern.test(character))?.[0] || 'other';
    if (family === 'other') {
      const extensions = Object.entries(WRITING_SCRIPT_EXTENSION_PATTERNS)
        .filter(([, pattern]) => pattern.test(character))
        .map(([scriptFamily]) => scriptFamily);
      if (extensions.length === 1) family = extensions[0];
      else if (extensions.length > 1 || COMMON_OR_INHERITED_SCRIPT.test(character)) continue;
    }
    families.add(family);
  }
  return families;
};

const LANGUAGE_SCRIPT_FAMILIES = {
  ...Object.fromEntries(LATIN_SCRIPT_LANGUAGES.map((language) => [language, 'latin'])),
  ...Object.fromEntries(['af', 'ca', 'cs', 'da', 'et', 'fi', 'hr', 'hu', 'lt', 'lv', 'no', 'pl', 'sk', 'sl', 'sq', 'sv', 'vi']
    .map((language) => [language, 'latin'])),
  ...Object.fromEntries(ARABIC_SCRIPT_LANGUAGES.map((language) => [language, 'arabic'])),
  ...Object.fromEntries(CHINESE_SCRIPT_LANGUAGES.map((language) => [language, 'han'])),
  ...Object.fromEntries(DEVANAGARI_SCRIPT_LANGUAGES.map((language) => [language, 'devanagari'])),
  bn: 'bengali', kn: 'kannada', ml: 'malayalam', or: 'oriya',
  si: 'sinhala', ta: 'tamil', te: 'telugu', th: 'thai',
  ru: 'cyrillic', uk: 'cyrillic', bg: 'cyrillic', mk: 'cyrillic',
  he: 'hebrew', el: 'greek', ja: 'cjk', ko: 'hangul',
  sr: ['latin', 'cyrillic'],
  ku: ['arabic', 'latin', 'cyrillic'],
};

const getMixedLanguage = (languages = []) => new Set(
  languages
    .filter((candidate) => typeof candidate?.language === 'string'
      && Number.isFinite(candidate.percentage) && candidate.percentage > 0)
    .map(({ language }) => getCanonicalCode(language)),
).size > 1;

const hasMixedScriptEvidence = (scripts, language, reliableNativeCandidate) => {
  if (language === 'ko' && reliableNativeCandidate && scripts.size === 2
    && scripts.has('hangul') && scripts.has('han')) return false;
  return new Set(
    [...scripts].map((script) => ['han', 'hiragana', 'katakana'].includes(script) ? 'cjk' : script),
  ).size > 1;
};

const getCompatiblePreference = async (sample) => {
  const scripts = getWritingScriptFamilies(sample);
  if (scripts.size !== 1) return null;
  const [script] = scripts;
  const preferenceKey = {
    arabic: 'arabic-script', han: 'chinese-script',
    devanagari: 'devanagari-script', latin: 'latin-script',
  }[script];
  const allowedLanguages = {
    arabic: ARABIC_SCRIPT_LANGUAGES, han: CHINESE_SCRIPT_LANGUAGES,
    devanagari: DEVANAGARI_SCRIPT_LANGUAGES, latin: LATIN_SCRIPT_LANGUAGES,
  }[script];
  if (!preferenceKey) return null;
  const preferences = await getLanguageDetectionPreferencesAsync();
  const configuredLanguage = preferences[preferenceKey];
  const preferredLanguage = configuredLanguage && configuredLanguage !== 'none'
    ? getCanonicalCode(configuredLanguage)
    : null;
  return preferredLanguage
    && allowedLanguages.includes(preferredLanguage)
    && LANGUAGE_CODE_TO_NAME_MAP[preferredLanguage]
    ? preferredLanguage
    : null;
};

const createPreferenceDetection = (language, mixedLanguage) => createDetection(
  language, DETECTION_CONFIDENCE.LOW, DETECTION_PROVENANCE.USER_LANGUAGE, false, null, mixedLanguage,
);

/**
 * V3 segment marker regex for source-side text.
 *
 * Matches canonical markers generated by BlockGroupReconstructor.injectMarkers():
 *   @@TI_SEG_<entropy>_<sessionId>_<n<number>@@
 * or (without entropy):
 *   @@TI_SEG_<sessionId>_<n<number>>@@
 *
 * Derived from the actual producer contract:
 * - sessionId: `s` + 0-6 lowercase base36 chars [a-z0-9] (DomTranslatorAdapter.js:110)
 *   Empty suffix possible when Math.random() === 0 (probability ~2^-53, but no
 *   retry/validation guard exists). {0,6} reflects actual contract, not common case.
 * - entropy:   1-4 lowercase base36 chars [a-z0-9], optional (DomTranslatorAdapter.js:111)
 *   Checked via truthiness in BlockGroupReconstructor.js:45 — empty entropy falls
 *   back to no-entropy branch, so entropy component never appears empty.
 * - segmentId: `n` + positive integer (DomTranslatorUtils.js:454-455)
 *   Counter is pre-incremented from 0, so first ID is always n1. n0 is impossible.
 *
 * Source markers are always generated without internal whitespace and with
 * lowercase-only base36 chars. The tolerant regex in OptimizedJsonHandler is
 * NOT appropriate here because this sanitizer runs on canonical source text,
 * not AI-translated output.
 */
export const SOURCE_V3_SEGMENT_MARKER_REGEX = /@@TI_SEG_(?:[a-z0-9]{1,4}_s[a-z0-9]{0,6}|s[a-z0-9]{0,6})_n[1-9]\d*@@/g;

/**
 * Remove V3 internal segment markers from the statistical detection sample.
 *
 * V3 markers (e.g. @@TI_SEG_sabc123_n1@@) are internal reconstruction metadata,
 * not user-visible text. When present in the input, browser.i18n.detectLanguage()
 * can detect the wrong language (e.g. returning 'yo' for English text).
 *
 * Uses SOURCE_V3_SEGMENT_MARKER_REGEX to match only canonical internally-generated
 * markers — NOT the whitespace-tolerant grammar used for AI-translated output.
 *
 * This function:
 *   1. Replaces each valid V3 marker with a single ASCII space
 *   2. Trims outer whitespace
 *   3. Preserves all other internal whitespace byte-for-byte
 */
export function sanitizeDetectionSample(text) {
  if (!text || typeof text !== 'string') return text;
  return text.replace(SOURCE_V3_SEGMENT_MARKER_REGEX, ' ').trim();
}

export const DETECTION_CONFIDENCE = Object.freeze({
  HIGH: 'high',
  MEDIUM: 'medium',
  LOW: 'low',
  UNKNOWN: 'unknown',
});

export const DETECTION_PROVENANCE = Object.freeze({
  STATISTICAL: 'statistical',
  USER_LANGUAGE: 'user-language',
  UNKNOWN: 'unknown',
});

export const isTrustedSourceDetection = (detection) => detection?.provenance === DETECTION_PROVENANCE.STATISTICAL
  && detection.confidence === DETECTION_CONFIDENCE.HIGH
  && detection.reliable === true
  && detection.mixedLanguage !== true;

/**
 * @typedef {Object} DetectionResult
 * @property {string|null} language
 * @property {'high'|'medium'|'low'|'unknown'} confidence
 * @property {'statistical'|'user-language'|'unknown'} provenance
 * @property {boolean} reliable
 * @property {number|null} percentage Browser statistical percentage when available
 * @property {boolean} mixedLanguage Native distribution or mixed-script evidence indicates mixed content
 */

const unknownDetection = (mixedLanguage = false) => ({
  language: null,
  confidence: DETECTION_CONFIDENCE.UNKNOWN,
  provenance: DETECTION_PROVENANCE.UNKNOWN,
  reliable: false,
  percentage: null,
  mixedLanguage,
});

const createDetection = (language, confidence, provenance, reliable, percentage = null, mixedLanguage = false) => ({
  language,
  confidence,
  provenance,
  reliable,
  percentage,
  mixedLanguage,
});

/**
 * Centralized Language Detection Service
 * Uses the browser's statistical language detector and compatible user preferences.
 */
export class LanguageDetectionService {
  /**
   * Checks if a language code or name is considered RTL (Right-to-Left).
   *
   * @param {string} langOrName - Language code or full name to check
   * @returns {boolean} True if language is RTL
   */
  static isRTL(langOrName) {
    if (!langOrName || langOrName === 'auto') return false;

    const input = langOrName.toLowerCase().trim();

    // 1. Try to get code from name mapping (e.g., 'Persian' -> 'fa')
    const codeFromName = LANGUAGE_NAME_TO_CODE_MAP[input];
    const code = codeFromName || input;

    const lang = getCanonicalCode(code);
    return RTL_LANGUAGES.has(lang);
  }

  /**
   * Determines text direction (rtl or ltr) based on language code and/or content.
   *
   * @param {string} text - Text to analyze (for content-based fallback)
   * @param {string} langCode - Explicit language code (primary source)
   * @returns {string} 'rtl' or 'ltr'
   */
  static getDirection(text, langCode = null) {
    // 1. Primary source: explicit language code
    if (langCode && langCode !== 'auto') {
      if (this.isRTL(langCode)) return 'rtl';
    }

    // 2. Secondary source: content analysis (for auto-detect or mixed content)
    if (text) {
      return shouldApplyRtl(text) ? 'rtl' : 'ltr';
    }

    // 3. Final default
    return 'ltr';
  }

  /**
   * Detailed native detection, with a script-compatible user preference fallback.
   *
   * @param {string} text - Text to analyze
   * @param {Object} [options]
   * @param {Function} [options.onNativeLanguages] - Request-local observer of the unmodified native distribution
   * @returns {Promise<DetectionResult>} Detection metadata contract
   */
  static async detectDetailed(text, { onNativeLanguages } = {}) {
    if (!text || typeof text !== 'string' || !text.trim()) return unknownDetection();

    try {
      const sample = sanitizeDetectionSample(text.trim());
      if (!sample) return unknownDetection();
      let result;
      try {
        result = await browser.i18n.detectLanguage(sample);
      } catch (error) {
        logger.debug('[LanguageDetectionService] Browser API error:', error);
      }
      onNativeLanguages?.(result?.languages);

      const scripts = getWritingScriptFamilies(sample);
      const primary = result?.languages?.[0];
      const language = typeof primary?.language === 'string' ? getCanonicalCode(primary.language) : null;
      const mixedLanguage = getMixedLanguage(result?.languages)
        || hasMixedScriptEvidence(scripts, language, result?.isReliable === true);
      const supported = language && LANGUAGE_CODE_TO_NAME_MAP[language];
      const sampleScript = scripts.size === 1 ? [...scripts][0] : null;
      const expectedScript = LANGUAGE_SCRIPT_FAMILIES[language];
      const allowedScripts = Array.isArray(expectedScript) ? expectedScript : [expectedScript];
      const incompatible = sampleScript && expectedScript
        && !allowedScripts.includes(sampleScript)
        && !(allowedScripts.includes('cjk') && ['han', 'hiragana', 'katakana'].includes(sampleScript));
      const usableNative = supported && !incompatible;
      if (result?.isReliable === true && supported && !incompatible) {
        return createDetection(language, DETECTION_CONFIDENCE.HIGH, DETECTION_PROVENANCE.STATISTICAL, true,
          Number.isFinite(primary.percentage) ? primary.percentage : null, mixedLanguage);
      }
      if (result?.isReliable !== true || !supported || incompatible) {
        const mayUsePreference = result?.isReliable !== true || !primary
          || (supported && incompatible);
        const preferredLanguage = mayUsePreference ? await getCompatiblePreference(sample) : null;
        if (preferredLanguage) return createPreferenceDetection(preferredLanguage, mixedLanguage);
      }
      if (usableNative) {
        return createDetection(language, DETECTION_CONFIDENCE.LOW, DETECTION_PROVENANCE.STATISTICAL, false,
          Number.isFinite(primary.percentage) ? primary.percentage : null, mixedLanguage);
      }
      return unknownDetection(mixedLanguage);
    } catch (error) {
      logger.error(`[LanguageDetectionService] Error in detection flow:`, error);
      return unknownDetection();
    }
  }

  /**
   * Legacy language-only projection over one detailed detection pass.
   * @returns {Promise<string|null>} Detected language code
   */
  static async detect(text, options = {}) {
    const result = await this.detectDetailed(text, options);
    return result.language;
  }
}
