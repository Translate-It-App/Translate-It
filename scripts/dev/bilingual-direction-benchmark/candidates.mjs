/**
 * Pure development-only candidate policies. Inputs are benchmark scenarios
 * joined with runner-captured evidence; no detector/provider API is called.
 * Native `percentage` and `nativeDistribution` describe distributions, never
 * confidence. A production baseline decision is runner-owned and is not
 * generated or approximated here.
 */

const LETTER = /\p{L}/u;
const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const SCRIPTS = [
  ['Latin', /\p{Script=Latin}/u], ['Cyrillic', /\p{Script=Cyrillic}/u],
  ['Arabic', /\p{Script=Arabic}/u], ['Hebrew', /\p{Script=Hebrew}/u],
  ['Devanagari', /\p{Script=Devanagari}/u], ['Han', /\p{Script=Han}/u],
  ['Hiragana', /\p{Script=Hiragana}/u], ['Katakana', /\p{Script=Katakana}/u],
  ['Hangul', /\p{Script=Hangul}/u], ['Greek', /\p{Script=Greek}/u],
  ['Thai', /\p{Script=Thai}/u],
  ['Bengali', /\p{Script=Bengali}/u], ['Ethiopic', /\p{Script=Ethiopic}/u],
  ['Armenian', /\p{Script=Armenian}/u], ['Georgian', /\p{Script=Georgian}/u],
  ['Khmer', /\p{Script=Khmer}/u], ['Kannada', /\p{Script=Kannada}/u],
  ['Lao', /\p{Script=Lao}/u], ['Malayalam', /\p{Script=Malayalam}/u],
  ['Myanmar', /\p{Script=Myanmar}/u], ['Oriya', /\p{Script=Oriya}/u],
  ['Gurmukhi', /\p{Script=Gurmukhi}/u], ['Sinhala', /\p{Script=Sinhala}/u],
  ['Tamil', /\p{Script=Tamil}/u], ['Telugu', /\p{Script=Telugu}/u],
];
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const ratio = (part, total) => total > 0 ? part / total : 0;
const languageOf = (value) => value?.language ?? value?.detection?.language ?? null;
const normalizeCode = (value) => typeof value === 'string' ? value.toLowerCase() : value;

function scriptOf(character) {
  return SCRIPTS.find(([, pattern]) => pattern.test(character))?.[0] ?? 'Other';
}

function scriptFamily(value) {
  if (value && typeof value === 'object') return value.family ?? value.script ?? null;
  return typeof value === 'string' ? value : null;
}

function scriptLabels(value) {
  return (Array.isArray(value) ? value : [value])
    .map(scriptFamily)
    .filter((script) => typeof script === 'string' && script.length > 0);
}

function confidenceScore(value) {
  if (isFiniteNumber(value)) return value;
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  const levels = { 'very high': 0.95, high: 0.85, reliable: 0.85, medium: 0.65, low: 0.35, 'very low': 0.15 };
  if (normalized in levels) return levels[normalized];
  const numeric = Number(normalized);
  return Number.isFinite(numeric) ? numeric : null;
}

function detectionReliable(detection = {}) {
  if (detection.reliable === false) return false;
  if (detection.reliable === true) return true;
  return confidenceScore(detection.confidence) >= 0.7;
}

function distributionEntries(distribution) {
  if (Array.isArray(distribution)) {
    return distribution.map((item) => ({
      language: item?.language ?? item?.code ?? item?.lang ?? null,
      value: item?.percentage ?? item?.proportion ?? item?.share ?? item?.value ?? 0,
    }));
  }
  if (distribution && typeof distribution === 'object') {
    return Object.entries(distribution).map(([language, value]) => ({
      language,
      value: typeof value === 'object'
        ? value.percentage ?? value.proportion ?? value.share ?? value.value ?? 0
        : value,
    }));
  }
  return [];
}

