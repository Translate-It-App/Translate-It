import { fingerprint } from './fingerprint.mjs';
import { getCanonicalCode } from '../../../src/shared/config/languageConstants.js';

export const reportVersion = 2;
export const corpora = ['direction', 'safety'];
export { fingerprint };

export function validateDataset(rows) {
  const ids = new Set();
  for (const row of rows) {
    if (!row.id || ids.has(row.id) || !row.text || !['development', 'heldout', 'regression-control'].includes(row.split)) {
      throw new Error(`Invalid or duplicate scenario: ${row.id}`);
    }
    ids.add(row.id);
  }
  return true;
}

export function score(rows, results, { evidenceById = new Map() } = {}) {
  const byId = new Map(results.map(result => [result.id, result]));
  if (byId.size !== results.length) throw new Error('Duplicate result ID');
  const outcomes = rows.map(row => {
    const result = byId.get(row.id);
    const execution = { reusedFrom: result?.reusedFrom ?? null, uniqueExecution: result?.uniqueExecution !== false };
    if (!result || result.status !== 'complete' || !result.effectivePair) return { id: row.id, ...execution, valid: false, reason: result?.error ?? result?.reason ?? 'missing result', decision: 'INVALID' };
    const pair = result.effectivePair;
    if (!pair.source || !pair.target) return { id: row.id, ...execution, valid: false, reason: 'incomplete effective pair', decision: 'INVALID' };
    const reversed = row.reverseDestination !== row.requestedTarget
      && pair.source === row.requestedTarget && pair.target === row.reverseDestination;
    const inheritedEvidence = result.reusedFrom ? evidenceById.get(result.reusedFrom)?.evidence : null;
    const detected = result.detectorEvidence?.length ? result.detectorEvidence : inheritedEvidence ?? [];
    const firstObservation = detected[0]?.[0];
    const nativeLanguage = typeof firstObservation === 'string' ? firstObservation : firstObservation?.language;
    const nativeSupportsSource = typeof nativeLanguage === 'string'
      && getCanonicalCode(nativeLanguage) === getCanonicalCode(pair.source);
    const forwardSourceMatches = row.requestedSource === 'auto'
      ? pair.source === 'auto' || nativeSupportsSource
      : pair.source === row.requestedSource;
    const forward = pair.target === row.requestedTarget && forwardSourceMatches;
    const decision = reversed ? 'REVERSE' : forward ? 'FORWARD' : 'OTHER';
    return { id: row.id, ...execution, valid: true, decision, effectivePair: pair, correct: decision === row.expectedDirection };
  });
  const valid = outcomes.filter(x => x.valid);
  const scored = valid.filter(x => !byId.get(x.id)?.reusedFrom
    && rows.find(r => r.id === x.id).expectedDirection !== 'AMBIGUOUS');
  const counts = {
    correctReversals: 0, incorrectReversals: 0, correctForward: 0, missedReversals: 0,
    ambiguousReversals: 0, otherPairs: 0, invalid: outcomes.length - valid.length,
    aliases: outcomes.filter(item => Boolean(byId.get(item.id)?.reusedFrom)).length,
  };
  for (const item of valid) {
    if (byId.get(item.id)?.reusedFrom) continue;
    const expected = rows.find(r => r.id === item.id).expectedDirection;
    if (item.decision === 'OTHER') counts.otherPairs++;
    if (expected === 'AMBIGUOUS') { if (item.decision === 'REVERSE') counts.ambiguousReversals++; continue; }
    if (expected === 'REVERSE') item.decision === 'REVERSE' ? counts.correctReversals++ : counts.missedReversals++;
    else item.decision === 'REVERSE' ? counts.incorrectReversals++ : item.decision === 'FORWARD' ? counts.correctForward++ : null;
  }
  const total = scored.length;
  const precisionDenominator = counts.correctReversals + counts.incorrectReversals;
  const recallDenominator = counts.correctReversals + counts.missedReversals;
  return {
    counts, accuracy: counts.invalid || !total ? null : (counts.correctReversals + counts.correctForward) / total,
    precision: counts.invalid || !precisionDenominator ? null : counts.correctReversals / precisionDenominator,
    recall: counts.invalid || !recallDenominator ? null : counts.correctReversals / recallDenominator,
    outcomes,
  };
}

