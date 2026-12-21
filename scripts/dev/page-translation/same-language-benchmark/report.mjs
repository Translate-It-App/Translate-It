import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { DYNAMIC_FIXTURES, FIXTURES, POLICY_IDS, PR553_BATCH_CASES, compareMultisets } from './fixtures.mjs';

const SHORT_SEGMENT_KINDS = new Set(['short-fragment', 'attr-short']);

function isShortNode(node) {
  return SHORT_SEGMENT_KINDS.has(node?.segmentKind);
}

function emptyPolicyStats(id) {
  return {
    policyId: id,
    totalEligible: 0,
    expectedSkip: 0,
    expectedTranslate: 0,
    expectedAmbiguous: 0,
    ignoredOrFiltered: 0,
    correctSkips: 0,
    correctSkipsShort: 0,
    correctSkipsFull: 0,
    falseSkips: 0,
    missedSkips: 0,
    ambiguousSkipped: 0,
    ambiguousDispatched: 0,
    dispatchedItems: 0,
    dispatchedChars: 0,
    totalEligibleChars: 0,
    detectorCalls: 0,
    evalMs: 0,
    falseSkipDetails: [],
    missedSkipDetails: [],
    ambiguousDetails: [],
    reportedSnippetOutcomes: [],
  };
}

function finalizeStats(statsById) {
  for (const id of POLICY_IDS) {
    const s = statsById[id];
    s.falseSkipRate = s.expectedTranslate > 0 ? Number((s.falseSkips / s.expectedTranslate).toFixed(4)) : 0;
    s.correctSkipRate = s.expectedSkip > 0 ? Number((s.correctSkips / s.expectedSkip).toFixed(4)) : 0;
    s.charReductionPct = s.totalEligibleChars > 0
      ? Number((((s.totalEligibleChars - s.dispatchedChars) / s.totalEligibleChars) * 100).toFixed(1))
      : 0;
    s.evalMs = Number(s.evalMs.toFixed(2));
  }
  return POLICY_IDS.map(id => statsById[id]);
}

function accumulateFixtures(fixtures, nodePredicate = () => true) {
  const statsById = Object.fromEntries(POLICY_IDS.map(id => [id, emptyPolicyStats(id)]));

  for (const fixture of fixtures) {
    for (const node of fixture.nodes ?? []) {
      const eligible = node.shouldTranslate && node.expect !== 'ignore';
      if (!eligible) {
        if (nodePredicate(node)) {
          for (const id of POLICY_IDS) statsById[id].ignoredOrFiltered += 1;
        }
        continue;
      }
      if (!nodePredicate(node)) continue;

      for (const id of POLICY_IDS) {
        const s = statsById[id];
        const decision = node.policies[id];
        s.totalEligible += 1;
        s.totalEligibleChars += node.length;
        s.detectorCalls += decision.calls;
        if (Number.isFinite(decision.evalMs)) s.evalMs += decision.evalMs;

        if (node.reportedExact) {
          s.reportedSnippetOutcomes.push({
            fixtureId: fixture.id,
            dataset: fixture.dataset ?? 'phase2',
            split: fixture.split ?? 'tuning',
            text: node.text,
            expect: node.expect,
            skip: decision.skip,
            reason: decision.reason,
          });
        }

        if (node.expect === 'ambiguous') {
          s.expectedAmbiguous += 1;
          if (decision.skip) s.ambiguousSkipped += 1;
          else {
            s.ambiguousDispatched += 1;
            s.dispatchedItems += 1;
            s.dispatchedChars += node.length;
          }
          s.ambiguousDetails.push({
            fixtureId: fixture.id,
            dataset: fixture.dataset ?? 'phase2',
            split: fixture.split ?? 'tuning',
            category: fixture.category,
            segmentKind: node.segmentKind,
            targetLanguage: fixture.targetLanguage,
            text: node.text,
            skip: decision.skip,
            reason: decision.reason,
          });
        } else if (node.expect === 'skip') {
          s.expectedSkip += 1;
          if (decision.skip) {
            s.correctSkips += 1;
            if (isShortNode(node)) s.correctSkipsShort += 1;
            else s.correctSkipsFull += 1;
          } else {
            s.missedSkips += 1;
            s.dispatchedItems += 1;
            s.dispatchedChars += node.length;
            s.missedSkipDetails.push({
              fixtureId: fixture.id,
              dataset: fixture.dataset ?? 'phase2',
              split: fixture.split ?? 'tuning',
              category: fixture.category,
              segmentKind: node.segmentKind,
              text: node.text,
              reason: decision.reason,
            });
          }
        } else {
          s.expectedTranslate += 1;
          if (decision.skip) {
            s.falseSkips += 1;
            s.falseSkipDetails.push({
              fixtureId: fixture.id,
              dataset: fixture.dataset ?? 'phase2',
              split: fixture.split ?? 'tuning',
              category: fixture.category,
              segmentKind: node.segmentKind,
              targetLanguage: fixture.targetLanguage,
              text: node.text,
              reason: decision.reason,
            });
          } else {
            s.dispatchedItems += 1;
            s.dispatchedChars += node.length;
          }
        }
      }
    }
  }

  return finalizeStats(statsById);
}

