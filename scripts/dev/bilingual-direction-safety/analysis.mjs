import { scoreCandidate } from '../bilingual-direction-benchmark/candidates.mjs';

const CANDIDATES = ['baseline', 'target-script-0.75', 'recovery-no-foreign-spans'];
const decision = value => typeof value === 'string' ? value : value?.decision;
const isBaselineForward = row => decision(row.baselineDecision) === 'FORWARD';
const sortedGroups = entries => Object.fromEntries([...entries].sort(([a], [b]) => a.localeCompare(b)));

function score(rows, candidate) {
  const result = scoreCandidate(rows, candidate);
  return {
    rows: result.rows,
    tp: result.correctReversals,
    fp: result.incorrectReversals,
    tn: result.correctForwards,
    fn: result.missedReversals,
    expectedPositive: result.expectedReverseCount,
    expectedNegative: result.expectedForwardCount,
    ambiguous: result.ambiguousRows,
    ambiguousReversals: result.ambiguousReversalCount,
    newAmbiguousReversals: candidate === 'baseline' ? 0 : rows.filter(row => row.expectedDirection === 'AMBIGUOUS'
      && decision(row.decisions?.baseline) !== 'REVERSE'
      && decision(row.decisions?.[candidate]) === 'REVERSE').length,
    recovered: result.changesVsBaseline.newCorrect,
    newFalsePositives: result.changesVsBaseline.newlyIncorrect,
    lost: result.changesVsBaseline.lostCorrect,
    precision: result.precision,
    recall: result.recall,
    falseReversalRate: result.falseReversalRate,
  };
}

function funnel(rows) {
  const negatives = rows.filter(row => row.expectedDirection === 'FORWARD');
  const inherited = negatives.filter(row => decision(row.baselineDecision) === 'REVERSE');
  const baselineForward = negatives.filter(isBaselineForward);
  const mixed = baselineForward.filter(row => row.mixedLanguageEvidence === true);
  const common = mixed.filter(row => row.decisions?.['recovery-no-foreign-spans']?.commonGatePassed);
  const matched = common.filter(row => row.primaryMatchesTarget === true);
  const reached = matched.filter(row => row.decisions['recovery-no-foreign-spans'].candidateLogicReached);
  const structural = reached.filter(row =>
    row.decisions['recovery-no-foreign-spans'].supportingSignals?.includes('text-structure'));
  const reversed = negatives.filter(row => decision(row.decisions?.['recovery-no-foreign-spans']) === 'REVERSE');
  const newlyReversed = reversed.filter(isBaselineForward);
  const reachedRejected = baselineForward.filter(row => {
    const result = row.decisions?.['recovery-no-foreign-spans'];
    return result?.candidateLogicReached && decision(result) === 'FORWARD';
  });
  const structuralRejected = reachedRejected.filter(row =>
    !row.decisions['recovery-no-foreign-spans'].supportingSignals?.includes('text-structure'));
  const reasons = {};
  for (const row of baselineForward) {
    const reason = row.decisions?.['recovery-no-foreign-spans']?.reason ?? 'missing result';
    reasons[reason] = (reasons[reason] ?? 0) + 1;
  }
  return {
    negatives: negatives.length, inheritedReversals: inherited.length,
    baselineForward: baselineForward.length,
    mixedLanguageEvidence: mixed.length, commonGatePassed: common.length,
    primaryMatchesTarget: matched.length, candidateLogicReached: reached.length,
    candidateEvidenceEvaluated: reached.length,
    structuralSupport: structural.length, structuralRejected: structuralRejected.length,
    reachedRejected: reachedRejected.length, newlyReversed: newlyReversed.length,
    evidenceRejected: reachedRejected.length,
    incorrectReversals: newlyReversed.length,
    inheritedCandidateReversals: reversed.length - newlyReversed.length,
    correctRejections: baselineForward.filter(row =>
      decision(row.decisions?.['recovery-no-foreign-spans']) === 'FORWARD').length,
    reasonCounts: sortedGroups(Object.entries(reasons)),
  };
}

function summarize(rows) {
  return { rows: rows.length, candidates: Object.fromEntries(CANDIDATES.map(id => [id, score(rows, id)])) };
}