function analyzeText(text = '') {
  const source = String(text ?? '');
  const scriptCounts = {};
  const scriptWordCounts = {};
  let letterCount = 0;
  for (const character of source) {
    if (!LETTER.test(character)) continue;
    const script = scriptOf(character);
    scriptCounts[script] = (scriptCounts[script] ?? 0) + 1;
    letterCount += 1;
  }
  const words = source.match(WORD) ?? [];
  for (const word of words) {
    const counts = {};
    for (const character of word) {
      if (LETTER.test(character)) {
        const script = scriptOf(character);
        counts[script] = (counts[script] ?? 0) + 1;
      }
    }
    const dominant = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
    if (dominant) scriptWordCounts[dominant] = (scriptWordCounts[dominant] ?? 0) + 1;
  }
  const sorted = Object.entries(scriptCounts).sort((a, b) => b[1] - a[1]);
  const [dominantScript, dominantCharacters] = sorted[0] ?? [null, 0];
  const dominantScriptWordCount = scriptWordCounts[dominantScript] ?? 0;
  let foreignSpanCount = 0;
  let inForeignSpan = false;
  for (const character of source) {
    const foreign = LETTER.test(character) && scriptOf(character) !== dominantScript;
    if (foreign && !inForeignSpan) foreignSpanCount += 1;
    inForeignSpan = foreign;
  }
  return {
    scriptCounts,
    scriptProportions: Object.fromEntries(Object.entries(scriptCounts).map(([key, count]) => [key, ratio(count, letterCount)])),
    dominantScript,
    dominantScriptProportion: ratio(dominantCharacters, letterCount),
    scriptWordCounts,
    wordCount: words.length,
    dominantScriptWordCount,
    dominantScriptWordProportion: ratio(dominantScriptWordCount, words.length),
    letterCount,
    foreignSpanCount,
    foreignCharacterCount: letterCount - dominantCharacters,
    foreignCharacterProportion: ratio(letterCount - dominantCharacters, letterCount),
    scriptCount: sorted.length,
    scriptMixed: sorted.length > 1,
    _scriptWordCounts: scriptWordCounts,
  };
}

/**
 * Evidence contract: `input` may include text and scenario fields plus
 * `detection`, `nativeDistribution`, `targetScript`, `compatiblePreference`,
 * `secondaryDetection`, `segments`, and `baselineDecision`. Segment records
 * may use `language`, `detectedLanguage`, or `detection.language`.
 */