function buildDatasetSummary(fixtures) {
  const tuning = fixtures.filter(f => (f.split ?? 'tuning') === 'tuning');
  const validation = fixtures.filter(f => f.split === 'validation');
  return {
    fixtureCount: fixtures.length,
    tuning: { fixtureCount: tuning.length, policies: accumulateFixtures(tuning) },
    validation: { fixtureCount: validation.length, policies: accumulateFixtures(validation) },
    combined: accumulateFixtures(fixtures),
    shortFragments: accumulateFixtures(fixtures, isShortNode),
    fullItems: accumulateFixtures(fixtures, (node) => !isShortNode(node)),
  };
}

function isValidPolicyDecision(decision) {
  return Boolean(
    decision
    && typeof decision === 'object'
    && typeof decision.skip === 'boolean'
    && typeof decision.reason === 'string'
    && decision.reason.length > 0
    && Number.isInteger(decision.calls)
    && decision.calls >= 0
    && Number.isFinite(decision.evalMs)
    && decision.evalMs >= 0,
  );
}

/**
 * Evaluate run validity strictly before trusting any policy comparison metrics.
 * Verifies complete fixture and PR #553 inventories, captured node counts,
 * evaluated-unit accounting, valid policy decisions for every eligible node,
 * discovery completion, scheduler verification, and detector API error count.
 */
