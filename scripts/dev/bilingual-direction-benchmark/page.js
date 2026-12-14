import browser from 'webextension-polyfill';
import {
  createReport,
  CANDIDATE_CONFIGS,
  INCREMENTAL_CANDIDATE_CONFIGS,
  incrementalCandidateIds,
  evaluateCandidate,
  evaluateIncrementalCandidate,
  getSecondaryDetectionSample,
  getSegmentSamples,
} from './candidates.mjs';
import { dataset, datasetMetadata, datasetVersion } from './dataset.mjs';
import { getCanonicalCode } from '@/shared/config/languageConstants.js';
import {
  CONFIG,
  getBilingualTranslationEnabledAsync,
  getBilingualTranslationModesAsync,
  getLanguageDetectionPreferencesAsync,
  TranslationMode,
} from '@/shared/config/config.js';
import { LanguageDetectionService, isTrustedSourceDetection } from '@/shared/services/LanguageDetectionService.js';
import { LanguageSwappingService } from '@/features/translation/providers/LanguageSwappingService.js';
import { resolveOperationSourceLanguage } from '@/features/translation/core/OperationSourceLanguageResolver.js';
import { storageManager } from '@/shared/storage/core/StorageCore.js';

const $ = (selector) => document.querySelector(selector);
const candidateConfigs = Object.values(CANDIDATE_CONFIGS).filter((config) => config.type !== 'baseline');
const historicalCandidateIds = ['baseline', ...candidateConfigs.map(({ id }) => id)];
const recoveryConfigs = Object.values(INCREMENTAL_CANDIDATE_CONFIGS);
const recoveryCandidateIds = incrementalCandidateIds ?? recoveryConfigs.map(({ id }) => id);
const exactPersianText = 'این یک آزمایش برای جابه‌جایی Language می‌باشد.';
const percentile = (values, fraction) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] : null;
};
let latestReport = null;
let running = false;

function targetScriptForLanguage(language) {
  try {
    const script = new Intl.Locale(language).maximize().script;
    const scripts = {
      Latn: 'Latin', Cyrl: 'Cyrillic', Arab: 'Arabic', Hebr: 'Hebrew',
      Deva: 'Devanagari', Beng: 'Bengali', Ethi: 'Ethiopic', Grek: 'Greek',
      Hani: 'Han', Hans: 'Han', Hant: 'Han', Kore: 'Hangul', Thai: 'Thai',
      Armn: 'Armenian', Geor: 'Georgian', Khmr: 'Khmer', Knda: 'Kannada',
      Laoo: 'Lao', Mlym: 'Malayalam', Mymr: 'Myanmar', Orya: 'Oriya',
      Guru: 'Gurmukhi', Sinh: 'Sinhala', Taml: 'Tamil', Telu: 'Telugu',
    };
    if (script === 'Jpan') return ['Han', 'Hiragana', 'Katakana'];
    return scripts[script] ?? null;
  } catch {
    return null;
  }
}

function hasMixedScriptFamilies(text) {
  const families = new Set();
  for (const character of String(text ?? '')) {
    if (!/\p{L}/u.test(character)) continue;
    let family = 'Other';
    for (const [name, pattern] of [
      ['Latin', /\p{Script=Latin}/u], ['Cyrillic', /\p{Script=Cyrillic}/u],
      ['Arabic', /\p{Script=Arabic}/u], ['Hebrew', /\p{Script=Hebrew}/u],
      ['Devanagari', /\p{Script=Devanagari}/u], ['Bengali', /\p{Script=Bengali}/u],
      ['Ethiopic', /\p{Script=Ethiopic}/u], ['CJK', /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u],
      ['Greek', /\p{Script=Greek}/u], ['Thai', /\p{Script=Thai}/u], ['Armenian', /\p{Script=Armenian}/u],
      ['Georgian', /\p{Script=Georgian}/u], ['Khmer', /\p{Script=Khmer}/u], ['Kannada', /\p{Script=Kannada}/u],
      ['Lao', /\p{Script=Lao}/u], ['Malayalam', /\p{Script=Malayalam}/u], ['Myanmar', /\p{Script=Myanmar}/u],
      ['Oriya', /\p{Script=Oriya}/u], ['Gurmukhi', /\p{Script=Gurmukhi}/u], ['Sinhala', /\p{Script=Sinhala}/u],
      ['Tamil', /\p{Script=Tamil}/u], ['Telugu', /\p{Script=Telugu}/u],
    ]) if (pattern.test(character)) { family = name; break; }
    if (family !== 'Other') families.add(family);
  }
  return families.size > 1;
}

function modeForScenario(scenario) {
  const name = scenario.productionMode ?? scenario.settings?.mode ?? scenario.mode;
  return ({
    Dictionary: TranslationMode.Dictionary_Translation,
    dictionary: TranslationMode.Dictionary_Translation,
    structured: TranslationMode.Select_Element,
    Selection: TranslationMode.Selection,
    interactive: TranslationMode.Selection,
    Page: TranslationMode.Page,
    PDF: TranslationMode.PDF,
    Subtitle: TranslationMode.Subtitle,
    field: TranslationMode.Field,
    Field: TranslationMode.Field,
    popup: TranslationMode.Popup_Translate,
    Popup: TranslationMode.Popup_Translate,
  })[name] ?? TranslationMode.Selection;
}

