// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FIXTURES,
  PR553_BATCH_CASES,
  countExpectedDomUnits,
  resolveExpectedAnnotation,
} from './same-language-benchmark/fixtures.mjs';
import {
  POLICY_IDS,
  createPolicyEvaluator,
  extractBlockContextSnapshot,
  findEnclosingBlock,
  languagesMatchTarget,
} from './same-language-benchmark/policies.mjs';
import {
  evaluateRunValidity,
  renderMarkdownReport,
  scoreCapture,
} from './same-language-benchmark/report.mjs';

function makeFullValidCapture(overrides = {}) {
  const fixtures = FIXTURES.map((fixture) => {
    const root = document.createElement('div');
    root.innerHTML = fixture.html;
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
        shouldTranslate,
        expect: unit.expect,
        segmentKind: unit.segmentKind,
        reportedExact: unit.reportedExact,
        schedulerSkipped: false,
        policies: Object.fromEntries(POLICY_IDS.map(id => [
          id,
          { skip: false, reason: eligible ? 'test' : 'ignored', calls: eligible ? 1 : 0 },
        ])),
      };
    });
    const shouldTranslateCount = nodes.filter(n => n.shouldTranslate).length;
    const evaluatedCount = nodes.filter(n => n.shouldTranslate && n.expect !== 'ignore').length;
    return {
      id: fixture.id,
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
    const valP4c = report.splitSummaries.validation.policies.find(s => s.policyId === 'item-p4c-split');
    expect(valP4c.expectedTranslate).toBe(15);
    expect(valP4c.expectedAmbiguous).toBe(4);
    expect(valP4c.ambiguousSkipped).toBe(0);
    expect(renderMarkdownReport(report)).toContain('## Ambiguous Units (Scored Separately)');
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
