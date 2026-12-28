export const BENCHMARK_VERSION = '1.0.0';
export const FIXTURE_VERSION = '1';

const identityFields = ['provider', 'sourceLanguage', 'targetLanguage', 'strategy', 'fixture', 'repeat'];
const identityKey = item => JSON.stringify(identityFields.map(field => item?.[field] ?? null));
const statusDimensions = ['transportStatus', 'providerValidity', 'validationStatus', 'markerStatus', 'structure', 'reconstructionStatus', 'restorationStatus', 'semanticStatus', 'fallbackStatus'];
const tally = (runs, field) => runs.reduce((counts, run) => {
  const value = run[field];
  if (value !== undefined && value !== null) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}, {});

export function buildReport({ runs, environment, source, fixtureCount = null, expectedMatrix = null, generatedAt = new Date().toISOString() }) {
  const completeRuns = runs.filter(run => run.status === 'complete');
  const markerRuns = runs.filter(run => run.markerStatus === 'survived' || run.markerStatus === 'invalid');
  const evaluatedRuns = runs.filter(run => run.manualEvaluation);
  const attemptedReconstructionRuns = runs.filter(run => run.reconstructionAttempted === true);
  const reconstructionSuccesses = attemptedReconstructionRuns.filter(run => run.reconstructionStatus === 'success');
  const structuralRejections = runs.filter(run => ['D', 'E', 'F'].includes(run.strategy) && run.validationStatus === 'invalid');
  const expected = expectedMatrix?.map(item => item.identity ?? item) ?? null;
  const selectedFixtureIds = [...new Set((expected ?? runs).map(run => run.fixture))];
  const actualCounts = new Map();
  for (const run of runs) actualCounts.set(identityKey(run), (actualCounts.get(identityKey(run)) ?? 0) + 1);
  const expectedCounts = new Map();
  for (const item of expected ?? []) expectedCounts.set(identityKey(item), (expectedCounts.get(identityKey(item)) ?? 0) + 1);
  const expectedKeys = new Set(expectedCounts.keys());
  const actualKeys = new Set(actualCounts.keys());
  const identityIssues = {
    missing: expected ? [...expectedCounts].filter(([key]) => !actualKeys.has(key)).flatMap(([key, count]) => Array.from({ length: count }, () => JSON.parse(key))) : [],
    duplicate: [...actualCounts].filter(([, count]) => count > 1).map(([key, count]) => ({ ...Object.fromEntries(identityFields.map((field, index) => [field, JSON.parse(key)[index]])), count })),
    expectedDuplicate: [...expectedCounts].filter(([, count]) => count > 1).map(([key, count]) => ({ ...Object.fromEntries(identityFields.map((field, index) => [field, JSON.parse(key)[index]])), count })),
    unexpected: expected ? [...actualCounts.keys()].filter(key => !expectedKeys.has(key)).map(key => JSON.parse(key)) : [],
  };
  const groups = new Map();
  for (const run of runs) {
    const key = [run.provider, run.sourceLanguage, run.targetLanguage, run.strategy].join('/');
    const summary = groups.get(key) ?? {
      provider: run.provider,
      sourceLanguage: run.sourceLanguage,
      targetLanguage: run.targetLanguage,
      strategy: run.strategy,
      requested: 0,
      attempted: 0,
      successful: 0,
      failures: 0,
      skipped: 0,
      providerRequests: 0,
      inputCharacters: 0,
      inputUtf8Bytes: 0,
      requestBodyBytes: 0,
      inputUtf8ByteSamples: 0,
      requestBodyByteSamples: 0,
      payloadBytes: 0,
      markerEvaluated: 0,
      markersSurvived: 0,
      elapsedMs: [],
    };
    summary.requested++;
    summary.skipped += run.status === 'skipped-rate-limited' ? 1 : 0;
    summary.attempted += run.status === 'skipped-rate-limited' ? 0 : 1;
    summary.successful += run.status === 'complete' ? 1 : 0;
    summary.failures += run.status === 'complete' || run.status === 'skipped-rate-limited' ? 0 : 1;
    summary.providerRequests += run.metrics?.providerRequests ?? 0;
    summary.inputCharacters += run.metrics?.inputCharacters ?? 0;
    summary.inputUtf8Bytes += run.metrics?.inputUtf8Bytes ?? 0;
    summary.requestBodyBytes += run.metrics?.requestBodyBytes ?? run.metrics?.payloadBytes ?? 0;
    summary.inputUtf8ByteSamples += Number.isFinite(run.metrics?.inputUtf8Bytes) ? 1 : 0;
    summary.requestBodyByteSamples += Number.isFinite(run.metrics?.requestBodyBytes ?? run.metrics?.payloadBytes) ? 1 : 0;
    summary.payloadBytes += run.metrics?.payloadBytes ?? run.metrics?.requestBodyBytes ?? 0;
    if (run.structure === 'marker-survived' || run.structure === 'marker-invalid') {
      summary.markerEvaluated++;
      summary.markersSurvived += run.structure === 'marker-survived' ? 1 : 0;
    }
    if (Number.isFinite(run.metrics?.elapsedMs)) summary.elapsedMs.push(run.metrics.elapsedMs);
    groups.set(key, summary);
  }
  return {
    schemaVersion: 1,
    benchmarkVersion: BENCHMARK_VERSION,
    fixtureVersion: FIXTURE_VERSION,
    generatedAt,
    source,
    environment,
    validity: {
      status: completeRuns.length === runs.length && runs.length > 0 && (expected === null || (identityIssues.missing.length === 0 && identityIssues.duplicate.length === 0 && identityIssues.expectedDuplicate.length === 0 && identityIssues.unexpected.length === 0)) ? 'complete' : 'incomplete',
      requestedRuns: expected?.length ?? runs.length,
      completeRuns: completeRuns.length,
      skippedRuns: runs.filter(run => run.status === 'skipped-rate-limited').length,
      incompleteRuns: Math.max(0, (expected?.length ?? runs.length) - completeRuns.length),
      decisionReady: false,
      reason: 'Human semantic evaluation and broad production-path coverage are not included in this provider-path report.',
      expectedRuns: expected?.length ?? null,
      identityIssues,
      identityComplete: expected === null ? null : identityIssues.missing.length === 0 && identityIssues.duplicate.length === 0 && identityIssues.expectedDuplicate.length === 0 && identityIssues.unexpected.length === 0,
    },
    statusDimensions: Object.fromEntries(statusDimensions.map(field => [field, tally(runs, field)])),
    fixtureCoverage: {
      corpusFixtures: fixtureCount,
      selectedFixtures: selectedFixtureIds,
      completeRuns: completeRuns.length,
      requestedRuns: expected?.length ?? runs.length,
    },
    structural: {
      markerSurvival: { numerator: markerRuns.filter(run => run.markerStatus === 'survived').length, denominator: markerRuns.length },
      invalidMarkerRuns: markerRuns.filter(run => run.markerStatus === 'invalid').map(run => ({
        provider: run.provider, sourceLanguage: run.sourceLanguage, targetLanguage: run.targetLanguage,
        strategy: run.strategy, fixture: run.fixture,
      })),
      reconstruction: {
        attempted: attemptedReconstructionRuns.length,
        successful: reconstructionSuccesses.length,
        denominator: attemptedReconstructionRuns.length,
        structuralRejected: structuralRejections.length,
        rejectedAmongAttempted: attemptedReconstructionRuns.filter(run => run.reconstructionStatus.startsWith('rejected-')).length,
        endToEnd: {
          successful: runs.filter(run => ['D', 'E', 'F'].includes(run.strategy)
            && run.status === 'complete'
            && run.validationStatus === 'valid'
            && run.reconstructionStatus === 'success'
            && run.restorationStatus === 'exact'
            && run.identityAttributesPreservedDuringApplication === true).length,
          denominator: expected
            ? expected.filter(run => ['D', 'E', 'F'].includes(run.strategy)).length
            : runs.filter(run => ['D', 'E', 'F'].includes(run.strategy)).length,
        },
        note: 'Reconstruction success is among actual reconstruction attempts; end-to-end success additionally requires structural validity and exact restoration.',
      },
      markerStatus: tally(runs, 'markerStatus'),
      structureStatus: tally(runs, 'structure'),
      restorationStatus: tally(runs, 'restorationStatus'),
      fallbackStatus: tally(runs, 'fallbackStatus'),
    },
    semanticEvaluation: {
      type: 'human manual evaluation only',
      evaluatedRuns: evaluatedRuns.length,
      denominator: runs.length,
      untranslatedContentObservations: [],
      note: 'No automatic semantic score or human review was performed by this run unless semanticStatus/manualEvaluation is explicitly supplied.',
    },
    failureExamples: runs.filter(run => run.status !== 'complete' || run.structure === 'invalid').slice(0, 10).map(run => ({
      provider: run.provider, sourceLanguage: run.sourceLanguage, targetLanguage: run.targetLanguage,
      strategy: run.strategy, fixture: run.fixture, status: run.status, error: run.error ?? null,
      structuralStatus: run.structure ?? null,
    })),
    summaries: [...groups.values()].map(summary => ({
      ...summary,
      inputUtf8Bytes: summary.inputUtf8ByteSamples ? summary.inputUtf8Bytes : null,
      requestBodyBytes: summary.requestBodyByteSamples ? summary.requestBodyBytes : null,
      markerSurvivalRate: summary.markerEvaluated
        ? { numerator: summary.markersSurvived, denominator: summary.markerEvaluated }
        : null,
      elapsedMs: summary.elapsedMs.length
        ? { samples: summary.elapsedMs.length, min: Math.min(...summary.elapsedMs), max: Math.max(...summary.elapsedMs) }
        : { samples: 0, min: null, max: null },
    })),
    runs,
  };
}

