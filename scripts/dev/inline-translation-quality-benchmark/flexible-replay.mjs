import { createStrategyInput, parseStrategyOutput } from './strategies.mjs';
import { inspectPairedOutput, validateMarkedTopology } from './reconstruction.mjs';
import { applyFlexiblePolicy, restoreFlexible } from './flexible-reconstruction.mjs';
import { evaluateReplayEntry } from './replay.mjs';

function freshTarget(run, fixture, document) {
  const host = document.createElement('main');
  host.innerHTML = fixture.html;
  const root = host.querySelector(fixture.targetSelector);
  document.body.append(host);
  const input = createStrategyInput(run.strategy, host, root);
  return { host, root, input };
}

function snapshot(root) {
  return {
    html: root.innerHTML,
    texts: textNodes(root).map(node => [node, node.nodeValue]),
    elements: [...root.querySelectorAll('*')].map(node => [node, [...node.attributes].map(({ name, value }) => [name, value])]),
  };
}
function textNodes(root) {
  const result = [];
  const walk = node => [...node.childNodes].forEach(child => child.nodeType === 3 ? result.push(child) : child.nodeType === 1 && walk(child));
  walk(root);
  return result;
}
function exact(root, before) {
  return root.innerHTML === before.html && before.texts.every(([node, value]) => node.nodeValue === value)
    && [...root.querySelectorAll('*')].length === before.elements.length
    && before.elements.every(([node, attrs], i) => root.querySelectorAll('*')[i] === node
      && JSON.stringify([...node.attributes].map(({ name, value }) => [name, value])) === JSON.stringify(attrs));
}

export function evaluateFlexibleReplay(run, fixture, document, mode, { signal } = {}) {
  if (!fixture || !['D', 'E', 'F'].includes(run.strategy)) return { status: 'unsupported' };
  const { host, root, input } = freshTarget(run, fixture, document);
  if (input.input !== run.input) { host.remove(); return { status: 'excluded-input-mismatch' }; }
  if (run.status !== 'complete' || !Array.isArray(run.output) || !run.output.length) {
    host.remove();
    return { status: 'excluded-missing-output' };
  }
  const output = run.output.join('');
  const validation = parseStrategyOutput(input, output);
  const marker = run.strategy === 'D' ? { valid: validation.markerValid } : inspectPairedOutput(output, input.markers, input.nonce, run.strategy === 'F' ? 'placeholder' : 'paired',
    run.strategy === 'F' ? input.literalMarkup : []);
  const structural = run.strategy === 'D' ? validation : validation.expectedTopology ? validation : validateMarkedTopology({
    validation: { ...marker, protectedSlots: input.protectedSlots, decodeEntities: run.strategy === 'E' },
    output, root, protectedSlots: input.protectedSlots,
  });
  const protectedNodes = [...root.querySelectorAll('code,[translate="no"]')].map(node => ({ node, original: node.textContent }));
  const targets = textNodes(root).map(node => ({ node, original: node.nodeValue }));
  const before = snapshot(root);
  const result = applyFlexiblePolicy({
    mode, validation: { ...structural, markerValid: marker.valid }, root, targets, protectedNodes, signal,
  });
  const exactDuring = result.applied && before.texts.every(([node]) => node.isConnected)
    && before.elements.every(([node, attrs], i) => root.querySelectorAll('*')[i] === node
      && JSON.stringify([...node.attributes].map(({ name, value }) => [name, value])) === JSON.stringify(attrs));
  const protectedPreserved = protectedNodes.every(({ node, original }) => node.textContent === original);
  const restored = result.applied ? restoreFlexible(result).restored : false;
  const exactRestoration = result.applied && restored && exact(root, before);
  const domUnchanged = !result.applied && exact(root, before);
  host.remove();
  const safeRecovery = result.applied && exactRestoration && exactDuring && protectedPreserved;
  return {
    status: safeRecovery ? 'structural-recovery' : result.applied ? 'rejected-safety-or-restoration-failure' : `rejected-${result.reason}`,
    applied: result.applied,
    identityAttributesPreserved: exactDuring,
    protectedPreserved,
    mapping: result.mapping?.map(entry => entry.value),
    insertionsRequired: result.inserted?.length ?? 0,
    domUnchanged,
    restoration: result.applied ? (exactRestoration ? 'exact' : 'failed') : 'not-applied',
    semanticStatus: 'manual-review-not-measured',
  };
}

export function replayFlexibleRecord(run, fixture, document) {
  const r0 = evaluateReplayEntry(run, fixture, document);
  return {
    provider: run.provider,
    pair: `${run.sourceLanguage}:${run.targetLanguage}`,
    fixture: run.fixture,
    fixtureClass: fixture?.languageClass ?? run.fixtureCategory ?? 'unknown',
    presentation: fixture?.structural?.tags?.length ? 'formatted' : 'plain',
    strategy: run.strategy,
    input: run.input,
    output: run.output.join(''),
    R0: r0.reconstruction ?? r0.status,
    R1: evaluateFlexibleReplay(run, fixture, document, 'R1'),
    R2: evaluateFlexibleReplay(run, fixture, document, 'R2'),
  };
}

