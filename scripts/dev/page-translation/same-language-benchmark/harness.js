import browser from 'webextension-polyfill';
import { PageTranslationBridge } from '@/features/page-translation/PageTranslationBridge.js';
import { PageTranslationHelper } from '@/features/page-translation/PageTranslationHelper.js';
import { PageTranslationScheduler } from '@/features/page-translation/PageTranslationScheduler.js';
import { resolveOperationSourceLanguage } from '@/features/translation/core/OperationSourceLanguageResolver.js';
import { AUTO_DETECT_VALUE } from '@/shared/constants/core.js';
import { TranslationMode } from '@/shared/config/config.js';
import {
  BENCHMARK_SCHEMA_VERSION,
  FIXTURES,
  PR553_BATCH_CASES,
  countExpectedDomUnits,
  resolveExpectedAnnotation,
} from './fixtures.mjs';
import { POLICY_IDS, createPolicyEvaluator, findEnclosingBlock } from './policies.mjs';

const statusEl = document.querySelector('#status');
const outputEl = document.querySelector('#output');
const fixtureHost = document.querySelector('#fixture-host');
const runBtn = document.querySelector('#run');

function createMeasuredNativeDetector() {
  let rawCalls = 0;
  let totalMs = 0;
  const uniqueSamples = new Set();

  async function detectNative(text) {
    const sample = String(text || '').trim();
    if (!sample) return { isReliable: false, languages: [] };
    uniqueSamples.add(sample);
    rawCalls += 1;
    const t0 = performance.now();
    let result;
    try {
      result = await browser.i18n.detectLanguage(sample);
    } catch {
      result = { isReliable: false, languages: [] };
    }
    totalMs += performance.now() - t0;
    return {
      isReliable: result?.isReliable === true,
      languages: Array.isArray(result?.languages) ? result.languages : [],
    };
  }

  return {
    detectNative,
    getStats: () => ({
      rawCalls,
      uniqueSamples: uniqueSamples.size,
      totalMs: Number(totalMs.toFixed(2)),
      avgCallMs: rawCalls > 0 ? Number((totalMs / rawCalls).toFixed(3)) : 0,
    }),
  };
}

/**
 * Run real PageTranslationBridge discovery + NodesTranslator segmentation +
 * PageTranslationHelper.shouldTranslate() on one mounted HTML fixture,
 * and verify discovery accounting against all labeled DOM text units.
 */
async function discoverFixtureNodes(fixture) {
  fixtureHost.innerHTML = fixture.html;
  const expectedDomUnits = countExpectedDomUnits(fixtureHost);
  const expectedBridgeUnits = expectedDomUnits.filter(u => u.segmentKind !== 'notranslate');

  const bridge = new PageTranslationBridge();
  const captured = [];
  let resolveDrained;
  const drained = new Promise(resolve => { resolveDrained = resolve; });

  await bridge.initialize(
    {
      targetLanguage: fixture.targetLanguage,
      translationApi: 'google-v2',
      lazyLoading: false,
      autoTranslateOnDOMChanges: false,
      showOriginalOnHover: false,
      attributesToTranslate: ['title', 'alt', 'placeholder'],
    },
    async (trimmedText, score, context, node) => {
      const shouldTranslate = PageTranslationHelper.shouldTranslate(trimmedText);
      const annotation = resolveExpectedAnnotation(node, fixtureHost);
      const blockElement = findEnclosingBlock(node, fixtureHost);
      captured.push({
        text: trimmedText,
        score,
        nodeType: node?.nodeType ?? null,
        node,
        shouldTranslate,
        expect: annotation.expect,
        segmentKind: annotation.segmentKind,
        reportedExact: annotation.reportedExact,
        blockElement,
      });
      // Return original text untouched — deterministic harness never calls a live provider.
      return trimmedText;
    },
    { sessionId: `bench-${fixture.id}` },
    { onInitialDiscoveryDrained: () => resolveDrained?.() },
  );

  bridge.translate(fixtureHost);
  await Promise.race([drained, new Promise(resolve => setTimeout(resolve, 250))]);
  await new Promise(resolve => setTimeout(resolve, 20));
  bridge.cleanup();

  // Verify every non-notranslate labeled DOM text unit was discovered by the bridge.
  const expectedCounts = new Map();
  for (const unit of expectedBridgeUnits) {
    expectedCounts.set(unit.text, (expectedCounts.get(unit.text) || 0) + 1);
  }
  const discoveredCounts = new Map();
  for (const item of captured) {
    discoveredCounts.set(item.text, (discoveredCounts.get(item.text) || 0) + 1);
  }
  const missingUnits = [];
  for (const [text, count] of expectedCounts.entries()) {
    const got = discoveredCounts.get(text) || 0;
    if (got < count) missingUnits.push({ text, expected: count, discovered: got });
  }
  const unexpectedUnits = [];
  for (const [text, count] of discoveredCounts.entries()) {
    const exp = expectedCounts.get(text) || 0;
    if (count > exp) unexpectedUnits.push({ text, expected: exp, discovered: count });
  }

  return {
    captured,
    discoveryAudit: {
      totalDomUnits: expectedDomUnits.length,
      excludedNotranslateUnits: expectedDomUnits.length - expectedBridgeUnits.length,
      expectedBridgeUnits: expectedBridgeUnits.length,
      discoveredUnits: captured.length,
      missingUnits,
      unexpectedUnits,
      allAccountedFor: missingUnits.length === 0 && unexpectedUnits.length === 0,
    },
  };
}

