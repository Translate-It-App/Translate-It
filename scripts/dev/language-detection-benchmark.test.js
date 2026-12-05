// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isStrictScored, makeReport, matchesExpected, scoreAccuracy } from './language-detection-benchmark/report.mjs';
import { baseDataset, dataset, datasetGaps, regressionSamples, scriptSamples, supportedLanguages } from './language-detection-benchmark/dataset.mjs';
import { getCanonicalCode, LANGUAGE_NAME_TO_CODE_MAP } from '../../src/shared/config/languageConstants.js';
import { parseDirtySourceFiles } from './language-detection-benchmark/gitStatus.mjs';

describe('language benchmark report', () => {
  it('preserves Git porcelain paths when the status column starts with whitespace', () => {
    expect(parseDirtySourceFiles(' M src/shared/services/LanguageDetectionService.js\nM  src/shared/config/config.js\n?? src/shared/utils/text/textAnalysis.js\n'))
      .toEqual([
        'src/shared/services/LanguageDetectionService.js',
        'src/shared/config/config.js',
        'src/shared/utils/text/textAnalysis.js',
      ]);
    expect(parseDirtySourceFiles('')).toEqual([]);
  });

  it('scores expected samples, separates unknown and unsupported, and keeps ambiguous outside accuracy', () => {
    const report = makeReport({ effectiveDetectionPreferences: { 'latin-script': 'none' }, rows: [
      { id: 'ok', expected: 'en', category: 'sentence', text: 'hi', service: { language: 'en', status: 'supported', confidence: 'high', reliable: true, percentage: 100, ms: 1 }, native: { language: 'en', status: 'supported', ms: 2 } },
      { id: 'unknown', expected: 'en', category: 'word', text: 'x', service: { language: null, status: 'unknown', ms: 2 }, native: { language: 'zz', status: 'unsupported', ms: 3 } },
      { id: 'api-error', expected: 'en', category: 'sentence', text: 'offline input', service: { language: 'en', status: 'supported', ms: 1 }, native: { language: null, status: 'error', error: 'API unavailable', ms: 4 } },
      { id: 'ambiguous', expected: null, category: 'ambiguous', service: { language: 'en', status: 'supported', ms: 1 }, native: { language: null, status: 'unknown', ms: 1 } },
    ] });
    expect(report.summary.scoredSamples).toBe(3);
    expect(report.summary.service).toMatchObject({ total: 3, correct: 2, accuracy: 2 / 3, unknown: 1 });
    expect(report.summary.native).toMatchObject({ total: 3, unsupported: 1, errors: 1, accuracy: 1 / 3 });
    expect(report.summary.nativeApiErrors).toMatchObject({ total: 1, records: [{ id: 'api-error', error: 'API unavailable' }] });
    expect(report.summary.byCategory.service.sentence).toMatchObject({ total: 2, correct: 2, accuracy: 1 });
    expect(report.summary.byCategory.service.word).toMatchObject({ total: 1, unknown: 1, accuracy: 0 });
    expect(report.summary.byCategory.native.sentence).toMatchObject({ total: 2, errors: 1, correct: 1 });
    expect(report.summary.byCategory.native.word).toMatchObject({ total: 1, unsupported: 1, accuracy: 0 });
    expect(report.summary.ambiguousAndSpecial).toHaveLength(1);
    expect(report.effectiveDetectionPreferences).toEqual({ 'latin-script': 'none' });
    expect(report.rows[0].service).toMatchObject({ confidence: 'high', reliable: true, percentage: 100 });
  });

  it('keeps shared short greetings ambiguous with explicit language candidates', () => {
    for (const [language, word, candidates] of [
      ['ro', 'salut', ['ca', 'fr', 'ro']],
      ['lv', 'sveiki', ['lv', 'lt']],
      ['ca', 'hola', ['ca', 'es']],
      ['es', 'hola', ['ca', 'es']],
      ['af', 'hallo', ['af', 'de', 'nl']],
      ['de', 'hallo', ['af', 'de', 'nl']],
      ['nl', 'hallo', ['af', 'de', 'nl']],
      ['fi', 'hei', ['fi', 'no']],
      ['no', 'hei', ['fi', 'no']],
      ['da', 'hej', ['da', 'sv']],
      ['sv', 'hej', ['da', 'sv']],
      ['zh-cn', '你好', ['zh-cn', 'zh-tw', 'yue']],
      ['zh-tw', '你好', ['zh-cn', 'zh-tw', 'yue']],
      ['yue', '你好', ['zh-cn', 'zh-tw', 'yue']],
    ]) {
      const sample = dataset.find(row => row.id === `${language}-word`);
      expect(sample).toMatchObject({ text: word, expected: null, category: 'ambiguous-word' });
      expect(sample.candidates).toEqual(expect.arrayContaining(candidates));
      expect(isStrictScored(sample)).toBe(false);
    }
    for (const [language, word] of [['fr', 'bonjour'], ['lt', 'labas']]) {
      const sample = dataset.find(row => row.id === `${language}-word`);
      expect(sample).toMatchObject({ text: word, expected: language, category: 'word' });
      expect(isStrictScored(sample)).toBe(true);
    }
  });

  it('accepts tl and fil detections for overlapping samples without changing raw codes', () => {
    const fil = { expected: 'fil', acceptableLanguages: ['tl', 'fil'], category: 'sentence' };
    const tl = { expected: 'tl', acceptableLanguages: ['tl', 'fil'], category: 'sentence' };
    expect(matchesExpected(fil, 'tl')).toBe(true);
    expect(matchesExpected(tl, 'fil')).toBe(true);
    expect(scoreAccuracy(fil, { service: 'tl', native: 'tl' })).toEqual({ service: true, native: true });
    expect(scoreAccuracy(tl, { service: 'fil', native: 'fil' })).toEqual({ service: true, native: true });
    const report = makeReport({ rows: [
      { id: 'fil-detected-tl', ...fil, text: 'Filipino sample', service: { language: 'tl', rawLanguage: 'tl', status: 'supported', ms: 1 }, native: { language: 'tl', rawLanguage: 'tl', status: 'supported', ms: 2 } },
      { id: 'tl-detected-fil', ...tl, text: 'Tagalog sample', service: { language: 'fil', rawLanguage: 'fil', status: 'supported', ms: 1 }, native: { language: 'fil', rawLanguage: 'fil', status: 'supported', ms: 2 } },
    ] });
    expect(report.rows.map(row => row.service.rawLanguage)).toEqual(['tl', 'fil']);
    expect(report.summary.service).toMatchObject({ total: 2, correct: 2, accuracy: 1 });
    expect(report.summary.service.perLanguage.fil.accuracy).toBe(1);
    expect(report.summary.service.perLanguage.tl.accuracy).toBe(1);
    expect(report.summary.byCategory.service.sentence.accuracy).toBe(1);
  });

  it('keeps detector mixed/trusted metadata separate from language accuracy', () => {
    const report = makeReport({ rows: [
      { id: 'trusted', expected: 'en', category: 'sentence', service: { language: 'en', status: 'supported', ms: 1, mixedLanguage: false, trustedSource: true }, native: { language: 'en', status: 'supported', ms: 2, mixedLanguage: false } },
      { id: 'mixed', expected: null, category: 'mixed-language', service: { language: 'en', status: 'supported', ms: 1, mixedLanguage: true, trustedSource: false }, native: { language: 'en', status: 'supported', ms: 2, mixedLanguage: true } },
    ] });
    expect(report.summary.scoredSamples).toBe(1);
    expect(report.summary.service).toMatchObject({ correct: 1, accuracy: 1, mixedLanguage: 1, trustedSource: 1 });
    expect(report.summary.native).toMatchObject({ correct: 1, accuracy: 1, mixedLanguage: 1, trustedSource: null });
    expect(report.summary.mixedLanguageStatus).toMatch(/not a Bilingual direction verdict/);
  });

  it('includes finite latency from unlabeled custom input without scoring its accuracy', () => {
    const report = makeReport({ rows: [
      { id: 'scored', expected: 'en', category: 'sentence', service: { language: 'en', status: 'supported', ms: 1 }, native: { language: 'en', status: 'supported', ms: 2 } },
      { id: 'custom-unlabeled', expected: null, category: 'ambiguous-custom', service: { language: 'fr', status: 'supported', ms: 5 }, native: { language: 'fr', status: 'supported', ms: 8 } },
      { id: 'unmeasured', expected: null, category: 'ambiguous', service: { language: null, status: 'unknown', ms: null }, native: { language: null, status: 'unknown', ms: Number.NaN } },
    ] });
    expect(report.summary.scoredSamples).toBe(1);
    expect(report.summary.service).toMatchObject({ total: 1, correct: 1, accuracy: 1, latency: { count: 2, meanMs: 3 } });
    expect(report.summary.native).toMatchObject({ total: 1, correct: 1, accuracy: 1, latency: { count: 2, meanMs: 5 } });
  });

  it('derives the expected language set from production definitions and declares dataset gaps', () => {
    const scoredLanguages = new Set(dataset.filter(isStrictScored).map(row => row.expected));
    expect([...scoredLanguages].sort()).toEqual([...supportedLanguages.filter(code => !datasetGaps.includes(code))].sort());
    expect(datasetGaps.every(code => supportedLanguages.includes(code))).toBe(true);
    expect(dataset.filter(row => row.category === 'ambiguous').length).toBeGreaterThan(0);
    expect(datasetGaps).toEqual([]);
    expect(baseDataset).toHaveLength(392);
    expect(dataset).toHaveLength(402);
    expect(dataset.filter(isStrictScored)).toHaveLength(372);
    expect(new Set(dataset.map(row => row.id)).size).toBe(dataset.length);
    expect(regressionSamples.filter(row => row.expected != null)).toHaveLength(5);
    expect(regressionSamples.filter(row => row.expected == null && row.category === 'mixed-language')).toHaveLength(2);
    expect(regressionSamples.every(row => row.experimentalProvenance)).toBe(true);
    expect(getCanonicalCode('zh-CN')).toBe('zh-cn');
    expect(getCanonicalCode('zh-TW')).toBe('zh-tw');
    expect(getCanonicalCode('tl')).toBe('tl');
    expect(getCanonicalCode('fil')).toBe('fil');
    expect(LANGUAGE_NAME_TO_CODE_MAP.kurdish).toBe('ku');
    expect(getCanonicalCode('ku')).toBe('ku');
    expect(getCanonicalCode('ckb')).toBe('ckb');
    expect(getCanonicalCode('kmr')).toBe('kmr');
    expect(getCanonicalCode('kur')).toBe('kur');
    expect(supportedLanguages).toHaveLength(73);
    const turkish = dataset.find(row => row.id === 'regression-turkish-bugun');
    const kurdish = dataset.find(row => row.id === 'regression-kurdish-kurdi');
    expect(turkish).toMatchObject({ text: 'Bugün', expected: 'tr', category: 'regression' });
    expect(kurdish).toMatchObject({ text: 'کوردی', expected: 'ku', category: 'regression' });
    expect(kurdish).not.toHaveProperty('candidates');
    expect(kurdish).not.toHaveProperty('accuracyScope');
    expect(isStrictScored(kurdish)).toBe(true);
    expect(supportedLanguages).toContain('ku');
    expect(scriptSamples.map(row => row.id)).toEqual(['ku-arabic-word', 'ku-arabic-sentence', 'ku-arabic-paragraph']);
    expect(scriptSamples.every(row => row.expected === 'ku')).toBe(true);
    const filipinoTexts = new Set(dataset.filter(row => row.expected === 'fil').map(row => row.text));
    for (const row of dataset.filter(row => row.expected === 'tl')) expect(filipinoTexts.has(row.text)).toBe(false);
    for (const row of dataset.filter(row => ['tl', 'fil'].includes(row.expected))) {
      expect(row.acceptableLanguages).toEqual(['tl', 'fil']);
    }
    const strictCoverage = new Set(dataset.filter(isStrictScored).map(row => row.expected));
    const ambiguousCoverage = new Set(dataset.flatMap(row => row.expected == null ? row.candidates ?? [] : []));
    for (const code of supportedLanguages) expect(strictCoverage.has(code) || ambiguousCoverage.has(code) || datasetGaps.includes(code)).toBe(true);
    const labelsByText = new Map();
    for (const row of dataset) {
      const labels = labelsByText.get(row.text) ?? new Set();
      if (row.expected != null) labels.add(row.expected);
      labelsByText.set(row.text, labels);
    }
    for (const labels of labelsByText.values()) expect(labels.size).toBeLessThanOrEqual(1);
    for (const row of dataset.filter(row => row.category === 'ambiguous-word')) {
      expect(row.expected).toBeNull();
      expect(row.candidates.length).toBeGreaterThan(1);
    }
    const report = makeReport({
      rows: dataset.map(row => ({
        ...row,
        service: {
          language: row.accuracyScope === 'out-of-map' ? null : row.expected,
          rawLanguage: row.accuracyScope === 'out-of-map' ? null : row.expected,
          status: row.accuracyScope === 'out-of-map' || !row.expected ? 'unknown' : 'supported',
          ms: 1, confidence: 'high', reliable: true, percentage: null,
        },
        native: {
          language: row.expected,
          rawLanguage: row.expected,
          status: row.accuracyScope === 'out-of-map' ? 'unsupported' : row.expected ? 'supported' : 'unknown',
          ms: 1,
        },
      })),
    });
    expect(report.summary.historicallyExcludedRegressions).toHaveLength(0);
    expect(report.summary.scoredSamples).toBe(dataset.filter(isStrictScored).length);
    expect(report.summary.byCategory.service['out-of-map-regression']).toBeUndefined();
    const paragraphs = dataset.filter(row => row.category === 'paragraph');
    expect(new Set(paragraphs.map(row => row.text)).size).toBe(paragraphs.length);
    for (const paragraph of paragraphs) {
      expect(paragraph.text).not.toBe(dataset.find(row => row.id === paragraph.id.replace('-paragraph', '-sentence')).text);
      const sentences = paragraph.text.split(/(?<=[.!?。！？])\s*/u).filter(Boolean);
      expect(new Set(sentences).size).toBe(sentences.length);
    }
    for (const code of supportedLanguages) expect(strictCoverage.has(code)).toBe(true);
  });
});
