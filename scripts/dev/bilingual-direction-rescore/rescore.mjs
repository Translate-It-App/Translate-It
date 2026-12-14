import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dataset } from '../bilingual-direction-benchmark/dataset.mjs';
import {
  fingerprints, ids, metrics, overlayHash, readOverlay, reportHashes, validateReport, verifyHash, verifySources,
} from './scoring.mjs';

const root = new URL('../../../dist/dev/bilingual-direction-benchmark/', import.meta.url);
const output = new URL('dominance-v1/', root);
const corroborated = 'recovery-corroborated';
const reverse = (row, id) => row.decisions[id].decision === 'REVERSE';
const percentage = value => value === 'N/A' ? value : `${(100 * value).toFixed(2)}%`;

function summarize(rows) {
  const count = label => rows.filter(row => row.expectedDirection === label).length;
  return {
    reverse: count('REVERSE'), forward: count('FORWARD'), ambiguous: count('AMBIGUOUS'),
    scores: Object.fromEntries(ids.map(id => [id, metrics(rows, id)])),
  };
}

function analyze(browser, labels) {
  const raw = readFileSync(new URL(`reports/${browser}.json`, root), 'utf8');
  verifyHash(browser, raw, reportHashes[browser]);
  const report = JSON.parse(raw);
  const recorded = validateReport(report, browser);
  const rows = dataset.map(scenario => {
    const { decisions, baselineDecision } = recorded.get(scenario.id);
    const label = labels.get(scenario.id);
    return {
      ...scenario, decisions, baselineDecision, original: scenario.expectedDirection,
      expectedDirection: label?.revised ?? scenario.expectedDirection,
      rationale: label?.rationale ?? scenario.labelRationale,
      spans: decisions[corroborated].evidence?.targetScriptForeignSpanCount,
    };
  });
  const dedicated = rows.filter(row => ['development', 'heldout'].includes(row.split));
  const groups = Object.fromEntries([...new Set(rows.map(row => row.split))]
    .map(split => [split, rows.filter(row => row.split === split)]));
  const persianControls = groups['regression-control'].filter(row => labels.get(row.id).dominantLanguage === 'fa');
  Object.assign(groups, {
    dedicated,
    'same-script': dedicated.filter(row => row.scriptRelation === 'same-script'),
    'cross-script': dedicated.filter(row => row.scriptRelation === 'mixed-script'),
    'Persian interactive': dedicated.filter(row => row.requestedTarget === 'fa'),
    'Persian regressions': persianControls,
    'single-span matched pairs': dedicated.filter(row => row.scenarioKey?.startsWith('single-span-')),
    'one recorded foreign span': dedicated.filter(row => row.spans === 1),
  });
  const summary = {};
  const lines = [
    `# ${browser} ${report.browser.browserVersion} — 4.1.0 / dominance-v1`,
    `Overlay SHA-256: ${overlayHash}`, `Recorded report SHA-256: ${reportHashes[browser]}`, '',
    'Original and revised labels score identical recorded decisions. Controls retain their separate cohorts.',
    'Dedicated = development + heldout. Script, Persian and span subsets overlap and are not extra observations.',
    'Span count is recorded target-script foreign spans, not language identity. Matched pairs include multi-span counterparts.',
    'R/F/A = expected reversals / forwards / ambiguous. Ambiguous rows count only in A reversed.',
    'Precision = TP/(TP+FP); recall = TP/R; accuracy = (TP+TN)/(R+F). N/A = undefined.',
    'Recovered, new FP and lost TP are relative to baseline under the same labels.',
    '**Sparse negatives:** policy blocks are not language mismatches. Zero errors do not establish safety. Heldout was previously inspected.', '',
  ];
  function table(header, data) {
    const line = cells => `| ${cells.map(cell => String(cell).replaceAll('|', '\\|')).join(' | ')} |`;
    lines.push(line(header), line(header.map(() => '---')), ...data.map(line), '');
  }
  const directions = ['REVERSE', 'FORWARD', 'AMBIGUOUS'];
  lines.push('## Label transitions (including unchanged controls)', '');
  table(['Original → revised', ...directions], directions.map(from => [from, ...directions.map(to =>
    rows.filter(row => row.original === from && row.expectedDirection === to).length)]));
  for (const [name, subset] of Object.entries(groups)) {
    const original = summarize(subset.map(row => ({ ...row, expectedDirection: row.original })));
    const revised = summarize(subset);
    summary[name] = { original, revised };
    lines.push(`## ${name}`, '');
    for (const [version, result] of Object.entries(summary[name])) {
      const { reverse: r, forward: f, ambiguous: a, scores } = result;
      lines.push(`### ${version}: R/F/A ${r}/${f}/${a}; definitive ${r + f}`, '');
      table(['Policy', 'TP', 'FP', 'TN', 'FN', 'Recovered', 'New FP', 'Lost TP', 'Precision', 'Recall', 'Accuracy', 'A reversed'],
        ids.map(id => {
          const s = scores[id];
          return [id, s.correctReversals, s.incorrectReversals, s.correctForwards, s.missedReversals,
            s.newCorrect, s.newlyIncorrect, s.lostCorrect, percentage(s.precision), percentage(s.recall),
            percentage(s.accuracy), s.ambiguousReversals];
        }));
    }
  }
  const previous = groups.heldout.filter(row => row.original === 'FORWARD'
    && !reverse(row, 'baseline') && reverse(row, corroborated));
  if (previous.length !== (browser === 'chrome' ? 12 : 13)) throw new Error(`Unexpected ${browser} prior errors`);
  lines.push(`## Previously new heldout errors — ${corroborated} (${previous.length})`, '');
  table(['ID', 'Original', 'Revised', 'Decision', 'Still error?', 'Rationale'],
    previous.map(row => [row.id, row.original, row.expectedDirection, row.decisions[corroborated].decision,
      { REVERSE: 'No', AMBIGUOUS: 'Unscored', FORWARD: 'Yes' }[row.expectedDirection], row.rationale]));
  const errors = rows.filter(row => row.expectedDirection === 'FORWARD' && ids.some(id => reverse(row, id)));
  lines.push(`## Remaining incorrect reversals (all cohorts): ${errors.length} distinct rows`, '');
  if (errors.length) {
    table(['ID', 'Split', 'Policies reversing', 'Rationale'], errors.map(row =>
      [row.id, row.split, ids.filter(id => reverse(row, id)).join(', '), row.rationale]));
  }
  lines.push('## Individual decisions — all dedicated and regression rows', '',
    'R = REVERSE; F = FORWARD. Dash = no span evidence.', '');
  table(['ID', 'Split', 'Original', 'Revised', 'Spans', ...ids, 'Text'],
    [...dedicated, ...groups['regression-control']].map(row => [
      row.id, row.split, row.original, row.expectedDirection, row.spans ?? '-',
      ...ids.map(id => row.decisions[id].decision[0]), row.text,
    ]));
  return {
    markdown: lines.join('\n'),
    data: { browser: report.browser.name, version: report.browser.browserVersion, fingerprints,
      overlayHash, reportHash: reportHashes[browser], summary },
  };
}

verifySources();
const labels = readOverlay();
const results = Object.keys(reportHashes).map(browser => analyze(browser, labels));
mkdirSync(output, { recursive: true });
for (const { markdown, data } of results) {
  writeFileSync(new URL(`${data.browser}.md`, output), markdown);
  writeFileSync(new URL(`${data.browser}.json`, output), `${JSON.stringify(data, null, 2)}\n`);
  console.log(`${data.browser}: verified and rescored ${dataset.length} rows × ${ids.length} policies in ${output.pathname}`);
}