function replayCounts(entries) {
  const evaluated = entries.filter(entry => entry.inputMatches === true);
  const structurallyEvaluated = evaluated.filter(entry => ['structurally-valid', 'structurally-invalid'].includes(entry.status));
  const markerEvaluated = evaluated.filter(entry => ['survived', 'invalid'].includes(entry.markerSurvival));
  const attempted = evaluated.filter(entry => entry.reconstructionAttempted === true);
  const restorationEvaluated = evaluated.filter(entry => ['complete', 'failed'].includes(entry.restoration));
  return {
    entries: {
      configured: entries.length,
      eligible: evaluated.length,
      excluded: entries.length - evaluated.length,
    },
    structuralValidity: {
      valid: structurallyEvaluated.filter(entry => entry.status === 'structurally-valid').length,
      invalid: structurallyEvaluated.filter(entry => entry.status === 'structurally-invalid').length,
      denominator: structurallyEvaluated.length,
    },
    markerSurvival: {
      survived: markerEvaluated.filter(entry => entry.markerSurvival === 'survived').length,
      invalid: markerEvaluated.filter(entry => entry.markerSurvival === 'invalid').length,
      denominator: markerEvaluated.length,
      notApplicable: evaluated.filter(entry => entry.markerSurvival === 'not-applicable').length,
    },
    reconstruction: {
      attempted: attempted.length,
      successful: attempted.filter(entry => entry.reconstruction === 'success').length,
      denominator: attempted.length,
      rejectedWithoutMutation: attempted.filter(entry => String(entry.reconstruction).startsWith('rejected-') && entry.domUnchanged === true).length,
    },
    rejectionsWithoutMutation: {
      structural: structurallyEvaluated.filter(entry => entry.status === 'structurally-invalid' && entry.domUnchanged === true).length,
      reconstruction: attempted.filter(entry => String(entry.reconstruction).startsWith('rejected-') && entry.domUnchanged === true).length,
      total: evaluated.filter(entry => (entry.status === 'structurally-invalid' || String(entry.reconstruction).startsWith('rejected-')) && entry.domUnchanged === true).length,
      denominator: evaluated.length,
    },
    exactRestoration: {
      exact: restorationEvaluated.filter(entry => entry.exactRestoration === true).length,
      failed: restorationEvaluated.filter(entry => entry.restoration === 'failed').length,
      denominator: restorationEvaluated.length,
      notAttempted: evaluated.filter(entry => entry.restoration === 'not-attempted').length,
    },
    endToEndSuccess: {
      successful: evaluated.filter(entry => entry.status === 'structurally-valid'
        && entry.reconstruction === 'success'
        && entry.identityAttributesPreservedDuringApplication === true
        && entry.exactRestoration === true).length,
      denominator: evaluated.length,
    },
  };
}

