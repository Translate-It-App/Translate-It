import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { score, validateDataset, reportVersion, fingerprint, evaluateControls } from './scoring.mjs';
import { validateBrowserIdentity, validateCapture, validateCaptureFingerprints } from './runtime.mjs';
import { validateProductionProvenance } from './provenance.mjs';
import direction from './data/direction.json' with { type: 'json' };
import safety from './data/safety.json' with { type: 'json' };
import directionControls from './data/controls.json' with { type: 'json' };
import safetyControls from './data/safety-controls.json' with { type: 'json' };
import baseline from './data/baseline-preservation.json' with { type: 'json' };
const args = process.argv.slice(2);
if (args[0] === '--') args.shift();
const [browser, capturePath, outputPath] = args;
if (!['chrome', 'firefox'].includes(browser) || !capturePath || !outputPath) {
  throw new Error('Usage: node report.mjs <chrome|firefox> <capture.json> <report.json>');
}
const results = JSON.parse(await readFile(resolve(capturePath), 'utf8'));
if (results.browser !== browser) throw new Error('Browser identity does not match the requested report.');
validateBrowserIdentity(results.browser, results.browserVersion, results.executionContext);
const provenance = results.productionProvenance;
if (!validateProductionProvenance(provenance)) {
  throw new Error('Capture production-source provenance is missing or invalid.');
}
const policyRows = directionControls.filter(row => row.category === 'policy-control');
const regressionRows = [...directionControls.filter(row => row.category !== 'policy-control'), ...safetyControls];
const structuredRows = policyRows.filter(row => row.execution === 'structured-resolver');
const ordinaryPolicyRows = policyRows.filter(row => row.execution !== 'structured-resolver');
const expectedCaptures = {
  direction, safety, regressionControls: regressionRows, policyControls: ordinaryPolicyRows,
  structuredResolverControls: structuredRows, baselinePreservation: baseline,
};
await validateCaptureFingerprints(results);
if (JSON.stringify(Object.keys(results.datasets).sort()) !== JSON.stringify(Object.keys(expectedCaptures).sort())) {
  throw new Error('Capture dataset fingerprint set is incomplete or unexpected.');
}
const validatedExecutions = new Map();
for (const [name, rows] of Object.entries(expectedCaptures)) {
  const captured = results[name];
  if (!Array.isArray(captured) || captured.length !== rows.length || captured.some((result, index) => result?.id !== rows[index].id)) {
    throw new Error(`Incomplete, duplicate, reordered or unexpected capture: ${name}`);
  }
  validateCapture(rows, captured, validatedExecutions);
  if (results.datasets?.[name] !== await fingerprint(rows)) throw new Error(`Capture dataset identity mismatch: ${name}`);
  for (let i = 0; i < rows.length; i++) {
    const scenario = rows[i], result = captured[i];
    if (result.scenarioFingerprint !== await fingerprint(scenario)) throw new Error(`Scenario identity mismatch: ${scenario.id}`);
    if (result.configurationFingerprint !== await fingerprint(results.configuration?.effective?.[scenario.id])) {
      throw new Error(`Effective configuration identity mismatch: ${scenario.id}`);
    }
    if (result.detectorEvidence?.length !== result.detectorCalls) throw new Error(`Detector evidence mismatch: ${scenario.id}`);
  }
}
const evidenceById = new Map(Object.keys(expectedCaptures).flatMap(name => results[name])
  .filter(result => !result.reusedFrom)
  .map(result => [result.id, { evidence: result.detectorEvidence ?? [], errors: result.detectorErrors ?? 0 }]));
