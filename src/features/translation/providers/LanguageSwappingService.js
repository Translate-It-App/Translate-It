import { DETECTION_PROVENANCE, LanguageDetectionService, isTrustedSourceDetection } from "@/shared/services/LanguageDetectionService.js";
import { AUTO_DETECT_VALUE } from "@/shared/constants/core.js";
import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { getBilingualTranslationEnabledAsync, getBilingualTranslationModesAsync, TranslationMode } from "@/shared/config/config.js";
import { LANGUAGE_NAME_TO_CODE_MAP, getCanonicalCode } from "@/shared/config/languageConstants.js";
import { isStructuredBatchMode } from "@/features/translation/utils/translationModeHelper.js";
import { canRecoverDominantLanguage } from "./utils/dominantLanguageRecovery.js";

const logger = getScopedLogger(LOG_COMPONENTS.PROVIDERS, 'LanguageSwappingService');

export async function readBilingualEnabledForMode(mode) {
  const [enabled, modes] = await Promise.all([
    getBilingualTranslationEnabledAsync(),
    getBilingualTranslationModesAsync(),
  ]);
  return Boolean(enabled && (!mode || modes[mode] === true
    || (mode === TranslationMode.Field && modes.field === true)));
}

export class LanguageSwappingService {
  static _normalizeLangValue(lang) {
    if (!lang || typeof lang !== 'string') return AUTO_DETECT_VALUE;
    const raw = lang.trim();
    if (!raw) return AUTO_DETECT_VALUE;

    const lower = raw.toLowerCase();
    const autoAliases = new Set(['auto', 'auto-detect', 'autodetect', 'auto detect', 'detect']);
    if (autoAliases.has(lower)) return AUTO_DETECT_VALUE;

    if (LANGUAGE_NAME_TO_CODE_MAP[lower]) return LANGUAGE_NAME_TO_CODE_MAP[lower];
    return lower;
  }

  static async applyLanguageSwapping(text, sourceLang, targetLang, originalSourceLang = 'English', options = {}) {
    const {
      providerName = 'LanguageSwapping',
      mode,
      originalMode,
      requireTrustedDetection,
      allowStructuredPreference,
      allowSelectElementRecovery,
      requireDominantRecovery,
      recovery,
    } = options;
    const unchanged = [sourceLang, targetLang];

    try {
      const effectiveMode = originalMode || mode;
      if (mode === TranslationMode.Page || originalMode === TranslationMode.Page) return unchanged;
      const strict = requireTrustedDetection || isStructuredBatchMode(mode) || isStructuredBatchMode(effectiveMode);
      const selectElementRecovery = allowSelectElementRecovery === true
        && mode === TranslationMode.Select_Element
        && effectiveMode === TranslationMode.Select_Element;
      const source = this._normalizeLangValue(sourceLang);
      const isAutoSource = source === AUTO_DETECT_VALUE;
      if (strict && !isAutoSource) return unchanged;

      const bilingual = options.bilingualEnabled ?? await readBilingualEnabledForMode(effectiveMode);
      recovery?.checkCancellation();
      // Dictionary lookup can force a swap even when ordinary Bilingual is off.
      const dictionary = mode === TranslationMode.Dictionary_Translation && isAutoSource;
      if (!bilingual && !dictionary) return unchanged;

      const detection = Object.hasOwn(options, 'detection')
        ? options.detection
        : await LanguageDetectionService.detectDetailed(text);
      if (!detection?.language) return unchanged;

      // A compatible preference can choose direction, but never resolve AUTO or enable a batch fast path.
      const structuredPreference = allowStructuredPreference === true
        && mode === TranslationMode.Select_Element
        && effectiveMode === TranslationMode.Select_Element
        && detection.provenance === DETECTION_PROVENANCE.USER_LANGUAGE;
      const baselineAllowed = !requireDominantRecovery && !detection.mixedLanguage && (isTrustedSourceDetection(detection)
        || (bilingual && !strict && detection.provenance === DETECTION_PROVENANCE.USER_LANGUAGE)
        || (bilingual && structuredPreference));

      const target = this._normalizeLangValue(targetLang);
      const targetCode = getCanonicalCode(target);
      if (getCanonicalCode(detection.language) !== targetCode) return unchanged;

      const reverseTarget = [this._normalizeLangValue(originalSourceLang), source, 'en']
        .find((language) => language !== AUTO_DETECT_VALUE && getCanonicalCode(language) !== targetCode);
      if (!reverseTarget) return unchanged;

      if (!baselineAllowed) {
        if (!recovery || !bilingual || !isAutoSource || dictionary || (strict && !selectElementRecovery)) return unchanged;
        if (!await canRecoverDominantLanguage({
          ...recovery,
          target,
          detection,
          detectDetailed: (sample) => LanguageDetectionService.detectDetailed(sample),
        })) return unchanged;
        recovery.checkCancellation();
      }

      logger.debug(`${providerName}: ${dictionary ? 'Dictionary' : 'Bilingual'} swap for ${effectiveMode}: ${target} → ${reverseTarget}`);
      return [target, reverseTarget];
    } catch (error) {
      recovery?.checkCancellation();
      logger.error(`${providerName}: Language detection failed:`, error);
      return unchanged;
    }
  }
}
