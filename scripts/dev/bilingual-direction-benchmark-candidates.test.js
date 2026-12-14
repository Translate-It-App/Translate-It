import { describe, expect, it } from 'vitest';
import {
  CANDIDATE_CONFIGS,
  INCREMENTAL_CANDIDATE_CONFIGS,
  candidateIds,
  computeEvidence,
  createReport,
  evaluateCandidate,
  evaluateCandidates,
  evaluateIncrementalCandidate,
  incrementalCandidateIds,
  getSecondaryDetectionSample,
  getSegmentSamples,
  scoreCandidate,
} from './bilingual-direction-benchmark/candidates.mjs';

const input = (overrides = {}) => ({
  text: 'hello world',
  requestedSource: 'auto',
  requestedTarget: 'en',
  reverseDestination: 'fr',
  mode: 'interactive',
  settings: { enabled: true, mode: 'interactive' },
  targetScript: 'Latin',
  detection: { language: 'en', confidence: 0.9, reliable: true, provenance: 'native', percentage: 1 },
  ...overrides,
});

describe('candidate evidence and decisions', () => {
  it('computes script, word and foreign-span evidence without changing input', () => {
    const source = input({ text: 'hello Привет hello' });
    const snapshot = structuredClone(source);
    const evidence = computeEvidence(source);
    expect(evidence.scriptCounts.Latin).toBe(10);
    expect(evidence.scriptCounts.Cyrillic).toBe(6);
    expect(evidence.wordCount).toBe(3);
    expect(evidence.foreignSpanCount).toBe(1);
    expect(evidence.dominantScript).toBe('Latin');
    expect(source).toEqual(snapshot);
  });

  it('keeps dominant-script character and word proportions as separate evidence', () => {
    const evidence = computeEvidence(input({ text: 'abcdefghij а б' }));
    expect(evidence.dominantScript).toBe('Latin');
    expect(evidence.dominantScriptProportion).toBeCloseTo(10 / 12);
    expect(evidence.dominantScriptWordProportion).toBeCloseTo(1 / 3);
    expect(evidence.targetScriptCharacterShare).toBeCloseTo(10 / 12);
    expect(evidence.targetScriptWordShare).toBeCloseTo(1 / 3);
  });

  it('uses target-language script evidence, including multi-script families', () => {
    const mismatch = input({ text: 'Привет мир', targetScript: 'Latin' });
    expect(evaluateCandidate(mismatch, 'target-script-0.75').decision).toBe('FORWARD');

    const japanese = input({
      text: '図書館で新しい本を借りました。',
      requestedTarget: 'ja',
      reverseDestination: 'en',
      targetScript: ['Han', 'Hiragana', 'Katakana'],
      detection: { language: 'ja', confidence: 'high', reliable: true },
    });
    const evidence = computeEvidence(japanese);
    expect(evidence.targetScriptCharacterShare).toBe(1);
    expect(evidence.targetScriptWordShare).toBe(1);
    expect(evaluateCandidate(japanese, 'target-script-0.93').decision).toBe('REVERSE');
  });

  it('recognizes non-Latin target scripts from their actual Unicode script', () => {
    const tamil = input({
      text: 'தமிழ் மொழி நல்லது',
      requestedTarget: 'ta',
      reverseDestination: 'en',
      targetScript: 'Tamil',
      detection: { language: 'ta', confidence: 'high', reliable: true },
    });
    expect(computeEvidence(tamil).dominantScript).toBe('Tamil');
    expect(evaluateCandidate(tamil, 'target-script-0.75').decision).toBe('REVERSE');
  });

  it('applies dominant-script thresholds and supports configured threshold boundaries', () => {
    const item = input({ text: `${'a'.repeat(75)}${'б'.repeat(25)}` });
    expect(evaluateCandidate(item, CANDIDATE_CONFIGS['target-script-0.75']).decision).toBe('REVERSE');
    expect(evaluateCandidate(item, CANDIDATE_CONFIGS['target-script-0.85']).decision).toBe('FORWARD');
    expect(evaluateCandidate(input({ text: 'hello', targetScript: null }), 'target-script-0.75').reason)
      .toContain('unavailable');
  });

  it('keeps native mixed distribution distinct from multiple scripts', () => {
    const scriptMixed = computeEvidence(input({ text: 'hello Привет', detection: { language: 'en', reliable: true } }));
    expect(scriptMixed.scriptMixed).toBe(true);
    expect(scriptMixed.nativeMixedDistribution).toBe(false);

    const nativeMixed = computeEvidence(input({ text: 'hello world', detection: { language: 'en', reliable: true, mixedLanguage: true } }));
    expect(nativeMixed.scriptMixed).toBe(false);
    expect(nativeMixed.nativeMixedDistribution).toBe(false);
    expect(nativeMixed.nativeMixedMetadata).toBe(true);
    expect(evaluateCandidate(input({ detection: { language: 'en', reliable: true, mixedLanguage: true } }), 'target-script-0.75').decision)
      .toBe('REVERSE');
  });

  it('requires each experimental policy to pass the primary scope and safety controls', () => {
    const controls = [
      { mode: 'AUTO' },
      { mode: 'structured' },
      { requestedSource: 'en' },
      { settings: { enabled: false, mode: 'interactive' } },
      { settings: { supported: false, mode: 'interactive' } },
      { detection: { language: 'fr', reliable: true } },
      { reverseDestination: 'en' },
    ];
    for (const control of controls) {
      expect(evaluateCandidate(input(control), 'target-script-0.75')).toMatchObject({ decision: 'FORWARD' });
      expect(evaluateCandidate(input(control), 'target-script-0.75').reason).toContain('safety control');
    }
  });

  it('never invokes secondary detection and abstains without captured evidence', () => {
    expect(evaluateCandidate(input(), 'secondary-detection').reason).toContain('no API invoked');
    const result = evaluateCandidate(input({
      secondaryDetection: { language: 'en', confidence: 'high', reliable: true },
    }), 'secondary-detection');
    expect(result.decision).toBe('REVERSE');
  });

  it('uses segment signals, while multi-signal distinguishes native mixed data', () => {
    const segments = [
      { text: 'Hello there.', language: 'en' },
      { text: 'Good morning.', detection: { language: 'en' } },
      { text: 'How are you?', language: 'en' },
      { text: 'See you.', language: 'en' },
    ];
    const nativeMixed = input({
      text: 'hello world',
      detection: { language: 'en', reliable: true, mixedLanguage: true },
      segments,
    });
    expect(evaluateCandidate(nativeMixed, 'segment-aware').decision).toBe('REVERSE');
    expect(evaluateCandidate({ ...nativeMixed, segments: [segments[0]] }, 'segment-aware'))
      .toMatchObject({ decision: 'FORWARD', reason: expect.stringContaining('two captured') });
    // Character and word shares are one structural domain, not two votes.
    expect(evaluateCandidate(nativeMixed, 'multi-signal').decision).toBe('FORWARD');
    expect(evaluateCandidate(input({
      text: 'hello world',
      detection: { language: 'en', reliable: true, mixedLanguage: true },
    }), 'multi-signal').decision).toBe('FORWARD');
  });

  it('uses raw native distribution separately from binary mixed metadata', () => {
    const evidence = computeEvidence(input({
      detection: { language: 'en', confidence: 'high', percentage: 0.99 },
      nativeDistribution: [{ language: 'en', percentage: 0.8 }, { language: 'fr', percentage: 0.2 }],
    }));
    expect(evidence.detection.confidence).toBe(0.85);
    expect(evidence.nativeMixedDistribution).toBe(true);
    expect(evidence.nativeMixedMetadata).toBe(false);
    expect(evidence.nativeTargetShare).toBeCloseTo(0.8);
    expect(evidence.nativeNonTargetShare).toBeCloseTo(0.2);
    expect(evidence.nativeDistributionFavorsTarget).toBe(true);
    expect(evidence.detection.percentage).toBe(0.99);
  });

  it('exports stable candidate IDs and evaluates every config from captured evidence', () => {
    expect(candidateIds).toContain('target-script-0.75');
    const result = evaluateCandidates(input(), { detection: input().detection });
    expect(Object.keys(result)).toEqual(candidateIds);
    expect(result['target-script-0.75']).toMatchObject({ decision: 'REVERSE' });
  });

  it('preserves no-space Japanese script families and strips only foreign letter spans', () => {
    const scenario = { text: '図書館で新しい本を借りました。' };
    const before = structuredClone(scenario);
    expect(getSecondaryDetectionSample(scenario.text)).toBe(scenario.text);
    expect(scenario).toEqual(before);

    const foreignAcronym = 'متن API، فارسی 123.';
    expect(getSecondaryDetectionSample(foreignAcronym)).toBe('متن  ، فارسی 123.');
  });

  it('splits sentences on CJK punctuation without requiring whitespace', () => {
    expect(getSegmentSamples('中文。次の文')).toEqual(['中文。', '次の文']);
    expect(getSegmentSamples('First. Second!')).toEqual(['First.', 'Second!']);
    expect(getSegmentSamples('One, two; three: four. 中文，次文；句三。'))
      .toEqual(['One,', 'two;', 'three:', 'four.', '中文，', '次文；', '句三。']);
  });
});