export function computeEvidence(input = {}) {
  const text = analyzeText(input.text);
  const { _scriptWordCounts, ...textEvidence } = text;
  const targetScripts = scriptLabels(input.targetScript);
  const targetScriptCharacterCount = targetScripts.length
    ? targetScripts.reduce((sum, script) => sum + (text.scriptCounts[script] ?? 0), 0)
    : null;
  const targetScriptWordCount = targetScripts.length
    ? targetScripts.reduce((sum, script) => sum + (_scriptWordCounts[script] ?? 0), 0)
    : null;
  const targetScriptSet = new Set(targetScripts);
  let targetScriptForeignSpanCount = 0;
  let inTargetScriptForeignSpan = false;
  for (const character of String(input.text ?? '')) {
    const foreign = LETTER.test(character)
      && targetScripts.length > 0
      && !targetScriptSet.has(scriptOf(character));
    if (foreign && !inTargetScriptForeignSpan) targetScriptForeignSpanCount += 1;
    inTargetScriptForeignSpan = foreign;
  }
  const segments = (Array.isArray(input.segments) ? input.segments : []).filter((segment) => {
    const segmentText = segment?.text ?? segment?.sample ?? segment?.inputText;
    return typeof segmentText === 'string' && LETTER.test(segmentText);
  });
  const segmentLanguages = segments.map((segment) =>
    segment?.detectedLanguage ?? languageOf(segment)).filter(Boolean);
  const target = normalizeCode(input.requestedTarget);
  const targetSegmentCount = segmentLanguages.filter((value) => normalizeCode(value) === target).length;
  const rawDistribution = distributionEntries(input.nativeDistribution)
    .map((entry) => ({ ...entry, value: Number(entry.value) }))
    .filter((entry) => Number.isFinite(entry.value) && entry.value > 0);
  const distributionTotal = rawDistribution.reduce((sum, entry) => sum + entry.value, 0);
  const distribution = rawDistribution.map((entry) => ({
    ...entry,
    share: ratio(entry.value, distributionTotal),
  }));
  const targetDistributionShare = distributionTotal && target !== null && target !== undefined
    ? distribution.filter((entry) => normalizeCode(entry.language) === target)
      .reduce((sum, entry) => sum + entry.share, 0)
    : null;
  const detection = input.detection ?? {};
  const secondary = input.secondaryDetection ?? null;
  return {
    ...textEvidence,
    targetScript: targetScripts.length ? targetScripts : null,
    targetScriptCharacterCount,
    targetScriptCharacterShare: targetScriptCharacterCount === null
      ? null
      : ratio(targetScriptCharacterCount, text.letterCount),
    targetScriptWordCount,
    targetScriptWordShare: targetScriptWordCount === null
      ? null
      : ratio(targetScriptWordCount, text.wordCount),
    targetScriptForeignSpanCount: targetScripts.length ? targetScriptForeignSpanCount : null,
    compatiblePreference: input.compatiblePreference === true,
    detection: {
      language: detection.language ?? null,
      confidence: confidenceScore(detection.confidence),
      rawConfidence: detection.confidence ?? null,
      reliable: detectionReliable(detection),
      provenance: detection.provenance ?? null,
      percentage: isFiniteNumber(detection.percentage) ? detection.percentage : null,
      mixedLanguage: Boolean(detection.mixedLanguage),
    },
    nativeDistribution: distribution,
    nativeTargetShare: targetDistributionShare,
    nativeNonTargetShare: targetDistributionShare === null ? null : 1 - targetDistributionShare,
    nativeDistributionFavorsTarget: targetDistributionShare === null
      ? null
      : targetDistributionShare > 1 - targetDistributionShare,
    nativePositiveLanguageCount: new Set(distribution.map((entry) => normalizeCode(entry.language)).filter(Boolean)).size,
    nativeMixedDistribution: new Set(distribution.map((entry) => normalizeCode(entry.language)).filter(Boolean)).size > 1,
    nativeMixedMetadata: Boolean(detection.mixedLanguage),
    nativeMixed: new Set(distribution.map((entry) => normalizeCode(entry.language)).filter(Boolean)).size > 1
      || Boolean(detection.mixedLanguage),
    secondaryDetection: secondary ? {
      language: secondary.language ?? null,
      confidence: confidenceScore(secondary.confidence),
      rawConfidence: secondary.confidence ?? null,
      reliable: detectionReliable(secondary),
      provenance: secondary.provenance ?? null,
      mixedLanguage: Boolean(secondary.mixedLanguage),
    } : null,
    segmentCount: segmentLanguages.length,
    meaningfulSegmentCount: segmentLanguages.length,
    targetSegmentCount,
    otherSegmentCount: segmentLanguages.length - targetSegmentCount,
    targetSegmentProportion: ratio(targetSegmentCount, segmentLanguages.length),
    segmentLanguages,
  };
}

const configs = {
  'target-script-0.75': { id: 'target-script-0.75', type: 'script-threshold', threshold: 0.75 },
  'target-script-0.85': { id: 'target-script-0.85', type: 'script-threshold', threshold: 0.85 },
  'target-script-0.93': { id: 'target-script-0.93', type: 'script-threshold', threshold: 0.93 },
  'secondary-detection': { id: 'secondary-detection', type: 'secondary' },
  'segment-aware': { id: 'segment-aware', type: 'segments' },
  'multi-signal': { id: 'multi-signal', type: 'multi', ablation: null },
  'multi-no-foreign-spans': { id: 'multi-no-foreign-spans', type: 'multi', ablation: 'foreign-spans' },
  'multi-no-segments': { id: 'multi-no-segments', type: 'multi', ablation: 'segments' },
  'multi-no-secondary': { id: 'multi-no-secondary', type: 'multi', ablation: 'secondary' },
  'multi-no-preferences': { id: 'multi-no-preferences', type: 'multi', ablation: 'preferences' },
};
for (const config of Object.values(configs)) Object.freeze(config);

/** Stable config map and ordered candidate IDs for runner/report keys. */
export const CANDIDATE_CONFIGS = Object.freeze(configs);
export const candidateIds = Object.freeze(Object.keys(configs));
export const candidateConfigurations = Object.freeze(candidateIds.map((id) => CANDIDATE_CONFIGS[id]));

/**
 * Incremental recovery policies run only after the production baseline has
 * returned FORWARD. Text character share and foreign spans are one structural
 * domain; secondary/segment results are one detector domain; preference is
 * its own domain. Native distribution is a contradiction check, never a vote.
 */
