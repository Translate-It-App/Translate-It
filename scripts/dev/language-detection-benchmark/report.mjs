const quantile = (values, fraction) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(fraction * sorted.length) - 1];
};
const latency = values => ({
  count: values.length,
  meanMs: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
  medianMs: quantile(values, 0.5),
  p95Ms: quantile(values, 0.95),
});
export const isStrictScored = row => row.expected != null && row.accuracyScope !== 'out-of-map';
export const matchesExpected = (row, detected) => isStrictScored(row)
  && (row.acceptableLanguages ?? [row.expected]).includes(detected);
export const scoreAccuracy = (row, { service, native }) => !isStrictScored(row) ? null : ({
  service: matchesExpected(row, service),
  native: matchesExpected(row, native),
});

function summarize(rows, field) {
  const scored = rows.filter(isStrictScored);
  const perLanguage = {};
  for (const row of scored) {
    const item = perLanguage[row.expected] ??= { total: 0, correct: 0, unknown: 0, unsupported: 0, errors: 0, incorrect: [] };
    item.total++;
    const result = row[field];
    if (matchesExpected(row, result.language)) item.correct++;
    else if (result.status === 'error') item.errors++;
    else if (result.status === 'unknown') item.unknown++;
    else if (result.status === 'unsupported') item.unsupported++;
    else item.incorrect.push({ id: row.id, expected: row.expected, detected: result.language });
  }
  return {
    total: scored.length,
    correct: scored.filter(row => matchesExpected(row, row[field].language)).length,
    accuracy: scored.length ? scored.filter(row => matchesExpected(row, row[field].language)).length / scored.length : null,
    unknown: scored.filter(row => row[field].status === 'unknown').length,
    unsupported: scored.filter(row => row[field].status === 'unsupported').length,
    mixedLanguage: rows.filter(row => row[field].mixedLanguage === true).length,
    trustedSource: field === 'service' ? rows.filter(row => row[field].trustedSource === true).length : null,
    errors: scored.filter(row => row[field].status === 'error').length,
    latency: latency(scored.map(row => row[field].ms).filter(Number.isFinite)),
    perLanguage: Object.fromEntries(Object.entries(perLanguage).map(([code, value]) => [code, { ...value, accuracy: value.total ? value.correct / value.total : null }])),
    incorrect: scored.filter(row => !matchesExpected(row, row[field].language) && row[field].status === 'supported')
      .map(row => ({ id: row.id, expected: row.expected, detected: row[field].language, text: row.text })),
  };
}

function summarizeCategories(rows, field) {
  const categories = {};
  for (const row of rows.filter(isStrictScored)) {
    const summary = categories[row.category] ??= { total: 0, correct: 0, unknown: 0, unsupported: 0, errors: 0 };
    summary.total++;
    if (matchesExpected(row, row[field].language)) summary.correct++;
    else if (row[field].status === 'error') summary.errors++;
    else if (row[field].status === 'unknown') summary.unknown++;
    else if (row[field].status === 'unsupported') summary.unsupported++;
  }
  return Object.fromEntries(Object.entries(categories).map(([name, value]) => [
    name, { ...value, accuracy: value.total ? value.correct / value.total : null },
  ]));
}

export function makeReport(result) {
  const scoredRows = result.rows.filter(isStrictScored);
  const ambiguous = result.rows.filter(row => row.expected == null);
  return {
    ...result,
    summary: {
      accuracyDenominator: 'rows with expected language excluding rows marked accuracyScope=out-of-map; genuinely ambiguous and special inputs are also excluded',
      scoredSamples: scoredRows.length,
      mixedLanguageStatus: 'reported from detector metadata; independent of expected-language accuracy and not a Bilingual direction verdict',
      byCategory: {
        service: summarizeCategories(result.rows, 'service'),
        native: summarizeCategories(result.rows, 'native'),
      },
      nativeApiErrors: {
        total: result.rows.filter(row => row.native.status === 'error').length,
        records: result.rows.filter(row => row.native.status === 'error').map(row => ({
          id: row.id,
          category: row.category,
          expected: row.expected,
          text: row.text,
          error: row.native.error,
          ms: row.native.ms,
        })),
      },
      ambiguousAndSpecial: ambiguous.map(row => ({
        id: row.id, category: row.category, candidates: row.candidates ?? null, text: row.text,
        service: row.service, native: row.native,
      })),
      historicallyExcludedRegressions: result.rows
        .filter(row => row.category === 'out-of-map-regression')
        .map(row => ({
          id: row.id,
          category: row.category,
          expected: row.expected,
          accuracyScope: row.accuracyScope,
          accuracy: row.accuracy ?? null,
          text: row.text,
          service: row.service,
          native: row.native,
        })),
      service: summarize(result.rows, 'service'),
      native: summarize(result.rows, 'native'),
    },
  };
}
