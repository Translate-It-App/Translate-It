import browser from 'webextension-polyfill';
import { LanguageDetectionService, isTrustedSourceDetection } from '@/shared/services/LanguageDetectionService.js';
import { LanguageSwappingService } from '@/features/translation/providers/LanguageSwappingService.js';
import { getCanonicalCode } from '@/shared/config/languageConstants.js';
import {
  TranslationMode, getBilingualTranslationEnabledAsync, getBilingualTranslationModesAsync, getLanguageDetectionPreferencesAsync,
} from '@/shared/config/config.js';
import { storageManager } from '@/shared/storage/core/StorageCore.js';
import {
  computeEvidence, evaluateCandidate, evaluateIncrementalCandidate, getSecondaryDetectionSample, getSegmentSamples,
} from '../bilingual-direction-benchmark/candidates.mjs';
import { mixedEvidence, replacement, recovery } from './inputs.mjs';

const mode = TranslationMode.Selection;
const now = () => performance.now();
const canonical = value => getCanonicalCode(value ?? '');

async function settings() {
  return {
    BILINGUAL_TRANSLATION: await getBilingualTranslationEnabledAsync(),
    BILINGUAL_TRANSLATION_MODES: await getBilingualTranslationModesAsync(),
    LANGUAGE_DETECTION_PREFERENCES: await getLanguageDetectionPreferencesAsync(),
  };
}

async function measure(input, detect, preferences) {
  const { text, requestedTarget, requestedSource, reverseDestination, targetScript } = input;
  const start = now();
  const primary = await detect(text);
  const { detection } = primary;
  // Match the production interactive AUTO coordinator up to (but not including) provider dispatch.
  let pair = [requestedSource, requestedTarget];
  if (!detection.mixedLanguage) {
    pair = await LanguageSwappingService.applyLanguageSwapping(text, requestedSource, requestedTarget,
      reverseDestination, { mode, detection });
    if (pair[0] === 'auto' && isTrustedSourceDetection(detection)) pair = [detection.language, pair[1]];
  }
  const baselineMs = now() - start;
  const baselineDecision = canonical(pair[1]) === canonical(requestedTarget) ? 'FORWARD' : 'REVERSE';
  const raw = primary.calls[0]?.response;
  const native = {
    languages: (raw?.languages ?? []).map(item => ({ ...item, canonicalLanguage: canonical(item.language) })),
    isReliable: raw?.isReliable ?? null,
  };
  const primaryMatchesTarget = canonical(detection.language) === canonical(requestedTarget);
  const prefKey = { Arabic: 'arabic-script', Devanagari: 'devanagari-script', Han: 'chinese-script', Latin: 'latin-script' }[targetScript];
  const compatiblePreference = Boolean(prefKey && canonical(preferences[prefKey]) === canonical(requestedTarget));
  const shared = { ...input, detection, nativeDistribution: native.languages, compatiblePreference };
  const replaceStart = now();
  const alternative = evaluateCandidate(shared, replacement);
  const replacementMs = now() - replaceStart;
  const extraStart = now();
  const mixedLanguageEvidence = mixedEvidence(detection, native.languages, computeEvidence({ text }).scriptCounts);
  let secondary = null;
  const segments = [];
  const preliminary = evaluateIncrementalCandidate({
    ...shared, baselineDecision, mixedLanguageEvidence, secondaryDetection: null, segments: [],
  }, recovery);
  if (preliminary.candidateLogicReached) {
    const sample = getSecondaryDetectionSample(text);
    if (sample && sample !== text) secondary = await detect(sample);
    for (const part of getSegmentSamples(text)) segments.push(await detect(part));
  }
  const extraMs = now() - extraStart;
  const recoveryStart = now();
  const incremental = preliminary.candidateLogicReached
    ? evaluateIncrementalCandidate({
      ...shared, baselineDecision, mixedLanguageEvidence, secondaryDetection: secondary?.detection,
      segments: segments.map(({ text, detection }) => ({ text, detection })),
    }, recovery)
    : preliminary;
  const recoveryMs = now() - recoveryStart;
  return {
    input, primary, secondary, segments, detection, native, primaryMatchesTarget, mixedLanguageEvidence,
    compatiblePreference, productionPair: pair, baselineDecision,
    decisions: {
      baseline: { decision: baselineDecision, reason: detection.mixedLanguage ? 'production mixed-language guard'
        : `LanguageSwappingService ${baselineDecision === 'REVERSE' ? 'reversed' : 'kept'} requested direction` },
      [replacement.id]: alternative, [recovery.id]: incremental,
    },
    measured: { baselineMs, replacementMs, extraMs, recoveryMs },
  };
}

async function run() {
  const initial = await settings();
  const api = browser.i18n;
  const original = api.detectLanguage;
  const calls = [];
  const observe = async sample => {
    const start = now();
    try {
      const response = await original.call(api, sample);
      calls.push({ sample, response, ms: now() - start });
      return response;
    } catch (error) {
      calls.push({ sample, error: String(error), ms: now() - start });
      throw error;
    }
  };
  const detect = async text => {
    const offset = calls.length;
    const start = now();
    const detection = await LanguageDetectionService.detectDetailed(text);
    return { text, detection, ms: now() - start, calls: calls.slice(offset) };
  };
  try {
    api.detectLanguage = observe;
    if (api.detectLanguage !== observe) throw new Error('Cannot measure native calls');
    await storageManager.set({
      BILINGUAL_TRANSLATION: true,
      BILINGUAL_TRANSLATION_MODES: { ...initial.BILINGUAL_TRANSLATION_MODES, [mode]: true },
    });
    const effectiveSettings = await settings();
    if (!effectiveSettings.BILINGUAL_TRANSLATION || !effectiveSettings.BILINGUAL_TRANSLATION_MODES[mode]) {
      throw new Error('Selection Bilingual not enabled');
    }
    const rows = [];
    for (const input of __INPUTS__) {
      rows.push(await measure(input, detect, effectiveSettings.LANGUAGE_DETECTION_PREFERENCES));
    }
    return {
      ...__FROZEN__, effectiveSettings, mode, nativeCalls: calls.length, rows,
      browser: {
        name: __BROWSER__, userAgent: navigator.userAgent, uiLanguage: api.getUILanguage(),
        actualExtensionContext: location.href === browser.runtime.getURL('harness.html'),
        nativeDetectionApi: 'browser.i18n.detectLanguage',
      },
    };
  } finally {
    api.detectLanguage = original;
    await storageManager.set(initial);
  }
}

document.querySelector('#run').addEventListener('click', async event => {
  event.target.disabled = true;
  const status = document.querySelector('#status');
  try {
    status.textContent = 'Running';
    window.bilingualDirectionBenchmarkReport = await run();
    status.textContent = `Complete: ${__INPUTS__.length}`;
  } catch (error) {
    document.querySelector('#output').textContent = String(error.stack ?? error);
    status.textContent = `Benchmark failed: ${error}`;
  }
});