const incrementalConfigs = {
  'recovery-strict-primary': { id: 'recovery-strict-primary', reliability: 'strict', ablation: null },
  'recovery-corroborated': { id: 'recovery-corroborated', reliability: 'corroborated', ablation: null },
  'recovery-no-foreign-spans': { id: 'recovery-no-foreign-spans', reliability: 'corroborated', ablation: 'foreign-spans' },
  'recovery-no-secondary': { id: 'recovery-no-secondary', reliability: 'corroborated', ablation: 'secondary' },
  'recovery-no-segments': { id: 'recovery-no-segments', reliability: 'corroborated', ablation: 'segments' },
  'recovery-no-preferences': { id: 'recovery-no-preferences', reliability: 'corroborated', ablation: 'preferences' },
};
for (const config of Object.values(incrementalConfigs)) Object.freeze(config);
export const INCREMENTAL_CANDIDATE_CONFIGS = Object.freeze(incrementalConfigs);
export const incrementalCandidateIds = Object.freeze(Object.keys(incrementalConfigs));

function reason(decision, message, evidence, signals = []) {
  return {
    decision,
    reason: message,
    evidence: { ...evidence, supportingSignals: signals },
  };
}

function policyBlock(input, evidence) {
  if (input.mode !== 'interactive' || input.settings?.mode && input.settings.mode !== 'interactive') return 'mode is not interactive';
  if (input.requestedSource !== 'auto') return 'requested source is not auto';
  if (input.bilingualEnabled === false || input.settings?.enabled === false) return 'translation is disabled';
  if (input.interactionEnabled === false) return 'interactive mode is disabled';
  if (input.settings?.supported === false || input.providerSupported === false
      || input.languageSupported === false) return 'provider or language is unsupported';
  if (!input.requestedTarget || normalizeCode(input.requestedTarget) === normalizeCode(input.reverseDestination)) {
    return 'reverse destination is not distinct from requested target';
  }
  if (evidence.letterCount < 4 || evidence.wordCount < 1) return 'minimum text evidence is not met';
  return null;
}

function hasScriptAgreement(evidence, threshold) {
  return evidence.targetScriptCharacterShare !== null
    && evidence.targetScriptCharacterShare >= threshold;
}

function multiSignals(evidence, config) {
  const signals = [];
  const scriptMajority = evidence.targetScriptCharacterShare !== null
    && evidence.targetScriptCharacterShare >= 0.85;
  const lowForeign = config.ablation !== 'foreign-spans'
    && evidence.targetScriptCharacterShare !== null
    && evidence.targetScriptForeignSpanCount <= 3;
  // Character and word shares derive from the same text distribution.
  if (scriptMajority && (config.ablation === 'foreign-spans' || lowForeign))
    signals.push('text-structure-target-script-majority');
  if (config.ablation !== 'segments'
      && evidence.segmentCount >= 2
      && evidence.targetSegmentProportion >= 0.75) signals.push('target-segment-agreement>=0.75');
  const second = evidence.secondaryDetection;
  if (config.ablation !== 'secondary' && second?.reliable && !second.mixedLanguage
      && normalizeCode(second.language) === normalizeCode(evidence.detection.language)) {
    signals.push('reliable-secondary-agreement');
  }
  if (config.ablation !== 'preferences' && evidence.compatiblePreference) signals.push('compatible-preference');
  if (evidence.detection.reliable) signals.push('reliable-primary-detection');
  return signals;
}

function isMixedEvidence(input, evidence) {
  if (typeof input.mixedLanguageEvidence === 'boolean') return input.mixedLanguageEvidence;
  return evidence.detection.mixedLanguage || evidence.nativeMixedDistribution || evidence.scriptMixed;
}

/**
 * Evaluate a recovery proposal against a production FORWARD decision.
 * Common product gates intentionally exclude primary reliability/match: those
 * are candidate evidence gates so unreliable-primary recovery can be measured.
 */