async function applyScenarioSettings(scenario, initialSettings) {
  const settings = scenario.settings ?? {};
  const enabled = settings.bilingual !== false;
  const modes = { ...initialSettings.modes };
  const mode = modeForScenario(scenario);
  modes[mode] = settings.enabled !== false;
  if (mode === TranslationMode.Field) modes.field = settings.enabled !== false;
  if (settings.legacyFieldAlias !== undefined) modes.field = settings.legacyFieldAlias;
  const preferences = { ...initialSettings.preferences, ...settings.preferences };
  await storageManager.set({
    BILINGUAL_TRANSLATION: enabled,
    BILINGUAL_TRANSLATION_MODES: modes,
    LANGUAGE_DETECTION_PREFERENCES: preferences,
  });
  return {
    enabled,
    modes,
    preferences,
  };
}

function instrumentNativeDetection() {
  const api = browser.i18n;
  const original = api.detectLanguage;
  const calls = [];
  const wrapped = async (text) => {
    const start = performance.now();
    try {
      const result = await original.call(api, text);
      calls.push({ response: result ?? null, ms: performance.now() - start });
      return result;
    } catch (error) {
      calls.push({ error: String(error?.message ?? error), ms: performance.now() - start });
      throw error;
    }
  };
  try {
    api.detectLanguage = wrapped;
  } catch (error) {
    throw new Error(`Cannot instrument native detection API for call/timing evidence: ${error?.message ?? error}`);
  }
  if (api.detectLanguage !== wrapped) throw new Error('Native detection API is not replaceable in this extension context.');
  return {
    calls,
    restore() { api.detectLanguage = original; },
  };
}

function summarizeNative(raw) {
  return {
    languages: (raw?.languages ?? []).map(({ language, percentage }) => ({
      language: language ?? null,
      canonicalLanguage: language ? getCanonicalCode(language) : null,
      percentage: Number.isFinite(percentage) ? percentage : null,
    })),
    isReliable: raw?.isReliable ?? null,
    error: raw?.error ?? null,
  };
}

async function detailedDetection(text, instrumentation) {
  const start = instrumentation.calls.length;
  const totalStart = performance.now();
  const detection = await LanguageDetectionService.detectDetailed(text);
  const serviceMs = performance.now() - totalStart;
  return {
    detection,
    serviceMs,
    calls: instrumentation.calls.slice(start),
    native: summarizeNative(instrumentation.calls[start]?.response),
  };
}

async function productionDecision(scenario, settings, instrumentation) {
  const mode = modeForScenario(scenario);
  const supported = scenario.settings?.supported !== false;
  if (mode === TranslationMode.Select_Element || mode === TranslationMode.PDF) {
    const callStart = instrumentation.calls.length;
    const start = performance.now();
    const resolution = await resolveOperationSourceLanguage({
      text: scenario.text,
      sourceLanguage: scenario.requestedSource,
      targetLanguage: scenario.requestedTarget,
      originalSourceLanguage: scenario.reverseDestination,
      mode,
      supportsBilingual: supported,
      selectionPreferenceEligible: false,
    });
    return {
      pair: [resolution.effectiveSourceLanguage, resolution.effectiveTargetLanguage],
      reason: resolution.mixedLanguageRisk ? 'production structured resolver: mixed-language risk' : 'production structured resolver',
      resolution,
      sourceFallback: resolution.effectiveSourceLanguage,
      detection: resolution.detection,
      detectorServiceMs: performance.now() - start,
      nativeCalls: instrumentation.calls.slice(callStart),
    };
  }
  const bilingual = settings.enabled && (settings.modes[mode] === true
    || (mode === TranslationMode.Field && settings.modes.field === true));
  const dictionary = mode === TranslationMode.Dictionary_Translation && scenario.requestedSource === 'auto';
  const autoSource = scenario.requestedSource === 'auto';
  const pagePerItemAutoDetection = mode === TranslationMode.Page && autoSource
    && scenario.settings?.pagePerItemAutoDetection === true;
  const mixedLanguageRisk = scenario.settings?.mixedLanguageRisk === true;
  let primary = null;
  if (!pagePerItemAutoDetection && !mixedLanguageRisk && !scenario.settings?.languagePairResolved && autoSource) {
    primary = await detailedDetection(scenario.text, instrumentation);
  } else if (supported && !pagePerItemAutoDetection && !mixedLanguageRisk && !scenario.settings?.languagePairResolved
    && !autoSource && mode !== TranslationMode.Page && mode !== TranslationMode.Subtitle && bilingual) {
    primary = await detailedDetection(scenario.text, instrumentation);
  }
  const detection = primary?.detection ?? null;
  const mixedRisk = mixedLanguageRisk || detection?.mixedLanguage === true;
  let pair = [scenario.requestedSource, scenario.requestedTarget];
  let reason = 'production Bilingual swap skipped';
  if (!pagePerItemAutoDetection && !mixedRisk && !scenario.settings?.languagePairResolved
    && supported && (autoSource || (!['structured', 'Dictionary', 'Subtitle'].includes(scenario.settings?.mode) && ![TranslationMode.Select_Element, TranslationMode.PDF, TranslationMode.Subtitle].includes(mode)))) {
    pair = await LanguageSwappingService.applyLanguageSwapping(
      scenario.text,
      scenario.requestedSource,
      scenario.requestedTarget,
      scenario.reverseDestination,
      { mode, ...(detection && { detection }) },
    );
    reason = pair[1] !== scenario.requestedTarget ? 'production LanguageSwappingService reversed pair' : 'production LanguageSwappingService kept requested pair';
  } else if (!supported) reason = 'provider capability gate: Bilingual unsupported';
  else if (!bilingual && !dictionary) reason = 'production Bilingual mode is disabled';
  else if (mixedRisk) reason = 'production coordinator mixed-language risk gate';
  if (!pagePerItemAutoDetection && !mixedRisk && !scenario.settings?.languagePairResolved && pair[0] === 'auto'
    && isTrustedSourceDetection(detection)) {
    const structured = [TranslationMode.Page, TranslationMode.Select_Element, TranslationMode.PDF].includes(mode);
    pair = [structured && getCanonicalCode(detection.language) === getCanonicalCode(pair[1])
      ? 'auto'
      : detection.language, pair[1]];
  }
  return {
    pair,
    reason,
    detection,
    sourceFallback: pair[0],
    detectorServiceMs: primary?.serviceMs ?? 0,
    nativeCalls: primary?.calls ?? [],
    native: primary?.native,
  };
}