export function evaluateRunValidity(
  capture,
  {
    expectedFixtures = FIXTURES,
    expectedPr553Cases = PR553_BATCH_CASES,
    expectedDynamicScenarios = DYNAMIC_FIXTURES,
  } = {},
) {
  const invalidReasons = [];
  const addReason = (reason) => {
    if (!invalidReasons.includes(reason)) invalidReasons.push(reason);
  };

  if (!capture || typeof capture !== 'object') {
    addReason('missing-or-invalid-capture');
    return { valid: false, invalidReasons };
  }

  if (!capture.runValidity || typeof capture.runValidity !== 'object' || typeof capture.runValidity.valid !== 'boolean') {
    addReason('missing-or-invalid-run-validity');
  } else if (capture.runValidity.valid === false) {
    const reasons = Array.isArray(capture.runValidity.invalidReasons) && capture.runValidity.invalidReasons.length > 0
      ? capture.runValidity.invalidReasons
      : ['capture-marked-invalid'];
    for (const r of reasons) {
      addReason(typeof r === 'string' && r.length > 0 ? r : 'capture-marked-invalid');
    }
  }

  const fixtures = capture?.deterministicResults?.fixtures;
  if (!Array.isArray(fixtures) || fixtures.length === 0) {
    addReason('missing-or-empty-fixtures');
  } else {
    const seenFixtureIds = new Set();
    const expectedFixtureById = new Map(expectedFixtures.map(f => [f.id, f]));

    for (const f of fixtures) {
      if (!f || typeof f.id !== 'string') {
        addReason('invalid-fixture-entry');
        continue;
      }
      if (seenFixtureIds.has(f.id)) {
        addReason(`duplicate-fixture:${f.id}`);
      }
      seenFixtureIds.add(f.id);
      const expectedFixture = expectedFixtureById.get(f.id);
      if (!expectedFixture) {
        addReason(`unexpected-fixture:${f.id}`);
      } else {
        const expectedDataset = expectedFixture.dataset ?? 'phase2';
        if (typeof f.dataset !== 'string' || f.dataset !== expectedDataset) {
          addReason(`fixture-dataset-mismatch:${f.id}`);
        }
        if (typeof f.split !== 'string' || f.split !== expectedFixture.split) {
          addReason(`fixture-split-mismatch:${f.id}`);
        }
      }

      if (!f.discoveryAudit || typeof f.discoveryAudit !== 'object') {
        addReason(`missing-discovery-audit:${f.id}`);
      } else {
        if (f.discoveryAudit.discoveryDrained !== true) {
          addReason(`discovery-not-drained:${f.id}`);
        }
        if (f.discoveryAudit.discoveryTimedOut !== false) {
          addReason(`discovery-timeout:${f.id}`);
        }
        if (f.discoveryAudit.allAccountedFor !== true) {
          addReason(`discovery-accounting-failed:${f.id}`);
        }
        if (!Number.isInteger(f.discoveryAudit.discoveredUnits) || f.discoveryAudit.discoveredUnits < 0) {
          addReason(`invalid-discovered-units:${f.id}`);
        }
      }

      if (!Array.isArray(f.nodes)) {
        addReason(`missing-nodes:${f.id}`);
      } else {
        if (!Number.isInteger(f.discoveredCount) || f.nodes.length !== f.discoveredCount) {
          addReason(`node-count-mismatch:${f.id}`);
        }
        if (Number.isInteger(f.discoveryAudit?.discoveredUnits)
            && f.nodes.length !== f.discoveryAudit.discoveredUnits) {
          addReason(`discovered-units-mismatch:${f.id}`);
        }

        const VALID_EXPECTS = new Set(['skip', 'translate', 'ambiguous', 'ignore']);
        let eligibleCount = 0;
        let shouldTranslateCount = 0;
        for (let i = 0; i < f.nodes.length; i++) {
          const node = f.nodes[i];
          if (!node || typeof node !== 'object') {
            addReason(`invalid-node:${f.id}#${i}`);
            continue;
          }
          if (typeof node.shouldTranslate !== 'boolean') {
            addReason(`invalid-should-translate:${f.id}#${i}`);
            continue;
          }
          if (!VALID_EXPECTS.has(node.expect)) {
            addReason(`invalid-expect:${f.id}#${i}`);
            continue;
          }
          if (node.shouldTranslate) shouldTranslateCount += 1;
          const eligible = node.shouldTranslate && node.expect !== 'ignore';
          if (!eligible) continue;
          eligibleCount += 1;

          if (!Number.isInteger(node.length) || node.length < 0) {
            addReason(`invalid-node-length:${f.id}#${i}`);
          }
          if (!node.policies || typeof node.policies !== 'object') {
            addReason(`missing-policies:${f.id}#${i}`);
            continue;
          }
          for (const policyId of POLICY_IDS) {
            if (!isValidPolicyDecision(node.policies[policyId])) {
              addReason(`invalid-policy-decision:${f.id}#${i}:${policyId}`);
            }
          }
          if (typeof node.schedulerSkipped !== 'boolean') {
            addReason(`invalid-scheduler-skipped:${f.id}#${i}`);
          } else if (isValidPolicyDecision(node.policies['item-p4c-split'])
              && node.schedulerSkipped !== node.policies['item-p4c-split'].skip) {
            addReason(`scheduler-guard-mismatch:${f.id}#${i}`);
          }
        }

        if (!Number.isInteger(f.evaluatedCount) || f.evaluatedCount !== eligibleCount) {
          addReason(`evaluated-count-mismatch:${f.id}`);
        }

        if (f.schedulerVerification && typeof f.schedulerVerification === 'object') {
          const sv = f.schedulerVerification;
          if (!Number.isInteger(sv.enqueuedCount) || sv.enqueuedCount !== shouldTranslateCount) {
            addReason(`scheduler-enqueued-mismatch:${f.id}`);
          }
          if (!Number.isInteger(sv.skippedCount) || sv.skippedCount < 0 || sv.skippedCount > shouldTranslateCount) {
            addReason(`scheduler-skipped-invalid:${f.id}`);
          }
          if (!Number.isInteger(sv.dispatchedItems) || sv.dispatchedItems < 0) {
            addReason(`scheduler-dispatched-mismatch:${f.id}`);
          } else if (Number.isInteger(sv.skippedCount)
              && sv.dispatchedItems + sv.skippedCount !== shouldTranslateCount) {
            addReason(`scheduler-dispatched-mismatch:${f.id}`);
          }
          if (sv.noSkippedReachedProvider !== true) {
            addReason(`scheduler-skip-leaked:${f.id}`);
          }
          if (sv.payloadsMatchExpected !== true) {
            addReason(`scheduler-payload-mismatch:${f.id}`);
          }
          if (sv.perItemGuardMatches !== true
              || !Array.isArray(sv.perItemMismatches)
              || sv.perItemMismatches.length !== 0) {
            addReason(`scheduler-per-item-mismatch:${f.id}`);
          }
          if (!Array.isArray(sv.schedulerFalseSkips)) {
            addReason(`invalid-scheduler-false-skips:${f.id}`);
          }
        }
      }

      if (!f.schedulerVerification || typeof f.schedulerVerification !== 'object') {
        addReason(`missing-scheduler-verification:${f.id}`);
      } else if (f.schedulerVerification.passed !== true) {
        addReason(`scheduler-verification-failed:${f.id}`);
      }
    }

    for (const expected of expectedFixtures) {
      if (!seenFixtureIds.has(expected.id)) {
        addReason(`missing-fixture:${expected.id}`);
      }
    }
  }

  if (!capture.detectorStats || typeof capture.detectorStats !== 'object') {
    addReason('missing-detector-stats');
  } else if (!Number.isInteger(capture.detectorStats.errorCount)) {
    addReason('invalid-detector-error-count');
  } else if (capture.detectorStats.errorCount !== 0) {
    addReason(`detector-api-errors:${capture.detectorStats.errorCount}`);
  }

  const pr553 = capture?.deterministicResults?.pr553Verification;
  if (!Array.isArray(pr553) || pr553.length === 0) {
    addReason('missing-pr553-verification');
  } else {
    const seenPr553Ids = new Set();
    const expectedById = new Map(expectedPr553Cases.map(c => [c.id, c]));

    for (const c of pr553) {
      if (!c || typeof c.id !== 'string') {
        addReason('invalid-pr553-entry');
        continue;
      }
      if (seenPr553Ids.has(c.id)) {
        addReason(`duplicate-pr553-case:${c.id}`);
      }
      seenPr553Ids.add(c.id);

      const expectedCase = expectedById.get(c.id);
      if (!expectedCase) {
        addReason(`unexpected-pr553-case:${c.id}`);
        continue;
      }
      if (c.passed !== true) {
        addReason(`pr553-failed:${c.id}`);
      }
      if (!Array.isArray(c.batches)) {
        addReason(`missing-pr553-batches:${c.id}`);
      } else {
        const expectedBatchIds = new Set((expectedCase.batches ?? []).map(b => b.id));
        const seenBatchIds = new Set();
        for (const batch of c.batches) {
          if (!batch || typeof batch.batchId !== 'string') {
            addReason(`invalid-pr553-batch:${c.id}`);
            continue;
          }
          if (seenBatchIds.has(batch.batchId)) {
            addReason(`duplicate-pr553-batch:${c.id}:${batch.batchId}`);
          }
          seenBatchIds.add(batch.batchId);
          if (!expectedBatchIds.has(batch.batchId)) {
            addReason(`unexpected-pr553-batch:${c.id}:${batch.batchId}`);
          }
          if (batch.passed !== true) {
            addReason(`pr553-batch-failed:${c.id}:${batch.batchId}`);
          }
        }
        for (const bid of expectedBatchIds) {
          if (!seenBatchIds.has(bid)) {
            addReason(`missing-pr553-batch:${c.id}:${bid}`);
          }
        }
      }
    }

    for (const expected of expectedPr553Cases) {
      if (!seenPr553Ids.has(expected.id)) {
        addReason(`missing-pr553-case:${expected.id}`);
      }
    }
  }

  const dynamicScenarios = capture?.deterministicResults?.dynamicScenarios;
  if (expectedDynamicScenarios.length > 0) {
    if (!Array.isArray(dynamicScenarios) || dynamicScenarios.length === 0) {
      addReason('missing-or-empty-dynamic-scenarios');
    } else {
      const seenDynIds = new Set();
      const expectedDynById = new Map(expectedDynamicScenarios.map(d => [d.id, d]));
      for (const d of dynamicScenarios) {
        if (!d || typeof d.id !== 'string') {
          addReason('invalid-dynamic-scenario-entry');
          continue;
        }
        if (seenDynIds.has(d.id)) addReason(`duplicate-dynamic-scenario:${d.id}`);
        seenDynIds.add(d.id);
        const expectedDyn = expectedDynById.get(d.id);
        if (!expectedDyn) {
          addReason(`unexpected-dynamic-scenario:${d.id}`);
          continue;
        }
        if (d.dataset !== expectedDyn.dataset) addReason(`dynamic-dataset-mismatch:${d.id}`);
        if (d.split !== expectedDyn.split) addReason(`dynamic-split-mismatch:${d.id}`);
        if (d.targetLanguage !== expectedDyn.targetLanguage) addReason(`dynamic-target-mismatch:${d.id}`);
        if (d.passed !== true) addReason(`dynamic-scenario-failed:${d.id}`);
        if (d.initialDiscoveryDrained !== true) addReason(`dynamic-initial-discovery-failed:${d.id}`);
        if (d.mutationApplied !== true) addReason(`dynamic-mutation-not-applied:${d.id}`);
        if (d.allRediscovered !== true) addReason(`dynamic-rediscovery-failed:${d.id}`);
        if (d.allSettled !== true) addReason(`dynamic-settlement-failed:${d.id}`);
        if (d.allDispatchMembershipValid !== true) addReason(`dynamic-dispatch-membership-failed:${d.id}`);
        if (d.simulatedBlockCacheScope !== 'benchmark-only-phase2-has-no-block-cache') {
          addReason(`dynamic-missing-cache-scope:${d.id}`);
        }
        if (d.cachePopulatedBeforeMutation !== true) addReason(`dynamic-cache-not-populated:${d.id}`);
        if (d.cacheInvalidated !== true) addReason(`dynamic-cache-not-invalidated:${d.id}`);
        if (d.allProductionSkipsMatchGuard !== true) addReason(`dynamic-production-skip-mismatch:${d.id}`);
        if (d.noGuardFalseSkip !== true) addReason(`dynamic-guard-false-skip:${d.id}`);

        const canonicalExpectedTexts = expectedDyn.mutationType === 'characterData'
          ? [expectedDyn.mutatedText]
          : (expectedDyn.insertedNodes ?? []).map(n => n.text);
        const canonicalExpectedPairs = expectedDyn.mutationType === 'characterData'
          ? [`${expectedDyn.mutatedText}\0${expectedDyn.mutatedExpect || 'translate'}`]
          : (expectedDyn.insertedNodes ?? []).map(n => `${n.text}\0${n.expect}`);

        if (!Array.isArray(d.expectedMutatedTexts)
            || !compareMultisets(canonicalExpectedTexts, d.expectedMutatedTexts).matches) {
          addReason(`dynamic-expected-mutations-mismatch:${d.id}`);
        }
        if (!Array.isArray(d.rediscoveredTexts)
            || !compareMultisets(canonicalExpectedTexts, d.rediscoveredTexts).matches) {
          addReason(`dynamic-rediscovery-multiset-mismatch:${d.id}`);
        }

        if (!Array.isArray(d.policyChecks)
            || d.policyChecks.length !== canonicalExpectedTexts.length
            || d.policyChecks.length === 0) {
          addReason(`dynamic-invalid-policy-checks:${d.id}`);
        } else {
          const observedPairs = [];
          const expectedDispatchedTexts = [];
          let recomputedSkippedCount = 0;

          for (let i = 0; i < d.policyChecks.length; i++) {
            const pc = d.policyChecks[i];
            const validGuard = isValidPolicyDecision(pc?.guardDecision);
            const validSimulated = isValidPolicyDecision(pc?.simulatedCandidate);
            const validSettlement = pc?.settlementState === 'accepted' || pc?.settlementState === 'skipped';
            const expectedState = pc?.guardDecision?.skip ? 'skipped' : 'accepted';

            if (!pc || typeof pc.text !== 'string' || !pc.text.length
                || typeof pc.expect !== 'string' || !pc.expect.length
                || !validGuard
                || !validSimulated
                || !validSettlement
                || pc.expectedSettlementState !== expectedState
                || pc.settlementState !== expectedState
                || typeof pc.dispatchedToProvider !== 'boolean'
                || pc.dispatchMembershipValid !== true
                || (pc.guardDecision.skip ? pc.dispatchedToProvider : !pc.dispatchedToProvider)
                || typeof pc.productionGuardSkipped !== 'boolean'
                || pc.productionGuardSkipped !== (pc.settlementState === 'skipped')
                || pc.productionSkipMatchesGuard !== true) {
              addReason(`dynamic-invalid-policy-check:${d.id}#${i}`);
            } else {
              observedPairs.push(`${pc.text}\0${pc.expect}`);
              if (pc.expect === 'translate' && pc.guardDecision.skip === true) {
                addReason(`dynamic-guard-false-skip-recomputed:${d.id}#${i}`);
              }
              if (pc.settlementState === 'skipped') recomputedSkippedCount += 1;
              else expectedDispatchedTexts.push(pc.text);
            }
          }

          if (observedPairs.length === canonicalExpectedPairs.length
              && !compareMultisets(canonicalExpectedPairs, observedPairs).matches) {
            addReason(`dynamic-policy-check-identity-mismatch:${d.id}`);
          }

          if (!Array.isArray(d.postMutationDispatchedTexts)) {
            addReason(`dynamic-missing-dispatched-texts:${d.id}`);
          } else {
            if (!compareMultisets(expectedDispatchedTexts, d.postMutationDispatchedTexts).matches) {
              addReason(`dynamic-dispatch-multiset-mismatch:${d.id}`);
            }
            if (!Number.isInteger(d.postMutationDispatchedCount)
                || d.postMutationDispatchedCount !== d.postMutationDispatchedTexts.length) {
              addReason(`dynamic-dispatched-count-mismatch:${d.id}`);
            }
          }
          if (!Number.isInteger(d.postMutationSkippedCount)
              || d.postMutationSkippedCount !== recomputedSkippedCount) {
            addReason(`dynamic-skipped-count-mismatch:${d.id}`);
          }
        }

        if (expectedDyn.companionShortText) {
          const cc = d.companionShortCheck;
          if (!cc || cc.text !== expectedDyn.companionShortText
              || !isValidPolicyDecision(cc.before)
              || !isValidPolicyDecision(cc.after)
              || cc.before.skip !== true
              || cc.after.skip !== false
              || cc.staleCacheReused !== false) {
            addReason(`dynamic-companion-short-invalid:${d.id}`);
          }
        }
      }
      for (const expected of expectedDynamicScenarios) {
        if (!seenDynIds.has(expected.id)) {
          addReason(`missing-dynamic-scenario:${expected.id}`);
        }
      }
    }
  }

  return {
    valid: invalidReasons.length === 0,
    invalidReasons,
  };
}

