// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DYNAMIC_FIXTURES,
  FIXTURES,
  PR553_BATCH_CASES,
  VERBATIM_REPORTED_FA_TWEET,
  compareMultisets,
  countExpectedDomUnits,
  mountFixture,
  resolveExpectedAnnotation,
} from './same-language-benchmark/fixtures.mjs';
import {
  POLICY_IDS,
  createPolicyEvaluator,
  extractBlockContextSnapshot,
  findEnclosingBlock,
  languagesMatchTarget,
  resolveContextRoot,
} from './same-language-benchmark/policies.mjs';
import {
  evaluateRunValidity,
  renderMarkdownReport,
  scoreCapture,
} from './same-language-benchmark/report.mjs';

function makeFullValidCapture(overrides = {}) {
  const fixtures = FIXTURES.map((fixture) => {
    const root = document.createElement('div');
    mountFixture(root, fixture);
    const bridgeUnits = countExpectedDomUnits(root).filter(u => u.segmentKind !== 'notranslate');
    const nodes = bridgeUnits.map((unit) => {
      const shouldTranslate = !unit.text.startsWith('@')
        && !unit.text.startsWith('#')
        && !unit.text.startsWith('https://');
      const eligible = shouldTranslate && unit.expect !== 'ignore';
      return {
        text: unit.text,
        length: unit.text.length,
        score: 0,
        nodeType: unit.nodeType ?? 3,
        shouldTranslate,
        expect: unit.expect,
        segmentKind: unit.segmentKind,
        reportedExact: unit.reportedExact,
        schedulerSkipped: false,
        policies: Object.fromEntries(POLICY_IDS.map((id, idx) => [
          id,
          { skip: false, reason: eligible ? 'test' : 'ignored', calls: eligible ? 1 : 0, evalMs: eligible ? idx + 0.5 : 0 },
        ])),
      };
    });
    const shouldTranslateCount = nodes.filter(n => n.shouldTranslate).length;
    const evaluatedCount = nodes.filter(n => n.shouldTranslate && n.expect !== 'ignore').length;
    return {
      id: fixture.id,
      dataset: fixture.dataset ?? 'phase2',
      split: fixture.split,
      category: fixture.category,
      targetLanguage: fixture.targetLanguage,
      discoveredCount: nodes.length,
      evaluatedCount,
      discoveryAudit: {
        discoveryDrained: true,
        discoveryTimedOut: false,
        expectedBridgeUnits: nodes.length,
        discoveredUnits: nodes.length,
        missingUnits: [],
        unexpectedUnits: [],
        invalidCallbackCount: 0,
        allAccountedFor: true,
      },
      schedulerVerification: {
        usedRealExecuteBatchRequest: true,
        enqueuedCount: shouldTranslateCount,
        skippedCount: 0,
        dispatchedItems: shouldTranslateCount,
        batchCount: shouldTranslateCount > 0 ? 1 : 0,
        allBatchesAutoSource: true,
        allBatchesTargetMatch: true,
        allBatchesPageMode: true,
        noParseErrors: true,
        payloadsMatchExpected: true,
        noSkippedReachedProvider: true,
        perItemGuardMatches: true,
        perItemMismatches: [],
        schedulerFalseSkips: [],
        passed: true,
      },
      nodes,
    };
  });

  const dynamicScenarios = DYNAMIC_FIXTURES.map((d) => {
    const texts = d.mutationType === 'characterData'
      ? [d.mutatedText]
      : d.insertedNodes.map(n => n.text);
    const expectByText = d.mutationType === 'characterData'
      ? new Map([[d.mutatedText, d.mutatedExpect || 'translate']])
      : new Map(d.insertedNodes.map(n => [n.text, n.expect]));
    return {
      id: d.id,
      dataset: d.dataset,
      split: d.split,
      category: d.category,
      targetLanguage: d.targetLanguage,
      initialDiscoveryDrained: true,
      mutationApplied: true,
      allRediscovered: true,
      allSettled: true,
      allDispatchMembershipValid: true,
      simulatedBlockCacheScope: 'benchmark-only-phase2-has-no-block-cache',
      cachePopulatedBeforeMutation: true,
      cacheInvalidated: true,
      allProductionSkipsMatchGuard: true,
      noGuardFalseSkip: true,
      expectedMutatedTexts: texts,
      rediscoveredTexts: [...texts],
      postMutationDispatchedTexts: [...texts],
      postMutationDispatchedCount: texts.length,
      postMutationSkippedCount: 0,
      companionShortCheck: d.companionShortText
        ? {
            text: d.companionShortText,
            before: { skip: true, reason: 'block-corroborated:p4c-split-match', calls: 3, evalMs: 0.5 },
            after: { skip: false, reason: 'block-reject:mixed-language', calls: 2, evalMs: 0.4 },
            staleCacheReused: false,
          }
        : null,
      policyChecks: texts.map(text => ({
        text,
        expect: expectByText.get(text) || 'translate',
        settlementState: 'accepted',
        expectedSettlementState: 'accepted',
        dispatchedToProvider: true,
        dispatchMembershipValid: true,
        productionGuardSkipped: false,
        productionSkipMatchesGuard: true,
        guardDecision: { skip: false, reason: 'below-length-gate', calls: 0, evalMs: 0.1 },
        simulatedCandidate: { skip: false, reason: 'block-reject', calls: 1, evalMs: 0.4 },
      })),
      passed: true,
    };
  });

  const pr553Verification = PR553_BATCH_CASES.map(c => ({
    id: c.id,
    description: c.description,
    passed: true,
    batches: c.batches.map(b => ({ batchId: b.id, passed: true })),
  }));

  return {
    browser: 'chrome',
    browserVersion: 'test',
    capturedAt: '2026-12-21T00:00:00Z',
    elapsedMs: 12,
    detectorStats: { rawCalls: 10, avgCallMs: 0.5, totalMs: 5, errorCount: 0, errors: [] },
    runValidity: { valid: true, invalidReasons: [] },
    deterministicResults: {
      fixtures,
      dynamicScenarios,
      pr553Verification,
    },
    liveProviderDistortion: { included: false, status: 'not-run', note: 'separate' },
    ...overrides,
  };
}