export function evaluateIncrementalCandidate(input = {}, candidateConfigOrId = 'recovery-corroborated') {
  const config = typeof candidateConfigOrId === 'string'
    ? INCREMENTAL_CANDIDATE_CONFIGS[candidateConfigOrId]
    : candidateConfigOrId;
  if (!config) throw new TypeError(`Unknown incremental candidate: ${String(candidateConfigOrId)}`);

  const baselineDecision = input.baselineDecision === 'REVERSE' ? 'REVERSE' : 'FORWARD';
  const effectiveInput = {
    ...input,
    mode: input.mode ?? input.interaction,
    reverseDestination: input.reverseDestination ?? input.reverse,
    ...(config.ablation === 'secondary' ? { secondaryDetection: null } : {}),
    ...(config.ablation === 'segments' ? { segments: [] } : {}),
    ...(config.ablation === 'preferences' ? { compatiblePreference: false } : {}),
  };
  const evidence = computeEvidence(effectiveInput);
  if (config.ablation === 'foreign-spans') {
    evidence.targetScriptForeignSpanCount = null;
    evidence.foreignSpanCount = null;
    evidence.foreignCharacterCount = null;
    evidence.foreignCharacterProportion = null;
  }
  const report = {
    decision: baselineDecision,
    reason: 'production decision preserved',
    gate: { status: 'preserved', reason: baselineDecision === 'REVERSE' ? 'baseline already reversed' : null },
    evidence,
    supportingSignals: [],
    commonGatePassed: false,
    candidateLogicReached: false,
  };
  if (baselineDecision === 'REVERSE') return report;

  const blocked = policyBlock(effectiveInput, evidence);
  if (blocked) {
    report.reason = `common product gate: ${blocked}`;
    report.gate = { status: 'rejected', scope: 'common', reason: blocked };
    return report;
  }
  if (!isMixedEvidence(effectiveInput, evidence)) {
    report.reason = 'common recovery gate: no mixed-language evidence';
    report.gate = { status: 'rejected', scope: 'common', reason: 'no mixed-language evidence' };
    return report;
  }
  report.gate = { status: 'eligible', scope: 'common', reason: 'eligible mixed-language AUTO miss' };
  report.commonGatePassed = true;

  const matches = normalizeCode(evidence.detection.language) === normalizeCode(input.requestedTarget);
  if (!matches) {
    report.reason = 'candidate gate: primary detection does not match requested target';
    report.gate = { status: 'rejected', scope: 'candidate', reason: 'primary mismatch' };
    return report;
  }
  if (config.reliability === 'strict' && !evidence.detection.reliable) {
    report.reason = 'candidate gate: primary detection is not reliable';
    report.gate = { status: 'rejected', scope: 'candidate', reason: 'primary unreliable' };
    return report;
  }
  report.candidateLogicReached = true;

  const structuralShare = evidence.targetScriptCharacterShare;
  const structureThreshold = config.reliability === 'strict' ? 0.85 : 0.75;
  const structure = structuralShare !== null && structuralShare >= structureThreshold
    && (config.ablation === 'foreign-spans'
      || (evidence.targetScriptForeignSpanCount !== null && evidence.targetScriptForeignSpanCount <= 3));
  const second = evidence.secondaryDetection;
  const secondaryContradiction = second?.reliable
    && normalizeCode(second.language) !== normalizeCode(input.requestedTarget);
  const segmentContradiction = evidence.segmentCount > 0 && evidence.targetSegmentProportion < 0.5;
  const detectorSupport = (second?.reliable && !second.mixedLanguage
      && normalizeCode(second.language) === normalizeCode(input.requestedTarget))
    || (evidence.segmentCount >= 2 && evidence.targetSegmentProportion >= 0.75);
  const preference = evidence.compatiblePreference;
  const nativeConflict = evidence.nativeTargetShare !== null
    && evidence.nativeNonTargetShare > evidence.nativeTargetShare;
  const supportingSignals = [];
  if (structure) supportingSignals.push('text-structure');
  if (detectorSupport) supportingSignals.push('native-detector-corroboration');
  if (preference) supportingSignals.push('compatible-preference');
  report.supportingSignals = supportingSignals;
  if (nativeConflict) {
    report.reason = 'negative evidence: native distribution favors non-target (not confidence)';
    report.gate = { status: 'rejected', scope: 'evidence', reason: 'native distribution conflict' };
    return report;
  }
  if (secondaryContradiction) {
    report.reason = 'negative evidence: reliable secondary detection contradicts target';
    report.gate = { status: 'rejected', scope: 'evidence', reason: 'secondary contradiction' };
    return report;
  }
  if (segmentContradiction) {
    report.reason = 'negative evidence: captured segments contradict target';
    report.gate = { status: 'rejected', scope: 'evidence', reason: 'segment contradiction' };
    return report;
  }

  if (config.reliability === 'strict') {
    if (!structure) {
      report.reason = 'candidate evidence gate: target text structure is insufficient';
      report.gate = { status: 'rejected', scope: 'evidence', reason: 'text structure insufficient' };
      return report;
    }
  } else if (!structure || Number(structure) + Number(detectorSupport) + Number(preference) < 2) {
    report.reason = 'candidate evidence gate: requires text structure and a second independent domain';
    report.gate = { status: 'rejected', scope: 'evidence', reason: 'insufficient independent domains' };
    return report;
  }
  report.decision = 'REVERSE';
  report.reason = config.reliability === 'strict'
    ? 'reliable target primary and text structure agree'
    : 'text structure and an independent corroborating domain agree';
  report.gate = { status: 'passed', scope: 'evidence', reason: 'recovery supported' };
  return report;
}