function toDirection(pair, scenario) {
  return getCanonicalCode(pair?.[1] ?? '') !== getCanonicalCode(scenario.requestedTarget)
    ? 'REVERSE'
    : 'FORWARD';
}

function sourceForSecondary(scenario, settings) {
  return scenario.settings?.source ?? scenario.requestedSource ?? 'auto';
}

async function evaluateScenario(scenario, instrumentation, initialSettings) {
  if (scenario.split === 'policy-control') {
    scenario = {
      ...scenario,
      text: scenario.policyControlText ?? 'امروز در دفتر درباره برنامه صحبت کردیم و گزارش جلسه را آماده کردیم.',
    };
  }
  const effectiveSettings = await applyScenarioSettings(scenario, initialSettings);
  const source = sourceForSecondary(scenario, effectiveSettings);
  const scenarioCallStart = instrumentation.calls.length;
  const baselineStart = performance.now();
  const baseline = await productionDecision(scenario, effectiveSettings, instrumentation);
  const baselineMs = performance.now() - baselineStart;
  const baselineNativeRaw = baseline.nativeCalls?.find((call) => call.response)?.response ?? null;
  const primary = baseline.detection ? {
    detection: baseline.detection,
    serviceMs: baseline.detectorServiceMs ?? 0,
    calls: baseline.nativeCalls ?? [],
    native: baseline.native ?? summarizeNative(baselineNativeRaw),
  } : { detection: null, serviceMs: 0, calls: [], native: summarizeNative(null) };
  const baselineNativeCalls = baseline.nativeCalls?.length ?? 0;
  const primaryCalls = primary.calls.length;
  const baselineDecision = toDirection(baseline.pair, scenario);
  const mode = modeForScenario(scenario);
  const interactionEnabled = effectiveSettings.modes[mode] === true
    || (mode === TranslationMode.Field && effectiveSettings.modes.field === true);
  const interactiveProductionMode = [
    TranslationMode.Selection,
    TranslationMode.Popup_Translate,
    TranslationMode.Field,
  ].includes(mode);
  const recoveryScope = scenario.interaction !== 'non-interactive'
    && interactiveProductionMode
    && scenario.requestedSource === 'auto'
    && effectiveSettings.enabled
    && interactionEnabled
    && scenario.settings?.supported !== false;
  const mixedLanguageEvidence = Boolean(primary.detection?.mixedLanguage
    || new Set(primary.native.languages.map(({ canonicalLanguage }) => canonicalLanguage).filter(Boolean)).size > 1
    || (primary.native.languages.length > 1 && new Set(primary.native.languages.map(({ language }) => language).filter(Boolean)).size > 1)
    || hasMixedScriptFamilies(scenario.text));
  const primaryMatchesTarget = getCanonicalCode(primary.detection?.language ?? '')
    === getCanonicalCode(scenario.requestedTarget ?? '');
  const canCollectCandidateEvidence = recoveryScope && baselineDecision === 'FORWARD'
    && mixedLanguageEvidence && primaryMatchesTarget;
  let secondaryDetection = null;
  let secondaryCalls = 0;
  let secondaryMs = 0;
  const secondaryText = getSecondaryDetectionSample(scenario.text);
  if (canCollectCandidateEvidence && secondaryText && secondaryText !== scenario.text) {
    const secondary = await detailedDetection(secondaryText, instrumentation);
    secondaryDetection = secondary.detection;
    secondaryMs += secondary.serviceMs;
    secondaryCalls += secondary.calls.length;
  }
  const segments = [];
  let segmentMs = 0;
  let segmentCalls = 0;
  for (const segmentText of (canCollectCandidateEvidence ? getSegmentSamples(scenario.text) : [])) {
    const segment = await detailedDetection(segmentText, instrumentation);
    segments.push({ text: segmentText, detection: segment.detection });
    segmentMs += segment.serviceMs;
    segmentCalls += segment.calls.length;
  }
  const targetScript = targetScriptForLanguage(scenario.requestedTarget);
  const scriptPreferenceKey = (Array.isArray(targetScript) ? [] : [targetScript]).map((script) => ({
    Arabic: 'arabic-script',
    Devanagari: 'devanagari-script',
    Han: 'chinese-script',
    Latin: 'latin-script',
  }[script])).find(Boolean);
  const configuredPreference = scriptPreferenceKey ? effectiveSettings.preferences?.[scriptPreferenceKey] : null;
  const compatiblePreference = configuredPreference
    && configuredPreference !== 'none'
    && getCanonicalCode(configuredPreference) === getCanonicalCode(scenario.requestedTarget);
  const candidateInput = {
    ...scenario,
    interaction: scenario.interaction ?? 'interactive',
    bilingualEnabled: effectiveSettings.enabled,
    providerSupported: scenario.settings?.supported !== false,
    source: scenario.requestedSource,
    detection: primary.detection,
    nativeDistribution: primary.native.languages,
    targetScript,
    compatiblePreference: Boolean(compatiblePreference),
    secondaryDetection,
    segments,
    baselineDecision,
    interactionEnabled,
    mixedLanguageEvidence,
    mode: scenario.interaction ?? 'interactive',
  };
  const decisions = {
    baseline: {
      decision: toDirection(baseline.pair, scenario),
      reason: baseline.reason,
      evidence: {
        detection: primary.detection,
        nativeDistribution: primary.native.languages,
        nativeReliable: primary.native.isReliable,
        productionPair: baseline.pair,
        resolution: baseline.resolution ?? null,
      },
      browserEvidence: {
        latencyMs: baselineMs,
        additionalDetectionCalls: baselineNativeCalls,
        nativeApiCalls: baselineNativeCalls,
      },
    },
  };
  const eligibleScope = recoveryScope && scenario.split !== 'policy-control';
  const recoveryInput = {
    ...candidateInput,
    mode: scenario.interaction ?? 'interactive',
    baselineDecision,
  };
  const recoveryPerformance = {};
  for (const config of recoveryConfigs) {
    const start = performance.now();
    const result = eligibleScope
      ? evaluateIncrementalCandidate(recoveryInput, config)
      : { decision: baselineDecision, reason: 'runner common gate: outside interactive AUTO recovery scope', gate: { status: 'rejected', scope: 'common', reason: 'outside interactive AUTO recovery scope' }, evidence: null, commonGatePassed: false, candidateLogicReached: false };
    const computationMs = performance.now() - start;
    const consultedCandidateEvidence = result.candidateLogicReached === true;
    const usesSecondary = consultedCandidateEvidence && config.ablation !== 'secondary' && Boolean(secondaryDetection);
    const usesSegments = consultedCandidateEvidence && config.ablation !== 'segments' && segments.length > 0;
    const usesPrimary = consultedCandidateEvidence;
    decisions[config.id] = {
      ...result,
      candidateLogicReached: result.candidateLogicReached === true,
      browserEvidence: {
        primaryDetectionServiceMsSharedMeasuredOnce: usesPrimary ? primary.serviceMs : 0,
        secondaryDetectionServiceMsSharedMeasuredOnce: usesSecondary ? secondaryMs : 0,
        segmentDetectionServiceMsSharedMeasuredOnce: usesSegments ? segmentMs : 0,
        estimatedAttributedDetectorCallsPerPolicy: primaryCalls + (usesSecondary ? secondaryCalls : 0) + (usesSegments ? segmentCalls : 0),
        candidateComputationMs: computationMs,
        estimatedPrimaryNativeApiCallsSharedMeasuredOnce: usesPrimary ? primaryCalls : 0,
        estimatedSecondaryNativeApiCalls: usesSecondary ? secondaryCalls : 0,
        estimatedSegmentNativeApiCalls: usesSegments ? segmentCalls : 0,
        estimatedAdditionalNativeApiCalls: (usesSecondary ? secondaryCalls : 0) + (usesSegments ? segmentCalls : 0),
        attribution: 'shared detector evidence measured once; per-policy use attributed from ablation config',
      },
      commonGatePassed: result.commonGatePassed === true,
      candidateAttributableEvidence: { primary: usesPrimary, secondary: usesSecondary, segments: usesSegments, preferences: config.ablation !== 'preferences' && consultedCandidateEvidence },
    };
    recoveryPerformance[config.id] = computationMs;
  }
  for (const config of candidateConfigs) {
    const result = evaluateCandidate(candidateInput, config);
    const safetyBlocked = result.reason.startsWith('safety control:');
    const usesSecondary = !safetyBlocked && (config.type === 'secondary'
      || (config.type === 'multi' && config.ablation !== 'secondary'));
    const usesSegments = !safetyBlocked && (config.type === 'segments'
      || (config.type === 'multi' && config.ablation !== 'segments'));
    const candidateExtraMs = (usesSecondary ? secondaryMs : 0) + (usesSegments ? segmentMs : 0);
    const additionalDetectionCalls = (usesSecondary && secondaryDetection ? 1 : 0)
      + (usesSegments ? segments.length : 0);
    decisions[config.id] = {
      ...result,
      browserEvidence: {
        latencyMs: primary.serviceMs + candidateExtraMs,
        additionalDetectionCalls,
        nativeApiCalls: primaryCalls + additionalDetectionCalls,
        secondaryDetectionMs: usesSecondary ? secondaryMs : 0,
        segmentDetectionMs: usesSegments ? segmentMs : 0,
      },
    };
  }
  return {
    ...scenario,
    effectivePreferences: effectiveSettings.preferences,
    effectiveSettings: {
      bilingualEnabled: effectiveSettings.enabled,
      mode: modeForScenario(scenario),
      modeEnabled: effectiveSettings.modes[modeForScenario(scenario)],
      interactionEnabled,
      fieldLegacyAliasEnabled: effectiveSettings.modes.field ?? null,
      providerSupported: scenario.settings?.supported !== false,
      source: scenario.requestedSource,
      scenarioSettings: scenario.settings ?? {},
    },
      detection: primary.detection,
    productionPair: baseline.pair,
    native: primary.native,
    secondaryDetection: secondaryDetection ? {
      sample: secondaryText,
      detection: secondaryDetection,
    } : null,
    segmentEvidence: segments,
    decisions,
    baselineDecision,
    recoveryEligibleByRunner: eligibleScope,
    mixedLanguageEvidence: candidateInput.mixedLanguageEvidence,
    browserEvidence: {
      primaryServiceMs: primary.serviceMs,
      primaryNativeApiCalls: primaryCalls,
      primaryNativeApiMs: primary.calls.reduce((sum, call) => sum + call.ms, 0),
      productionDecisionMs: baselineMs,
      productionAdditionalNativeApiCalls: baselineNativeCalls,
      totalNativeApiCalls: instrumentation.calls.length - scenarioCallStart,
      secondaryDetectionServiceMsSharedMeasuredOnce: secondaryMs,
      secondaryNativeApiCalls: secondaryCalls,
      segmentDetectionServiceMsSharedMeasuredOnce: segmentMs,
      segmentNativeApiCalls: segmentCalls,
      candidateComputationMs: recoveryPerformance,
      runnerAggregateNativeApiCalls: instrumentation.calls.length - scenarioCallStart,
    },
    sourceResolutionContext: source,
  };
}