export function evaluateControls(rows, captures, { detector = false, evidenceById = new Map() } = {}) {
  const directional = score(rows, captures, { evidenceById }).outcomes;
  const byId = new Map(directional.map(outcome => [outcome.id, outcome]));
  const outcomes = rows.map((row, i) => {
    const capture = captures[i], direction = byId.get(row.id);
    const directionPassed = direction?.valid && direction.decision === row.expectedDirection;
    const checksDetector = detector && Object.hasOwn(row, 'expectedDetectorLanguage');
    const inherited = evidenceById.get(capture.reusedFrom);
    const detected = capture.detectorEvidence?.length ? capture.detectorEvidence : inherited?.evidence ?? [];
    const firstObservation = detected[0];
    const native = Array.isArray(firstObservation) ? firstObservation[0] : null;
    const detectorLanguage = typeof native === 'string' ? native : native?.language ?? null;
    const hasNativeObservation = detected.length > 0 && Array.isArray(firstObservation)
      && (!firstObservation.length || typeof native === 'string' || typeof native?.language === 'string');
    const detectorErrors = capture.reusedFrom ? inherited?.errors ?? capture.detectorErrors : capture.detectorErrors;
    const detectorScored = checksDetector && row.expectedDetectorLanguage !== null;
    const detectorPassed = !detectorScored || (hasNativeObservation && detectorErrors === 0
      && detectorLanguage === row.expectedDetectorLanguage);
    const reasons = [];
    if (!direction?.valid) reasons.push(direction?.reason ?? 'missing or invalid execution');
    else if (!directionPassed) reasons.push(`expected ${row.expectedDirection}, got ${direction.decision}`);
    if (!detectorPassed) reasons.push(`expected native detector ${String(row.expectedDetectorLanguage)}, got ${String(detectorLanguage)}`);
    return { id: row.id, expected: { direction: row.expectedDirection,
      ...(checksDetector ? { detectorLanguage: row.expectedDetectorLanguage } : {}) },
    actual: { direction: direction?.decision ?? 'INVALID',
      ...(checksDetector ? { detectorLanguage, detectorObservation: hasNativeObservation ? firstObservation : null } : {}),
      status: capture.status, effectivePair: capture.effectivePair ?? null },
    directionPassed: Boolean(directionPassed), detectorScored: Boolean(detectorScored),
    detectorPassed: detectorScored ? Boolean(detectorPassed) : null,
    passed: Boolean(directionPassed && detectorPassed), reason: reasons.join('; ') || null };
  });
  const failed = outcomes.filter(outcome => !outcome.passed);
  const directionFailed = outcomes.filter(outcome => !outcome.directionPassed);
  const detectorOutcomes = outcomes.filter(outcome => outcome.detectorScored);
  const detectorFailed = detectorOutcomes.filter(outcome => !outcome.detectorPassed);
  return { total: outcomes.length, passed: outcomes.length - failed.length, failed: failed.length,
    failedScenarioIds: failed.map(outcome => outcome.id),
    direction: { total: outcomes.length, passed: outcomes.length - directionFailed.length, failed: directionFailed.length },
    detector: detector ? { total: detectorOutcomes.length, passed: detectorOutcomes.length - detectorFailed.length,
      failed: detectorFailed.length, unscored: outcomes.filter(outcome => detector && outcome.expected
        && Object.hasOwn(outcome.expected, 'detectorLanguage') && outcome.expected.detectorLanguage === null).length } : null,
    outcomes };
}

export function compareReports(before, after) {
  if (before.datasetFingerprint !== after.datasetFingerprint || before.configurationFingerprint !== after.configurationFingerprint
    || before.format !== after.format || before.version !== after.version
    || before.corpusMetadata?.[before.currentCorpus] !== after.corpusMetadata?.[after.currentCorpus]) {
    throw new Error('Reports are not compatible');
  }
  if (!Array.isArray(before.outcomes) || !Array.isArray(after.outcomes) || !before.outcomes.length || !after.outcomes.length) {
    throw new Error('Both reports must contain corpus outcomes.');
  }
  const prior = new Map(before.outcomes.map(x => [x.id, x]));
  const next = new Map(after.outcomes.map(x => [x.id, x]));
  if (prior.size !== before.outcomes.length || next.size !== after.outcomes.length
    || prior.size !== next.size || [...prior.keys()].some(id => !next.has(id))) {
    throw new Error('Corpus outcome IDs differ.');
  }
  let newlyIncorrectReversals = 0, newlyRecoveredReversals = 0, lostCorrectReversals = 0, changedAmbiguous = 0;
  let nonComparable = 0;
  for (const [id, old] of prior) {
    const current = next.get(id);
    if (!current) continue;
    if (old.expectedDirection !== current.expectedDirection
      || (old.aliasOf ?? old.reusedFrom ?? null) !== (current.aliasOf ?? current.reusedFrom ?? null)) {
      throw new Error(`Scenario metadata differs for ${id}`);
    }
    if (old.reusedFrom || current.reusedFrom) continue;
    if (!old.valid || !current.valid || old.decision === 'INVALID' || current.decision === 'INVALID') {
      nonComparable++;
      continue;
    }
    if (old.decision !== current.decision && (old.expectedDirection === 'AMBIGUOUS' || current.expectedDirection === 'AMBIGUOUS')) changedAmbiguous++;
    if (old.expectedDirection === 'FORWARD' && old.decision !== 'REVERSE' && current.decision === 'REVERSE') newlyIncorrectReversals++;
    if (old.expectedDirection === 'REVERSE' && old.decision !== 'REVERSE' && current.decision === 'REVERSE') newlyRecoveredReversals++;
    if (old.expectedDirection === 'REVERSE' && old.decision === 'REVERSE' && current.decision !== 'REVERSE') lostCorrectReversals++;
  }
  return { newlyIncorrectReversals, newlyRecoveredReversals, lostCorrectReversals, changedAmbiguous, nonComparable };
}