/**
 * Compute deterministic metrics separately for tuning, validation, combined,
 * and ambiguous units, alongside strict run validity and diagnostics.
 */
export function scoreCapture(capture, validationOptions = {}) {
  const fixtures = Array.isArray(capture?.deterministicResults?.fixtures)
    ? capture.deterministicResults.fixtures
    : [];
  const tuningFixtures = fixtures.filter(f => (f.split ?? 'tuning') === 'tuning');
  const validationFixtures = fixtures.filter(f => f.split === 'validation');
  const runValidity = evaluateRunValidity(capture, validationOptions);

  const discoverySummary = {
    totalFixtures: fixtures.length,
    allAccountedFor: fixtures.length > 0 && fixtures.every(f => f.discoveryAudit?.allAccountedFor === true),
    timedOutFixtures: fixtures.filter(f => f.discoveryAudit?.discoveryTimedOut === true).map(f => f.id),
    failedFixtures: fixtures
      .filter(f => !f.discoveryAudit || f.discoveryAudit.allAccountedFor !== true)
      .map(f => ({ id: f.id, audit: f.discoveryAudit ?? null })),
    totalExpectedBridgeUnits: fixtures.reduce((sum, f) => sum + (f.discoveryAudit?.expectedBridgeUnits ?? 0), 0),
    totalDiscoveredUnits: fixtures.reduce((sum, f) => sum + (f.discoveryAudit?.discoveredUnits ?? f.discoveredCount ?? 0), 0),
    totalEvaluatedUnits: fixtures.reduce((sum, f) => sum + (f.evaluatedCount ?? 0), 0),
  };

  const schedulerSummary = {
    totalFixtures: fixtures.length,
    checkedFixtures: fixtures.filter(f => Boolean(f.schedulerVerification)).length,
    allPassed: fixtures.length > 0 && fixtures.every(f => f.schedulerVerification?.passed === true),
    failedFixtures: fixtures
      .filter(f => !f.schedulerVerification || f.schedulerVerification.passed !== true)
      .map(f => ({ id: f.id, verification: f.schedulerVerification ?? null })),
    totalEnqueued: fixtures.reduce((sum, f) => sum + (f.schedulerVerification?.enqueuedCount ?? 0), 0),
    totalSkipped: fixtures.reduce((sum, f) => sum + (f.schedulerVerification?.skippedCount ?? 0), 0),
    totalDispatched: fixtures.reduce((sum, f) => sum + (f.schedulerVerification?.dispatchedItems ?? 0), 0),
    totalBatches: fixtures.reduce((sum, f) => sum + (f.schedulerVerification?.batchCount ?? 0), 0),
    totalPerItemMismatches: fixtures.reduce((sum, f) => sum + (f.schedulerVerification?.perItemMismatches?.length ?? 0), 0),
    totalSchedulerFalseSkips: fixtures.reduce((sum, f) => sum + (f.schedulerVerification?.schedulerFalseSkips?.length ?? 0), 0),
  };

  const pr553 = Array.isArray(capture?.deterministicResults?.pr553Verification)
    ? capture.deterministicResults.pr553Verification
    : [];
  const pr553Summary = {
    totalCases: pr553.length,
    passedCases: pr553.filter(c => c.passed).length,
    allPassed: pr553.length > 0 && pr553.every(c => c.passed),
    cases: pr553,
  };

  const phase2Fixtures = fixtures.filter(f => (f.dataset ?? 'phase2') === 'phase2');
  const phase3Fixtures = fixtures.filter(f => f.dataset === 'phase3');
  const dynamicScenarios = Array.isArray(capture?.deterministicResults?.dynamicScenarios)
    ? capture.deterministicResults.dynamicScenarios
    : [];
  const dynamicScenarioSummary = {
    totalScenarios: dynamicScenarios.length,
    passedScenarios: dynamicScenarios.filter(d => d.passed).length,
    allPassed: dynamicScenarios.length > 0 && dynamicScenarios.every(d => d.passed),
    scenarios: dynamicScenarios,
  };

  return {
    browser: capture?.browser ?? null,
    browserVersion: capture?.browserVersion ?? null,
    capturedAt: capture?.capturedAt ?? null,
    elapsedMs: capture?.elapsedMs ?? null,
    detectorStats: capture?.detectorStats ?? null,
    runValidity,
    policySummary: runValidity.valid ? accumulateFixtures(fixtures) : [],
    splitSummaries: runValidity.valid
      ? {
          tuning: { fixtureCount: tuningFixtures.length, policies: accumulateFixtures(tuningFixtures) },
          validation: { fixtureCount: validationFixtures.length, policies: accumulateFixtures(validationFixtures) },
        }
      : null,
    datasetSummaries: runValidity.valid
      ? {
          phase2: buildDatasetSummary(phase2Fixtures),
          phase3: buildDatasetSummary(phase3Fixtures),
        }
      : null,
    stratifiedSummaries: runValidity.valid
      ? {
          shortFragments: accumulateFixtures(fixtures, isShortNode),
          fullItems: accumulateFixtures(fixtures, (node) => !isShortNode(node)),
        }
      : null,
    dynamicScenarioSummary,
    discoverySummary,
    schedulerSummary,
    pr553Summary,
    liveProviderDistortion: capture?.liveProviderDistortion ?? null,
  };
}

