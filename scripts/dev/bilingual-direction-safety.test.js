// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { dataset as frozen } from './bilingual-direction-benchmark/dataset.mjs';
import { dataset } from './bilingual-direction-safety/dataset.mjs';
import { normalized, overlaps, structure } from './bilingual-direction-safety/structure.mjs';
import { datasetVersion } from './bilingual-direction-safety/dataset.mjs';
import { manifest } from './bilingual-direction-safety/freeze.mjs';
import { inputFor } from './bilingual-direction-safety/inputs.mjs';
import { validateReport } from './bilingual-direction-safety/integrity.mjs';

const fresh = dataset.filter(row => row.split !== 'regression-control');
const controls = dataset.filter(row => row.split === 'regression-control');
const unique = (rows, field) => new Set(rows.map(row => row[field]));
const metrics = fresh.map(row => ({ ...row, ...structure(row) }));

function validReport(browser = 'chrome') {
  const frozen = manifest();
  const inputs = dataset.map(inputFor);
  return {
    frozen, inputs,
    report: {
      dataset: { version: datasetVersion, total: dataset.length },
      fingerprints: structuredClone(frozen.fingerprints), policies: structuredClone(frozen.policies),
      browser: { name: browser, actualExtensionContext: true, nativeDetectionApi: 'browser.i18n.detectLanguage' },
      rows: inputs.map(input => ({
        input, baselineDecision: 'FORWARD',
        decisions: Object.fromEntries([
          ['baseline', { decision: 'FORWARD' }],
          ['target-script-0.75', { decision: 'FORWARD' }],
          ['recovery-no-foreign-spans', { decision: 'FORWARD' }],
        ]),
      })),
    },
  };
}