function groupDefinitions(rows) {
  const fresh = rows.filter(row => row.split === 'development' || row.split === 'heldout');
  const subsets = new Map([
    ['development', rows.filter(row => row.split === 'development')],
    ['heldout', rows.filter(row => row.split === 'heldout')],
    ['fresh combined', fresh],
    ['regression-control', rows.filter(row => row.split === 'regression-control')],
    ['fresh target fa', fresh.filter(row => row.requestedTarget === 'fa')],
    ['fresh target en', fresh.filter(row => row.requestedTarget === 'en')],
    ...['fa/en', 'fa/ar', 'fa/ur'].map(pair => [pair, fresh.filter(row =>
      [row.requestedTarget, ...(row.languages ?? [])].includes(pair.split('/')[0])
      && [row.requestedTarget, ...(row.languages ?? [])].includes(pair.split('/')[1]))]),
    ['fa/en exact pair', fresh.filter(row => {
      const codes = [...new Set(row.languages ?? [])].sort();
      return codes.length === 2 && codes[0] === 'en' && codes[1] === 'fa';
    })],
    ['same-script', fresh.filter(row => row.scriptRelation === 'same-script')],
    ['cross-script', fresh.filter(row => row.scriptRelation !== 'same-script')],
    ['mixed-script', fresh.filter(row => row.scriptRelation === 'mixed-script')],
    ['one foreign span', fresh.filter(row => row.spans === 1)],
    ['multiple foreign spans', fresh.filter(row => row.spans > 1)],
    ['target share >=75%', fresh.filter(row => row.share >= 0.75)],
    ['high target share, non-target dominance', fresh.filter(row =>
      row.share >= 0.75 && row.expectedDirection === 'FORWARD')],
    ...['short', 'medium', 'long'].map(band => [ `length ${band}`, fresh.filter(row => row.lengthBand === band)]),
    ['balanced', fresh.filter(row => row.category === 'balanced')],
    ['code-switching', fresh.filter(row => row.category === 'switching')],
    ['structural high share mixed negatives', fresh.filter(row =>
      row.share >= 0.75 && row.expectedDirection === 'FORWARD' && row.scriptRelation === 'mixed-script')],
  ]);
  return { subsets, fresh };
}

export function analyze(rows = []) {
  const { subsets, fresh } = groupDefinitions(rows);
  const groups = sortedGroups([...subsets].map(([name, items]) => [name, summarize(items)]));
  const symmetryRows = {};
  for (const row of rows.filter(item => item.relatedGroup)) {
    (symmetryRows[row.relatedGroup] ??= []).push({
      id: row.id, target: row.requestedTarget, expected: row.expectedDirection,
      baseline: decision(row.baselineDecision),
      decisions: Object.fromEntries(CANDIDATES.map(id => [id, decision(row.decisions?.[id])])),
    });
  }
  const symmetry = sortedGroups(Object.entries(symmetryRows)
    .filter(([, outcomes]) => outcomes.length > 1)
    .map(([group, outcomes]) => [group, {
      outcomes,
      scores: summarize(rows.filter(row => row.relatedGroup === group)).candidates,
    }]));
  const failures = {};
  for (const id of CANDIDATES) {
    failures[id] = {
      newIncorrect: rows.filter(row => row.expectedDirection === 'FORWARD'
        && decision(row.baselineDecision) !== 'REVERSE'
        && decision(row.decisions?.[id]) === 'REVERSE').map(row => failureDetail(row, id)),
      newAmbiguous: rows.filter(row => row.expectedDirection === 'AMBIGUOUS'
        && decision(row.baselineDecision) !== 'REVERSE'
        && decision(row.decisions?.[id]) === 'REVERSE').map(row => failureDetail(row, id)),
    };
  }
  return {
    groups,
    overall: summarize(rows),
    funnels: {
      development: funnel(rows.filter(row => row.split === 'development')),
      heldout: funnel(rows.filter(row => row.split === 'heldout')),
      'regression-control': funnel(rows.filter(row => row.split === 'regression-control')),
      fresh: funnel(fresh),
    },
    symmetry,
    failures,
  };
}

function failureDetail(row, candidate) {
  const result = row.decisions?.[candidate];
  const detection = row.detection ?? {};
  const detectionLanguage = detection.language ?? 'unknown';
  const reliable = detection.isReliable ?? detection.reliable ?? 'unknown';
  const explanation = detectionLanguage === row.requestedTarget
    && row.dominantLanguage && row.dominantLanguage !== row.requestedTarget
    ? `Target detection matches the requested target, but labeled dominant language is ${row.dominantLanguage}; label rationale: ${row.labelRationale ?? 'not supplied'}.`
    : `Labeled outcome conflicts with candidate reversal; label rationale: ${row.labelRationale ?? 'not supplied'}.`;
  return {
    id: row.id, text: row.text, target: row.requestedTarget, split: row.split,
    dominantLanguage: row.dominantLanguage, native: row.native,
    detectionLanguage, reliable, share: row.share,
    actualDecision: decision(result), reason: result?.reason ?? 'reason unavailable',
    labelRationale: row.labelRationale, explanation,
  };
}