/**
 * Candidate policies are proposals for interactive AUTO scenarios only.
 * Accepted candidate config is an exported config object or its stable ID.
 */
export function evaluateCandidate(input = {}, candidateConfigOrId = CANDIDATE_CONFIGS['multi-signal']) {
  const config = typeof candidateConfigOrId === 'string'
    ? CANDIDATE_CONFIGS[candidateConfigOrId]
    : candidateConfigOrId;
  if (!config) throw new TypeError(`Unknown candidate: ${String(candidateConfigOrId)}`);
  const effectiveInput = config.type === 'multi' ? {
    ...input,
    ...(config.ablation === 'secondary' ? { secondaryDetection: null } : {}),
    ...(config.ablation === 'segments' ? { segments: [] } : {}),
    ...(config.ablation === 'preferences' ? { compatiblePreference: false } : {}),
  } : input;
  const evidence = computeEvidence(effectiveInput);
  if (config.type === 'multi' && config.ablation === 'foreign-spans') {
    evidence.targetScriptForeignSpanCount = null;
    evidence.foreignSpanCount = null;
    evidence.foreignCharacterCount = null;
    evidence.foreignCharacterProportion = null;
  }
  const blocked = policyBlock(effectiveInput, evidence);
  if (blocked) return reason('FORWARD', `safety control: ${blocked}`, evidence);
  if (normalizeCode(evidence.detection.language) !== normalizeCode(input.requestedTarget)) {
    return reason('FORWARD', 'candidate safety control: primary detection does not match requested target', evidence);
  }
  if (!evidence.detection.reliable) {
    return reason('FORWARD', 'candidate safety control: primary detection is not reliably classified', evidence);
  }

  if (config.type === 'script-threshold') {
    if (!evidence.targetScript) return reason('FORWARD', 'target script family evidence is unavailable', evidence);
    return hasScriptAgreement(evidence, config.threshold)
      ? reason('REVERSE', `target-script character share meets ${config.threshold}`, evidence, [`target-script-share>=${config.threshold}`])
      : reason('FORWARD', `target-script character share is below ${config.threshold}`, evidence);
  }
  if (config.type === 'secondary') {
    const second = evidence.secondaryDetection;
    if (!second) return reason('FORWARD', 'captured secondary detection is unavailable; no API invoked', evidence);
    if (!second.reliable || second.mixedLanguage) return reason('FORWARD', 'secondary detection is unreliable or mixed', evidence);
    if (normalizeCode(second.language) !== normalizeCode(evidence.detection.language)) {
      return reason('FORWARD', 'primary and secondary detections contradict', evidence);
    }
    return reason('REVERSE', 'reliable secondary detection agrees with primary target detection', evidence, ['secondary-agreement']);
  }
  if (config.type === 'segments') {
    if (evidence.segmentCount < 2) return reason('FORWARD', 'at least two captured meaningful segments are required', evidence);
    if (evidence.targetSegmentProportion < 0.75) {
      return reason('FORWARD', 'target segment agreement is below 0.75', evidence);
    }
    return reason('REVERSE', 'at least 75% of detected segments match requested target', evidence, ['segment-agreement>=0.75']);
  }
  if (config.type === 'multi') {
    const effectiveEvidence = evidence;
    const second = effectiveEvidence.secondaryDetection;
    if (config.ablation !== 'secondary' && second?.reliable
        && normalizeCode(second.language) !== normalizeCode(effectiveEvidence.detection.language)) {
      return reason('FORWARD', 'reliable secondary detection contradicts primary detection', evidence);
    }
    if (config.ablation !== 'segments' && effectiveEvidence.segmentCount
        && effectiveEvidence.targetSegmentProportion < 0.5) {
      return reason('FORWARD', 'captured segment majority contradicts requested target', evidence);
    }
    const signals = multiSignals(effectiveEvidence, config);
    const distributionConflicts = evidence.nativeTargetShare !== null
      && evidence.nativeNonTargetShare > evidence.nativeTargetShare;
    const requiredSignals = evidence.nativeMixed ? 4 : distributionConflicts ? 3 : 2;
    if (signals.length < requiredSignals) {
      return reason('FORWARD', `insufficient independent evidence (${signals.length}/${requiredSignals} signals)`, evidence, signals);
    }
    return reason('REVERSE', `conservative evidence threshold met (${signals.length} independent signals)`, evidence, signals);
  }
  return reason('FORWARD', `unsupported candidate type: ${String(config.type)}`, evidence);
}