describe('incremental recovery policies', () => {
  const longLatin = `${'a'.repeat(91)}${' б'.repeat(4)}`;
  const recoveryInput = (overrides = {}) => input({
    text: 'a'.repeat(100),
    baselineDecision: 'FORWARD',
    mixedLanguageEvidence: true,
    detection: { language: 'en', confidence: 0.4, reliable: false, mixedLanguage: true },
    ...overrides,
  });

  it('exports stable incremental policies and only recovers with independent corroboration', () => {
    expect(incrementalCandidateIds).toEqual(Object.keys(INCREMENTAL_CANDIDATE_CONFIGS));
    expect(evaluateIncrementalCandidate(recoveryInput(), 'recovery-corroborated'))
      .toMatchObject({
        decision: 'FORWARD', commonGatePassed: true, candidateLogicReached: true,
        gate: { reason: 'insufficient independent domains' },
      });
    expect(evaluateIncrementalCandidate(recoveryInput({
      secondaryDetection: { language: 'en', confidence: 'high', reliable: true },
    }), 'recovery-corroborated')).toMatchObject({
      decision: 'REVERSE', commonGatePassed: true, candidateLogicReached: true,
      supportingSignals: ['text-structure', 'native-detector-corroboration'],
    });
    expect(evaluateIncrementalCandidate(recoveryInput({
      secondaryDetection: { language: 'en', confidence: 'high', reliable: true },
    }), 'recovery-strict-primary')).toMatchObject({
      decision: 'FORWARD', gate: { reason: 'primary unreliable' },
    });
  });

  it('preserves baseline reversals and reports common and candidate gates', () => {
    expect(evaluateIncrementalCandidate(recoveryInput({ baselineDecision: 'REVERSE' })))
      .toMatchObject({ decision: 'REVERSE', gate: { status: 'preserved' } });
    const mixedFalse = recoveryInput({ mixedLanguageEvidence: false });
    expect(evaluateIncrementalCandidate(mixedFalse))
      .toMatchObject({ decision: 'FORWARD', gate: { scope: 'common', reason: 'no mixed-language evidence' } });
    expect(evaluateIncrementalCandidate(recoveryInput({
      detection: { language: 'fr', reliable: true, mixedLanguage: true },
    }))).toMatchObject({
      gate: { scope: 'candidate', reason: 'primary mismatch' },
      commonGatePassed: true, candidateLogicReached: false,
    });
    expect(evaluateIncrementalCandidate(recoveryInput(), 'recovery-strict-primary'))
      .toMatchObject({
        gate: { scope: 'candidate', reason: 'primary unreliable' },
        commonGatePassed: true, candidateLogicReached: false,
      });
  });

  it('retains all hard product eligibility restrictions', () => {
    const controls = [
      { mode: 'automatic' },
      { requestedSource: 'en' },
      { settings: { enabled: false, mode: 'interactive' } },
      { settings: { supported: false, mode: 'interactive' } },
      { providerSupported: false },
      { languageSupported: false },
      { reverseDestination: 'en' },
      { text: 'abc' },
    ];
    for (const control of controls) {
      expect(evaluateIncrementalCandidate(recoveryInput(control)))
        .toMatchObject({
          decision: 'FORWARD', gate: { scope: 'common', status: 'rejected' },
          commonGatePassed: false, candidateLogicReached: false,
        });
    }
  });

  it('honors global bilingual and interaction switches while preserving baseline reversals', () => {
    for (const control of [{ bilingualEnabled: false }, { interactionEnabled: false }]) {
      expect(evaluateIncrementalCandidate(recoveryInput(control)))
        .toMatchObject({
          decision: 'FORWARD', gate: { scope: 'common', status: 'rejected' },
          commonGatePassed: false, candidateLogicReached: false,
        });
    }
    expect(evaluateIncrementalCandidate(recoveryInput({
      baselineDecision: 'REVERSE', bilingualEnabled: false, interactionEnabled: false,
    }))).toMatchObject({
      decision: 'REVERSE', commonGatePassed: false, candidateLogicReached: false,
    });
  });

  it('recovers the exact Persian reproduction and applies the same 0.75 threshold generically', () => {
    const persian = recoveryInput({
      text: 'این یک آزمایش برای جابه‌جایی Language می‌باشد.',
      requestedTarget: 'fa',
      reverseDestination: 'en',
      targetScript: 'Arabic',
      detection: { language: 'fa', confidence: 'low', reliable: false, mixedLanguage: true },
      secondaryDetection: { language: 'fa', confidence: 'high', reliable: true },
      compatiblePreference: true,
      mixedLanguageEvidence: true,
    });
    expect(computeEvidence(persian).targetScriptCharacterShare).toBeCloseTo(0.784);
    expect(evaluateIncrementalCandidate(persian, 'recovery-corroborated'))
      .toMatchObject({ decision: 'REVERSE', commonGatePassed: true, candidateLogicReached: true });
    expect(evaluateIncrementalCandidate(persian, 'recovery-strict-primary'))
      .toMatchObject({ decision: 'FORWARD', gate: { reason: 'primary unreliable' } });

    const tamilText = `${'அ'.repeat(78)} ${'a'.repeat(22)}`;
    const tamil = recoveryInput({
      text: tamilText,
      requestedTarget: 'ta',
      reverseDestination: 'en',
      targetScript: 'Tamil',
      detection: { language: 'ta', confidence: 'low', reliable: false, mixedLanguage: true },
      secondaryDetection: { language: 'ta', confidence: 'high', reliable: true },
      compatiblePreference: true,
      mixedLanguageEvidence: true,
    });
    expect(computeEvidence(tamil).targetScriptCharacterShare).toBeCloseTo(0.78);
    expect(evaluateIncrementalCandidate(tamil, 'recovery-corroborated'))
      .toMatchObject({ decision: 'REVERSE' });
    // With a reliable primary, the strict control still applies its 0.85 structural bar.
    expect(evaluateIncrementalCandidate({
      ...tamil,
      detection: { language: 'ta', confidence: 'high', reliable: true, mixedLanguage: true },
    }, 'recovery-strict-primary'))
      .toMatchObject({ decision: 'FORWARD', gate: { reason: 'text structure insufficient' } });
  });

  it('removes foreign-span contribution and threshold effects completely', () => {
    const spanHeavy = recoveryInput({
      text: longLatin,
      secondaryDetection: { language: 'en', reliable: true, confidence: 'high' },
    });
    expect(evaluateIncrementalCandidate(spanHeavy, 'recovery-corroborated'))
      .toMatchObject({ decision: 'FORWARD', evidence: { targetScriptForeignSpanCount: 4 } });
    expect(evaluateIncrementalCandidate(spanHeavy, 'recovery-no-foreign-spans'))
      .toMatchObject({ decision: 'REVERSE', evidence: { targetScriptForeignSpanCount: null } });
    expect(evaluateIncrementalCandidate(spanHeavy, 'recovery-no-foreign-spans').supportingSignals)
      .not.toContain('foreign-span');
  });

  it('removes secondary and segment evidence from both positive and veto paths', () => {
    const segmentRecords = (language) => [
      { text: 'first meaningful.', language },
      { text: 'second meaningful.', language },
    ];
    const withSecondary = recoveryInput({
      secondaryDetection: { language: 'en', reliable: true, confidence: 'high' },
    });
    expect(evaluateIncrementalCandidate(withSecondary)).toMatchObject({ decision: 'REVERSE' });
    expect(evaluateIncrementalCandidate(withSecondary, 'recovery-no-secondary'))
      .toMatchObject({ decision: 'FORWARD', evidence: { secondaryDetection: null } });
    const secondaryConflict = recoveryInput({
      compatiblePreference: true,
      secondaryDetection: { language: 'fr', reliable: true, confidence: 'high' },
    });
    expect(evaluateIncrementalCandidate(secondaryConflict))
      .toMatchObject({ decision: 'FORWARD', gate: { reason: 'secondary contradiction' } });
    expect(evaluateIncrementalCandidate(secondaryConflict, 'recovery-no-secondary'))
      .toMatchObject({ decision: 'REVERSE' });

    const segmentConflict = recoveryInput({
      compatiblePreference: true, segments: segmentRecords('fr'),
    });
    expect(evaluateIncrementalCandidate(segmentConflict))
      .toMatchObject({ decision: 'FORWARD', gate: { reason: 'segment contradiction' } });
    expect(evaluateIncrementalCandidate(segmentConflict, 'recovery-no-segments'))
      .toMatchObject({ decision: 'REVERSE', evidence: { segmentCount: 0 } });
    const segmentSupport = recoveryInput({ segments: segmentRecords('en') });
    expect(evaluateIncrementalCandidate(segmentSupport)).toMatchObject({ decision: 'REVERSE' });
    expect(evaluateIncrementalCandidate(segmentSupport, 'recovery-no-segments'))
      .toMatchObject({ decision: 'FORWARD' });
  });

  it('removes preference support and does not treat primary confidence as corroboration', () => {
    const preferred = recoveryInput({ compatiblePreference: true });
    expect(evaluateIncrementalCandidate(preferred)).toMatchObject({ decision: 'REVERSE' });
    expect(evaluateIncrementalCandidate(preferred, 'recovery-no-preferences'))
      .toMatchObject({ decision: 'FORWARD', evidence: { compatiblePreference: false } });
    expect(evaluateIncrementalCandidate(recoveryInput({
      detection: { language: 'en', confidence: 'low', reliable: false, mixedLanguage: true },
    }))).toMatchObject({ decision: 'FORWARD' });
  });
});