function pct(value) { return value == null ? 'N/A' : `${(value * 100).toFixed(1)}%`; }
function metricTable(candidates) {
  return `| Policy | TP | FP | TN | FN | Precision (TP+FP denom) | Recall (positive denom) | False reversal (negative denom) | Ambiguous reversed / denominator | Accuracy (definitive only) |\n`
    + `|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n`
    + CANDIDATES.map(id => {
      const s = candidates[id];
      const definitive = s.tp + s.fp + s.tn + s.fn;
      return `| ${id} | ${s.tp} | ${s.fp} | ${s.tn} | ${s.fn} | ${pct(s.precision)} (${s.tp + s.fp}) | ${pct(s.recall)} (${s.expectedPositive}) | ${pct(s.falseReversalRate)} (${s.expectedNegative}) | ${s.ambiguousReversals} / ${s.ambiguous} | ${definitive ? pct((s.tp + s.tn) / definitive) : 'N/A'} |`;
    }).join('\n');
}

export function markdown(analysis) {
  const lines = ['# Bilingual direction safety analysis', '',
    'Precision = TP/(TP+FP); recall = TP/expected positives; false reversal rate = FP/expected negatives. Ambiguous rows are excluded from definitive counts and accuracy.',
    '', '## Overall', '', metricTable(analysis.overall.candidates), ''];
  lines.push('## Group results', '');
  for (const [name, group] of Object.entries(analysis.groups)) {
    lines.push(`### ${name} (${group.rows} rows)`, '', metricTable(group.candidates), '');
  }
  lines.push('## True-negative recovery funnel', '',
    'Stage order: expected-forward rows → inherited baseline reversals versus baseline-forward misses → mixed-language evidence → common gate → primary target match → candidate logic → candidate evidence evaluation (including structural requirements) → newly reversed or rejected. Candidate logic is reached before structural evidence is evaluated.', '');
  for (const [name, f] of Object.entries(analysis.funnels)) {
    lines.push(`### ${name}`, '', '| Stage | Count |', '|---|---:|',
      ...Object.entries(f).filter(([, value]) => typeof value === 'number').map(([key, value]) => `| ${key} | ${value} |`),
      '', 'Decision reason counts (includes accepted reversals):', ...Object.entries(f.reasonCounts).map(([reason, count]) => `- ${count}: ${reason}`), '');
  }
  lines.push('## Directional symmetry pairs', '');
  for (const [group, data] of Object.entries(analysis.symmetry)) {
    lines.push(`### ${group}`, '', '| ID | Target | Expected | Baseline | target-script-0.75 | recovery-no-foreign-spans |', '|---|---|---|---|---|---|');
    for (const item of data.outcomes) lines.push(`| ${item.id} | ${item.target} | ${item.expected} | ${item.baseline} | ${item.decisions['target-script-0.75']} | ${item.decisions['recovery-no-foreign-spans']} |`);
    lines.push('', metricTable(data.scores), '');
  }
  for (const id of CANDIDATES) for (const kind of ['newIncorrect', 'newAmbiguous']) {
    lines.push('', `## ${id}: ${kind === 'newIncorrect' ? 'new incorrect reversals' : 'new ambiguous reversals'}`, '');
    for (const item of analysis.failures[id][kind]) lines.push(
      `### ${item.id}`, '', `- Split: ${item.split}; target: ${item.target}; dominant language: ${item.dominantLanguage ?? 'unknown'}; target-script share: ${item.share ?? 'N/A'}`,
      `- Detection: ${item.detectionLanguage}; reliable: ${item.reliable}; native distribution: ${(item.native?.languages ?? []).map(entry => `${entry.language}=${entry.percentage}%`).join(', ') || 'unavailable'}`,
      `- Actual decision: ${item.actualDecision}; reason: ${item.reason}`,
      `- Failure explanation: ${item.explanation}`, '', `> ${item.text}`, '');
    if (!analysis.failures[id][kind].length) lines.push('None.', '');
  }
  return lines.join('\n');
}
