import browser from 'webextension-polyfill';
import { PageTranslationBridge } from '@/features/page-translation/PageTranslationBridge.js';
import { PageTranslationHelper } from '@/features/page-translation/PageTranslationHelper.js';
import { PageTranslationScheduler } from '@/features/page-translation/PageTranslationScheduler.js';
import { resolveOperationSourceLanguage } from '@/features/translation/core/OperationSourceLanguageResolver.js';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import { AUTO_DETECT_VALUE } from '@/shared/constants/core.js';
import { TranslationMode } from '@/shared/config/config.js';
import {
  BENCHMARK_SCHEMA_VERSION,
  DYNAMIC_FIXTURES,
  FIXTURES,
  PR553_BATCH_CASES,
  TRANSLATABLE_ATTRIBUTES,
  compareMultisets,
  countExpectedDomUnits,
  mountFixture,
  resolveExpectedAnnotation,
} from './fixtures.mjs';
import {
  POLICY_IDS,
  createPolicyEvaluator,
  extractBlockContextSnapshot,
  findEnclosingBlock,
  resolveContextRoot,
} from './policies.mjs';
import { shouldSkipSameLanguageItem } from '@/features/page-translation/utils/PageTranslationSameLanguageGuard.js';

const statusEl = document.querySelector('#status');
const outputEl = document.querySelector('#output');
const fixtureHost = document.querySelector('#fixture-host');
const runBtn = document.querySelector('#run');

const MAX_RECORDED_DETECTOR_ERRORS = 20;
const DISCOVERY_TIMEOUT_MS = 2000;

function createMeasuredNativeDetector() {
  let rawCalls = 0;
  let totalMs = 0;
  let errorCount = 0;
  const errors = [];
  const uniqueSamples = new Set();

  async function detectNative(text) {
    const sample = String(text || '').trim();
    if (!sample) return { isReliable: false, languages: [], apiError: false };
    uniqueSamples.add(sample);
    rawCalls += 1;
    const t0 = performance.now();
    let result;
    let apiError = false;
    try {
      result = await browser.i18n.detectLanguage(sample);
    } catch (error) {
      apiError = true;
      errorCount += 1;
      if (errors.length < MAX_RECORDED_DETECTOR_ERRORS) {
        errors.push({
          sample: sample.slice(0, 80),
          message: error?.message || String(error),
        });
      }
      result = { isReliable: false, languages: [] };
    }
    totalMs += performance.now() - t0;
    return {
      isReliable: result?.isReliable === true,
      languages: Array.isArray(result?.languages) ? result.languages : [],
      apiError,
    };
  }

  return {
    detectNative,
    getStats: () => ({
      rawCalls,
      uniqueSamples: uniqueSamples.size,
      totalMs: Number(totalMs.toFixed(2)),
      avgCallMs: rawCalls > 0 ? Number((totalMs / rawCalls).toFixed(3)) : 0,
      errorCount,
      errors,
    }),
  };
}

/**
 * Run real PageTranslationBridge discovery + NodesTranslator segmentation +
 * PageTranslationHelper.shouldTranslate() on one mounted HTML fixture,
 * and verify discovery completion and accounting against all labeled DOM text units.
 */
