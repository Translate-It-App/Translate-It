import { readFileSync } from 'node:fs';
import { dataset } from './dataset.mjs';
import { overlaps, structure } from './structure.mjs';

const rows = dataset.map(row => ({ ...row, ...structure(row) }));
const fresh = rows.filter(row => row.split !== 'regression-control');
const lines = ['# Bilingual safety 1.0.0 — static review', '',
  'Rows include target variants. Coverage tables exclude known controls except in the split table.',
  'Same-script = all letters in the target family; mixed = some but not all; other only = no target letters.',
  'Spans are contiguous runs of non-target-script letters, not foreign phrases. Shares count letters, not meaning.',
  'These are structural counts only. No browser, reliability, language match, baseline miss or recovery eligibility was measured.', ''];
function table(columns, records) {
  const line = cells => `| ${cells.map(value => String(value).replaceAll('|', '\\|')).join(' | ')} |`;
  lines.push(line(columns), line(columns.map(() => '---')), ...records.map(line), '');
}
function counts(group) {
  return [group.length, ...['FORWARD', 'AMBIGUOUS', 'REVERSE'].map(d => group.filter(r => r.expectedDirection === d).length)];
}
const columns = ['Rows', 'FORWARD', 'AMBIGUOUS', 'REVERSE'];
table(['Cohort', ...columns], [
  ['New (including twins)', ...counts(fresh)],
  ['Supplied controls', ...counts(rows.filter(row => row.split === 'regression-control'))],
  ['All', ...counts(rows)],
]);
lines.push(`Distinct new texts: ${new Set(fresh.map(row => row.text)).size}.`, '');
for (const key of ['split', 'topicFamily', 'requestedTarget', 'category', 'scriptRelation', 'shareBand', 'spanBand', 'lengthBand', 'languages']) {
  const groups = new Map();
  for (const row of key === 'split' ? rows : fresh) {
    const value = key === 'languages' ? [...row.languages].sort().join(' + ') : row[key];
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(row);
  }
  table([key, ...columns], [...groups.keys()].sort().map(name => [name, ...counts(groups.get(name))]));
}
const thresholds = [];
for (const split of ['development', 'heldout', 'both']) {
  const subset = split === 'both' ? fresh : fresh.filter(row => row.split === split);
  for (const cutoff of [0.75, 0.85, 0.93]) {
    const eligible = subset.filter(row => row.share >= cutoff);
    thresholds.push([split, `≥${cutoff}`, ...counts(eligible)]);
    if (cutoff !== 0.93) thresholds.push([split, `≥${cutoff}, ≤3 spans`, ...counts(eligible.filter(r => r.spans <= 3))]);
    thresholds.push([split, `≥${cutoff}, mixed-script`, ...counts(eligible.filter(r => r.scriptRelation === 'mixed-script'))]);
  }
}
table(['Split', 'Structural subset (overlapping)', ...columns], thresholds);
table(['Count outside target family', ...columns], ['0', '1', '2', '3', '4+'].map(band =>
  [`${band} spans, ≥0.75 share`, ...counts(fresh.filter(row => row.spanBand === band && row.share >= 0.75))]));

lines.push('## Historical text matches', '', 'NFKC, lowercase, letters and digits only. Includes intentional regression controls.', '');
const matches = [];
const base = new URL('../../../dist/dev/bilingual-direction-benchmark/reports/', import.meta.url);
for (const version of ['2.0.0', '3.0.0', '4.0.0', '4.1.0']) {
  const directory = version === '4.1.0' ? '' : `historical-v${version}/`;
  for (const browser of ['chrome', 'firefox']) {
    const report = JSON.parse(readFileSync(new URL(`${directory}${browser}.json`, base), 'utf8'));
    if (report.dataset.version !== version || report.rows.length !== report.dataset.total) throw new Error(`Bad ${version} ${browser} archive`);
    const hits = overlaps(rows, report.rows);
    const exact = hits.filter(hit => report.rows.some(row => row.text === hit.text));
    matches.push([version, browser, exact.length, hits.length, hits.map(hit => hit.id).join(', ') || '—']);
    if (hits.some(hit => hit.split !== 'regression-control')) throw new Error(`Unexpected overlap: ${hits.map(hit => hit.id)}`);
  }
}
table(['Version', 'Browser', 'Exact', 'Normalized incl. exact', 'IDs'], matches);
for (const [heading, subset] of [
  ['All Persian targets', rows.filter(row => row.requestedTarget === 'fa')],
  ['Other targets', rows.filter(row => row.requestedTarget !== 'fa')],
]) {
  lines.push(`## ${heading} (${subset.length})`, '');
  table(['ID', 'Split', 'Target', 'Reverse to', 'Label', 'Dominant', 'Share', 'Spans', 'Text', 'Rationale'],
    subset.map(r => [r.id, r.split, r.requestedTarget, r.reverseDestination, r.expectedDirection,
      r.dominantLanguage ?? '—', `${(100 * r.share).toFixed(1)}%`, r.spans, r.text, r.labelRationale]));
}
console.log(lines.join('\n'));