export function buildReplaySummary(runs) {
  const entries = runs
    .filter(run => ['D', 'E', 'F'].includes(run.strategy))
    .map(run => ({ provider: run.provider, strategy: run.strategy, ...run.replayEvaluation }));
  const by = field => Object.fromEntries([...new Set(entries.map(entry => entry[field]))]
    .filter(value => value !== undefined)
    .sort()
    .map(value => [value, replayCounts(entries.filter(entry => entry[field] === value))]));
  return {
    label: 'Offline raw-response replay (separate from original provider-run report)',
    total: replayCounts(entries),
    byProvider: by('provider'),
    byStrategy: by('strategy'),
    denominatorNotes: {
      eligible: 'Regenerated strategy input exactly matches recorded input.',
      structuralValidity: 'Eligible entries with a captured output that was structurally evaluated.',
      markerSurvival: 'Eligible marker strategies only; strategies without markers are not applicable.',
      reconstruction: 'Only entries where reconstructValidatedOutput was invoked.',
      exactRestoration: 'Eligible entries where restoration was attempted.',
      endToEndSuccess: 'Eligible entries; requires valid structure, successful reconstruction, preserved identity/attributes, and exact restoration.',
    },
  };
}

const cell = value => String(value ?? '').replaceAll('|', '\\|').replaceAll('\n', '<br>');