export function runFlexibleReplay(records, excludedRuns, fixtures, document) {
  const isExcluded = run => excludedRuns.some(excluded => [
    'artifact', 'provider', 'sourceLanguage', 'targetLanguage', 'strategy', 'fixture', 'repeat',
  ].every(field => excluded[field] === undefined || excluded[field] === run[field]));
  const fixtureById = new Map(fixtures.map(fixture => [fixture.id, fixture]));
  const rows = [];
  const excludedCounts = { duplicate: 0, inputMismatch: 0, missingOutput: 0, unsupportedFixture: 0, unsupportedStrategy: 0 };
  for (const run of records) {
    if (isExcluded(run)) {
      excludedCounts.duplicate++;
      continue;
    }
    if (!['D', 'E', 'F'].includes(run.strategy)) { excludedCounts.unsupportedStrategy++; continue; }
    const fixture = fixtureById.get(run.fixture);
    if (!fixture) { excludedCounts.unsupportedFixture++; continue; }
    const host = document.createElement('main');
    host.innerHTML = fixture.html;
    const root = host.querySelector(fixture.targetSelector);
    const input = createStrategyInput(run.strategy, host, root);
    host.remove();
    if (input.input !== run.input) { excludedCounts.inputMismatch++; continue; }
    if (run.status !== 'complete' || !Array.isArray(run.output) || !run.output.length) {
      excludedCounts.missingOutput++;
      continue;
    }
    rows.push(replayFlexibleRecord(run, fixture, document));
  }
  const axes = ['provider', 'strategy', 'pair', 'fixtureClass', 'presentation'];
  const summarize = selector => {
    const groups = new Map();
    for (const row of rows) {
      const key = selector(row);
      const item = groups.get(key) ?? { key, records: 0, R0: {}, R1: {}, R2: {}, policyMetrics: {} };
      item.records++;
      for (const policy of ['R0', 'R1', 'R2']) {
        const status = policy === 'R0' ? row.R0 : row[policy].status;
        item[policy][status] = (item[policy][status] ?? 0) + 1;
        const metrics = item.policyMetrics[policy] ??= {
          structuralSuccess: 0, exactRestoration: 0, newlyRepresentable: 0, newlyRecovered: 0,
          newlyRecoveredRequiresManualReview: 0,
          insertionCount: 0, rejectionReasons: {}, identityFailures: 0, protectedContentFailures: 0,
        };
        if (policy === 'R0') {
          if (row.R0 === 'success') {
            metrics.structuralSuccess++;
            metrics.exactRestoration++;
          }
        } else {
          const outcome = row[policy];
          const safe = outcome.status === 'structural-recovery';
          if (safe) metrics.structuralSuccess++;
          if (outcome.restoration === 'exact') metrics.exactRestoration++;
          if (outcome.applied && row.R0 !== 'success') metrics.newlyRepresentable++;
          if (safe && row.R0 !== 'success') metrics.newlyRecovered++;
          if (safe && row.R0 !== 'success' && outcome.semanticStatus === 'manual-review-not-measured') {
            metrics.newlyRecoveredRequiresManualReview++;
          }
          metrics.insertionCount += outcome.insertionsRequired ?? 0;
          if (!safe) metrics.rejectionReasons[outcome.status] = (metrics.rejectionReasons[outcome.status] ?? 0) + 1;
          if ((outcome.applied && outcome.identityAttributesPreserved === false)
              || /identity|anchor|element-topology/u.test(outcome.status)) metrics.identityFailures++;
          if (outcome.protectedPreserved === false || /protected/u.test(outcome.status)) metrics.protectedContentFailures++;
        }
      }
      groups.set(key, item);
    }
    return [...groups.values()].sort((a, b) => a.key.localeCompare(b.key));
  };
  const aggregations = Object.fromEntries(axes.map(axis => [axis, summarize(row => row[axis])]));
  aggregations.providerPairFixtureClass = summarize(row => `${row.provider}|${row.pair}|${row.fixtureClass}`);
  aggregations.providerStrategyPairFixtureClass = summarize(row => `${row.provider}|${row.strategy}|${row.pair}|${row.fixtureClass}`);
  aggregations.providerStrategyPairPresentation = summarize(row => `${row.provider}|${row.strategy}|${row.pair}|${row.presentation}`);
  const lostR0Successes = rows.flatMap(row => ['R1', 'R2'].filter(policy => row.R0 === 'success'
    && row[policy].status !== 'structural-recovery').map(policy => ({
    provider: row.provider, strategy: row.strategy, pair: row.pair, fixture: row.fixture, policy,
    reason: row[policy].status,
  })));
  const recoveredEnFa = rows.flatMap(row => ['R1', 'R2'].filter(policy => row.pair === 'en:fa'
    && row.R0 !== 'success' && row[policy].applied).map(policy => ({
    provider: row.provider, strategy: row.strategy, pair: row.pair, fixture: row.fixture, policy,
    before: row.input, output: row.output, mapping: row[policy].mapping,
    safeRecovery: row[policy].status === 'structural-recovery',
    semanticStatus: 'manual-review-not-measured',
  })));
  return {
    rows, aggregations, lostR0Successes, recoveredEnFa, excludedCounts,
    inputRecords: records.length, eligibleRecords: rows.length,
  };
}