/** Convenience mapping keyed by each stable candidate ID. */
export function evaluateCandidates(scenario = {}, capturedEvidence = {}) {
  const input = { ...scenario, ...capturedEvidence };
  return Object.fromEntries(candidateIds.map((id) => [id, evaluateCandidate(input, id)]));
}

/** Exact text for a caller-owned secondary detector, filtered to dominant script. */
export function getSecondaryDetectionSample(text) {
  const source = String(text ?? '');
  const counts = {};
  for (const character of source) {
    if (LETTER.test(character)) {
      const script = scriptOf(character);
      const family = ['Han', 'Hiragana', 'Katakana', 'Hangul'].includes(script) ? 'CJK' : script;
      counts[family] = (counts[family] ?? 0) + 1;
    }
  }
  const dominantFamily = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!dominantFamily) return source;
  let result = '';
  let inForeignSpan = false;
  for (const character of source) {
    if (!LETTER.test(character)) {
      result += character;
      inForeignSpan = false;
      continue;
    }
    const script = scriptOf(character);
    const family = ['Han', 'Hiragana', 'Katakana', 'Hangul'].includes(script) ? 'CJK' : script;
    if (family === dominantFamily) {
      result += character;
      inForeignSpan = false;
    } else if (!inForeignSpan) {
      result += ' ';
      inForeignSpan = true;
    }
  }
  return result;
}

/** Split text into language-neutral sentence/paragraph samples for a caller. */
export function getSegmentSamples(text) {
  return String(text ?? '')
    .split(/(?<=[.!?。！？,，、;；:：])\s*|\n+/u)
    .map((part) => part.trim())
    .filter(Boolean);
}

function outcome(value) {
  const decision = typeof value === 'string' ? value : value?.decision;
  return decision === 'REVERSE' || decision === 'FORWARD' ? decision : null;
}

function percentile(values, fraction) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.max(0, Math.ceil(fraction * ordered.length) - 1)];
}