/**
 * Verify actual PageTranslationScheduler enqueue + fluid-filter + batch dispatch
 * behavior (without live network requests).
 */
async function verifySchedulerDispatch(fixture, discoveredNodes) {
  const scheduler = new PageTranslationScheduler();
  const sessionId = `sched-${fixture.id}`;
  const sessionContext = { sessionId };
  const dispatchedBatches = [];

  scheduler.setSettings({
    targetLanguage: fixture.targetLanguage,
    translationApi: 'google-v2',
    lazyLoading: false,
    translateAfterScrollStop: false,
    maxConcurrentFlushes: 1,
    poolDelay: 0,
  });
  scheduler.setTranslationState(true, sessionId, sessionContext);

  scheduler._getBatchConfig = async () => ({
    providerRegistryId: 'google-v2',
    targetLanguage: fixture.targetLanguage,
    chunkSize: 250,
    maxChars: 4000,
    isAI: false,
    lazyLoading: false,
  });

  scheduler._executeBatchRequest = async (batch, config) => {
    dispatchedBatches.push({
      itemCount: batch.length,
      texts: batch.map(item => item.text),
      sourceLanguage: AUTO_DETECT_VALUE,
      targetLanguage: config.targetLanguage,
      scriptFlags: batch.map(item => item.matchesTargetScript),
      scriptPure: new Set(batch.map(item => item.matchesTargetScript)).size <= 1,
    });
    batch.forEach(item => scheduler._resolveItem(item, item.text, 'translated'));
  };

  const enqueuePromises = discoveredNodes.map(item =>
    scheduler.enqueue(item.text, sessionContext, item.score || 1, item.node),
  );
  const expectedEnqueued = discoveredNodes.filter(item => item.shouldTranslate).length;
  await scheduler.flush();
  await Promise.all(enqueuePromises);
  scheduler.stop('completed');

  const dispatchedItems = dispatchedBatches.reduce((sum, b) => sum + b.itemCount, 0);
  const allBatchesScriptPure = dispatchedBatches.every(b => b.scriptPure);
  const allBatchesAutoSource = dispatchedBatches.every(b => b.sourceLanguage === AUTO_DETECT_VALUE);

  return {
    expectedEnqueued,
    enqueuedCount: scheduler.totalTasks,
    dispatchedItems,
    batchCount: dispatchedBatches.length,
    allBatchesScriptPure,
    allBatchesAutoSource,
    passed:
      scheduler.totalTasks === expectedEnqueued
      && dispatchedItems === expectedEnqueued
      && allBatchesScriptPure
      && allBatchesAutoSource,
  };
}

/**
 * Verify PR #553 independent batch-level AUTO source resolution using the real
 * production OperationSourceLanguageResolver.
 */