function makeArtifact(rows, preferences) {
  const groups = Object.fromEntries(['development', 'heldout', 'baseline-preservation', 'regression-control', 'policy-control'].map((split) => [
    split,
    rows.filter((row) => row.split === split),
  ]));
  const scoring = Object.fromEntries(Object.entries(groups).map(([split, splitRows]) => [
    split,
    createReport(splitRows, historicalCandidateIds),
  ]));
  const recoveryScoring = Object.fromEntries(Object.entries(groups).map(([split, splitRows]) => {
    const reports = createReport(splitRows, recoveryCandidateIds);
    for (const [id, report] of Object.entries(reports)) {
      const cases = splitRows.filter((row) => row.expectedDirection !== 'AMBIGUOUS');
      report.totalBaselineMisses = cases.filter((row) => row.expectedDirection === 'REVERSE' && row.baselineDecision === 'FORWARD').length;
      report.mixedLanguageBaselineMisses = cases.filter((row) => row.expectedDirection === 'REVERSE' && row.baselineDecision === 'FORWARD' && row.mixedLanguageEvidence).length;
      report.recoveryEligibleMisses = cases.filter((row) => row.expectedDirection === 'REVERSE' && row.baselineDecision === 'FORWARD' && row.mixedLanguageEvidence && row.decisions[id].commonGatePassed === true).length;
      report.successfullyRecoveredMisses = cases.filter((row) => row.expectedDirection === 'REVERSE' && row.baselineDecision === 'FORWARD' && row.decisions[id].decision === 'REVERSE').length;
      report.newlyIncorrectReversals = cases.filter((row) => row.expectedDirection === 'FORWARD' && row.baselineDecision !== 'REVERSE' && row.decisions[id].decision === 'REVERSE').length;
      report.lostExistingCorrectReversals = cases.filter((row) => row.expectedDirection === 'REVERSE' && row.baselineDecision === 'REVERSE' && row.decisions[id].decision !== 'REVERSE').length;
      report.ambiguousReversals = splitRows.filter((row) => row.expectedDirection === 'AMBIGUOUS' && row.decisions[id].decision === 'REVERSE').length;
      report.candidateGateRejections = splitRows.filter((row) => row.decisions[id].gate?.status === 'rejected').reduce((counts, row) => {
        const reason = row.decisions[id].gate.reason ?? 'unspecified';
        counts[reason] = (counts[reason] ?? 0) + 1;
        return counts;
      }, {});
      const eligibleNegatives = splitRows.filter((row) => row.expectedDirection === 'FORWARD' && row.decisions[id].commonGatePassed === true);
      report.commonEligibleNegativeCount = eligibleNegatives.length;
      report.candidateLogicNegativeCount = eligibleNegatives.filter((row) => row.decisions[id].candidateLogicReached === true).length;
      report.negativeExamplesReachingCandidateLogic = eligibleNegatives.filter((row) => row.decisions[id].candidateLogicReached === true).map(({ id: rowId }) => rowId);
      report.reliableTargetMatchingExpectedForwards = splitRows.filter((row) => row.expectedDirection === 'FORWARD'
        && row.detection?.reliable && getCanonicalCode(row.detection?.language ?? '') === getCanonicalCode(row.requestedTarget ?? '')).map(({ id: rowId }) => rowId);
      const costs = splitRows.map((row) => row.decisions[id].browserEvidence?.candidateComputationMs).filter(Number.isFinite).sort((a, b) => a - b);
      report.candidateComputationLatencyMs = { median: percentile(costs, 0.5), p95: percentile(costs, 0.95) };
      const summarizeAttributedCosts = (field) => {
        const values = splitRows.map((row) => row.decisions[id].browserEvidence?.[field]).filter(Number.isFinite);
        return { medianMs: percentile(values, 0.5), p95Ms: percentile(values, 0.95) };
      };
      const candidateRows = splitRows.map((row) => row.decisions[id]);
      report.attributedDetectionCosts = {
        attribution: 'Shared evidence measured once; candidate-specific use estimated from candidateLogicReached and ablation.',
        candidateLogicReachedRows: candidateRows.filter((result) => result.candidateLogicReached === true).length,
        primary: {
          ...summarizeAttributedCosts('primaryDetectionServiceMsSharedMeasuredOnce'),
          estimatedUnderlyingNativeApiCalls: candidateRows.reduce((sum, result) => sum + (result.browserEvidence?.estimatedPrimaryNativeApiCallsSharedMeasuredOnce ?? 0), 0),
        },
        secondary: {
          ...summarizeAttributedCosts('secondaryDetectionServiceMsSharedMeasuredOnce'),
          estimatedUnderlyingNativeApiCalls: candidateRows.reduce((sum, result) => sum + (result.browserEvidence?.estimatedSecondaryNativeApiCalls ?? 0), 0),
        },
        segments: {
          ...summarizeAttributedCosts('segmentDetectionServiceMsSharedMeasuredOnce'),
          estimatedUnderlyingNativeApiCalls: candidateRows.reduce((sum, result) => sum + (result.browserEvidence?.estimatedSegmentNativeApiCalls ?? 0), 0),
        },
        candidateComputation: {
          medianMs: percentile(costs, 0.5),
          p95Ms: percentile(costs, 0.95),
        },
        totalAttributedLatency: {
          medianMs: percentile(candidateRows.map((result) => {
            const evidence = result.browserEvidence ?? {};
            return (evidence.primaryDetectionServiceMsSharedMeasuredOnce ?? 0)
              + (evidence.secondaryDetectionServiceMsSharedMeasuredOnce ?? 0)
              + (evidence.segmentDetectionServiceMsSharedMeasuredOnce ?? 0)
              + (evidence.candidateComputationMs ?? 0);
          }), 0.5),
          p95Ms: percentile(candidateRows.map((result) => {
            const evidence = result.browserEvidence ?? {};
            return (evidence.primaryDetectionServiceMsSharedMeasuredOnce ?? 0)
              + (evidence.secondaryDetectionServiceMsSharedMeasuredOnce ?? 0)
              + (evidence.segmentDetectionServiceMsSharedMeasuredOnce ?? 0)
              + (evidence.candidateComputationMs ?? 0);
          }), 0.95),
        },
        estimatedAdditionalNativeApiCalls: candidateRows.reduce((sum, result) => sum + (result.browserEvidence?.estimatedAdditionalNativeApiCalls ?? 0), 0),
      };
      report.reasonCounts = splitRows.reduce((counts, row) => {
        const reason = row.decisions[id].reason ?? 'unspecified';
        counts[reason] = (counts[reason] ?? 0) + 1;
        return counts;
      }, {});
      report.gateStatusCounts = splitRows.reduce((counts, row) => {
        const status = row.decisions[id].gate?.status ?? 'none';
        counts[status] = (counts[status] ?? 0) + 1;
        return counts;
      }, {});
    }
    return [split, reports];
  }));
  const reproduction = rows.find((row) => row.text === exactPersianText);
  const countsByCategory = Object.fromEntries([...new Set(rows.map(({ category }) => category))].sort().map((category) => [
    category,
    rows.filter((row) => row.category === category).length,
  ]));
  const countsByLanguage = Object.fromEntries([...new Set(rows.map(({ language }) => language))].sort().map((language) => [
    language,
    rows.filter((row) => row.language === language).length,
  ]));
  return {
    schemaVersion: 2,
    benchmark: 'bilingual-direction',
    dataset: {
      version: datasetVersion,
      metadata: datasetMetadata,
      total: rows.length,
      countsBySplit: Object.fromEntries([...new Set(rows.map((row) => row.split))].map((split) => [split, rows.filter((row) => row.split === split).length])),
      countsByCategory,
      countsByLanguage,
      countsByGroup: Object.fromEntries([...new Set(rows.map((row) => row.relatedGroup).filter(Boolean))].map((group) => [group, rows.filter((row) => row.relatedGroup === group).length])),
       heldoutShare: groups.heldout.length / Math.max(1, groups.development.length + groups.heldout.length),
        heldoutProvenance: datasetMetadata.heldoutProvenance,
      independentDirectionLabels: true,
      originalIssue483CorpusLocated: false,
    },
    browser: {
      name: __BROWSER__,
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      browserVersion: navigator.userAgent.match(/(?:Chrome|Firefox)\/([\d.]+)/u)?.[1] ?? null,
      uiLanguage: browser.i18n.getUILanguage(),
      extensionVersion: browser.runtime.getManifest().version,
      nativeDetectionApi: 'browser.i18n.detectLanguage',
      actualExtensionContext: true,
    },
    source: __SOURCE_METADATA__,
    fingerprints: __FINGERPRINTS__,
    effectivePreferences: preferences,
    candidates: candidateConfigs,
    v3LegacyReplacementComparison: scoring,
    performance: {
      actualRunnerDetectorEvidence: Object.fromEntries(Object.entries(groups).map(([split, splitRows]) => {
        const values = splitRows.map((row) => row.browserEvidence);
        return [split, {
          primaryDetectionServiceMsMedian: percentile(values.map(({ primaryServiceMs }) => primaryServiceMs), 0.5),
          primaryDetectionServiceMsP95: percentile(values.map(({ primaryServiceMs }) => primaryServiceMs), 0.95),
          secondaryDetectionServiceMsMedian: percentile(values.map(({ secondaryDetectionServiceMsSharedMeasuredOnce }) => secondaryDetectionServiceMsSharedMeasuredOnce), 0.5),
          secondaryDetectionServiceMsP95: percentile(values.map(({ secondaryDetectionServiceMsSharedMeasuredOnce }) => secondaryDetectionServiceMsSharedMeasuredOnce), 0.95),
          segmentDetectionServiceMsMedian: percentile(values.map(({ segmentDetectionServiceMsSharedMeasuredOnce }) => segmentDetectionServiceMsSharedMeasuredOnce), 0.5),
          segmentDetectionServiceMsP95: percentile(values.map(({ segmentDetectionServiceMsSharedMeasuredOnce }) => segmentDetectionServiceMsSharedMeasuredOnce), 0.95),
          primaryNativeApiCalls: values.reduce((sum, value) => sum + value.primaryNativeApiCalls, 0),
          secondaryNativeApiCalls: values.reduce((sum, value) => sum + value.secondaryNativeApiCalls, 0),
          segmentNativeApiCalls: values.reduce((sum, value) => sum + value.segmentNativeApiCalls, 0),
          nativeApiMs: values.reduce((sum, value) => sum + value.primaryNativeApiMs, 0),
          runnerAggregateNativeApiCalls: values.reduce((sum, value) => sum + value.runnerAggregateNativeApiCalls, 0),
        }];
      })),
      candidateComputation: 'Measured performance.now() around each pure incremental candidate computation.',
      candidateEvidenceNativeApiCalls: 'No candidate API calls are made; measured secondary/segment calls are shared captured evidence. Per-policy attribution is reported under incrementalRecovery.scoring.',
      actualRunnerAggregateNativeApiCalls: Object.fromEntries(Object.entries(groups).map(([split, splitRows]) => [
        split,
        splitRows.reduce((sum, row) => sum + row.browserEvidence.runnerAggregateNativeApiCalls, 0),
      ])),
    },
    policyControls: rows.filter((row) => row.split === 'policy-control').map((row) => ({
      id: row.id,
      expectedDirection: row.expectedDirection,
      observedProductionPair: row.productionPair,
      baselineDecision: row.baselineDecision,
      productionReason: row.decisions.baseline.reason,
      effectiveSettings: row.effectiveSettings,
      resolution: row.decisions.baseline.evidence?.resolution ?? null,
    })),
    incrementalRecovery: {
      candidateIds: recoveryCandidateIds,
      sharedEvidenceCostsMeasuredOnce: true,
      perPolicyDetectorCostsAreEstimatedAttribution: true,
      scoring: recoveryScoring,
      rows: rows.map((row) => ({
        id: row.id,
        split: row.split,
        expectedDirection: row.expectedDirection,
        baselineDecision: row.baselineDecision,
        mixedLanguageEvidence: row.mixedLanguageEvidence,
        recoveryEligibleByRunner: row.recoveryEligibleByRunner,
        decisions: Object.fromEntries(recoveryCandidateIds.map((id) => [id, row.decisions[id]])),
        browserEvidence: row.browserEvidence,
      })),
    },
    exactPersianReproduction: reproduction ? {
      text: reproduction.text,
      split: reproduction.split,
      expectedDirection: reproduction.expectedDirection,
      decisions: reproduction.decisions,
      detection: reproduction.detection,
      nativeDistribution: reproduction.native,
    } : null,
    introducedIncorrectReversals: Object.fromEntries(candidateConfigs.map(({ id }) => [
      id,
      rows.filter((row) => row.split !== 'policy-control' && row.expectedDirection === 'FORWARD'
        && row.decisions.baseline.decision !== 'REVERSE' && row.decisions[id].decision === 'REVERSE')
        .map((row) => ({
          id: row.id,
          text: row.text,
          expectedDirection: row.expectedDirection,
          baselineDecision: row.decisions.baseline.decision,
          candidateDecision: row.decisions[id].decision,
          evidence: row.decisions[id].evidence,
          explanation: row.decisions[id].reason,
        })),
    ])),
    incrementalRecoveryRegressions: Object.fromEntries(recoveryCandidateIds.map((id) => [
      id,
      {
        newlyIncorrect: rows.filter((row) => row.expectedDirection === 'FORWARD'
          && row.baselineDecision !== 'REVERSE' && row.decisions[id].decision === 'REVERSE')
          .map((row) => ({
            id: row.id,
            expectedDirection: row.expectedDirection,
            baselineDecision: row.baselineDecision,
            candidateDecision: row.decisions[id].decision,
            reason: row.decisions[id].reason,
            evidence: row.decisions[id].evidence,
          })),
        lostExistingCorrect: rows.filter((row) => row.expectedDirection === 'REVERSE'
          && row.baselineDecision === 'REVERSE' && row.decisions[id].decision !== 'REVERSE')
          .map((row) => ({
            id: row.id,
            expectedDirection: row.expectedDirection,
            baselineDecision: row.baselineDecision,
            candidateDecision: row.decisions[id].decision,
            reason: row.decisions[id].reason,
            evidence: row.decisions[id].evidence,
          })),
      },
    ])),
    rows,
  };
}