function renderPolicyTable(policies) {
  const lines = [
    '| Policy | False Skips | Correct Skips (Short / Full) | Missed Skips | Ambiguous (Skip / Total) | Char Reduction | Detector Calls | Eval Time (ms) |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const s of policies) {
    lines.push(
      `| \`${s.policyId}\` | ${s.falseSkips}/${s.expectedTranslate} (${(s.falseSkipRate * 100).toFixed(1)}%) `
      + `| ${s.correctSkips}/${s.expectedSkip} (${s.correctSkipsShort} short / ${s.correctSkipsFull} full) `
      + `| ${s.missedSkips} | ${s.ambiguousSkipped}/${s.expectedAmbiguous} | ${s.charReductionPct}% | ${s.detectorCalls} | ${s.evalMs} |`,
    );
  }
  return lines;
}

export function renderMarkdownReport(report) {
  const lines = [
    `# Page Translation Same-Language Benchmark — ${report.browser ?? 'unknown'} (${report.browserVersion ?? 'unknown'})`,
    '',
    `- Captured: \`${report.capturedAt}\``,
    `- Total elapsed: \`${report.elapsedMs} ms\``,
    `- Native detector calls: \`${report.detectorStats?.rawCalls ?? 0}\` (\`${report.detectorStats?.avgCallMs ?? 0} ms/call\`, \`${report.detectorStats?.totalMs ?? 0} ms\` detector time, \`${report.detectorStats?.errorCount ?? 0}\` API errors)`,
    '',
    '## Pipeline Verification',
    '',
    `- Run validity: **${report.runValidity?.valid ? 'VALID' : 'INVALID'}**`,
    `- Discovery accounting: **${report.discoverySummary.allAccountedFor ? 'PASS' : 'FAIL'}** (${report.discoverySummary.totalDiscoveredUnits}/${report.discoverySummary.totalExpectedBridgeUnits} bridge units discovered, ${report.discoverySummary.totalEvaluatedUnits} eligible evaluated)`,
    `- Scheduler dispatch verification: **${report.schedulerSummary.allPassed ? 'PASS' : 'FAIL'}** (${report.schedulerSummary.totalDispatched} dispatched + ${report.schedulerSummary.totalSkipped} skipped = ${report.schedulerSummary.totalEnqueued} enqueued across ${report.schedulerSummary.totalBatches} real PAGE_TRANSLATE_BATCH messages; ${report.schedulerSummary.totalPerItemMismatches} per-item guard mismatches, ${report.schedulerSummary.totalSchedulerFalseSkips} scheduler false skips)`,
    `- PR #553 independent AUTO verification: **${report.pr553Summary.passedCases}/${report.pr553Summary.totalCases} passed**`,
    '',
  ];

  lines.push(
    `- Dynamic DOM mutation scenarios: **${report.dynamicScenarioSummary?.passedScenarios ?? 0}/${report.dynamicScenarioSummary?.totalScenarios ?? 0} passed**`,
    '',
  );

  if (!report.runValidity?.valid) {
    lines.push('## Run Status: INVALID', '');
    lines.push('Comparative policy metrics were withheld because this capture failed validation:', '');
    for (const reason of report.runValidity?.invalidReasons ?? []) {
      lines.push(`- \`${reason}\``);
    }
    if ((report.detectorStats?.errors?.length ?? 0) > 0) {
      lines.push('', '### Detector API Errors', '');
      for (const err of report.detectorStats.errors) {
        lines.push(`- "${err.sample}": \`${err.message}\``);
      }
    }
    lines.push('');
    return `${lines.join('\n')}\n`;
  }

  if (report.datasetSummaries) {
    const p2 = report.datasetSummaries.phase2;
    const p3 = report.datasetSummaries.phase3;
    lines.push(
      `## Original Phase 2 Dataset (${p2.fixtureCount} fixtures — Baseline Comparison)`,
      '',
      `### Phase 2 Tuning (${p2.tuning.fixtureCount} fixtures)`,
      '',
      ...renderPolicyTable(p2.tuning.policies),
      '',
      `### Phase 2 Validation (${p2.validation.fixtureCount} fixtures)`,
      '',
      ...renderPolicyTable(p2.validation.policies),
      '',
      '### Phase 2 Combined',
      '',
      ...renderPolicyTable(p2.combined),
      '',
      `## Expanded Phase 3 Dataset (${p3.fixtureCount} fixtures)`,
      '',
      `### Phase 3 Tuning (${p3.tuning.fixtureCount} fixtures)`,
      '',
      ...renderPolicyTable(p3.tuning.policies),
      '',
      `### Phase 3 Held-Out Validation (${p3.validation.fixtureCount} fixtures)`,
      '',
      ...renderPolicyTable(p3.validation.policies),
      '',
      '### Phase 3 Combined',
      '',
      ...renderPolicyTable(p3.combined),
      '',
    );
  }

  if (report.stratifiedSummaries) {
    lines.push(
      '## Short-Fragment vs. Full-Item Breakdown (All Datasets)',
      '',
      '### Short Fragments (`short-fragment` / `attr-short`)',
      '',
      ...renderPolicyTable(report.stratifiedSummaries.shortFragments),
      '',
      '### Full Items',
      '',
      ...renderPolicyTable(report.stratifiedSummaries.fullItems),
      '',
    );
  }

  lines.push(
    `## Tuning Split — All Datasets (${report.splitSummaries.tuning.fixtureCount} fixtures)`,
    '',
    ...renderPolicyTable(report.splitSummaries.tuning.policies),
    '',
    `## Validation Split — All Datasets (${report.splitSummaries.validation.fixtureCount} fixtures)`,
    '',
    ...renderPolicyTable(report.splitSummaries.validation.policies),
    '',
    '## Combined Summary (Phase 2 + Phase 3)',
    '',
    ...renderPolicyTable(report.policySummary),
    '',
    '## Dynamic DOM Mutation Scenarios',
    '',
  );
  if ((report.dynamicScenarioSummary?.scenarios?.length ?? 0) === 0) {
    lines.push('Not run.');
  } else {
    lines.push('_Note: Phase 2 production code has no block-context cache. Cache invalidation below is simulated in the benchmark harness strictly to evaluate candidate context-based policies._', '');
    lines.push('| Scenario | Target | Drained / Mutated / Settled | Dispatch Valid | Simulated Cache Invalidated | Production Skip Match | Result |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const d of report.dynamicScenarioSummary.scenarios) {
      lines.push(
        `| \`${d.id}\` | \`${d.targetLanguage}\` | ${d.initialDiscoveryDrained ? 'Y' : 'N'}/${d.mutationApplied ? 'Y' : 'N'}/${d.allSettled ? 'Y' : 'N'} | ${d.allDispatchMembershipValid ? 'YES' : 'NO'} | ${d.cachePopulatedBeforeMutation && d.cacheInvalidated ? 'YES (sim)' : 'NO'} | ${d.allProductionSkipsMatchGuard && d.noGuardFalseSkip ? 'YES' : 'NO'} | ${d.passed ? 'PASS' : 'FAIL'} |`,
      );
    }
  }

  lines.push(
    '',
    '## Exact Reported Fragment (`"من قبلا"`) Outcomes',
    '',
    '| Policy | Fixture | Expected | Skipped? | Reason |',
    '| --- | --- | --- | --- | --- |',
  );

  for (const s of report.policySummary) {
    for (const o of s.reportedSnippetOutcomes) {
      lines.push(`| \`${s.policyId}\` | \`${o.fixtureId}\` | \`${o.expect}\` | ${o.skip ? 'YES' : 'NO'} | \`${o.reason}\` |`);
    }
  }

  lines.push('', '## False Skip Details (Individual)', '');
  const anyFalseSkips = report.policySummary.some(s => s.falseSkipDetails.length > 0);
  if (!anyFalseSkips) {
    lines.push('None recorded.');
  } else {
    for (const s of report.policySummary) {
      if (s.falseSkipDetails.length === 0) continue;
      lines.push(`### \`${s.policyId}\` (${s.falseSkipDetails.length})`, '');
      for (const d of s.falseSkipDetails) {
        lines.push(`- [${d.split}] \`${d.fixtureId}\` (${d.category}, ${d.segmentKind}, target=\`${d.targetLanguage}\`): "${d.text}" (\`${d.reason}\`)`);
      }
      lines.push('');
    }
  }

  lines.push('', '## Ambiguous Units (Scored Separately)', '');
  const blockAmbiguous = report.policySummary.find(s => s.policyId === 'block-corroborated')?.ambiguousDetails ?? [];
  const p4cSplitAmbiguous = report.policySummary.find(s => s.policyId === 'item-p4c-split')?.ambiguousDetails ?? [];
  if (p4cSplitAmbiguous.length === 0) {
    lines.push('None recorded.');
  } else {
    lines.push('| Fixture | Target | Text | `item-p4c-split` | `block-corroborated` |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (let i = 0; i < p4cSplitAmbiguous.length; i++) {
      const a = p4cSplitAmbiguous[i];
      const b = blockAmbiguous[i];
      lines.push(`| \`${a.fixtureId}\` | \`${a.targetLanguage}\` | "${a.text}" | ${a.skip ? 'skip' : 'dispatch'} (\`${a.reason}\`) | ${b?.skip ? 'skip' : 'dispatch'} (\`${b?.reason ?? 'n/a'}\`) |`);
    }
  }

  lines.push('', '## Live Provider Distortion (Separate)', '');
  lines.push(`- Included in deterministic run: \`${Boolean(report.liveProviderDistortion?.included)}\``);
  lines.push(`- Status: \`${report.liveProviderDistortion?.status ?? 'not-run'}\``);
  lines.push(`- Note: ${report.liveProviderDistortion?.note ?? ''}`);
  lines.push('');

  return `${lines.join('\n')}\n`;
}

// CLI entrypoint
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , browserArg, capturePath, reportJsonPath] = process.argv;
  if (!browserArg || !capturePath || !reportJsonPath) {
    console.error('Usage: node report.mjs <browser> <capture.json> <report.json>');
    process.exit(1);
  }
  const capture = JSON.parse(await readFile(capturePath, 'utf8'));
  capture.browser = capture.browser ?? browserArg;
  const report = scoreCapture(capture);
  await mkdir(dirname(reportJsonPath), { recursive: true });
  await writeFile(reportJsonPath, `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(reportJsonPath.replace(/\.json$/u, '.md'), renderMarkdownReport(report));
  if (!report.runValidity?.valid) {
    console.error(`Invalid benchmark capture (${reportJsonPath}): ${(report.runValidity?.invalidReasons || []).join(', ')}`);
    process.exit(1);
  }
  console.log(`Wrote report: ${reportJsonPath}`);
}