async function verifyPr553() {
  const results = [];
  for (const testCase of PR553_BATCH_CASES) {
    const batchResults = [];
    let allPassed = true;
    for (const batch of testCase.batches) {
      const resolved = await resolveOperationSourceLanguage({
        items: batch.items,
        sourceLanguage: testCase.requestedSourceLanguage,
        targetLanguage: testCase.targetLanguage,
        originalSourceLanguage: testCase.requestedSourceLanguage,
        mode: TranslationMode.Page,
        originalMode: TranslationMode.Page,
        providerName: 'google-v2',
        supportsBilingual: false,
      });
      const sourceMatch = resolved.effectiveSourceLanguage === batch.expectedEffectiveSource;
      const mixedMatch = batch.expectMixedRisk === undefined
        || resolved.mixedLanguageRisk === batch.expectMixedRisk;
      const sameLangAutoOk = !batch.expectSameLanguageAuto
        || resolved.effectiveSourceLanguage === 'auto';
      const passed = sourceMatch && mixedMatch && sameLangAutoOk;
      if (!passed) allPassed = false;
      batchResults.push({
        batchId: batch.id,
        expectedEffectiveSource: batch.expectedEffectiveSource,
        actualEffectiveSource: resolved.effectiveSourceLanguage,
        detectedSourceLanguage: resolved.detectedSourceLanguage,
        mixedLanguageRisk: resolved.mixedLanguageRisk,
        canBypassSequentialGate: resolved.canBypassSequentialGate,
        bypassReason: resolved.bypassReason,
        fallbackReason: resolved.fallbackReason,
        passed,
      });
    }
    results.push({
      id: testCase.id,
      description: testCase.description,
      passed: allPassed,
      batches: batchResults,
    });
  }
  return results;
}

async function runBenchmark() {
  statusEl.textContent = 'Running';
  outputEl.textContent = '';

  const detector = createMeasuredNativeDetector();
  const evaluator = createPolicyEvaluator({ detectNative: detector.detectNative });
  const startedAt = performance.now();
  const fixtureRecords = [];

  for (const fixture of FIXTURES) {
    const { captured: discovered, discoveryAudit } = await discoverFixtureNodes(fixture);
    const schedulerVerification = await verifySchedulerDispatch(fixture, discovered);
    const blockCache = new Map();
    const nodes = [];
    let evaluatedCount = 0;

    for (const item of discovered) {
      let policies;
      let nativeSample = null;
      if (!item.shouldTranslate || item.expect === 'ignore') {
        policies = Object.fromEntries(POLICY_IDS.map(id => [
          id,
          { skip: false, filteredByHelper: !item.shouldTranslate, reason: !item.shouldTranslate ? 'helper-filtered' : 'expected-ignore', calls: 0 },
        ]));
      } else {
        evaluatedCount += 1;
        nativeSample = await detector.detectNative(item.text);
        policies = await evaluator.evaluateNode({
          text: item.text,
          targetLanguage: fixture.targetLanguage,
          blockElement: item.blockElement,
          root: fixtureHost,
          blockCache,
        });
      }

      nodes.push({
        text: item.text,
        length: item.text.length,
        nodeType: item.nodeType,
        shouldTranslate: item.shouldTranslate,
        expect: item.expect,
        segmentKind: item.segmentKind,
        reportedExact: item.reportedExact,
        nativeSample,
        policies,
      });
    }

    fixtureRecords.push({
      id: fixture.id,
      split: fixture.split,
      category: fixture.category,
      provenance: fixture.provenance,
      targetLanguage: fixture.targetLanguage,
      description: fixture.description,
      discoveredCount: discovered.length,
      evaluatedCount,
      discoveryAudit,
      schedulerVerification,
      nodes,
    });
  }

  fixtureHost.innerHTML = '';
  const pr553 = await verifyPr553();
  const elapsedMs = Number((performance.now() - startedAt).toFixed(2));

  const capture = {
    schemaVersion: BENCHMARK_SCHEMA_VERSION,
    capturedAt: new Date().toISOString(),
    browser: null,
    browserVersion: null,
    executionContext: location.href,
    elapsedMs,
    detectorStats: detector.getStats(),
    policies: POLICY_IDS,
    deterministicResults: {
      fixtures: fixtureRecords,
      pr553Verification: pr553,
    },
    liveProviderDistortion: {
      included: false,
      status: 'not-run-in-deterministic-harness',
      note: 'Live provider rewrite measurements (e.g., Google rewriting "من قبلا" -> "قبلا این کار را می کردم") are intentionally kept separate from deterministic discovery/detection benchmark results.',
    },
  };

  window.sameLanguageCapture = capture;
  outputEl.textContent = JSON.stringify({
    elapsedMs,
    fixtures: fixtureRecords.length,
    discoveryAllAccountedFor: fixtureRecords.every(f => f.discoveryAudit.allAccountedFor),
    schedulerAllPassed: fixtureRecords.every(f => f.schedulerVerification.passed),
    detectorStats: capture.detectorStats,
    pr553Passed: pr553.every(c => c.passed),
  }, null, 2);
  statusEl.textContent = 'Complete';
}

runBtn.addEventListener('click', () => {
  runBenchmark().catch((error) => {
    statusEl.textContent = `Benchmark failed: ${error?.message || String(error)}`;
    outputEl.textContent = error?.stack || String(error);
  });
});

window.sameLanguageReady = true;