async function discoverFixtureNodes(fixture) {
  mountFixture(fixtureHost, fixture);
  const expectedDomUnits = countExpectedDomUnits(fixtureHost, {
    translatableAttributeNames: TRANSLATABLE_ATTRIBUTES,
  });
  const expectedBridgeUnits = expectedDomUnits.filter(u => u.segmentKind !== 'notranslate');

  const bridge = new PageTranslationBridge();
  const captured = [];
  const sessionContext = { sessionId: `bench-${fixture.id}` };
  let discoveryDrained = false;
  let resolveDrained;
  const drained = new Promise(resolve => { resolveDrained = resolve; });

  await bridge.initialize(
    {
      targetLanguage: fixture.targetLanguage,
      translationApi: 'google-v2',
      lazyLoading: false,
      autoTranslateOnDOMChanges: false,
      showOriginalOnHover: false,
      attributesToTranslate: [...TRANSLATABLE_ATTRIBUTES],
    },
    // Matches PageTranslationBridge contract:
    // onTranslateCallback(trimmedText, sessionContext, score, node, isEligible)
    async (trimmedText, callbackContext, score, node, isEligible) => {
      const numericScore = typeof score === 'number' && Number.isFinite(score) ? score : null;
      const shouldTranslate = PageTranslationHelper.shouldTranslate(trimmedText);
      const annotation = resolveExpectedAnnotation(node, fixtureHost);
      const blockElement = findEnclosingBlock(node, fixtureHost);
      captured.push({
        text: trimmedText,
        callbackContextMatched: callbackContext === sessionContext,
        score: numericScore,
        hasIsEligible: typeof isEligible === 'function',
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
    sessionContext,
    {
      onInitialDiscoveryDrained: () => {
        discoveryDrained = true;
        resolveDrained?.();
      },
    },
  );

  bridge.translate(fixtureHost);
  let timeoutId;
  const timeoutPromise = new Promise(resolve => {
    timeoutId = setTimeout(resolve, DISCOVERY_TIMEOUT_MS);
  });
  await Promise.race([drained, timeoutPromise]);
  clearTimeout(timeoutId);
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

  const invalidCallbackCount = captured.filter(
    item => !item.callbackContextMatched || typeof item.score !== 'number',
  ).length;

  return {
    captured,
    discoveryAudit: {
      discoveryDrained,
      discoveryTimedOut: !discoveryDrained,
      totalDomUnits: expectedDomUnits.length,
      excludedNotranslateUnits: expectedDomUnits.length - expectedBridgeUnits.length,
      expectedBridgeUnits: expectedBridgeUnits.length,
      discoveredUnits: captured.length,
      missingUnits,
      unexpectedUnits,
      invalidCallbackCount,
      allAccountedFor:
        discoveryDrained
        && missingUnits.length === 0
        && unexpectedUnits.length === 0
        && invalidCallbackCount === 0,
    },
  };
}

/**
 * Exercise the REAL PageTranslationScheduler._executeBatchRequest path and
 * capture outgoing PAGE_TRANSLATE_BATCH messages at the browser.runtime.sendMessage
 * boundary, returning deterministic mock responses.
 *
 * Accounts for legitimate Phase 2 same-language skips (`settlement.state === 'skipped'`)
 * and strictly verifies that skipped items never reach the provider.
 */
async function verifySchedulerDispatch(fixture, discoveredNodes) {
  const scheduler = new PageTranslationScheduler();
  const sessionId = `sched-${fixture.id}`;
  const sessionContext = { sessionId };
  const capturedMessages = [];
  const skippedTexts = [];
  const originalSendMessage = browser.runtime.sendMessage;

  browser.runtime.sendMessage = async (message) => {
    if (message?.action === MessageActions.PAGE_TRANSLATE_BATCH) {
      let parsedItems = [];
      let payloadParseError = null;
      try {
        parsedItems = JSON.parse(message.data?.text ?? '[]');
      } catch (error) {
        payloadParseError = error?.message || String(error);
      }
      capturedMessages.push({
        action: message.action,
        sourceLanguage: message.data?.sourceLanguage ?? null,
        targetLanguage: message.data?.targetLanguage ?? null,
        mode: message.data?.mode ?? null,
        itemCount: Array.isArray(parsedItems) ? parsedItems.length : 0,
        texts: Array.isArray(parsedItems) ? parsedItems.map(item => item.text) : [],
        payloadParseError,
      });
      return {
        success: true,
        translatedText: JSON.stringify(
          (Array.isArray(parsedItems) ? parsedItems : []).map(({ id, text }) => ({ id, text })),
        ),
      };
    }
    return { success: true };
  };

  let thrownError = null;
  try {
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

    const enqueuePromises = discoveredNodes.map(item =>
      scheduler.enqueue(item.text, sessionContext, item.score, item.node),
    );
    await scheduler.flush();
    const settlements = await Promise.all(enqueuePromises);
    const skippedByIndex = discoveredNodes.map(() => false);
    for (let i = 0; i < settlements.length; i++) {
      const settlement = settlements[i];
      if (settlement && settlement.__pageTranslationSettlement === true) {
        if (settlement.state === 'skipped') {
          skippedByIndex[i] = true;
          skippedTexts.push(settlement.text);
        } else {
          settlement.settle('accepted');
        }
      }
    }
    scheduler.stop('completed');
    verifySchedulerDispatch._lastSkippedByIndex = skippedByIndex;
  } catch (error) {
    thrownError = error?.message || String(error);
    verifySchedulerDispatch._lastSkippedByIndex = discoveredNodes.map(() => false);
  } finally {
    browser.runtime.sendMessage = originalSendMessage;
  }
  const skippedByIndex = verifySchedulerDispatch._lastSkippedByIndex;
  delete verifySchedulerDispatch._lastSkippedByIndex;

  const expectedTexts = discoveredNodes.filter(item => item.shouldTranslate).map(item => item.text);
  const expectedEnqueued = expectedTexts.length;
  const skippedCount = skippedTexts.length;
  const dispatchedTexts = capturedMessages.flatMap(m => m.texts);
  const dispatchedItems = capturedMessages.reduce((sum, m) => sum + m.itemCount, 0);
  const allBatchesAutoSource = capturedMessages.every(m => m.sourceLanguage === AUTO_DETECT_VALUE);
  const allBatchesTargetMatch = capturedMessages.every(m => m.targetLanguage === fixture.targetLanguage);
  const allBatchesPageMode = capturedMessages.every(m => m.mode === TranslationMode.Page);
  const noParseErrors = capturedMessages.every(m => !m.payloadParseError);

  // Subtract skipped multiset from expectedTexts to confirm exact non-skipped dispatch
  // AND prove zero skipped items reached the provider.
  const remainingExpectedCounts = new Map();
  for (const text of expectedTexts) {
    remainingExpectedCounts.set(text, (remainingExpectedCounts.get(text) || 0) + 1);
  }
  const skippedCounts = new Map();
  for (const text of skippedTexts) {
    skippedCounts.set(text, (skippedCounts.get(text) || 0) + 1);
    const next = (remainingExpectedCounts.get(text) || 0) - 1;
    if (next <= 0) remainingExpectedCounts.delete(text);
    else remainingExpectedCounts.set(text, next);
  }
  const dispatchedCounts = new Map();
  for (const text of dispatchedTexts) {
    dispatchedCounts.set(text, (dispatchedCounts.get(text) || 0) + 1);
  }

  let payloadsMatchExpected = remainingExpectedCounts.size === dispatchedCounts.size;
  if (payloadsMatchExpected) {
    for (const [text, count] of remainingExpectedCounts.entries()) {
      if (dispatchedCounts.get(text) !== count) {
        payloadsMatchExpected = false;
        break;
      }
    }
  }

  // Zero overlap between skipped texts and dispatched texts (strictly verify no skip leaked)
  const noSkippedReachedProvider = payloadsMatchExpected && [...skippedCounts.entries()].every(([text]) => {
    const totalExpectedForText = expectedTexts.filter(t => t === text).length;
    const totalSkippedForText = skippedCounts.get(text) || 0;
    const totalDispatchedForText = dispatchedCounts.get(text) || 0;
    return totalDispatchedForText === totalExpectedForText - totalSkippedForText;
  });

  return {
    usedRealExecuteBatchRequest: true,
    expectedEnqueued,
    enqueuedCount: scheduler.totalTasks,
    skippedCount,
    dispatchedItems,
    batchCount: capturedMessages.length,
    allBatchesAutoSource,
    allBatchesTargetMatch,
    allBatchesPageMode,
    noParseErrors,
    payloadsMatchExpected,
    noSkippedReachedProvider,
    skippedTexts,
    skippedByIndex,
    thrownError,
    passed:
      !thrownError
      && scheduler.totalTasks === expectedEnqueued
      && scheduler.skippedCount === skippedCount
      && dispatchedItems + skippedCount === expectedEnqueued
      && allBatchesAutoSource
      && allBatchesTargetMatch
      && allBatchesPageMode
      && noParseErrors
      && payloadsMatchExpected
      && noSkippedReachedProvider,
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

/**
 * Exercise real PageTranslationBridge + real PageTranslationScheduler dynamic
 * mutation rediscovery (`autoTranslateOnDOMChanges: true`) with deterministic
 * completion conditions (no fixed sleeps), real skip tracking, and persistent
 * `blockCache` invalidation.
 */
async function runDynamicScenarios(evaluator, detector) {
  const results = [];
  const DYNAMIC_TIMEOUT_MS = 3000;

  const waitWithTimeout = (promise, timeoutMs) => {
    let timerId;
    return Promise.race([
      promise.finally(() => clearTimeout(timerId)),
      new Promise(resolve => {
        timerId = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
      }),
    ]);
  };

  for (const scenario of DYNAMIC_FIXTURES) {
    fixtureHost.innerHTML = scenario.initialHtml;
    const bridge = new PageTranslationBridge();
    const scheduler = new PageTranslationScheduler();
    const sessionId = `dyn-sched-${scenario.id}`;
    const sessionContext = { sessionId };
    const originalSendMessage = browser.runtime.sendMessage;

    const initialCaptured = [];
    const postMutationCaptured = [];
    const initialEnqueuePromises = [];
    const postMutationEnqueuePromises = [];
    const initialDispatchedTexts = [];
    const postMutationDispatchedTexts = [];
    let phase = 'initial';
    let initialDiscoveryDrained = false;
    let resolveDrained;
    const drained = new Promise(resolve => { resolveDrained = resolve; });

    let expectedPostTexts = [];
    let resolveAllRediscovered;
    const allRediscoveredPromise = new Promise(resolve => { resolveAllRediscovered = resolve; });
    let rediscoveredResolved = false;
    const maybeResolveRediscovered = () => {
      if (rediscoveredResolved || expectedPostTexts.length === 0) return;
      const expectedCounts = new Map();
      for (const t of expectedPostTexts) expectedCounts.set(t, (expectedCounts.get(t) || 0) + 1);
      const seenCounts = new Map();
      for (const r of postMutationCaptured) seenCounts.set(r.text, (seenCounts.get(r.text) || 0) + 1);
      const allPresent = [...expectedCounts.entries()].every(([t, count]) => (seenCounts.get(t) || 0) >= count);
      if (allPresent) {
        rediscoveredResolved = true;
        resolveAllRediscovered();
      }
    };

    browser.runtime.sendMessage = async (message) => {
      if (message?.action === MessageActions.PAGE_TRANSLATE_BATCH) {
        const parsedItems = JSON.parse(message.data?.text ?? '[]');
        const texts = Array.isArray(parsedItems) ? parsedItems.map(item => item.text) : [];
        if (phase === 'initial') initialDispatchedTexts.push(...texts);
        else postMutationDispatchedTexts.push(...texts);
        return {
          success: true,
          translatedText: JSON.stringify(
            (Array.isArray(parsedItems) ? parsedItems : []).map(({ id, text }) => ({ id, text })),
          ),
        };
      }
      return { success: true };
    };

    let mutationApplied = false;
    let mutationBlockElement = null;
    let cachePopulatedBeforeMutation = false;
    let cacheInvalidated = false;
    let initialBlockDecision = null;
    let postMutationBlockDecision = null;
    let companionShortBefore = null;
    let companionShortCheck = null;
    let allSettled = false;
    let allDispatchMembershipValid = false;
    let policyChecks = [];
    let initialSkippedCount = 0;
    let postMutationSkippedCount = 0;
    let thrownError = null;

    try {
      scheduler.setSettings({
        targetLanguage: scenario.targetLanguage,
        translationApi: 'google-v2',
        lazyLoading: false,
        translateAfterScrollStop: false,
        maxConcurrentFlushes: 1,
        poolDelay: 0,
      });
      scheduler.setTranslationState(true, sessionId, sessionContext);
      scheduler._getBatchConfig = async () => ({
        providerRegistryId: 'google-v2',
        targetLanguage: scenario.targetLanguage,
        chunkSize: 250,
        maxChars: 4000,
        isAI: false,
        lazyLoading: false,
      });

      await bridge.initialize(
        {
          targetLanguage: scenario.targetLanguage,
          translationApi: 'google-v2',
          lazyLoading: false,
          autoTranslateOnDOMChanges: true,
          showOriginalOnHover: false,
          attributesToTranslate: [...TRANSLATABLE_ATTRIBUTES],
        },
        (trimmedText, callbackContext, score, node, isEligible) => {
          const enqueuePromise = scheduler.enqueue(trimmedText, callbackContext, score, node, isEligible);
          const record = { text: trimmedText, nodeType: node?.nodeType ?? null, node, promise: enqueuePromise };
          if (phase === 'initial') {
            initialCaptured.push(record);
            initialEnqueuePromises.push(enqueuePromise);
          } else {
            postMutationCaptured.push(record);
            postMutationEnqueuePromises.push(enqueuePromise);
            maybeResolveRediscovered();
          }
          return enqueuePromise;
        },
        sessionContext,
        {
          onInitialDiscoveryDrained: () => {
            initialDiscoveryDrained = true;
            resolveDrained?.();
          },
        },
      );

      bridge.translate(fixtureHost);
      await waitWithTimeout(drained, DYNAMIC_TIMEOUT_MS);

      // Flush and await all initial scheduler settlements deterministically.
      await scheduler.flush();
      const initialSettlements = await Promise.all(initialEnqueuePromises);
      initialSkippedCount = initialSettlements.filter(
        s => s && s.__pageTranslationSettlement === true && s.state === 'skipped',
      ).length;

      // Populate persistent blockCache BEFORE mutation so we actually exercise invalidation.
      const blockCache = new Map();
      const initialBlockElement = fixtureHost.querySelector('p') || fixtureHost;
      for (const item of initialCaptured) {
        const evalResult = await evaluator.evaluateNode({
          text: item.text,
          targetLanguage: scenario.targetLanguage,
          blockElement: findEnclosingBlock(item.node, fixtureHost) || initialBlockElement,
          root: fixtureHost,
          blockCache,
        });
        const cachedEntry = blockCache.get(initialBlockElement)?.get(scenario.targetLanguage);
        if (cachedEntry && !initialBlockDecision) {
          initialBlockDecision = { skip: cachedEntry.skip, reason: cachedEntry.reason };
        }
        if (evalResult['block-corroborated']?.reason?.startsWith('block-corroborated:')) {
          cachePopulatedBeforeMutation = true;
        }
      }
      if (!blockCache.get(initialBlockElement)?.has(scenario.targetLanguage)) {
        const snapshot = extractBlockContextSnapshot(initialBlockElement, fixtureHost);
        const blockDecision = snapshot
          ? await shouldSkipSameLanguageItem(snapshot, scenario.targetLanguage, { detectNative: detector.detectNative })
          : { skip: false, reason: 'empty-block-snapshot', calls: 0 };
        const perLang = blockCache.get(initialBlockElement) || new Map();
        perLang.set(scenario.targetLanguage, {
          skip: blockDecision.skip,
          reason: blockDecision.reason,
          snapshotLength: snapshot.length,
        });
        blockCache.set(initialBlockElement, perLang);
        initialBlockDecision ||= { skip: blockDecision.skip, reason: blockDecision.reason };
      }
      if (blockCache.get(initialBlockElement)?.has(scenario.targetLanguage)) {
        cachePopulatedBeforeMutation = true;
      }

      if (scenario.companionShortText) {
        const beforeEval = await evaluator.evaluateNode({
          text: scenario.companionShortText,
          targetLanguage: scenario.targetLanguage,
          blockElement: initialBlockElement,
          root: fixtureHost,
          blockCache,
        });
        companionShortBefore = beforeEval['block-corroborated'];
      }

      // Apply the expected mutation and verify it actually happened.
      phase = 'mutated';
      if (scenario.mutationType === 'characterData') {
        const targetEl = fixtureHost.querySelector(scenario.targetSelector);
        const textNode = targetEl?.firstChild;
        if (textNode && textNode.nodeType === Node.TEXT_NODE && textNode.nodeValue !== scenario.mutatedText) {
          expectedPostTexts = [scenario.mutatedText];
          mutationBlockElement = findEnclosingBlock(targetEl, fixtureHost) || initialBlockElement;
          textNode.nodeValue = scenario.mutatedText;
          mutationApplied = textNode.nodeValue === scenario.mutatedText;
        }
      } else if (scenario.mutationType === 'appendChildren') {
        const container = fixtureHost.querySelector(scenario.targetSelector);
        if (container) {
          const beforeCount = container.childNodes.length;
          expectedPostTexts = scenario.insertedNodes.map(s => s.text);
          mutationBlockElement = findEnclosingBlock(container, fixtureHost) || initialBlockElement;
          for (const spec of scenario.insertedNodes) {
            const el = document.createElement(spec.tag);
            el.setAttribute('data-expect', spec.expect);
            el.setAttribute('data-segment-kind', spec.segmentKind);
            el.textContent = spec.text;
            container.appendChild(el);
          }
          mutationApplied = container.childNodes.length === beforeCount + scenario.insertedNodes.length;
        }
      }

      // Invalidate the mutated block's entry in the SHARED blockCache (do not create a new Map).
      if (mutationBlockElement && blockCache.has(mutationBlockElement)) {
        cacheInvalidated = blockCache.delete(mutationBlockElement);
      }

      if (mutationApplied && expectedPostTexts.length > 0) {
        await waitWithTimeout(allRediscoveredPromise, DYNAMIC_TIMEOUT_MS);
        await scheduler.flush();
        const postSettlements = await Promise.all(postMutationEnqueuePromises);
        allSettled = postSettlements.length === postMutationCaptured.length
          && postSettlements.length > 0
          && postSettlements.every(
            s => s && s.__pageTranslationSettlement === true && (s.state === 'accepted' || s.state === 'skipped'),
          );
        postMutationSkippedCount = postSettlements.filter(
          s => s && s.__pageTranslationSettlement === true && s.state === 'skipped',
        ).length;

        const expectedLabelByText = new Map();
        if (scenario.mutationType === 'characterData') {
          expectedLabelByText.set(scenario.mutatedText, scenario.mutatedExpect || 'translate');
        } else if (scenario.mutationType === 'appendChildren') {
          for (const spec of scenario.insertedNodes) expectedLabelByText.set(spec.text, spec.expect);
        }

        // Preserve exact per-occurrence identity (never collapse repeated texts in a Map-by-text).
        const remainingExpectedDispatch = new Map();
        for (let i = 0; i < postMutationCaptured.length; i++) {
          const captured = postMutationCaptured[i];
          const settlement = postSettlements[i];
          const settlementState = settlement?.__pageTranslationSettlement === true ? settlement.state : null;
          const evalResult = await evaluator.evaluateNode({
            text: captured.text,
            targetLanguage: scenario.targetLanguage,
            blockElement: mutationBlockElement || initialBlockElement,
            root: resolveContextRoot(captured.node, fixtureHost),
            blockCache,
          });
          const guardDecision = evalResult['item-p4c-split'];
          const simulatedCandidate = evalResult['block-corroborated'];
          const expectedSettlementState = guardDecision.skip ? 'skipped' : 'accepted';
          const productionGuardSkipped = settlementState === 'skipped';
          if (!guardDecision.skip) {
            remainingExpectedDispatch.set(
              captured.text,
              (remainingExpectedDispatch.get(captured.text) || 0) + 1,
            );
          }
          const updatedBlockEntry = blockCache.get(mutationBlockElement || initialBlockElement)?.get(scenario.targetLanguage);
          if (updatedBlockEntry && !postMutationBlockDecision) {
            postMutationBlockDecision = { skip: updatedBlockEntry.skip, reason: updatedBlockEntry.reason };
          }
          policyChecks.push({
            occurrenceIndex: i,
            text: captured.text,
            expect: expectedLabelByText.get(captured.text) || 'translate',
            settlementState,
            expectedSettlementState,
            productionGuardSkipped,
            guardDecision,
            simulatedCandidate,
          });
        }

        const expectedDispatchTexts = [];
        for (const [text, count] of remainingExpectedDispatch.entries()) {
          for (let c = 0; c < count; c++) expectedDispatchTexts.push(text);
        }
        const dispatchCheck = compareMultisets(expectedDispatchTexts, postMutationDispatchedTexts);
        const dispatchedCountByText = new Map();
        for (const t of postMutationDispatchedTexts) {
          dispatchedCountByText.set(t, (dispatchedCountByText.get(t) || 0) + 1);
        }
        const consumedDispatch = new Map();
        for (const pc of policyChecks) {
          const already = consumedDispatch.get(pc.text) || 0;
          const available = dispatchedCountByText.get(pc.text) || 0;
          const assignedDispatch = !pc.guardDecision.skip && already < available;
          if (assignedDispatch) consumedDispatch.set(pc.text, already + 1);
          pc.dispatchedToProvider = assignedDispatch;
          pc.dispatchMembershipValid = pc.guardDecision.skip
            ? dispatchCheck.matches
            : (assignedDispatch && dispatchCheck.matches);
          pc.productionSkipMatchesGuard =
            pc.productionGuardSkipped === pc.guardDecision.skip
            && pc.settlementState === pc.expectedSettlementState
            && pc.dispatchMembershipValid;
        }
        allDispatchMembershipValid = dispatchCheck.matches
          && policyChecks.length > 0
          && policyChecks.every(c => c.dispatchMembershipValid);

        if (scenario.companionShortText && companionShortBefore) {
          const afterEval = await evaluator.evaluateNode({
            text: scenario.companionShortText,
            targetLanguage: scenario.targetLanguage,
            blockElement: mutationBlockElement || initialBlockElement,
            root: fixtureHost,
            blockCache,
          });
          const after = afterEval['block-corroborated'];
          const staleCacheReused = Boolean(
            companionShortBefore.skip === true && after.skip === true,
          );
          companionShortCheck = {
            text: scenario.companionShortText,
            before: companionShortBefore,
            after,
            staleCacheReused,
          };
        }
      }

      scheduler.stop('completed');
    } catch (error) {
      thrownError = error?.message || String(error);
    } finally {
      bridge.cleanup();
      browser.runtime.sendMessage = originalSendMessage;
    }

    const rediscoveredTexts = postMutationCaptured.map(r => r.text);
    const rediscoveryCheck = compareMultisets(expectedPostTexts, rediscoveredTexts);
    const allRediscovered = expectedPostTexts.length > 0 && rediscoveryCheck.matches;
    const allProductionSkipsMatchGuard = policyChecks.length > 0
      && policyChecks.every(c => c.productionSkipMatchesGuard);
    const noGuardFalseSkip = policyChecks.length > 0
      && policyChecks.every(c => c.expect !== 'translate' || !c.guardDecision.skip);
    const companionShortOk = !scenario.companionShortText
      || Boolean(
        companionShortCheck
        && companionShortCheck.before?.skip === true
        && companionShortCheck.after?.skip === false
        && companionShortCheck.staleCacheReused === false,
      );

    results.push({
      id: scenario.id,
      dataset: scenario.dataset,
      split: scenario.split,
      category: scenario.category,
      targetLanguage: scenario.targetLanguage,
      description: scenario.description,
      initialDiscoveryDrained,
      mutationApplied,
      initialCapturedCount: initialCaptured.length,
      initialDispatchedCount: initialDispatchedTexts.length,
      initialSkippedCount,
      postMutationCapturedCount: postMutationCaptured.length,
      postMutationDispatchedCount: postMutationDispatchedTexts.length,
      postMutationDispatchedTexts,
      postMutationSkippedCount,
      expectedMutatedTexts: expectedPostTexts,
      rediscoveredTexts,
      allRediscovered,
      allSettled,
      allDispatchMembershipValid,
      simulatedBlockCacheScope: 'benchmark-only-phase2-has-no-block-cache',
      cachePopulatedBeforeMutation,
      cacheInvalidated,
      initialBlockDecision,
      postMutationBlockDecision,
      companionShortCheck,
      policyChecks,
      allProductionSkipsMatchGuard,
      noGuardFalseSkip,
      thrownError,
      passed:
        !thrownError
        && initialDiscoveryDrained
        && mutationApplied
        && allRediscovered
        && allSettled
        && allDispatchMembershipValid
        && cachePopulatedBeforeMutation
        && cacheInvalidated
        && companionShortOk
        && allProductionSkipsMatchGuard
        && noGuardFalseSkip,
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

    const perItemMismatches = [];
    const schedulerFalseSkips = [];
    const skippedByIndex = schedulerVerification.skippedByIndex;
    delete schedulerVerification.skippedByIndex;

    for (let i = 0; i < discovered.length; i++) {
      const item = discovered[i];
      const schedulerSkipped = skippedByIndex?.[i] === true;
      let policies;
      let nativeSample = null;
      if (!item.shouldTranslate || item.expect === 'ignore') {
        policies = Object.fromEntries(POLICY_IDS.map(id => [
          id,
          { skip: false, filteredByHelper: !item.shouldTranslate, reason: !item.shouldTranslate ? 'helper-filtered' : 'expected-ignore', calls: 0, evalMs: 0 },
        ]));
      } else {
        evaluatedCount += 1;
        nativeSample = await detector.detectNative(item.text);
        policies = await evaluator.evaluateNode({
          text: item.text,
          targetLanguage: fixture.targetLanguage,
          blockElement: item.blockElement,
          root: resolveContextRoot(item.node, fixtureHost),
          blockCache,
        });
        const expectedGuardSkip = policies['item-p4c-split']?.skip === true;
        if (schedulerSkipped !== expectedGuardSkip) {
          perItemMismatches.push({
            index: i,
            text: item.text,
            schedulerSkipped,
            guardSkipped: expectedGuardSkip,
            guardReason: policies['item-p4c-split']?.reason ?? null,
          });
        }
        if (schedulerSkipped && item.expect === 'translate') {
          schedulerFalseSkips.push({
            index: i,
            text: item.text,
            expect: item.expect,
            guardReason: policies['item-p4c-split']?.reason ?? null,
          });
        }
      }

      nodes.push({
        text: item.text,
        length: item.text.length,
        score: item.score,
        nodeType: item.nodeType,
        shouldTranslate: item.shouldTranslate,
        expect: item.expect,
        segmentKind: item.segmentKind,
        reportedExact: item.reportedExact,
        schedulerSkipped,
        nativeSample,
        policies,
      });
    }

    schedulerVerification.perItemGuardMatches = perItemMismatches.length === 0;
    schedulerVerification.perItemMismatches = perItemMismatches;
    schedulerVerification.schedulerFalseSkips = schedulerFalseSkips;
    schedulerVerification.passed = schedulerVerification.passed && schedulerVerification.perItemGuardMatches;

    fixtureRecords.push({
      id: fixture.id,
      dataset: fixture.dataset ?? 'phase2',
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
  const dynamicScenarios = await runDynamicScenarios(evaluator, detector);
  fixtureHost.innerHTML = '';
  const pr553 = await verifyPr553();
  const detectorStats = detector.getStats();
  const elapsedMs = Number((performance.now() - startedAt).toFixed(2));

  const invalidReasons = [];
  if (detectorStats.errorCount > 0) {
    invalidReasons.push(`detector-api-errors:${detectorStats.errorCount}`);
  }
  for (const f of fixtureRecords) {
    if (f.discoveryAudit.discoveryTimedOut) {
      invalidReasons.push(`discovery-timeout:${f.id}`);
    } else if (!f.discoveryAudit.allAccountedFor) {
      invalidReasons.push(`discovery-accounting-failed:${f.id}`);
    }
    if (!f.schedulerVerification.passed) {
      invalidReasons.push(`scheduler-verification-failed:${f.id}`);
    }
  }
  for (const d of dynamicScenarios) {
    if (!d.passed) invalidReasons.push(`dynamic-scenario-failed:${d.id}`);
  }
  for (const c of pr553) {
    if (!c.passed) invalidReasons.push(`pr553-failed:${c.id}`);
  }

  const runValidity = {
    valid: invalidReasons.length === 0,
    invalidReasons,
  };

  const capture = {
    schemaVersion: BENCHMARK_SCHEMA_VERSION,
    capturedAt: new Date().toISOString(),
    browser: null,
    browserVersion: null,
    executionContext: location.href,
    elapsedMs,
    detectorStats,
    runValidity,
    policies: POLICY_IDS,
    deterministicResults: {
      fixtures: fixtureRecords,
      dynamicScenarios,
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
    valid: runValidity.valid,
    invalidReasons,
    discoveryAllAccountedFor: fixtureRecords.every(f => f.discoveryAudit.allAccountedFor),
    schedulerAllPassed: fixtureRecords.every(f => f.schedulerVerification.passed),
    detectorStats,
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