describe('candidate scoring and reports', () => {
  const rows = [
    { id: 'r1', expectedDirection: 'REVERSE', category: 'target-script', language: 'en', decisions: { baseline: 'FORWARD', trial: { decision: 'REVERSE', reason: 'signals', evidence: { x: 1 } } }, browserEvidence: { latencyMs: 10, additionalDetectionCalls: 1 } },
    { id: 'r2', expectedDirection: 'FORWARD', category: 'target-script', language: 'fr', decisions: { baseline: 'FORWARD', trial: { decision: 'REVERSE', reason: 'unexpected', evidence: { x: 2 } } }, browserEvidence: { latencyMs: 30, additionalDetectionCalls: 0 } },
    { id: 'r3', expectedDirection: 'REVERSE', category: 'segment', language: 'en', decisions: { baseline: 'REVERSE', trial: 'FORWARD' } },
    { id: 'r4', expectedDirection: 'AMBIGUOUS', category: 'ambiguous', language: 'und', decisions: { baseline: 'FORWARD', trial: 'REVERSE' } },
  ];

  it('separates ambiguous cases and calculates regression changes and metrics', () => {
    const score = scoreCandidate(rows, 'trial');
    expect(score).toMatchObject({
      correctReversals: 1,
      incorrectReversals: 1,
      totalIncorrectReversals: 1,
      newlyIntroducedIncorrectReversals: 1,
      missedReversals: 1,
      correctForwards: 0,
      ambiguousRows: 1,
      ambiguousReversalCount: 1,
      precision: 0.5,
      recall: 0.5,
      falseReversalRate: 1,
      changesVsBaseline: { newCorrect: 1, newlyIncorrect: 1, lostCorrect: 1 },
    });
    expect(score.regressions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'r1', type: 'new-correct', evidence: { x: 1 }, reason: 'signals' }),
      expect.objectContaining({ id: 'r2', type: 'newly-incorrect' }),
      expect.objectContaining({ id: 'r3', type: 'lost-correct' }),
    ]));
    expect(score.regressions.filter(({ id }) => id === 'r2').map(({ type }) => type))
      .toEqual(['newly-incorrect']);
    expect(score.regressions.filter(({ id }) => id === 'r3').map(({ type }) => type))
      .toEqual(['lost-correct']);
  });

  it('reports total incorrect reversals separately from baseline-existing reversals', () => {
    const comparisonRows = [
      { expectedDirection: 'FORWARD', decisions: { baseline: 'REVERSE', trial: 'REVERSE' } },
      { expectedDirection: 'FORWARD', decisions: { baseline: 'FORWARD', trial: 'REVERSE' } },
    ];

    expect(scoreCandidate(comparisonRows, 'trial')).toMatchObject({
      incorrectReversals: 2,
      totalIncorrectReversals: 2,
      newlyIntroducedIncorrectReversals: 1,
      changesVsBaseline: { newlyIncorrect: 1 },
    });
    expect(createReport(comparisonRows, ['trial']).trial).toMatchObject({
      totalIncorrectReversals: 2,
      newlyIntroducedIncorrectReversals: 1,
    });
  });

  it('aggregates by category and language, summarizes finite browser evidence', () => {
    const report = createReport(rows, ['trial']);
    const score = report.trial;
    expect(score.breakdown.category['target-script']).toMatchObject({
      rows: 2, correct: 1, incorrectReversals: 1,
    });
    expect(score.breakdown.language.en).toMatchObject({ rows: 2, correct: 1, missedReversals: 1 });
    expect(score.browserEvidence).toEqual({
      latencyCount: 2,
      latencyMedianMs: 10,
      latencyP95Ms: 30,
      additionalDetectionCallCount: 2,
      additionalDetectionCalls: 1,
    });
  });

  it('prefers candidate-specific browser costs over row-level aggregate evidence', () => {
    const report = createReport([
      {
        expectedDirection: 'REVERSE',
        browserEvidence: { totalLatencyMs: 42, totalCalls: 8 },
        decisions: {
          fast: { decision: 'REVERSE', browserEvidence: { latencyMs: 12, additionalDetectionCalls: 1 } },
          costly: { decision: 'REVERSE', browserEvidence: { latencyMs: 30, additionalDetectionCalls: 4 } },
        },
      },
    ], ['fast', 'costly']);
    expect(report.fast.browserEvidence).toMatchObject({
      latencyMedianMs: 12,
      latencyP95Ms: 12,
      additionalDetectionCalls: 1,
    });
    expect(report.costly.browserEvidence).toMatchObject({
      latencyMedianMs: 30,
      latencyP95Ms: 30,
      additionalDetectionCalls: 4,
    });
  });

  it('returns null ratio metrics for empty denominators and ignores non-finite browser data', () => {
    const score = scoreCandidate([
      { expectedDirection: 'FORWARD', decisions: { baseline: 'FORWARD', trial: 'FORWARD' }, browserEvidence: { latencyMs: Infinity, additionalDetectionCalls: NaN } },
    ], 'trial');
    expect(score).toMatchObject({
      precision: null,
      recall: null,
      falseReversalRate: 0,
      browserEvidence: {
        latencyCount: 0,
        latencyMedianMs: null,
        latencyP95Ms: null,
        additionalDetectionCallCount: 0,
        additionalDetectionCalls: 0,
      },
    });
  });
});