async function runBenchmark() {
  if (running) return;
  running = true;
  $('#run').disabled = true;
  $('#download').disabled = true;
  const instrumentation = instrumentNativeDetection();
  const rows = [];
  let preferences = null;
  let initialSettings = null;
  try {
    const [enabled, modes, detectionPreferences] = await Promise.all([
      getBilingualTranslationEnabledAsync(),
      getBilingualTranslationModesAsync(),
      getLanguageDetectionPreferencesAsync(),
    ]);
    initialSettings = {
      enabled,
      modes: { ...(modes ?? CONFIG.BILINGUAL_TRANSLATION_MODES) },
      preferences: { ...detectionPreferences },
    };
    preferences = initialSettings.preferences;
    for (const [index, scenario] of dataset.entries()) {
      rows.push(await evaluateScenario(scenario, instrumentation, initialSettings));
      if (index % 5 === 0 || index === dataset.length - 1) {
        $('#status').textContent = `Running ${index + 1}/${dataset.length}`;
      }
    }
    latestReport = makeArtifact(rows, preferences);
    $('#output').textContent = JSON.stringify(latestReport, null, 2);
    $('#status').textContent = `Complete: ${rows.length} scenarios · ${__BROWSER__}`;
    $('#download').disabled = false;
    window.bilingualDirectionBenchmarkReport = latestReport;
  } catch (error) {
    $('#status').textContent = `Benchmark failed: ${error?.stack ?? error}`;
    $('#output').textContent = String(error?.stack ?? error);
  } finally {
    try {
      if (initialSettings) {
        await storageManager.set({
          BILINGUAL_TRANSLATION: initialSettings.enabled,
          BILINGUAL_TRANSLATION_MODES: initialSettings.modes,
          LANGUAGE_DETECTION_PREFERENCES: initialSettings.preferences,
        });
      }
    } finally {
      instrumentation.restore();
      running = false;
      $('#run').disabled = false;
    }
  }
}

$('#run').addEventListener('click', () => void runBenchmark());
$('#download').addEventListener('click', async () => {
  if (!latestReport) return;
  const blobUrl = URL.createObjectURL(new Blob([JSON.stringify(latestReport, null, 2)], { type: 'application/json' }));
  try {
    await browser.downloads.download({
      url: blobUrl,
      filename: `bilingual-direction-${__BROWSER__}-${datasetVersion}.json`,
      saveAs: true,
    });
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
});