function score(rows, candidateId) {
  let correctReversals = 0;
  let incorrectReversals = 0;
  let missedReversals = 0;
  let correctForwards = 0;
  let expectedReversals = 0;
  let expectedForwards = 0;
  let ambiguousRows = 0;
  let ambiguousReversalCount = 0;
  let correct = 0;
  const breakdown = { category: {}, language: {} };
  const regressions = [];
  const latencies = [];
  const detectionCalls = [];
  const candidateCounts = {};
  for (const row of rows) {
    const result = row.decisions?.[candidateId] ?? row.candidates?.[candidateId] ?? row[candidateId];
    const decision = outcome(result);
    candidateCounts[decision ?? 'UNKNOWN'] = (candidateCounts[decision ?? 'UNKNOWN'] ?? 0) + 1;
    const expected = row.expectedDirection;
    let classification = 'ambiguous';
    if (expected === 'AMBIGUOUS') {
      ambiguousRows += 1;
      if (decision === 'REVERSE') ambiguousReversalCount += 1;
    } else if (expected === 'REVERSE' || expected === 'FORWARD') {
      if (expected === 'REVERSE') expectedReversals += 1;
      else expectedForwards += 1;
      if (decision === expected) {
        correct += 1;
        classification = expected === 'REVERSE' ? 'correctReversal' : 'correctForward';
        if (expected === 'REVERSE') correctReversals += 1;
        else correctForwards += 1;
      } else if (decision === 'REVERSE') {
        classification = 'incorrectReversal';
        incorrectReversals += 1;
      } else {
        classification = 'missedReversal';
        missedReversals += 1;
      }
    }
    for (const [dimension, key] of [
      ['category', row.category ?? 'unknown'],
      ['language', row.language ?? row.dominantLanguage ?? 'unknown'],
    ]) {
      const item = breakdown[dimension][key] ??= {
        rows: 0, correct: 0, incorrectReversals: 0, missedReversals: 0,
        ambiguous: 0, ambiguousReversalCount: 0,
      };
      item.rows += 1;
      if (classification === 'correctReversal' || classification === 'correctForward') item.correct += 1;
      if (classification === 'incorrectReversal') item.incorrectReversals += 1;
      if (classification === 'missedReversal') item.missedReversals += 1;
      if (expected === 'AMBIGUOUS') {
        item.ambiguous += 1;
        if (decision === 'REVERSE') item.ambiguousReversalCount += 1;
      }
    }
    const browser = result?.browserEvidence
      ?? row.browserEvidence
      ?? (typeof result === 'object' ? result : {});
    if (isFiniteNumber(browser?.latencyMs)) latencies.push(browser.latencyMs);
    if (isFiniteNumber(browser?.additionalDetectionCalls)) detectionCalls.push(browser.additionalDetectionCalls);

    const baseline = outcome(row.baselineDecision ?? row.decisions?.baseline);
    if (baseline && decision && expected !== 'AMBIGUOUS') {
      const detail = {
        id: row.id ?? null,
        expected,
        baseline,
        candidate: decision,
        evidence: result?.evidence ?? row.evidence,
        reason: result?.reason,
      };
      if (expected === 'REVERSE' && baseline !== 'REVERSE' && decision === 'REVERSE') {
        regressions.push({ ...detail, type: 'new-correct' });
      } else if (expected === 'REVERSE' && baseline === 'REVERSE' && decision !== 'REVERSE') {
        regressions.push({ ...detail, type: 'lost-correct' });
      } else if (expected === 'FORWARD' && baseline !== 'REVERSE' && decision === 'REVERSE') {
        regressions.push({ ...detail, type: 'newly-incorrect' });
      }
    }
  }
  const lats = [...latencies].sort((a, b) => a - b);
  return {
    candidate: candidateId,
    rows: rows.length,
    correct,
    correctReversals,
    incorrectReversals,
    totalIncorrectReversals: incorrectReversals,
    newlyIntroducedIncorrectReversals: regressions.filter((item) => item.type === 'newly-incorrect').length,
    missedReversals,
    correctForwards,
    expectedReverseCount: expectedReversals,
    expectedForwardCount: expectedForwards,
    ambiguousRows,
    ambiguousReversalCount,
    precision: correctReversals + incorrectReversals ? correctReversals / (correctReversals + incorrectReversals) : null,
    recall: expectedReversals ? correctReversals / expectedReversals : null,
    falseReversalRate: expectedForwards ? incorrectReversals / expectedForwards : null,
    candidateCounts,
    breakdown,
    regressions,
    changesVsBaseline: {
      newCorrect: regressions.filter((item) => item.type === 'new-correct').length,
      newlyIncorrect: regressions.filter((item) => item.type === 'newly-incorrect').length,
      lostCorrect: regressions.filter((item) => item.type === 'lost-correct').length,
    },
    browserEvidence: {
      latencyCount: lats.length,
      latencyMedianMs: percentile(lats, 0.5),
      latencyP95Ms: percentile(lats, 0.95),
      additionalDetectionCallCount: detectionCalls.length,
      additionalDetectionCalls: detectionCalls.reduce((sum, count) => sum + count, 0),
    },
  };
}

/** Score rows where each row carries decisions keyed by the supplied IDs. */
export function createReport(rows = [], candidateIdsToReport = candidateIds) {
  return Object.fromEntries(candidateIdsToReport.map((id) => [id, score(rows, id)]));
}

/** Score one candidate key; createReport is the multi-candidate runner API. */
export function scoreCandidate(rows = [], candidateId) {
  return score(rows, candidateId);
}
