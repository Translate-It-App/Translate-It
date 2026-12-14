import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { analyze, markdown } from './analysis.mjs';
import { dataset } from './dataset.mjs';
import { inputFor } from './inputs.mjs';
import { manifest, output } from './freeze.mjs';
import { structure } from './structure.mjs';
import { validateReport } from './integrity.mjs';

const frozen = manifest();
const sha256 = text => createHash('sha256').update(text).digest('hex');
const sourceInputs = dataset.map(inputFor);
const reports = Object.fromEntries(['chrome', 'firefox'].map(browser => {
  const path = `${output}/reports/${browser}.json`;
  const source = readFileSync(path, 'utf8');
  return [browser, { path, hash: sha256(source), report: JSON.parse(source) }];
}));

for (const [browser, { report }] of Object.entries(reports)) {
  validateReport(report, browser, { dataset, inputs: sourceInputs, fingerprints: frozen.fingerprints, policies: frozen.policies });
}
if (JSON.stringify(reports.chrome.report.effectiveSettings) !== JSON.stringify(reports.firefox.report.effectiveSettings)) {
  throw new Error('Chrome and Firefox effective settings differ');
}

function normalize(browser) {
  const report = reports[browser].report;
  return dataset.map((scenario, index) => {
    const row = report.rows[index];
    const shaped = structure(scenario);
    const evidence = row.decisions['target-script-0.75'].evidence;
    const spans = evidence.targetScriptForeignSpanCount;
    const isCjk = ['ja', 'ko', 'zh-cn'].includes(scenario.requestedTarget);
    const baseline = row.decisions.baseline;
    const recoveryDecision = row.decisions['recovery-no-foreign-spans'];
    return {
      ...scenario, ...shaped, spans, share: evidence.targetScriptCharacterShare,
      lengthBand: scenario.text.length <= (isCjk ? 55 : 75) ? 'short'
        : scenario.text.length <= (isCjk ? 115 : 150) ? 'medium' : 'long',
      detection: row.detection, native: row.native, mixedLanguageEvidence: row.mixedLanguageEvidence,
      primaryMatchesTarget: row.primaryMatchesTarget, baselineDecision: row.baselineDecision,
      decisions: row.decisions,
      runtime: {
        primaryCalls: row.primary.calls.length,
        additionalCalls: (row.secondary?.calls?.length ?? 0) + row.segments.reduce((sum, segment) => sum + segment.calls.length, 0),
        extraDetectionMs: (row.secondary?.calls ?? []).reduce((sum, call) => sum + call.ms, 0)
          + row.segments.reduce((sum, segment) => sum + segment.calls.reduce((s, call) => s + call.ms, 0), 0),
        measuredBaselineMs: row.measured.baselineMs,
        measuredReplacementComputationMs: row.measured.replacementMs,
        measuredRecoveryComputationMs: row.measured.recoveryMs,
        baselineReason: baseline.reason, recoveryReason: recoveryDecision.reason,
      },
    };
  });
}

const outputReports = Object.fromEntries(Object.entries(reports).map(([browser, { report, hash }]) => {
  const rows = normalize(browser);
  const analysis = analyze(rows);
  const detectorLatency = rows.filter(row => row.runtime.additionalCalls > 0).map(row => row.runtime.extraDetectionMs).sort((a, b) => a - b);
  const percentile = fraction => detectorLatency.length ? detectorLatency[Math.max(0, Math.ceil(fraction * detectorLatency.length) - 1)] : null;
  const browserVersion = report.browser.browserVersion
    ?? report.browser.userAgent.match(/(?:Chrome|Firefox)\/([\d.]+)/u)?.[1] ?? 'unknown';
  const performance = {
    sharedActualPrimaryCalls: rows.reduce((sum, row) => sum + row.runtime.primaryCalls, 0),
    actualAdditionalCallsAttributedToRecovery: rows.reduce((sum, row) => sum + row.runtime.additionalCalls, 0),
    rowsWithActualAdditionalDetection: detectorLatency.length,
    measuredAdditionalNativeLatencyMs: { median: percentile(0.5), p95: percentile(0.95), worst: detectorLatency.at(-1) ?? null },
    measuredReplacementComputationMs: rows.map(row => row.runtime.measuredReplacementComputationMs),
    measuredRecoveryComputationMs: rows.map(row => row.runtime.measuredRecoveryComputationMs),
    note: 'Native API calls and per-call durations are observed. Browser-wrapper detection/service and candidate computation times are measured separately. Primary detection is shared. Secondary/segment results are requested by the recovery evidence collector before candidate rejection and are charged to that attempted recovery path; no modeled call counts are used.',
  };
  const browserEvidence = { ...report.browser, browserVersion };
  const document = `${markdown(analysis)}\n\n## Runtime and provenance\n\n- Browser: ${browserEvidence.browserVersion}; revision: ${report.revision}.\n- Dataset SHA-256: ${report.fingerprints.dataset}; raw report SHA-256: ${hash}.\n- Native API: ${report.browser.nativeDetectionApi}; actual extension page: ${report.browser.actualExtensionContext}.\n- Effective preferences: \`${JSON.stringify(report.effectiveSettings.LANGUAGE_DETECTION_PREFERENCES)}\`.\n- Performance distinguishes observed native calls from measured policy computation; see JSON.\n- Safety rows are synthetic judgments. Regression controls are not fresh validation. Zero errors do not establish safety.\n`;
  return [browser, {
    report, rows, analysis, performance,
    artifact: { browser: browserEvidence, revision: report.revision, fingerprints: report.fingerprints,
      rawReportSha256: hash, effectiveSettings: report.effectiveSettings, performance, analysis },
    document,
  }];
}));
mkdirSync(`${output}/reports`, { recursive: true });
for (const [browser, item] of Object.entries(outputReports)) {
  writeFileSync(`${output}/reports/${browser}-analysis.json`, `${JSON.stringify(item.artifact, null, 2)}\n`);
  writeFileSync(`${output}/reports/${browser}-analysis.md`, item.document);
}
const crossPhase = {
  phase1: { chromeRecovered: 88, firefoxRecovered: 87, source: 'dominance-v1 offline rescoring; not combined with this safety corpus' },
  phase2b: Object.fromEntries(Object.entries(outputReports).map(([browser, value]) => [browser, value.analysis.overall])),
  statement: 'Different datasets, labels and denominators. Do not combine accuracy percentages.',
};
writeFileSync(`${output}/reports/cross-phase.json`, `${JSON.stringify(crossPhase, null, 2)}\n`);
console.log(JSON.stringify(Object.fromEntries(Object.entries(outputReports).map(([browser, value]) => [
  browser, { fingerprint: value.report.fingerprints.dataset, rows: value.rows.length, overall: value.analysis.overall,
    funnels: value.analysis.funnels.fresh, performance: value.performance },
])), null, 2));
