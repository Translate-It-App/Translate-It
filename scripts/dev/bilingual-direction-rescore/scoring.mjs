import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dataset, datasetMetadata, datasetVersion } from '../bilingual-direction-benchmark/dataset.mjs';
import { authoredScenarioPairs, authoredAmbiguousScenarios } from '../bilingual-direction-benchmark/authored-scenarios.mjs';
import {
  CANDIDATE_CONFIGS, INCREMENTAL_CANDIDATE_CONFIGS, candidateIds, incrementalCandidateIds, scoreCandidate,
} from '../bilingual-direction-benchmark/candidates.mjs';

export const ids = ['baseline', ...candidateIds, ...incrementalCandidateIds];
export const reviewed = dataset.filter(row => ['development', 'heldout', 'regression-control'].includes(row.split));
export const fingerprints = {
  dataset: 'b9aa9c54e2c2a8e30e36ce71faf4cd3e6dade4828b773b6722c86e822ab0c0bd',
  candidateConfiguration: '79a875b5e9935958f589ef3ac6679c5db97161dd8da2d6f0b20626c71effbe7c',
  candidateImplementation: '6d6098c528d81479e2dbc2f418842dba54210a14bf6ae0dd096283be6baec25b',
};
export const overlayHash = '933d1a3b88bd5179db306e5002b8ce63bbe8598d55539459a6cbc94d7c9cb03d';
export const reportHashes = {
  chrome: '30d014cb388b57a14dd314e1a59389db6ea68c995f614adcac015f41a0302e46',
  firefox: '8ed98cfb3314ec793b392ecfbb10564741bec1cc7be0f437f00c7c343e701a14',
};

export function verifyHash(name, text, expected) {
  if (createHash('sha256').update(text).digest('hex') !== expected) throw new Error(`SHA-256 mismatch: ${name}`);
}

// Mirror the frozen build's serialization without importing its side-effecting build entrypoint.
export function verifySources() {
  const inputs = {
    dataset: { datasetVersion, datasetMetadata, dataset, authoredScenarioPairs, authoredAmbiguousScenarios },
    candidateConfiguration: { CANDIDATE_CONFIGS, INCREMENTAL_CANDIDATE_CONFIGS },
    candidateImplementation: ['candidates.mjs', 'page.js'].map(file => ({
      path: `scripts/dev/bilingual-direction-benchmark/${file}`,
      content: readFileSync(new URL(`../bilingual-direction-benchmark/${file}`, import.meta.url), 'utf8'),
    })),
  };
  for (const [key, value] of Object.entries(inputs)) {
    const canonical = JSON.stringify(value, (_, item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      return Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]]));
    });
    verifyHash(key, canonical, fingerprints[key]);
  }
}

function indexRows(rows, expected, name) {
  const index = new Map(rows.map(row => [row.id, row]));
  if (rows.length !== expected.length || index.size !== rows.length || expected.some(row => !index.has(row.id))) {
    throw new Error(`Missing, duplicate or unexpected ${name} ID`);
  }
  return index;
}

export function validateOverlay(rows) {
  const labels = indexRows(rows, reviewed, 'overlay');
  for (const row of reviewed) {
    const { original, revised, dominantLanguage, rationale, uncertainty } = labels.get(row.id);
    const direction = dominantLanguage === null ? 'AMBIGUOUS'
      : dominantLanguage === row.requestedTarget ? 'REVERSE' : 'FORWARD';
    if (original !== row.expectedDirection || revised !== direction || !rationale?.trim()
        || (dominantLanguage !== null && !dominantLanguage?.trim())
        || (uncertainty !== null && !uncertainty?.trim()) || (!dominantLanguage && !uncertainty)) {
      throw new Error(`Invalid reassessment: ${row.id}`);
    }
  }
  return labels;
}

export function readOverlay() {
  const text = readFileSync(new URL('./dominance-v1.jsonl', import.meta.url), 'utf8');
  verifyHash('dominance-v1', text, overlayHash);
  return validateOverlay(text.trim().split('\n').map(line => JSON.parse(line)));
}

export function validateReport(report, browser) {
  for (const [key, hash] of Object.entries(fingerprints)) {
    if (report.fingerprints[key]?.sha256 !== hash) throw new Error(`Invalid ${browser} ${key} fingerprint`);
  }
  if (report.browser.name !== browser || report.dataset.version !== datasetVersion
      || report.dataset.total !== dataset.length) throw new Error(`Wrong ${browser} report`);
  const full = indexRows(report.rows, dataset, browser);
  const recovery = indexRows(report.incrementalRecovery.rows, dataset, `${browser} recovery`);
  for (const scenario of dataset) {
    const row = full.get(scenario.id);
    const copy = recovery.get(scenario.id);
    for (const key of ['text', 'requestedSource', 'requestedTarget', 'reverseDestination', 'split', 'expectedDirection']) {
      if (row[key] !== scenario[key]) throw new Error(`${browser} ${row.id}: mismatched ${key}`);
    }
    if (Object.keys(row.decisions).length !== ids.length || row.baselineDecision !== row.decisions.baseline?.decision
        || copy.baselineDecision !== row.baselineDecision || copy.expectedDirection !== row.expectedDirection
        || copy.split !== row.split) throw new Error(`${browser} ${row.id}: inconsistent decisions`);
    for (const id of ids) {
      const decision = row.decisions[id]?.decision;
      if (!['REVERSE', 'FORWARD'].includes(decision)
          || (incrementalCandidateIds.includes(id) && decision !== copy.decisions[id]?.decision)) {
        throw new Error(`${browser} ${row.id}: invalid decision for ${id}`);
      }
    }
  }
  return full;
}

export function metrics(rows, id) {
  const score = scoreCandidate(rows, id);
  const definitive = score.expectedReverseCount + score.expectedForwardCount;
  return {
    correctReversals: score.correctReversals, incorrectReversals: score.incorrectReversals,
    correctForwards: score.correctForwards, missedReversals: score.missedReversals,
    ...score.changesVsBaseline, ambiguousReversals: score.ambiguousReversalCount,
    precision: score.precision ?? 'N/A', recall: score.recall ?? 'N/A',
    accuracy: definitive ? score.correct / definitive : 'N/A',
  };
}