describe('Page Translation same-language benchmark', () => {
  it('labels shared Persian/Arabic words and Latin cognates as ambiguous instead of foreign', () => {
    const arShared = FIXTURES.find(f => f.id === 'val-ambiguous-arabic-shared-words-target-fa');
    const arRoot = document.createElement('div');
    arRoot.innerHTML = arShared.html;
    const arUnits = countExpectedDomUnits(arRoot);
    expect(arUnits.find(u => u.text === 'خبر')?.expect).toBe('ambiguous');
    expect(arUnits.find(u => u.text === 'تاریخ')?.expect).toBe('ambiguous');

    const latinShared = FIXTURES.find(f => f.id === 'val-ambiguous-latin-cognates-target-en');
    const latinRoot = document.createElement('div');
    latinRoot.innerHTML = latinShared.html;
    const latinUnits = countExpectedDomUnits(latinRoot);
    expect(latinUnits.find(u => u.text === 'Menu')?.expect).toBe('ambiguous');
    expect(latinUnits.find(u => u.text === 'Version')?.expect).toBe('ambiguous');
  });

  it('scores ambiguous units separately from false skips and correct skips', () => {
    const capture = makeFullValidCapture();
    const report = scoreCapture(capture);
    expect(report.runValidity.valid).toBe(true);
    const valP4c = report.datasetSummaries.phase2.validation.policies.find(s => s.policyId === 'item-p4c-split');
    expect(valP4c.expectedTranslate).toBe(15);
    expect(valP4c.expectedAmbiguous).toBe(4);
    expect(valP4c.ambiguousSkipped).toBe(0);
    expect(report.datasetSummaries.phase3.fixtureCount).toBeGreaterThan(0);
    expect(report.stratifiedSummaries.shortFragments.find(s => s.policyId === 'item-p4c-split').totalEligible).toBeGreaterThan(0);
    const md = renderMarkdownReport(report);
    expect(md).toContain('## Original Phase 2 Dataset');
    expect(md).toContain('## Expanded Phase 3 Dataset');
    expect(md).toContain('## Short-Fragment vs. Full-Item Breakdown');
    expect(md).toContain('## Dynamic DOM Mutation Scenarios');
    expect(md).toContain('## Ambiguous Units (Scored Separately)');
  });

  it('counts verbatim Persian tweet, translatable attributes, and open Shadow DOM units', () => {
    for (const id of ['p3-fa-tweet-verbatim-standard', 'p3-fa-tweet-verbatim-x-wrapper', 'p3-shadow-open-short-target-fa']) {
      const fixture = FIXTURES.find(f => f.id === id);
      const root = document.createElement('div');
      mountFixture(root, fixture);
      const units = countExpectedDomUnits(root);
      expect(units.some(u => u.text === VERBATIM_REPORTED_FA_TWEET.leadingFragment && u.reportedExact)).toBe(true);
      expect(units.some(u => u.text === VERBATIM_REPORTED_FA_TWEET.mention && u.expect === 'ignore')).toBe(true);
      expect(units.some(u => u.text === VERBATIM_REPORTED_FA_TWEET.continuation && u.expect === 'skip')).toBe(true);
    }

    const attrFixture = FIXTURES.find(f => f.id === 'p3-val-short-foreign-attrs-in-fa');
    const attrRoot = document.createElement('div');
    mountFixture(attrRoot, attrFixture);
    const attrUnits = countExpectedDomUnits(attrRoot);
    expect(attrUnits.find(u => u.attrName === 'title')?.expect).toBe('translate');
    expect(attrUnits.find(u => u.attrName === 'alt')?.expect).toBe('translate');
    expect(attrUnits.find(u => u.attrName === 'placeholder')?.expect).toBe('translate');

    const shadowFixture = FIXTURES.find(f => f.id === 'p3-shadow-open-short-foreign-in-fa');
    const shadowRoot = document.createElement('div');
    mountFixture(shadowRoot, shadowFixture);
    const shadowUnits = countExpectedDomUnits(shadowRoot);
    expect(shadowUnits.find(u => u.text === 'اقرأ المزيد')?.expect).toBe('translate');

    const failedDyn = makeFullValidCapture();
    failedDyn.deterministicResults.dynamicScenarios[0].passed = false;
    const dynReport = evaluateRunValidity(failedDyn);
    expect(dynReport.valid).toBe(false);
    expect(dynReport.invalidReasons).toContain(`dynamic-scenario-failed:${DYNAMIC_FIXTURES[0].id}`);
  });

  it('tracks evalMs independently per policy and fails closed on missing dynamic or metadata evidence', () => {
    // 1. Independent per-policy evalMs
    const cap = makeFullValidCapture();
    const report = scoreCapture(cap);
    const noneStats = report.policySummary.find(p => p.policyId === 'none');
    const blockStats = report.policySummary.find(p => p.policyId === 'block-corroborated');
    expect(noneStats.evalMs).toBeLessThan(blockStats.evalMs);

    // 2. Missing/negative policy evalMs invalidates capture
    const badEvalMs = makeFullValidCapture();
    const ef = badEvalMs.deterministicResults.fixtures.find(f => f.evaluatedCount > 0);
    const ei = ef.nodes.findIndex(n => n.shouldTranslate && n.expect !== 'ignore');
    delete ef.nodes[ei].policies['item-p4c-split'].evalMs;
    expect(evaluateRunValidity(badEvalMs).invalidReasons).toContain(
      `invalid-policy-decision:${ef.id}#${ei}:item-p4c-split`,
    );

    // 3. Mismatched dataset or split metadata invalidates capture
    const badDataset = makeFullValidCapture();
    badDataset.deterministicResults.fixtures[0].dataset = 'phase3';
    expect(evaluateRunValidity(badDataset).invalidReasons).toContain(
      `fixture-dataset-mismatch:${badDataset.deterministicResults.fixtures[0].id}`,
    );

    const badSplit = makeFullValidCapture();
    badSplit.deterministicResults.fixtures[0].split = 'validation';
    expect(evaluateRunValidity(badSplit).invalidReasons).toContain(
      `fixture-split-mismatch:${badSplit.deterministicResults.fixtures[0].id}`,
    );

    // 4. Missing or empty dynamicScenarios invalidates capture
    const missingDyn = makeFullValidCapture();
    delete missingDyn.deterministicResults.dynamicScenarios;
    expect(evaluateRunValidity(missingDyn).invalidReasons).toContain('missing-or-empty-dynamic-scenarios');

    const emptyDyn = makeFullValidCapture();
    emptyDyn.deterministicResults.dynamicScenarios = [];
    expect(evaluateRunValidity(emptyDyn).invalidReasons).toContain('missing-or-empty-dynamic-scenarios');

    // 5. Missing mutation / cache / settlement / rediscovery / policyCheck evidence invalidates capture
    const badDyn = makeFullValidCapture();
    const d0 = badDyn.deterministicResults.dynamicScenarios[0];
    d0.mutationApplied = false;
    d0.initialDiscoveryDrained = false;
    d0.allSettled = false;
    d0.cachePopulatedBeforeMutation = false;
    d0.cacheInvalidated = false;
    d0.rediscoveredTexts = [];
    d0.policyChecks[0].productionSkipMatchesGuard = false;
    const dynReasons = evaluateRunValidity(badDyn).invalidReasons;
    expect(dynReasons).toContain(`dynamic-mutation-not-applied:${d0.id}`);
    expect(dynReasons).toContain(`dynamic-initial-discovery-failed:${d0.id}`);
    expect(dynReasons).toContain(`dynamic-settlement-failed:${d0.id}`);
    expect(dynReasons).toContain(`dynamic-cache-not-populated:${d0.id}`);
    expect(dynReasons).toContain(`dynamic-cache-not-invalidated:${d0.id}`);
    expect(dynReasons).toContain(`dynamic-rediscovery-multiset-mismatch:${d0.id}`);
    expect(dynReasons).toContain(`dynamic-invalid-policy-check:${d0.id}#0`);

    // 6. Rejects wrong settlement outcome, missing dispatch, tampered labels/texts,
    //    missing simulated-cache scope, and stale companion short-fragment reuse.
    const badDispatch = makeFullValidCapture();
    const bd = badDispatch.deterministicResults.dynamicScenarios[0];
    bd.allDispatchMembershipValid = false;
    bd.simulatedBlockCacheScope = 'production';
    bd.expectedMutatedTexts = ['tampered text'];
    bd.policyChecks[0].settlementState = 'cancelled';
    bd.policyChecks[0].dispatchedToProvider = false;
    bd.policyChecks[0].expect = 'skip';
    const bReasons = evaluateRunValidity(badDispatch).invalidReasons;
    expect(bReasons).toContain(`dynamic-dispatch-membership-failed:${bd.id}`);
    expect(bReasons).toContain(`dynamic-missing-cache-scope:${bd.id}`);
    expect(bReasons).toContain(`dynamic-expected-mutations-mismatch:${bd.id}`);
    expect(bReasons).toContain(`dynamic-invalid-policy-check:${bd.id}#0`);

    const staleCompanion = makeFullValidCapture();
    const sc = staleCompanion.deterministicResults.dynamicScenarios.find(d => d.companionShortCheck);
    sc.companionShortCheck.staleCacheReused = true;
    sc.companionShortCheck.after.skip = true;
    expect(evaluateRunValidity(staleCompanion).invalidReasons).toContain(
      `dynamic-companion-short-invalid:${sc.id}`,
    );
  });

  it('fixes PR #557 findings: attribute context root, dynamic multisets, companion before/after, and recomputed false skips', async () => {
    // 1. Attribute node context root resolves through ownerElement (document & Shadow DOM)
    //    and cold-cache block-corroborated evaluation gets a non-empty snapshot.
    const docHost = document.createElement('div');
    docHost.innerHTML = '<article><p title="Open menu">This entire paragraph is clearly written in English for testing attribute context extraction.</p></article>';
    document.body.appendChild(docHost);
    try {
      const docAttr = docHost.querySelector('p').getAttributeNode('title');
      expect(resolveContextRoot(docAttr, docHost)).toBe(document);
      const docBlock = findEnclosingBlock(docAttr, docHost);
      expect(extractBlockContextSnapshot(docBlock, resolveContextRoot(docAttr, docHost))).toContain('clearly written in English');
    } finally {
      docHost.remove();
    }

    const shadowHost = document.createElement('div');
    const sr = shadowHost.attachShadow({ mode: 'open' });
    sr.innerHTML = '<p title="Open menu">This shadow paragraph is clearly written in English for testing attribute context extraction.</p>';
    const shadowAttr = sr.querySelector('p').getAttributeNode('title');
    expect(resolveContextRoot(shadowAttr, shadowHost)).toBe(sr);
    const shadowEvaluator = createPolicyEvaluator({
      detectNative: async () => ({ isReliable: true, languages: [{ language: 'en', percentage: 99 }] }),
    });
    const coldCacheResult = await shadowEvaluator.evaluateNode({
      text: shadowAttr.value,
      targetLanguage: 'en',
      blockElement: findEnclosingBlock(shadowAttr, sr),
      root: resolveContextRoot(shadowAttr, shadowHost),
      blockCache: new Map(),
    });
    expect(coldCacheResult['block-corroborated'].reason).not.toBe('block-reject:empty-block-snapshot');
    expect(coldCacheResult['block-corroborated'].skip).toBe(true);

    // 2. Dynamic multiset checks reject duplicate, unexpected, missing, and skipped dispatched items.
    expect(compareMultisets(['a', 'a'], ['a']).matches).toBe(false);
    expect(compareMultisets(['a'], ['a', 'a']).matches).toBe(false);
    expect(compareMultisets(['a', 'b'], ['b', 'a']).matches).toBe(true);

    const dupDispatch = makeFullValidCapture();
    const dd = dupDispatch.deterministicResults.dynamicScenarios[1];
    dd.postMutationDispatchedTexts.push(dd.postMutationDispatchedTexts[0]);
    dd.postMutationDispatchedCount = dd.postMutationDispatchedTexts.length;
    dd.rediscoveredTexts.push(dd.rediscoveredTexts[0]);
    const ddReasons = evaluateRunValidity(dupDispatch).invalidReasons;
    expect(ddReasons).toContain(`dynamic-dispatch-multiset-mismatch:${dd.id}`);
    expect(ddReasons).toContain(`dynamic-rediscovery-multiset-mismatch:${dd.id}`);

    // 3. companionShortCheck requires before.skip === true AND after.skip === false.
    const badBefore = makeFullValidCapture();
    const bb = badBefore.deterministicResults.dynamicScenarios.find(d => d.companionShortCheck);
    bb.companionShortCheck.before.skip = false;
    bb.companionShortCheck.after.skip = false;
    bb.companionShortCheck.staleCacheReused = false;
    expect(evaluateRunValidity(badBefore).invalidReasons).toContain(
      `dynamic-companion-short-invalid:${bb.id}`,
    );

    // 4. Recomputed dynamic false skip & contradictory dispatch/skip flags invalidate even when passed === true.
    const contradictory = makeFullValidCapture();
    const ct = contradictory.deterministicResults.dynamicScenarios[0];
    ct.passed = true;
    ct.noGuardFalseSkip = true;
    ct.allDispatchMembershipValid = true;
    ct.allProductionSkipsMatchGuard = true;
    ct.policyChecks[0].guardDecision.skip = true;
    ct.policyChecks[0].expectedSettlementState = 'skipped';
    ct.policyChecks[0].settlementState = 'skipped';
    ct.policyChecks[0].productionGuardSkipped = true;
    ct.policyChecks[0].dispatchedToProvider = false;
    ct.postMutationDispatchedTexts = [];
    ct.postMutationDispatchedCount = 0;
    ct.postMutationSkippedCount = 1;
    expect(evaluateRunValidity(contradictory).invalidReasons).toContain(
      `dynamic-guard-false-skip-recomputed:${ct.id}#0`,
    );
  });

  it('uses the real PageTranslationBridge callback signature and real _executeBatchRequest boundary', () => {
    const harnessSrc = readFileSync(
      resolve('scripts/dev/page-translation/same-language-benchmark/harness.js'),
      'utf8',
    );
    expect(harnessSrc).toContain('async (trimmedText, callbackContext, score, node, isEligible) =>');
    expect(harnessSrc).not.toContain('item.score || 1');
    expect(harnessSrc).toContain('browser.runtime.sendMessage = async (message) =>');
    expect(harnessSrc).not.toContain('scheduler._executeBatchRequest =');
  });

  it('rejects captures missing a fixture, node, policy decision, or PR #553 case', () => {
    // 1. Missing fixture
    const missingFixture = makeFullValidCapture();
    const removed = missingFixture.deterministicResults.fixtures.pop();
    const r1 = scoreCapture(missingFixture);
    expect(r1.runValidity.valid).toBe(false);
    expect(r1.runValidity.invalidReasons).toContain(`missing-fixture:${removed.id}`);
    expect(r1.policySummary).toEqual([]);
    expect(r1.splitSummaries).toBeNull();

    // 2. Missing node
    const missingNode = makeFullValidCapture();
    const firstFix = missingNode.deterministicResults.fixtures[0];
    firstFix.nodes.pop();
    const r2 = scoreCapture(missingNode);
    expect(r2.runValidity.valid).toBe(false);
    expect(r2.runValidity.invalidReasons).toContain(`node-count-mismatch:${firstFix.id}`);
    expect(r2.policySummary).toEqual([]);

    // 3. Missing / invalid policy decision on eligible node
    const missingPolicy = makeFullValidCapture();
    const targetFix = missingPolicy.deterministicResults.fixtures.find(f => f.evaluatedCount > 0);
    const eligibleIdx = targetFix.nodes.findIndex(n => n.shouldTranslate && n.expect !== 'ignore');
    delete targetFix.nodes[eligibleIdx].policies['item-p4c-split'];
    const r3 = scoreCapture(missingPolicy);
    expect(r3.runValidity.valid).toBe(false);
    expect(r3.runValidity.invalidReasons).toContain(
      `invalid-policy-decision:${targetFix.id}#${eligibleIdx}:item-p4c-split`,
    );
    expect(r3.policySummary).toEqual([]);

    // 4. Corrupt policy decision (non-boolean skip / negative calls)
    const corruptPolicy = makeFullValidCapture();
    const cFix = corruptPolicy.deterministicResults.fixtures.find(f => f.evaluatedCount > 0);
    const cIdx = cFix.nodes.findIndex(n => n.shouldTranslate && n.expect !== 'ignore');
    cFix.nodes[cIdx].policies['block-corroborated'] = { skip: 'yes', reason: '', calls: -1 };
    const r4 = scoreCapture(corruptPolicy);
    expect(r4.runValidity.valid).toBe(false);
    expect(r4.policySummary).toEqual([]);

    // 5. Missing PR #553 case
    const missingPr553 = makeFullValidCapture();
    const removedCase = missingPr553.deterministicResults.pr553Verification.pop();
    const r5 = scoreCapture(missingPr553);
    expect(r5.runValidity.valid).toBe(false);
    expect(r5.runValidity.invalidReasons).toContain(`missing-pr553-case:${removedCase.id}`);
    expect(r5.policySummary).toEqual([]);

    // 6. Explicitly invalid capture flag
    const explicitInvalid = makeFullValidCapture({
      runValidity: { valid: false, invalidReasons: ['upstream-failure'] },
    });
    const r6 = scoreCapture(explicitInvalid);
    expect(r6.runValidity.valid).toBe(false);
    expect(r6.runValidity.invalidReasons).toContain('upstream-failure');
    expect(r6.policySummary).toEqual([]);

    // 7. Mismatched evaluatedCount
    const badEvalCount = makeFullValidCapture();
    badEvalCount.deterministicResults.fixtures[0].evaluatedCount += 1;
    const r7 = evaluateRunValidity(badEvalCount);
    expect(r7.valid).toBe(false);
    expect(r7.invalidReasons).toContain(`evaluated-count-mismatch:${badEvalCount.deterministicResults.fixtures[0].id}`);

    // 8. Explicit valid: false with EMPTY invalidReasons must still invalidate
    const emptyReasonsInvalid = makeFullValidCapture({
      runValidity: { valid: false, invalidReasons: [] },
    });
    const r8 = scoreCapture(emptyReasonsInvalid);
    expect(r8.runValidity.valid).toBe(false);
    expect(r8.runValidity.invalidReasons).toContain('capture-marked-invalid');
    expect(r8.policySummary).toEqual([]);

    // 9. Missing / non-true discoveryDrained must invalidate
    const missingDrained = makeFullValidCapture();
    delete missingDrained.deterministicResults.fixtures[0].discoveryAudit.discoveryDrained;
    const r9 = evaluateRunValidity(missingDrained);
    expect(r9.valid).toBe(false);
    expect(r9.invalidReasons).toContain(`discovery-not-drained:${missingDrained.deterministicResults.fixtures[0].id}`);

    // 10. PR #553 duplicate batch or batch.passed !== true must invalidate
    const dupBatch = makeFullValidCapture();
    const targetCase = dupBatch.deterministicResults.pr553Verification[0];
    targetCase.batches.push({ ...targetCase.batches[0] });
    const r10a = evaluateRunValidity(dupBatch);
    expect(r10a.valid).toBe(false);
    expect(r10a.invalidReasons).toContain(
      `duplicate-pr553-batch:${targetCase.id}:${targetCase.batches[0].batchId}`,
    );

    const failedBatch = makeFullValidCapture();
    const fbCase = failedBatch.deterministicResults.pr553Verification[0];
    fbCase.batches[0].passed = false;
    const r10b = evaluateRunValidity(failedBatch);
    expect(r10b.valid).toBe(false);
    expect(r10b.invalidReasons).toContain(
      `pr553-batch-failed:${fbCase.id}:${fbCase.batches[0].batchId}`,
    );

    // 11. Missing / malformed detectorStats.errorCount must invalidate
    const missingErrCount = makeFullValidCapture({
      detectorStats: { rawCalls: 10, avgCallMs: 0.5, totalMs: 5 },
    });
    const r11a = evaluateRunValidity(missingErrCount);
    expect(r11a.valid).toBe(false);
    expect(r11a.invalidReasons).toContain('invalid-detector-error-count');

    const stringErrCount = makeFullValidCapture({
      detectorStats: { rawCalls: 10, avgCallMs: 0.5, totalMs: 5, errorCount: '0' },
    });
    const r11b = evaluateRunValidity(stringErrCount);
    expect(r11b.valid).toBe(false);
    expect(r11b.invalidReasons).toContain('invalid-detector-error-count');

    // 12. Missing runValidity object must invalidate
    const missingRunValidity = makeFullValidCapture();
    delete missingRunValidity.runValidity;
    const r12 = evaluateRunValidity(missingRunValidity);
    expect(r12.valid).toBe(false);
    expect(r12.invalidReasons).toContain('missing-or-invalid-run-validity');

    // 13. Valid scheduler accounting with legitimate same-language skips passes
    const validWithSkips = makeFullValidCapture();
    const skipFix = validWithSkips.deterministicResults.fixtures.find(
      f => f.schedulerVerification.enqueuedCount >= 2 && f.evaluatedCount >= 1,
    );
    const skipIdx = skipFix.nodes.findIndex(n => n.shouldTranslate && n.expect !== 'ignore');
    skipFix.nodes[skipIdx].schedulerSkipped = true;
    skipFix.nodes[skipIdx].policies['item-p4c-split'].skip = true;
    skipFix.schedulerVerification.skippedCount = 1;
    skipFix.schedulerVerification.dispatchedItems = skipFix.schedulerVerification.enqueuedCount - 1;
    expect(evaluateRunValidity(validWithSkips).valid).toBe(true);

    // 14. Skipped item leaked to provider must invalidate
    const leakedSkip = makeFullValidCapture();
    const leakFix = leakedSkip.deterministicResults.fixtures.find(f => f.schedulerVerification.enqueuedCount >= 2);
    leakFix.schedulerVerification.skippedCount = 1;
    leakFix.schedulerVerification.dispatchedItems = leakFix.schedulerVerification.enqueuedCount - 1;
    leakFix.schedulerVerification.noSkippedReachedProvider = false;
    const r14 = evaluateRunValidity(leakedSkip);
    expect(r14.valid).toBe(false);
    expect(r14.invalidReasons).toContain(`scheduler-skip-leaked:${leakFix.id}`);

    // 15. Mismatched dispatched + skipped !== enqueued must invalidate
    const mismatchSkip = makeFullValidCapture();
    const mmFix = mismatchSkip.deterministicResults.fixtures.find(f => f.schedulerVerification.enqueuedCount >= 2);
    mmFix.schedulerVerification.skippedCount = 1;
    mmFix.schedulerVerification.dispatchedItems = mmFix.schedulerVerification.enqueuedCount;
    const r15 = evaluateRunValidity(mismatchSkip);
    expect(r15.valid).toBe(false);
    expect(r15.invalidReasons).toContain(`scheduler-dispatched-mismatch:${mmFix.id}`);

    // 16. Missing skippedCount must invalidate
    const missingSkippedCount = makeFullValidCapture();
    const msFix = missingSkippedCount.deterministicResults.fixtures[0];
    delete msFix.schedulerVerification.skippedCount;
    const r16 = evaluateRunValidity(missingSkippedCount);
    expect(r16.valid).toBe(false);
    expect(r16.invalidReasons).toContain(`scheduler-skipped-invalid:${msFix.id}`);

    // 17. Per-item schedulerSkipped mismatch against production guard must invalidate
    // even when aggregate counts match
    const perItemMismatch = makeFullValidCapture();
    const pmFix = perItemMismatch.deterministicResults.fixtures.find(f => f.evaluatedCount >= 1);
    const pmIdx = pmFix.nodes.findIndex(n => n.shouldTranslate && n.expect !== 'ignore');
    pmFix.nodes[pmIdx].schedulerSkipped = true;
    const r17 = evaluateRunValidity(perItemMismatch);
    expect(r17.valid).toBe(false);
    expect(r17.invalidReasons).toContain(`scheduler-guard-mismatch:${pmFix.id}#${pmIdx}`);

    // 18. Missing node.schedulerSkipped must invalidate
    const missingNodeSkip = makeFullValidCapture();
    const mnFix = missingNodeSkip.deterministicResults.fixtures.find(f => f.evaluatedCount >= 1);
    const mnIdx = mnFix.nodes.findIndex(n => n.shouldTranslate && n.expect !== 'ignore');
    delete mnFix.nodes[mnIdx].schedulerSkipped;
    const r18 = evaluateRunValidity(missingNodeSkip);
    expect(r18.valid).toBe(false);
    expect(r18.invalidReasons).toContain(`invalid-scheduler-skipped:${mnFix.id}#${mnIdx}`);

    // 19. Matching per-item schedulerSkipped and item-p4c-split guard passes
    const matchingPerItemSkip = makeFullValidCapture();
    const okFix = matchingPerItemSkip.deterministicResults.fixtures.find(
      f => f.schedulerVerification.enqueuedCount >= 2 && f.evaluatedCount >= 1,
    );
    const okIdx = okFix.nodes.findIndex(n => n.shouldTranslate && n.expect !== 'ignore');
    okFix.nodes[okIdx].schedulerSkipped = true;
    okFix.nodes[okIdx].policies['item-p4c-split'].skip = true;
    okFix.schedulerVerification.skippedCount = 1;
    okFix.schedulerVerification.dispatchedItems = okFix.schedulerVerification.enqueuedCount - 1;
    expect(evaluateRunValidity(matchingPerItemSkip).valid).toBe(true);
  });

  it('invalidates runs on detector API errors and exits non-zero in CLI', () => {
    const capture = makeFullValidCapture({
      detectorStats: {
        rawCalls: 2,
        avgCallMs: 0.5,
        totalMs: 1,
        errorCount: 1,
        errors: [{ sample: 'test', message: 'detectLanguage failed' }],
      },
    });
    const report = scoreCapture(capture);
    expect(report.runValidity.valid).toBe(false);
    expect(report.runValidity.invalidReasons).toContain('detector-api-errors:1');
    expect(report.policySummary).toEqual([]);
    expect(report.splitSummaries).toBeNull();

    const md = renderMarkdownReport(report);
    expect(md).toContain('## Run Status: INVALID');
    expect(md).not.toContain('## Combined Summary');

    const tmp = mkdtempSync(join(tmpdir(), 'pt-bench-invalid-'));
    try {
      const capPath = join(tmp, 'capture.json');
      const repPath = join(tmp, 'report.json');
      writeFileSync(capPath, JSON.stringify(capture));
      let exitCode = 0;
      try {
        execFileSync(process.execPath, [
          resolve('scripts/dev/page-translation/same-language-benchmark/report.mjs'),
          'chrome',
          capPath,
          repPath,
        ], { stdio: 'pipe' });
      } catch (err) {
        exitCode = err.status;
      }
      expect(exitCode).toBe(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('preserves BCP-47 subtag specificity, exclusion guards, and split-agree behavior', async () => {
    expect(languagesMatchTarget('zh', 'zh-cn')).toBe(false);
    expect(languagesMatchTarget('zh-tw', 'zh-cn')).toBe(false);
    expect(languagesMatchTarget('pt-br', 'pt')).toBe(true);

    const fixture = FIXTURES.find(f => f.id === 'block-context-excludes-notranslate');
    const root = document.createElement('div');
    root.innerHTML = fixture.html;
    const block = findEnclosingBlock(root.querySelector('span'), root);
    expect(extractBlockContextSnapshot(block, root)).toBe('Read more');

    const evaluator = createPolicyEvaluator({
      detectNative: async (text) => {
        if (text.includes('The weather') && text.includes('aber')) {
          return { isReliable: true, languages: [{ language: 'en', percentage: 98 }] };
        }
        if (text.includes('aber')) {
          return { isReliable: true, languages: [{ language: 'de', percentage: 98 }] };
        }
        return { isReliable: true, languages: [{ language: 'en', percentage: 98 }] };
      },
    });
    const mixedRoot = document.createElement('div');
    mixedRoot.innerHTML = FIXTURES.find(f => f.id === 'mixed-same-script-en-de-issue-485').html;
    const mixedP = mixedRoot.querySelector('p');
    const mixedResult = await evaluator.evaluateNode({
      text: mixedP.textContent.trim(),
      targetLanguage: 'en',
      blockElement: mixedP,
      root: mixedRoot,
      blockCache: new Map(),
    });
    expect(mixedResult['item-p4c'].skip).toBe(true);
    expect(mixedResult['item-p4c-split'].skip).toBe(false);
    expect(mixedResult['item-p4c-split'].reason).toBe('split-disagree:de');
    expect(resolveExpectedAnnotation(mixedP, mixedRoot).expect).toBe('translate');
  });
});