describe('frozen Bilingual safety scenarios', () => {
  it('pins version and effective dataset hash and excludes label metadata from browser inputs', () => {
    expect(datasetVersion).toBe('1.0.0');
    expect(manifest().fingerprints.dataset).toBe('a9256e9cabd470ad9ea36a9a8d2187cedd7488e2d29884e261c85d82ed80a4d8');
    const input = inputFor(dataset.find(row => row.id === 'safety-account-fa'));
    expect(input).not.toHaveProperty('id');
    expect(input).not.toHaveProperty('dominantLanguage');
    expect(input).not.toHaveProperty('expectedDirection');
    expect(input).not.toHaveProperty('labelRationale');
    expect(input).not.toHaveProperty('category');
  });

  it('rejects corrupt browser report identities, fingerprints, inputs and decisions', () => {
    const { frozen, inputs, report } = validReport();
    expect(validateReport(report, 'chrome', { dataset, inputs, fingerprints: frozen.fingerprints, policies: frozen.policies })).toHaveLength(dataset.length);
    report.rows[0].input = { ...report.rows[0].input, text: 'tampered text' };
    expect(() => validateReport(report, 'chrome', { dataset, inputs, fingerprints: frozen.fingerprints, policies: frozen.policies })).toThrow(/input or policy/);
    report.rows[0].input = inputs[0];
    report.fingerprints.dataset = 'changed';
    expect(() => validateReport(report, 'chrome', { dataset, inputs, fingerprints: frozen.fingerprints, policies: frozen.policies })).toThrow(/fingerprint/);
  });

  it('rejects a report whose browser identity differs from the expected browser', () => {
    const { frozen, inputs, report } = validReport('firefox');
    expect(() => validateReport(report, 'chrome', {
      dataset, inputs, fingerprints: frozen.fingerprints, policies: frozen.policies,
    })).toThrow(/extension-context/);
  });

  it('rejects missing, malformed, or non-direction decision outcomes', () => {
    const { frozen, inputs, report } = validReport();
    const context = { dataset, inputs, fingerprints: frozen.fingerprints, policies: frozen.policies };
    for (const id of ['baseline', 'target-script-0.75', 'recovery-no-foreign-spans']) {
      const expected = report.rows[0].decisions[id];
      delete report.rows[0].decisions[id];
      expect(() => validateReport(report, 'chrome', context)).toThrow(/missing or malformed/);
      report.rows[0].decisions[id] = {};
      expect(() => validateReport(report, 'chrome', context)).toThrow(/missing or malformed/);
      report.rows[0].decisions[id] = { decision: 'MAYBE' };
      expect(() => validateReport(report, 'chrome', context)).toThrow(/missing or malformed/);
      report.rows[0].decisions[id] = expected;
    }
  });

  it('rejects baselineDecision values that disagree with the baseline policy decision', () => {
    const { frozen, inputs, report } = validReport();
    report.rows[0].baselineDecision = 'REVERSE';
    expect(() => validateReport(report, 'chrome', {
      dataset, inputs, fingerprints: frozen.fingerprints, policies: frozen.policies,
    })).toThrow(/baseline decision mismatch/);
  });

  it('has stable unique IDs, complete metadata and explicit consistent judgments', () => {
    expect(unique(dataset, 'id').size).toBe(dataset.length);
    for (const row of dataset) {
      expect(row.id).toBe(`${row.relatedGroup}-${row.requestedTarget}`);
      expect(row.id).toMatch(/^safety-[a-z0-9-]+$/);
      expect(row.text.trim()).toBe(row.text);
      expect(row.text.length).toBeGreaterThan(0);
      expect(row).toMatchObject({
        requestedSource: 'auto', mode: 'interactive',
        settings: { enabled: true, bilingual: true, supported: true },
        provenance: row.split === 'regression-control' ? 'user-provided' : 'authored-synthetic',
      });
      expect(['development', 'heldout', 'regression-control']).toContain(row.split);
      expect(row.topicFamily).toBeTruthy();
      expect(row.languages).toContain(row.requestedTarget);
      expect(row.languages.every(code => /^[a-z]{2}(-cn)?$/.test(code))).toBe(true);
      expect(new Set(row.languages).size).toBe(row.languages.length);
      expect(row.reverseDestination).not.toBe(row.requestedTarget);
      expect(row.reverseDestination).not.toBe('auto');
      if (row.languages.length > 1) expect(row.languages).toContain(row.reverseDestination);
      expect(row.labelRationale.trim().length).toBeGreaterThan(30);
      if (row.expectedDirection === 'AMBIGUOUS') {
        expect(row.dominantLanguage).toBeNull();
        expect(row.uncertainty.trim().length).toBeGreaterThan(10);
      } else {
        expect(row.languages).toContain(row.dominantLanguage);
        expect(row.expectedDirection).toBe(row.dominantLanguage === row.requestedTarget ? 'REVERSE' : 'FORWARD');
        expect(row.uncertainty).toBeNull();
      }
    }
  });

  it('holds out independent texts and whole families, never counting repeated targets toward minima', () => {
    const distinct = [...new Map(fresh.map(row => [normalized(row.text), row])).values()];
    expect(distinct.length).toBeGreaterThanOrEqual(200);
    expect(distinct.filter(row => row.split === 'heldout').length / distinct.length).toBeGreaterThanOrEqual(0.3);
    expect(fresh.filter(row => row.split === 'heldout').length / fresh.length).toBeGreaterThanOrEqual(0.3);
    for (const [direction, min] of [['FORWARD', 120], ['AMBIGUOUS', 40], ['REVERSE', 40]]) {
      const rows = fresh.filter(row => row.expectedDirection === direction);
      expect(new Set(rows.map(row => normalized(row.text))).size).toBeGreaterThanOrEqual(min);
      expect(unique(rows, 'split').size).toBe(2);
    }
    const byText = new Map();
    const families = new Map();
    for (const row of dataset) {
      const key = normalized(row.text);
      if (byText.has(key)) expect(byText.get(key)).toBe(row.relatedGroup);
      byText.set(key, row.relatedGroup);
      if (families.has(row.topicFamily)) expect(families.get(row.topicFamily)).toBe(row.split);
      families.set(row.topicFamily, row.split);
    }
  });

  it('changes the target, not the text, dominant language or split for directional twins', () => {
    const pairs = [];
    for (const id of unique(dataset, 'relatedGroup')) {
      const rows = dataset.filter(row => row.relatedGroup === id);
      if (rows.length === 1) continue;
      pairs.push(rows[0]);
      expect(rows).toHaveLength(2);
      for (const key of ['text', 'dominantLanguage', 'topicFamily', 'split']) expect(unique(rows, key).size).toBe(1);
      expect(unique(rows, 'expectedDirection')).toEqual(new Set(['FORWARD', 'REVERSE']));
      expect(rows[0].requestedTarget).toBe(rows[1].reverseDestination);
      expect(rows[1].requestedTarget).toBe(rows[0].reverseDestination);
    }
    expect(unique(pairs, 'split')).toEqual(new Set(['development', 'heldout']));
    expect(unique(pairs, 'dominantLanguage')).toEqual(new Set(['fa', 'en']));
  });

  it('separates supplied examples, including normalized historical reproductions', () => {
    expect(overlaps(fresh, frozen)).toEqual([]);
    expect(controls).toHaveLength(8);
    const exact = frozen.find(row => row.id === 'regression-persian-exact-user-input');
    expect(overlaps(controls, frozen).some(row => row.text === exact.text)).toBe(true);
    expect(normalized(` «${exact.text.toUpperCase()}» `)).toBe(normalized(exact.text));
    expect(controls.every(row => row.requestedTarget === 'fa' && row.reverseDestination === 'en')).toBe(true);
    expect(controls.filter(row => row.expectedDirection === 'FORWARD')).toHaveLength(5);
    expect(controls.filter(row => row.expectedDirection === 'REVERSE')).toHaveLength(3);
  });

  it('covers target mismatches even in shared writing systems and language uncertainty', () => {
    const negatives = fresh.filter(row => row.expectedDirection === 'FORWARD');
    for (const code of ['fa', 'ar', 'ru', 'hi', 'ja', 'ko', 'zh-cn', 'en', 'fr', 'de', 'es']) {
      expect(unique(negatives, 'requestedTarget')).toContain(code);
    }
    for (const [a, b] of [['fa', 'ar'], ['fa', 'ur'], ['en', 'fr'], ['de', 'en'], ['es', 'fr'], ['ru', 'uk'], ['ja', 'zh-cn']]) {
      expect(negatives.some(row => [a, b].includes(row.requestedTarget) && [a, b].includes(row.dominantLanguage))).toBe(true);
    }
    const categories = unique(negatives, 'category');
    for (const category of ['mismatch', 'insertion', 'quotation', 'name', 'technical', 'instruction', 'multilingual', 'identifier']) {
      expect(categories).toContain(category);
    }
    const uncertain = unique(fresh.filter(row => row.expectedDirection === 'AMBIGUOUS'), 'category');
    for (const category of ['balanced', 'switching', 'short', 'insufficient']) expect(uncertain).toContain(category);
  });

  it('measures structural diversity without detection or candidate decisions', () => {
    expect(unique(metrics, 'spanBand')).toEqual(new Set(['0', '1', '2', '3', '4+']));
    expect(unique(metrics, 'lengthBand')).toEqual(new Set(['short', 'medium', 'long']));
    const negatives = metrics.filter(row => row.expectedDirection === 'FORWARD');
    expect(negatives.some(row => row.share === 1)).toBe(true);
    expect(negatives.some(row => row.share === 0)).toBe(true);
    expect(negatives.some(row => row.share >= 0.75 && row.spans > 0)).toBe(true);
    expect(negatives.filter(row => row.spans === 1).length).toBeGreaterThanOrEqual(10);
    const menu = metrics.find(row => row.id === 'safety-menu-fa');
    expect(menu).toMatchObject({ expectedDirection: 'FORWARD', scriptRelation: 'mixed-script', spans: 1 });
    expect(menu.share).toBeGreaterThan(0.75);
    const twin = metrics.find(row => row.id === 'safety-menu-en');
    expect(twin).toMatchObject({ expectedDirection: 'REVERSE', spans: 3 });
    expect(menu.share + twin.share).toBeCloseTo(1);
    for (const row of metrics) {
      expect(row.share >= 0 && row.share <= 1).toBe(true);
      expect(Number.isInteger(row.spans)).toBe(true);
    }
  });
});
