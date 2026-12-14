// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { dataset } from './bilingual-direction-benchmark/dataset.mjs';
import {
  fingerprints, ids, metrics, readOverlay, reviewed, validateOverlay, validateReport, verifyHash, verifySources,
} from './bilingual-direction-rescore/scoring.mjs';

describe('dominance-v1 offline inputs', () => {
  it('pins the frozen dataset, configuration, implementation and reviewed label file', () => {
    verifySources();
    expect(() => verifyHash('changed', 'changed', fingerprints.dataset)).toThrow(/SHA-256/);
    const labels = readOverlay();
    expect([...labels.keys()].sort()).toEqual(reviewed.map(row => row.id).sort());
    expect(labels.size).toBe(300);
    expect(labels.get('pair-fa-neighborhood-festival-negative')).toMatchObject({
      original: 'FORWARD', revised: 'REVERSE', dominantLanguage: 'fa',
    });
    expect(dataset.find(row => row.id === 'pair-fa-neighborhood-festival-negative').expectedDirection).toBe('FORWARD');
    expect(labels.get('regression-ru-embedded-english')).toMatchObject({ revised: 'FORWARD', dominantLanguage: 'ru' });
    expect(dataset.filter(row => !labels.has(row.id)).every(row =>
      ['policy-control', 'baseline-preservation'].includes(row.split))).toBe(true);
  });

  it('rejects missing, repeated, or inconsistent overlay entries', () => {
    const rows = [...readOverlay().values()];
    expect(() => validateOverlay(rows.slice(1))).toThrow(/ID/);
    expect(() => validateOverlay([rows[1], ...rows.slice(1)])).toThrow(/ID/);
    expect(() => validateOverlay([{ ...rows[0], original: 'wrong' }, ...rows.slice(1)])).toThrow(/reassessment/);
    expect(() => validateOverlay([{ ...rows[0], dominantLanguage: null, uncertainty: null }, ...rows.slice(1)]))
      .toThrow(/reassessment/);
  });

  it('joins by ID and rejects drift even when both row counts match', () => {
    const decisions = Object.fromEntries(ids.map(id => [id, { decision: 'FORWARD' }]));
    const rows = dataset.map(row => ({ ...row, baselineDecision: 'FORWARD', decisions }));
    const report = {
      browser: { name: 'chrome' }, dataset: { version: '4.1.0', total: 681 },
      fingerprints: Object.fromEntries(Object.entries(fingerprints).map(([k, sha256]) => [k, { sha256 }])),
      rows, incrementalRecovery: { rows: [...rows].reverse() },
    };
    const check = () => validateReport(report, 'chrome');
    expect(check().size).toBe(681);
    expect(ids).toHaveLength(17);
    const first = rows[0];
    rows[0] = { ...first, id: rows[1].id };
    expect(check).toThrow(/ID/);
    rows[0] = { ...first, text: 'changed' };
    expect(check).toThrow(/text/);
    rows[0] = { ...first, decisions: { ...decisions, 'recovery-corroborated': { decision: 'REVERSE' } } };
    expect(check).toThrow(/decision/);
    rows[0] = { ...first, decisions: { ...decisions, 'multi-signal': { decision: '?' } } };
    expect(check).toThrow(/decision/);
    report.fingerprints.candidateImplementation.sha256 = 'changed';
    expect(check).toThrow(/fingerprint/);
  });
});

describe('recorded decisions only', () => {
  const row = (expectedDirection, baselineDecision, decision) => ({
    expectedDirection, baselineDecision, decisions: { recorded: { decision } },
  });
  it('separates retained errors, recovered misses, lost reversals and ambiguous decisions', () => {
    const rows = [
      row('REVERSE', 'FORWARD', 'REVERSE'), row('REVERSE', 'REVERSE', 'FORWARD'),
      row('FORWARD', 'REVERSE', 'REVERSE'), row('FORWARD', 'FORWARD', 'REVERSE'),
      row('FORWARD', 'FORWARD', 'FORWARD'), row('AMBIGUOUS', 'FORWARD', 'REVERSE'),
    ];
    expect(metrics(rows, 'recorded')).toEqual({
      correctReversals: 1, incorrectReversals: 2, correctForwards: 1, missedReversals: 1,
      newCorrect: 1, newlyIncorrect: 1, lostCorrect: 1, ambiguousReversals: 1,
      precision: 1 / 3, recall: 1 / 2, accuracy: 2 / 5,
    });
  });
  it('distinguishes undefined rates from zero', () => {
    expect(metrics([row('AMBIGUOUS', 'FORWARD', 'REVERSE')], 'recorded')).toMatchObject({
      precision: 'N/A', recall: 'N/A', accuracy: 'N/A', ambiguousReversals: 1, newlyIncorrect: 0,
    });
    expect(metrics([row('REVERSE', 'FORWARD', 'FORWARD')], 'recorded')).toMatchObject({
      precision: 'N/A', recall: 0, accuracy: 0,
    });
  });
});
