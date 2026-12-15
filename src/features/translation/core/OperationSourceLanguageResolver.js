import { AUTO_DETECT_VALUE } from '@/shared/constants/core.js';
import {
  DETECTION_CONFIDENCE,
  DETECTION_PROVENANCE,
  getWritingScriptFamilies,
  LanguageDetectionService,
  isTrustedSourceDetection,
  sanitizeDetectionSample,
} from '@/shared/services/LanguageDetectionService.js';
import { LanguageSwappingService, readBilingualEnabledForMode } from '@/features/translation/providers/LanguageSwappingService.js';
import { isStructuredBatchMode } from '@/features/translation/utils/translationModeHelper.js';
import { TranslationMode } from '@/shared/config/config.js';
import { getCanonicalCode, LANGUAGE_NAME_TO_CODE_MAP } from '@/shared/config/languageConstants.js';
import { SELECT_ELEMENT_DETECTION_BUDGET } from '@/shared/constants/translation.js';

const MAX_SAMPLE_ITEMS = 8;
const MAX_CHARS_PER_ITEM = 250;
const MAX_SAMPLE_CHARS = MAX_SAMPLE_ITEMS * MAX_CHARS_PER_ITEM;

export const SOURCE_RESOLUTION_BYPASS_REASONS = Object.freeze({
  EXPLICIT_SOURCE: 'EXPLICIT_SOURCE',
  HIGH_CONFIDENCE_STATISTICAL: 'HIGH_CONFIDENCE_STATISTICAL',
  UNKNOWN_LANGUAGE: 'UNKNOWN_LANGUAGE',
  LOW_CONFIDENCE: 'LOW_CONFIDENCE',
  SWAP_UNRESOLVED: 'SWAP_UNRESOLVED',
  MIXED_LANGUAGE_RISK: 'MIXED_LANGUAGE_RISK',
  INSUFFICIENT_SAMPLE: 'INSUFFICIENT_SAMPLE',
  HISTORY_ORDERING_REQUIRED: 'HISTORY_ORDERING_REQUIRED',
});

const getItemText = (item) => {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return '';
  return item.t || item.text || '';
};

const noDetection = () => ({
  language: null,
  confidence: DETECTION_CONFIDENCE.UNKNOWN,
  provenance: DETECTION_PROVENANCE.UNKNOWN,
  reliable: false,
  percentage: null,
  mixedLanguage: false,
});

const pickRepresentativeItems = (items) => {
  if (items.length <= MAX_SAMPLE_ITEMS) return items;

  return Array.from({ length: MAX_SAMPLE_ITEMS }, (_, index) => {
    const sourceIndex = Math.round(index * (items.length - 1) / (MAX_SAMPLE_ITEMS - 1));
    return items[sourceIndex];
  });
};

/**
 * Build bounded operation text without mutating translation payloads.
 * Sampling across the operation avoids making the first tiny segment the
 * operation-wide authority. V3 markers are removed from the detection sample.
 */
export const buildOperationDetectionSample = (input) => {
  const items = Array.isArray(input) ? input : [input];
  const representativeItems = pickRepresentativeItems(items);
  const sample = representativeItems
    .map(getItemText)
    .filter(Boolean)
    .map((text) => text.slice(0, MAX_CHARS_PER_ITEM))
    .join(' ')
    .slice(0, MAX_SAMPLE_CHARS);

  return sanitizeDetectionSample(sample);
};

const getRepresentativeScriptFamilies = (input, language) => {
  const items = Array.isArray(input) ? input : [input];
  const families = new Set();

  for (const item of pickRepresentativeItems(items)) {
    const text = sanitizeDetectionSample(getItemText(item));
    if (!text) continue;
    for (const script of getWritingScriptFamilies(text)) {
      const family = language !== 'ko' && ['han', 'hiragana', 'katakana'].includes(script)
        ? 'cjk'
        : script;
      families.add(family);
    }
  }

  if (language === 'ko' && families.size === 2 && families.has('han') && families.has('hangul')) {
    return new Set(['ko-cjk']);
  }
  return families;
};

const getDetectionBypassDecision = (detection) => {
  if (!detection?.language) {
    return {
      canBypass: false,
      reason: SOURCE_RESOLUTION_BYPASS_REASONS.UNKNOWN_LANGUAGE,
    };
  }

  if (isTrustedSourceDetection(detection)) {
    return {
      canBypass: true,
      reason: SOURCE_RESOLUTION_BYPASS_REASONS.HIGH_CONFIDENCE_STATISTICAL,
    };
  }

  return {
    canBypass: false,
    reason: SOURCE_RESOLUTION_BYPASS_REASONS.LOW_CONFIDENCE,
  };
};

