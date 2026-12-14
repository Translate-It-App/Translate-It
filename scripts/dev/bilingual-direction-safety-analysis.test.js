import { describe, expect, it } from 'vitest';
import { analyze, markdown } from './bilingual-direction-safety/analysis.mjs';

const row = (id, expectedDirection, baseline, candidate, extras = {}) => ({
  id, text: `Original ${id} текст`, requestedTarget: 'fa', dominantLanguage: 'fa',
  expectedDirection, baselineDecision: baseline, split: 'development',
  relatedGroup: 'pair-1', languages: ['fa', 'en'], share: 0.8, spans: 1,
  scriptRelation: 'mixed-script', lengthBand: 'short',
  detection: { language: 'fa', isReliable: true },
  native: { languages: [{ language: 'fa', percentage: 80 }, { language: 'en', percentage: 20 }] },
  mixedLanguageEvidence: true, primaryMatchesTarget: true,
  decisions: {
    baseline: { decision: baseline, reason: 'baseline' },
    'target-script-0.75': { decision: candidate, reason: 'threshold' },
    'recovery-no-foreign-spans': {
      decision: candidate, reason: 'evaluated',
      commonGatePassed: true, candidateLogicReached: true,
      gate: { status: 'passed' }, supportingSignals: ['text-structure'],
      evidence: { supportingSignals: ['text-structure'] },
    },
  },
  ...extras,
});

describe('bilingual safety offline analysis', () => {
  it('scores definitive outcomes separately from ambiguous outcomes and reports denominators', () => {
    const report = analyze([
      row('tp', 'REVERSE', 'FORWARD', 'REVERSE'),
      row('fp', 'FORWARD', 'FORWARD', 'REVERSE'),
      row('tn', 'FORWARD', 'FORWARD', 'FORWARD'),
      row('fn', 'REVERSE', 'FORWARD', 'FORWARD'),
      row('ambiguous', 'AMBIGUOUS', 'FORWARD', 'REVERSE'),
    ]);
    const score = report.overall.candidates['target-script-0.75'];
    expect(score).toMatchObject({
      tp: 1, fp: 1, tn: 1, fn: 1, expectedPositive: 2, expectedNegative: 2,
      ambiguous: 1, ambiguousReversals: 1, newAmbiguousReversals: 1,
      recovered: 1, newFalsePositives: 1, lost: 0,
      precision: 0.5, recall: 0.5, falseReversalRate: 0.5,
    });
    expect(report.overall.candidates.baseline).toMatchObject({ tp: 0, fp: 0, tn: 2, fn: 2, ambiguous: 1 });
    expect(markdown(report)).toContain('Precision (TP+FP denom)');
    expect(markdown(report)).toContain('Accuracy (definitive only)');
  });

  it('accounts for the recovery gate funnel and structure support only after candidate logic is reached', () => {
    const base = row('a', 'FORWARD', 'FORWARD', 'FORWARD');
    const noMixed = row('b', 'FORWARD', 'FORWARD', 'FORWARD', { mixedLanguageEvidence: false });
    const noCommon = row('c', 'FORWARD', 'FORWARD', 'FORWARD', {
      decisions: { ...base.decisions, 'recovery-no-foreign-spans': {
        decision: 'FORWARD', reason: 'common gate rejected', commonGatePassed: false,
        candidateLogicReached: false, supportingSignals: [],
      } },
    });
    const notReached = row('d', 'FORWARD', 'FORWARD', 'FORWARD', {
      primaryMatchesTarget: false,
      decisions: { ...base.decisions, 'recovery-no-foreign-spans': {
        decision: 'FORWARD', reason: 'primary mismatch', commonGatePassed: true,
        candidateLogicReached: false, supportingSignals: ['text-structure'],
      } },
    });
    const structuralRejected = row('e', 'FORWARD', 'FORWARD', 'FORWARD', {
      decisions: { ...base.decisions, 'recovery-no-foreign-spans': {
        decision: 'FORWARD', reason: 'text structure insufficient', commonGatePassed: true,
        candidateLogicReached: true, gate: { status: 'rejected' }, supportingSignals: [],
      } },
    });
    const inherited = row('f', 'FORWARD', 'REVERSE', 'REVERSE');
    const report = analyze([base, noMixed, noCommon, notReached, structuralRejected, inherited]);
    expect(report.funnels.development).toMatchObject({
      negatives: 6, inheritedReversals: 1, baselineForward: 5, mixedLanguageEvidence: 4,
      commonGatePassed: 3, primaryMatchesTarget: 2,
      candidateLogicReached: 2, structuralSupport: 1, structuralRejected: 1,
      reachedRejected: 3, newlyReversed: 0, inheritedCandidateReversals: 1,
      correctRejections: 5,
    });
  });

  it('uses the requested named subsets and omits singleton symmetry groups', () => {
    const first = row('pair-a', 'FORWARD', 'FORWARD', 'FORWARD', {
      category: 'balanced', languages: ['fa', 'en'], share: 0.8,
    });
    const second = row('pair-b', 'FORWARD', 'FORWARD', 'FORWARD', {
      category: 'switching', languages: ['fa', 'en'], share: 0.8,
    });
    const singleton = row('solo', 'FORWARD', 'FORWARD', 'FORWARD', {
      relatedGroup: 'solo', languages: ['fa', 'en', 'ar'],
    });
    const report = analyze([first, second, singleton]);
    expect(report.groups['fa/en exact pair'].rows).toBe(2);
    expect(report.groups.balanced.rows).toBe(1);
    expect(report.groups['code-switching'].rows).toBe(1);
    expect(report.groups['high target share, non-target dominance'].rows).toBe(3);
    expect(report.symmetry).toHaveProperty('pair-1');
    expect(report.symmetry).not.toHaveProperty('solo');
    expect(report.symmetry['pair-1'].scores.baseline).toBeDefined();
  });
});