export function renderMarkdownReport(report) {
  const rows = report.summaries.map(summary => `| ${cell(summary.provider)} | ${cell(summary.sourceLanguage)} → ${cell(summary.targetLanguage)} | ${cell(summary.strategy)} | ${summary.successful}/${summary.requested} | ${summary.markerSurvivalRate ? `${summary.markerSurvivalRate.numerator}/${summary.markerSurvivalRate.denominator}` : 'n/a'} | ${summary.providerRequests} | ${summary.inputCharacters} | ${summary.inputUtf8Bytes ?? 'n/a'} | ${summary.requestBodyBytes ?? 'n/a'} | ${summary.elapsedMs.min ?? 'n/a'}–${summary.elapsedMs.max ?? 'n/a'} |`).join('\n');
  return [
    '# Inline Translation Quality Benchmark',
    '',
    `- Benchmark: ${report.benchmarkVersion}; fixtures: ${report.fixtureVersion}`,
    `- Generated: ${report.generatedAt}`,
    `- Validity: **${report.validity.status}** (${report.validity.completeRuns}/${report.validity.requestedRuns} runs complete)`,
    `- Decision ready: **${report.validity.decisionReady ? 'yes' : 'no'}**`,
    `- Fixture coverage: ${report.fixtureCoverage.selectedFixtures.length} selected; corpus count ${report.fixtureCoverage.corpusFixtures ?? 'unknown'}`,
    `- Identity completeness: ${report.validity.identityComplete === null ? 'not configured' : report.validity.identityComplete ? 'complete' : 'incomplete'}`,
    `- Human semantic evaluation: ${report.semanticEvaluation.evaluatedRuns}/${report.semanticEvaluation.denominator}`,
    `- Marker survival: ${report.structural.markerSurvival.numerator}/${report.structural.markerSurvival.denominator}`,
    `- Reconstruction success: ${report.structural.reconstruction.denominator ? `${report.structural.reconstruction.successful}/${report.structural.reconstruction.denominator}` : 'N/A (not measured)'}`,
    `- Commit: ${report.source?.commit ?? 'unknown'}`,
    `- Browser: ${report.environment?.browser ?? 'not used'}`,
    '',
    '| Provider | Language pair | Strategy | Responses | Marker survival | Requests | Input chars | Input UTF-8 bytes | Request body bytes | Elapsed ms |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    rows || '| — | — | — | 0/0 | n/a | 0 | 0 | 0 | n/a |',
    '',
    '## Failure examples',
    '',
    ...(report.failureExamples.length
      ? report.failureExamples.map(item => `- ${item.provider} ${item.sourceLanguage}→${item.targetLanguage} / ${item.strategy} / ${item.fixture}: ${item.status}; structure=${item.structuralStatus ?? 'n/a'}${item.error ? `; ${item.error.message}` : ''}`)
      : ['- None observed in this selected run.']),
    '',
    'Provider failures and incomplete cases remain in the denominator; this report does not treat them as translation-quality failures.',
    '',
  ].join('\n');
}

export function compareReports(left, right) {
  const key = item => [item.provider, item.sourceLanguage, item.targetLanguage, item.strategy].join('/');
  const before = new Map(left.summaries.map(item => [key(item), item]));
  const after = new Map(right.summaries.map(item => [key(item), item]));
  const allKeys = new Set([...before.keys(), ...after.keys()]);
  return {
    left: { generatedAt: left.generatedAt, validity: left.validity },
    right: { generatedAt: right.generatedAt, validity: right.validity },
    comparisons: [...allKeys].sort().map(name => {
      const a = before.get(name);
      const b = after.get(name);
      return {
        key: name,
        presentInBoth: Boolean(a && b),
        leftRuns: a?.requested ?? 0,
        rightRuns: b?.requested ?? 0,
        leftSuccessful: a?.successful ?? 0,
        rightSuccessful: b?.successful ?? 0,
        leftMarkerSurvival: a?.markerSurvivalRate ?? null,
        rightMarkerSurvival: b?.markerSurvivalRate ?? null,
        leftElapsedMs: a?.elapsedMs ?? null,
        rightElapsedMs: b?.elapsedMs ?? null,
      };
    }),
  };
}