/**
 * Resolve one operation's candidate source/target pair without scheduling it.
 * Consumed by OptimizedJsonHandler to gate AUTO first-batch translation:
 * eligible resolutions bypass the sequential gate; denied resolutions retain
 * the first-batch fallback (see LANGUAGE_DETECTION.md).
 */
export const resolveOperationSourceLanguage = async ({
  text,
  items,
  sourceLanguage = AUTO_DETECT_VALUE,
  targetLanguage,
  originalSourceLanguage = sourceLanguage,
  mode = TranslationMode.Selection,
  originalMode,
  providerName = 'OperationSourceLanguageResolver',
  supportsBilingual = true,
  selectionPreferenceEligible = false,
  operationDetectionInput,
  checkCancellation = () => {},
  historyEnabled = false,
  url,
  tabId,
} = {}) => {
  const requestedSourceLanguage = sourceLanguage || AUTO_DETECT_VALUE;
  const operationInput = items ?? text;

  if (requestedSourceLanguage !== AUTO_DETECT_VALUE) {
    return {
      requestedSourceLanguage,
      detectedSourceLanguage: null,
      effectiveSourceLanguage: requestedSourceLanguage,
      effectiveTargetLanguage: targetLanguage,
      detection: noDetection(),
      swapApplied: false,
      canBypassSequentialGate: !historyEnabled,
      bypassReason: historyEnabled
        ? SOURCE_RESOLUTION_BYPASS_REASONS.HISTORY_ORDERING_REQUIRED
        : SOURCE_RESOLUTION_BYPASS_REASONS.EXPLICIT_SOURCE,
      fallbackReason: historyEnabled ? SOURCE_RESOLUTION_BYPASS_REASONS.HISTORY_ORDERING_REQUIRED : null,
      sample: null,
      mixedLanguageRisk: false,
      historyEnabled,
    };
  }

  checkCancellation();
  const targetCode = getCanonicalCode(targetLanguage);
  const reverseDestinationAvailable = Boolean(targetCode) && [originalSourceLanguage, 'en'].some((language) => {
    if (typeof language !== 'string' || !language.trim()) return false;
    const normalized = language.trim().toLowerCase();
    const canonical = getCanonicalCode(LANGUAGE_NAME_TO_CODE_MAP[normalized] ?? normalized);
    return canonical !== AUTO_DETECT_VALUE && Boolean(canonical) && canonical !== targetCode;
  });
  let bilingualEnabled = false;
  if (mode === TranslationMode.Select_Element && supportsBilingual && reverseDestinationAvailable) {
    try {
      bilingualEnabled = await readBilingualEnabledForMode(mode);
    } catch {
      bilingualEnabled = false;
    }
  }
  checkCancellation();
  const completeSample = typeof operationDetectionInput === 'string'
    ? sanitizeDetectionSample(operationDetectionInput)
    : null;
  const useCompleteSelectElementInput = mode === TranslationMode.Select_Element
    && (originalMode == null || originalMode === TranslationMode.Select_Element)
    && requestedSourceLanguage === AUTO_DETECT_VALUE
    && supportsBilingual
    && bilingualEnabled
    && reverseDestinationAvailable
    && typeof operationDetectionInput === 'string'
    && operationDetectionInput.length <= SELECT_ELEMENT_DETECTION_BUDGET
    && completeSample.length <= SELECT_ELEMENT_DETECTION_BUDGET;
  const sample = useCompleteSelectElementInput
    ? completeSample
    : buildOperationDetectionSample(operationInput);
  let nativeLanguages;
  const detection = await LanguageDetectionService.detectDetailed(sample, {
    url,
    tabId,
    ...(useCompleteSelectElementInput && {
      onNativeLanguages: (languages) => { nativeLanguages = languages; },
    }),
  });
  checkCancellation();
  const eligibleSingleCharacterPreference = sample.length === 1
    && mode === TranslationMode.Select_Element
    && originalMode !== TranslationMode.Page
    && selectionPreferenceEligible === true
    && supportsBilingual
    && detection.provenance === DETECTION_PROVENANCE.USER_LANGUAGE;
  if (sample.length < 2 && !eligibleSingleCharacterPreference) {
    return {
      requestedSourceLanguage,
      detectedSourceLanguage: null,
      effectiveSourceLanguage: AUTO_DETECT_VALUE,
      effectiveTargetLanguage: targetLanguage,
      detection,
      swapApplied: false,
      canBypassSequentialGate: false,
      bypassReason: SOURCE_RESOLUTION_BYPASS_REASONS.INSUFFICIENT_SAMPLE,
      fallbackReason: SOURCE_RESOLUTION_BYPASS_REASONS.INSUFFICIENT_SAMPLE,
      sample,
      mixedLanguageRisk: false,
      historyEnabled,
    };
  }

  const trusted = isTrustedSourceDetection(detection);
  const mixedLanguageRisk = detection.mixedLanguage === true
    || getRepresentativeScriptFamilies(
      useCompleteSelectElementInput ? operationDetectionInput : operationInput,
      trusted ? detection.language : null,
    ).size > 1;
  const preferenceEligible = mode === TranslationMode.Select_Element
    && originalMode !== TranslationMode.Page
    && selectionPreferenceEligible === true
    && detection.provenance === DETECTION_PROVENANCE.USER_LANGUAGE;
  const recoverSelectElementDirection = useCompleteSelectElementInput && mixedLanguageRisk;
  const swapResult = supportsBilingual && (trusted || preferenceEligible || recoverSelectElementDirection)
    && (!mixedLanguageRisk || recoverSelectElementDirection)
    ? await LanguageSwappingService.applyLanguageSwapping(
      sample,
      requestedSourceLanguage,
      targetLanguage,
      originalSourceLanguage,
      {
        providerName,
        mode,
        originalMode,
        detection,
        requireTrustedDetection: !preferenceEligible,
        allowStructuredPreference: preferenceEligible,
        ...(recoverSelectElementDirection && {
          bilingualEnabled,
          allowSelectElementRecovery: true,
          requireDominantRecovery: true,
          recovery: { text: operationDetectionInput, nativeLanguages, checkCancellation },
        }),
      },
    )
    : [requestedSourceLanguage, targetLanguage];

  let [effectiveSourceLanguage, effectiveTargetLanguage] = swapResult;
  const directionRecoveryApplied = recoverSelectElementDirection
    && effectiveTargetLanguage !== targetLanguage
    && effectiveSourceLanguage !== AUTO_DETECT_VALUE;
  if (mixedLanguageRisk && !directionRecoveryApplied) effectiveSourceLanguage = AUTO_DETECT_VALUE;
  if (effectiveSourceLanguage === AUTO_DETECT_VALUE && trusted && !mixedLanguageRisk) {
    const sameLanguageStructuredMode = isStructuredBatchMode(mode) && detection.language === effectiveTargetLanguage;

    if (!sameLanguageStructuredMode) effectiveSourceLanguage = detection.language;
  }

  const detectionDecision = getDetectionBypassDecision(detection);
  let canBypassSequentialGate = detectionDecision.canBypass;
  let bypassReason = detectionDecision.reason;

  if (mixedLanguageRisk) {
    canBypassSequentialGate = false;
    bypassReason = SOURCE_RESOLUTION_BYPASS_REASONS.MIXED_LANGUAGE_RISK;
  } else if (effectiveSourceLanguage === AUTO_DETECT_VALUE && detection.language) {
    canBypassSequentialGate = false;
    bypassReason = SOURCE_RESOLUTION_BYPASS_REASONS.SWAP_UNRESOLVED;
  }

  if (historyEnabled) {
    canBypassSequentialGate = false;
    bypassReason = SOURCE_RESOLUTION_BYPASS_REASONS.HISTORY_ORDERING_REQUIRED;
  }

  return {
    requestedSourceLanguage,
    detectedSourceLanguage: detection.language,
    effectiveSourceLanguage,
    effectiveTargetLanguage,
    detection,
    swapApplied: effectiveTargetLanguage !== targetLanguage,
    directionRecoveryApplied,
    recoveredPair: directionRecoveryApplied
      ? { sourceLanguage: effectiveSourceLanguage, targetLanguage: effectiveTargetLanguage }
      : null,
    canBypassSequentialGate,
    bypassReason,
    fallbackReason: canBypassSequentialGate ? null : bypassReason,
    sample,
    mixedLanguageRisk,
    preferenceBasedSwap: !directionRecoveryApplied && preferenceEligible && effectiveTargetLanguage !== targetLanguage,
    historyEnabled,
  };
};

export const canBypassSequentialGate = (resolution) => resolution?.canBypassSequentialGate === true;