const controls = {
  directionRegression: evaluateControls(regressionRows.filter(row => row.corpus !== 'safety'),
    results.regressionControls.filter(result => regressionRows.find(row => row.id === result.id)?.corpus !== 'safety'),
    { detector:true, evidenceById }),
  safetyRegression: evaluateControls(safetyControls, results.regressionControls.filter(result => safetyControls.some(row => row.id === result.id))),
  policy: evaluateControls(ordinaryPolicyRows, results.policyControls),
  structuredResolver: evaluateControls(structuredRows, results.structuredResolverControls),
  baselinePreservation: evaluateControls(baseline, results.baselinePreservation),
};
const corpora = {};
for (const [name, rows] of Object.entries({ direction, safety })) {
  validateDataset(rows);
  const capture = results[name];
  if (!Array.isArray(capture)) throw new Error(`Missing ${name} capture`);
  const scored = score(rows, capture, { evidenceById });
  const breakdown = {};
  for (const field of ['split', 'requestedTarget', 'scriptRelation', 'lengthBand', 'category']) {
    const groups = new Map();
    for (const row of rows) {
      const key = row[field] ?? 'unspecified';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    breakdown[field] = Object.fromEntries([...groups].map(([key, subset]) => [
      key, score(subset, capture.filter(result => subset.some(row => row.id === result.id)), { evidenceById }),
    ]));
  }
  const identity = new Map(rows.map(row => [row.id, row]));
  const outcomes = scored.outcomes.map(row => ({ ...row, expectedDirection: identity.get(row.id)?.expectedDirection }));
  const durations = capture.flatMap(row => row.detectorMs ?? []).filter(Number.isFinite).sort((a,b)=>a-b);
  const wall = capture.map(row => row.wallMs).filter(Number.isFinite).sort((a,b)=>a-b);
  const summary = values => values.length ? { median: values[Math.floor((values.length-1)*.5)],
    p95: values[Math.ceil(values.length*.95)-1], max: values.at(-1) } : null;
  corpora[name] = { ...scored, outcomes, breakdown, detectionCalls: capture.reduce((n,row)=>n+(row.detectorCalls??0),0),
    uniqueExecutions: capture.filter(row => !row.reusedFrom).length,
    aliases: capture.filter(row => Boolean(row.reusedFrom)).length,
    nativeDetectionLatencyMs: summary(durations), coordinatorWallLatencyMs: summary(wall) };
}
const report = { format: 'translate-it-bilingual-direction-report', version: reportVersion,
  browser: { name: browser, version: results.browserVersion }, executionContext: results.executionContext,
  datasetVersion: 'dominance-v1-migrated.2', datasetFingerprint: results.datasetFingerprint,
  configurationFingerprint: results.configurationFingerprint,
  corpusMetadata: Object.fromEntries(await Promise.all(Object.entries(expectedCaptures)
    .map(async ([name, rows]) => [name, await fingerprint(rows)]))),
  effectiveSettings: results.configuration,
  productionInputFingerprint: provenance.productionInputFingerprint,
  productionInputs: provenance.productionInputs,
  captureIntegrity: { detectorCallsObserved: results.detectorCallsObserved, detectorErrors: results.detectorErrors,
    datasetsVerified: Object.keys(expectedCaptures).length },
  sourceRevision: provenance.revision,
  dirty: provenance.dirty, dirtySourceFiles: provenance.dirtySourceFiles,
  corpora, controls };
const allCaptures = Object.keys(expectedCaptures).flatMap(name => results[name]);
const uniqueExecutions = allCaptures.filter(row => !row.reusedFrom).length;
const aliases = allCaptures.filter(row => Boolean(row.reusedFrom)).length;
const traceRanges = allCaptures.filter(row => !row.reusedFrom && row.detectorCalls > 0)
  .map(row => [row.detectorCallStart, row.detectorCallEnd]).sort((a,b)=>a[0]-b[0]);
let traceOffset = 0;
for (const [start, end] of traceRanges) {
  if (start !== traceOffset || end < start) throw new Error('Detector trace ranges overlap or have gaps.');
  traceOffset = end;
}
if (!results.detectorCallsObserved || !results.configuration
  || results.executionAccounting?.uniqueExecutions !== uniqueExecutions
  || results.executionAccounting?.aliases !== aliases
  || results.detectorCallsObserved !== allCaptures.reduce((n,row)=>n+(row.detectorCalls??0),0)
  || traceOffset !== results.detectorCallsObserved
  || results.detectorErrors !== allCaptures.reduce((n,row)=>n+(row.detectorErrors??0),0)) {
  throw new Error('Capture lacks detector/configuration evidence or consistent execution accounting.');
}
report.executionAccounting = { uniqueExecutions, aliases };
const file = resolve(outputPath); await mkdir(dirname(file), { recursive: true });
await writeFile(file, `${JSON.stringify(report,null,2)}\n`);
const controlMarkdown = Object.entries(controls).map(([name, control]) =>
  `### ${name}: ${control.passed}/${control.total} passed, ${control.failed} failed` +
  (control.detector ? `; direction ${control.direction.passed}/${control.direction.total} passed (${control.direction.failed} failed); ` +
    `detector ${control.detector.passed}/${control.detector.total} scored (${control.detector.failed} failed, ${control.detector.unscored} unscored)` : '') + '\n\n' +
  (control.outcomes.filter(outcome => !outcome.passed).map(outcome =>
    `- \`${outcome.id}\`: ${outcome.reason}; expected ${JSON.stringify(outcome.expected)}, actual ${JSON.stringify(outcome.actual)}`
  ).join('\n') || 'No failures.') +
  (control.outcomes.filter(outcome => outcome.expected?.detectorLanguage === null)
    .map(outcome => `\n- \`${outcome.id}\` detector observation (unscored): ${JSON.stringify(outcome.actual.detectorObservation)}`).join('') || '') +
  '\n').join('\n');
await writeFile(file.replace(/\.json$/u,'.md'), `# Bilingual direction benchmark — ${browser}\n\n` +
  Object.entries(corpora).map(([name, result]) => `## ${name}\n\n`+
    `Correct reversals: ${result.counts.correctReversals}; incorrect reversals: ${result.counts.incorrectReversals}; `+
    `correct forward: ${result.counts.correctForward}; missed reversals: ${result.counts.missedReversals}; `+
    `ambiguous reversals: ${result.counts.ambiguousReversals}; other pairs: ${result.counts.otherPairs}; invalid: ${result.counts.invalid}.\n\n`+
    `Accuracy: ${result.accuracy ?? 'unavailable'}; precision: ${result.precision ?? 'unavailable'}; recall: ${result.recall ?? 'unavailable'}; `+
    `unique executions: ${result.uniqueExecutions}; aliases excluded: ${result.aliases}; `+
     `native detection calls: ${result.detectionCalls}; native median/P95/max: ${JSON.stringify(result.nativeDetectionLatencyMs)}; `+
     `coordinator median/P95/max: ${JSON.stringify(result.coordinatorWallLatencyMs)}.\n`).join('\n') +
  `## Control expectations\n\n${controlMarkdown}`);
console.log(file);
