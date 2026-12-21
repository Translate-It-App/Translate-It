// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createSuccessfulReplyGate } from './e2e-benchmark/successful-reply-gate.mjs';
import { createSuccessfulReplyBoundaryPlugin } from './e2e-benchmark/build.mjs';
import {
  createRawDOMMutationEvidence,
  createWorkerNetworkEventRouter,
  classifyStaleSuccessProviderOwner,
  gateCleanupDisposition,
  installSuccessfulReplyProbe,
  parseSuccessfulReplyProbeSelection,
  resolveCleanupSessionEvidence,
  validateReplacementDiscoverySnapshot,
  validateCleanupInvalidation,
  validateReplacementStability,
  validateRawDOMMutationEvidence,
  validateRuntimeResources,
  validateWorkerNetworkCompletion,
  validateStaleSuccessEvidence,
  validateSuccessfulReplyCapture,
  teardownSuccessfulReplyGate,
} from './e2e-benchmark/successful-reply-probes.mjs';

const schedulerBoundary = vi.hoisted(() => {
  const runtime = { sendMessage: vi.fn() };
  return {
    runtime,
    safeSendMessage: vi.fn((...args) => runtime.sendMessage(...args)),
    sendRegularMessage: vi.fn(() => Promise.resolve({ success: true })),
  };
});

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: { ...schedulerBoundary.runtime, onMessage: { addListener: vi.fn(), removeListener: vi.fn() } },
    storage: { local: { get: vi.fn(), set: vi.fn() }, sync: { get: vi.fn(), set: vi.fn() } },
  },
}));
vi.mock('@/core/extensionContext.js', () => ({
  default: { safeSendMessage: vi.fn(), isValidSync: vi.fn(() => true), isContextError: vi.fn(() => false), handleContextError: vi.fn() },
}));
vi.mock('@/features/translation/core/ProviderConfigurations.js', async importOriginal => ({
  ...await importOriginal(),
  getProviderConfiguration: vi.fn(() => ({})),
}));
vi.mock('@/features/page-translation/utils/PageTranslationQueueFilter.js', () => ({ PageTranslationQueueFilter: { process: vi.fn() } }));
vi.mock('@/features/page-translation/utils/PageTranslationFluidFilter.js', () => ({ PageTranslationFluidFilter: { process: vi.fn() } }));
vi.mock('@/features/page-translation/PageTranslationHelper.js', () => ({
  PageTranslationHelper: { shouldTranslate: vi.fn(() => true), getNearestSemanticContainer: vi.fn(() => null) },
}));
vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: vi.fn(() => ({ debug: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), init: vi.fn(), debugLazy: vi.fn() })),
}));
vi.mock('@/shared/error-management/ErrorMatcher.js', () => ({ isFatalError: vi.fn(() => false), matchErrorToType: vi.fn(() => 'UNKNOWN') }));
vi.mock('@/shared/messaging/core/UnifiedMessaging.js', () => ({
  safeSendMessage: schedulerBoundary.safeSendMessage,
  sendRegularMessage: schedulerBoundary.sendRegularMessage,
}));
vi.mock('@/config.js', () => ({
  getTranslationApiAsync: vi.fn(async () => 'google'),
  getTargetLanguageAsync: vi.fn(async () => 'en'),
  getWholePageMaxCharsAsync: vi.fn(async () => 50_000),
  getWholePageAiMaxCharsAsync: vi.fn(async () => 50_000),
}));
vi.mock('@/shared/config/config.js', async importOriginal => {
  const actual = await importOriginal();
  return {
    ...actual,
    getAIConversationHistoryEnabledAsync: vi.fn(async () => false),
    getAIContextTranslationEnabledAsync: vi.fn(async () => false),
    getPromptBASEAIBatchAsync: vi.fn(async () => 'Translate $_{COUNT} items. $_{TEXT}'),
    getPromptAsync: vi.fn(async () => 'Translate from $_{SOURCE} to $_{TARGET}.'),
  };
});

import { PageTranslationScheduler } from '@/features/page-translation/PageTranslationScheduler.js';
import { OptimizedJsonHandler } from '@/features/translation/core/managers/OptimizedJsonHandler.js';
import { AIConversationHelper } from '@/features/translation/providers/utils/AIConversationHelper.js';
import { TranslationMode } from '@/shared/config/config.js';
import { CUSTOM_FIXTURE_URL, mapCustomStaleSuccessResponse } from './e2e-benchmark/custom-fixture.mjs';
import { classifyHeldFetchRelease, matchProviderPhysicalRoot, resolveCustomProviderRoot, selectCustomProviderRoot } from './e2e-benchmark/cancellation-probes.mjs';
import { isValidatedStaleCancellation, parseCustomStaleSuccessScheduling, selectCustomPhysicalOperation, validateStaleSiblingDrain } from './e2e-benchmark/successful-reply-probes.mjs';
import { classifyStaleSiblingCancellation, selectDelayedStaleResponses, waitForHeldFetchCancellationEvidence } from './e2e-benchmark/stale-success-runner.mjs';
import { shouldRunProviderPerformanceLane } from './e2e-benchmark/scenario-plan.mjs';
import { installTimedCallThrough } from './e2e-benchmark/trace.mjs';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('successful stale Page reply probe', () => {
  it('selects every uniquely correlated concurrent A sibling for ordered post-invalidation settlement', () => {
    const first = { record: { role: 'stale-A-sibling', requestId: 'fetch-2', batchMessageId: 'batch-2',
      networkId: 'network-2', targetId: 'target-cdp' }, pageSessionId: 'A' };
    const second = { record: { role: 'stale-A-sibling', requestId: 'fetch-3', batchMessageId: 'batch-3',
      networkId: 'network-3', targetId: 'target-cdp' }, pageSessionId: 'A' };
    const unrelated = { ...first, record: { ...first.record, requestId: 'fetch-B' }, pageSessionId: 'B' };
    expect(selectDelayedStaleResponses([first, unrelated, second], 'A', 'batch-1')).toMatchObject({
      requests: [first, second], issues: [],
    });
    expect(selectDelayedStaleResponses([first, { ...second, record: { ...second.record, requestId: 'fetch-2' } }], 'A', 'batch-1')
      .issues).toContain('delayed A responses contain duplicate Fetch or provider message identities');
    expect(selectDelayedStaleResponses([first], 'A', 'batch-2').issues)
      .toContain('delayed A response lacks unique held Fetch/provider correlation');
    expect(selectDelayedStaleResponses([], 'A', 'batch-1').issues)
      .toContain('no concurrent held A sibling response was observed for A');
  });

  it('classifies a sibling only after exact post-invalidation cancellation settles every layer', () => {
    const evidence = {
      held: {
        requestId: 'fetch-A2', sessionId: 'cdp-session', targetId: 'target-cdp',
        networkId: 'network-A2',
        pageSessionId: 'page-A', batchMessageId: 'batch-A2', invalidationSequence: 12,
        controllerAbortedAtPause: false, controllerAbortedAfterInvalidation: { aborted: true },
      },
      releaseOutcome: { ok: false, error: 'Invalid InterceptionId.' },
      root: { sessionId: 'page-A', messageId: 'batch-A2', status: 'rejected', settledSequence: 18 },
      physical: { sessionId: 'page-A', messageId: 'batch-A2', status: 'rejected',
        controllerAbortedAtEnd: true, settledSequence: 17 },
      abort: { sessionId: 'page-A', messageId: 'batch-A2', sequence: 14 },
      networkEvent: { sessionId: 'cdp-session', targetId: 'target-cdp', params: {
        requestId: 'network-A2', canceled: true, errorText: 'net::ERR_ABORTED',
      } },
    };
    expect(classifyStaleSiblingCancellation(evidence)).toMatchObject({ ok: true, issues: [] });
    expect(classifyStaleSiblingCancellation({
      ...evidence,
      networkEvent: { ...evidence.networkEvent, params: { ...evidence.networkEvent.params, requestId: 'wrong-network-id' } },
    }).ok).toBe(false);
    expect(classifyStaleSiblingCancellation({
      ...evidence, held: { ...evidence.held, controllerAbortedAtPause: true },
    }).ok).toBe(false);
    expect(classifyStaleSiblingCancellation({
      ...evidence, networkEvent: { ...evidence.networkEvent, params: { ...evidence.networkEvent.params, canceled: false } },
    }).ok).toBe(false);
    expect(classifyStaleSiblingCancellation({
      ...evidence, physical: { ...evidence.physical, status: 'fulfilled' },
    }).ok).toBe(false);
  });

  it('correlates the real Page batch conversion to AI-generated positional Custom wire IDs', async () => {
    const pageItems = [{ id: 'page-item-41', t: 'first source' }, { id: 'page-item-92', t: 'second source' }];
    let texts;
    let options;
    const provider = {
      constructor: { batchStrategy: 'json', isAI: true },
      async translate(input, _source, _target, passedOptions) {
        texts = input;
        options = passedOptions;
        return input;
      },
    };
    await OptimizedJsonHandler.prototype._performBatchCall.call(
      {}, provider, pageItems, 'en', 'fr', TranslationMode.Page, undefined,
      'page-message-1', 'page-session-1', {}, null, null, null, null, false, null, null, false,
    );

    expect(texts).toEqual(['first source', 'second source']);
    expect(options).toMatchObject({ messageId: 'page-message-1', sessionId: 'page-session-1' });
    const prepared = await AIConversationHelper.preparePromptAndText(
      texts, 'en', 'fr', TranslationMode.Page, 'ai', options.sessionId,
    );
    const conversation = await AIConversationHelper.getConversationMessages(
      options.sessionId, 'Custom', prepared.userText, prepared.systemPrompt, TranslationMode.Page,
      { conversationParticipates: false },
    );
    const emittedBody = JSON.stringify({ messages: conversation.messages });
    const request = JSON.parse(conversation.messages.find(message => message.role === 'user').content);
    expect(request.translations).toEqual([
      { id: '0', text: 'first source' },
      { id: '1', text: 'second source' },
    ]);
    const root = {
      sessionId: options.sessionId, messageId: options.messageId,
      ids: pageItems.map(item => item.id), texts,
      status: 'pending', controllerAborted: false,
    };
    const physical = {
      kind: 'provider.physical', sessionId: options.sessionId, messageId: options.messageId,
      url: CUSTOM_FIXTURE_URL, method: 'POST', status: 'pending', requestBody: emittedBody,
    };
    expect(selectCustomProviderRoot({
      roots: [root], operations: [physical], wireIds: ['0', '1'], texts,
      url: CUSTOM_FIXTURE_URL, method: 'POST',
    }).root).toBe(root);
    expect(selectCustomPhysicalOperation({
      operations: [physical], sessionId: options.sessionId, messageId: options.messageId,
      wireIds: ['0', '1'], texts,
    }).ok).toBe(true);
  });

  it('parses only explicit isolated stale-success cases', () => {
    expect(parseSuccessfulReplyProbeSelection()).toEqual([]);
    expect(parseSuccessfulReplyProbeSelection('replacement,stop,restore,custom-stale-success')).toEqual(['replacement', 'stop', 'restore', 'custom-stale-success']);
    expect(() => parseSuccessfulReplyProbeSelection('stop,stop')).toThrow('Duplicate');
    expect(() => parseSuccessfulReplyProbeSelection('unknown')).toThrow('Unsupported');
    expect(parseCustomStaleSuccessScheduling()).toBe('fluid');
    expect(parseCustomStaleSuccessScheduling('fluid')).toBe('fluid');
    expect(() => parseCustomStaleSuccessScheduling('on-stop')).toThrow('on-stop is unsupported');
  });

  it('dispatches Custom stale-success away from provider performance while preserving Edge performance dispatch', () => {
    const customLane = { lane: 'provider', provider: 'custom', optimizationLevel: 3 };
    const edgeLane = { lane: 'provider', provider: 'edge', optimizationLevel: 3 };
    expect(shouldRunProviderPerformanceLane(customLane, true)).toBe(false);
    expect(shouldRunProviderPerformanceLane(customLane, false)).toBe(true);
    expect(shouldRunProviderPerformanceLane(edgeLane, false)).toBe(true);
    expect(shouldRunProviderPerformanceLane(null, true)).toBe(false);
  });

  it('transforms only the exact opt-in Page safeSendMessage await boundary and fails on source drift', () => {
    const plugin = createSuccessfulReplyBoundaryPlugin();
    const schedulerId = '/repo/src/features/page-translation/PageTranslationScheduler.js';
    const source = [
      "import { sendRegularMessage, safeSendMessage } from '@/shared/messaging/core/UnifiedMessaging.js';",
      "const result = await safeSendMessage(batchMessage, 'page-translation-batch');",
    ].join('\n');
    expect(plugin.transform(source, '/repo/src/other/Worker.js')).toBeNull();
    const transformed = plugin.transform(source, schedulerId);
    expect(transformed.code).toContain('safeSendMessage as benchmarkProductionSafeSendMessage');
    expect(transformed.code).toContain('intercept.call(globalThis.__pageTranslationBenchmark, args[0], sourcePromise)');
    expect(transformed.code).toContain("const result = await safeSendMessage(batchMessage, 'page-translation-batch');");
    expect(plugin.assertApplied()).toEqual([schedulerId]);

    const drifted = createSuccessfulReplyBoundaryPlugin();
    expect(() => drifted.transform(source.replace('safeSendMessage(batchMessage', 'sendMessage(batchMessage'), schedulerId))
      .toThrow('boundary drifted');
    expect(() => createSuccessfulReplyBoundaryPlugin().assertApplied()).toThrow('found 0');
  });

  it('pins the opt-in build shim to the actual safeSendMessage import and awaited Page batch call', () => {
    const plugin = createSuccessfulReplyBoundaryPlugin();
    const schedulerId = '/repo/src/features/page-translation/PageTranslationScheduler.js';
    const source = [
      "import { sendRegularMessage, safeSendMessage } from '@/shared/messaging/core/UnifiedMessaging.js';",
      "const result = await safeSendMessage(batchMessage, 'page-translation-batch');",
    ].join('\n');
    expect(plugin.transform(source, '/repo/src/other/Worker.js')).toBeNull();
    const transformed = plugin.transform(source, schedulerId);
    expect(transformed.code).toContain('safeSendMessage as benchmarkProductionSafeSendMessage');
    expect(transformed.code).toContain('intercept.call(globalThis.__pageTranslationBenchmark, args[0], sourcePromise)');
    expect(transformed.code).toContain("const result = await safeSendMessage(batchMessage, 'page-translation-batch');");
    expect(plugin.assertApplied()).toEqual([schedulerId]);

    const drifted = createSuccessfulReplyBoundaryPlugin();
    expect(() => drifted.transform(source.replace('safeSendMessage(batchMessage', 'sendMessage(batchMessage'), schedulerId))
      .toThrow('boundary drifted');
    expect(() => createSuccessfulReplyBoundaryPlugin().assertApplied()).toThrow('found 0');
  });

  it('holds only the first exact successful Page reply and observes the real stale ownership guard', async () => {
    const source = deferred();
    const captured = deferred();
    const calls = [];
    const runtime = {
      sendMessage(message, callback) {
        calls.push({ receiver: this, message, callback });
        return source.promise;
      },
    };
    const originalSend = runtime.sendMessage;
    const context = Symbol('scheduler-session-A');
    const scheduler = {
      translationSessionId: 'session-A',
      sessionContext: context,
      _executeBatchRequest(batch, config, flushContext, sessionId) {
        const message = {
          action: 'page-translate-batch', messageId: 'batch-A',
          data: { sessionId, text: JSON.stringify(batch) },
        };
        return runtime.sendMessage(message, 'callback-arg').then(response => ({ response, owns: this._ownsFlushSession(sessionId, flushContext) }));
      },
      _ownsFlushSession() { return false; },
    };
    const probe = installSuccessfulReplyProbe({
      runtime, scheduler, timeoutMs: 1_000,
      gateFactory: options => {
        return createSuccessfulReplyGate({ ...options, onEvent: event => {
          options.onEvent(event);
          if (event.type === 'captured') captured.resolve();
        } });
      },
    });
    probe.arm();
    const messageBatch = [{ id: 'target-1', text: 'source text' }];
    const promise = scheduler._executeBatchRequest(messageBatch, {}, context, 'session-A');
    const response = { success: true, translatedText: 'genuine source response' };
    source.resolve(response);
    await captured.promise;
    const preRelease = probe.snapshot();
    expect(preRelease.gate).toMatchObject({ status: 'captured', captured: true, released: false, settled: false, pending: true });
    const capture = validateSuccessfulReplyCapture({
      expectedSessionId: 'session-A', selectedBatch: preRelease.selectedBatch,
      capturedMessage: preRelease.capturedMessage, gateSnapshot: preRelease.gate,
    });
    expect(capture).toMatchObject({ ok: true, issues: [] });
    expect(probe.release()).toBe(true);
    const result = await promise;
    expect(result).toEqual({ response, owns: false });
    expect(result.response).toBe(response);
    expect(calls).toEqual([{ receiver: runtime, message: expect.objectContaining({ messageId: 'batch-A' }), callback: 'callback-arg' }]);
    const afterRelease = probe.snapshot();
    expect(afterRelease.staleGuard).toMatchObject({ sessionId: 'session-A', messageId: 'batch-A', ownsSession: false, afterRelease: true });
    expect(afterRelease.guardDiagnostics).toEqual(expect.arrayContaining([expect.objectContaining({
      sessionId: 'session-A', messageId: 'batch-A', contextMapLookupMatched: true,
      executionStackContainsSelected: false, inFlightExecutionCount: 1, exactSelectedExecution: true,
    })]));
    expect(afterRelease.guardInstallations).toEqual(expect.arrayContaining([expect.objectContaining({
      selectedSessionId: 'session-A', ownWrapperRetained: true, currentMethodName: 'wrapped',
    })]));
    expect(afterRelease.gate).toMatchObject({ status: 'released', released: true, settled: true, pending: false, success: true });
    probe.close();
    expect(runtime.sendMessage).toBe(originalSend);
    expect(scheduler._ownsFlushSession()).toBe(false);
  });

  it('preserves a successful reply but exposes missing live guard calls instead of fabricating stale evidence', async () => {
    const source = deferred();
    const captured = deferred();
    const runtime = { sendMessage: vi.fn(() => source.promise) };
    const context = Symbol('selected-context');
    const scheduler = {
      translationSessionId: 'A', sessionContext: context,
      _executeBatchRequest(batch, _config, flushContext, sessionId) {
        return runtime.sendMessage({
          action: 'page-translate-batch', messageId: 'batch-without-guard',
          data: { sessionId, text: JSON.stringify(batch) },
        });
      },
      _ownsFlushSession() { throw new Error('original guard was not expected to run'); },
    };
    const probe = installSuccessfulReplyProbe({
      runtime, scheduler,
      gateFactory: options => createSuccessfulReplyGate({
        ...options,
        onEvent: event => { options.onEvent(event); if (event.type === 'captured') captured.resolve(); },
      }),
    });
    probe.arm();
    const execution = scheduler._executeBatchRequest([{ id: 'target-1', text: 'source' }], {}, context, 'A');
    source.resolve({ success: true, translatedText: 'original-response' });
    await captured.promise;
    expect(probe.release()).toBe(true);
    await expect(execution).resolves.toMatchObject({ success: true, translatedText: 'original-response' });
    const snapshot = probe.snapshot();
    expect(snapshot.guardDiagnostics).toEqual([]);
    expect(snapshot.staleGuard).toBeNull();
    expect(validateStaleSuccessEvidence({
      gate: { ...snapshot.gate, releaseOrder: 2 },
      invalidation: { confirmed: true, order: 1 },
      batch: { sessionId: 'A', messageId: 'batch-without-guard' },
      guard: snapshot.staleGuard,
      acceptedAIds: [], expectedIds: [], acceptedBIds: [], domValues: [],
      schedulerBatchSettled: true, postInvalidationOk: true, domNoUnexpectedWrites: true, bStateStable: true,
    }).ok).toBe(false);
    probe.close();
  });

  it('installs on the scheduler prototype before construction and captures the real Symbol-owned batch', async () => {
    const source = deferred();
    const captured = deferred();
    schedulerBoundary.runtime.sendMessage.mockReturnValue(source.promise);
    let safeSendSucceeded = false;
    let probe;
    schedulerBoundary.safeSendMessage.mockImplementation((message, ...args) => {
      const safeSendPromise = schedulerBoundary.runtime.sendMessage(message, ...args).then(response => {
        safeSendSucceeded = true;
        return response;
      });
      return probe.interceptSchedulerBatchReply(message, safeSendPromise);
    });
    const originalPrototypeExecute = PageTranslationScheduler.prototype._executeBatchRequest;
    const originalPrototypeGuard = PageTranslationScheduler.prototype._ownsFlushSession;
    probe = installSuccessfulReplyProbe({
      scheduler: PageTranslationScheduler.prototype,
      gateFactory: options => createSuccessfulReplyGate({
        ...options,
        onEvent: event => { options.onEvent(event); if (event.type === 'captured') captured.resolve(); },
      }),
    });
    probe.arm();
    const scheduler = new PageTranslationScheduler();
    const contextA = Symbol('real-page-session-context');
    scheduler.setTranslationState(true, 'real-session-A', contextA);
    const item = { id: 'target-real', text: 'source', settled: false, resolve: vi.fn() };
    scheduler._trackBatch([item]);
    const execution = scheduler._executeBatchRequest([item], { providerRegistryId: 'google', targetLanguage: 'en' }, contextA, 'real-session-A');
    source.resolve({ success: true, translatedText: JSON.stringify([{ id: item.id, text: 'translated' }]) });
    await captured.promise;
    expect(safeSendSucceeded).toBe(true);
    const capture = probe.snapshot();
    expect(capture.selectedBatch).toMatchObject({ ownerSessionId: 'real-session-A', contextOwned: true });
    expect(capture.capturedMessage.members).toEqual([{ id: item.id, text: item.text }]);
    scheduler.stop();
    expect(probe.release()).toBe(true);
    await execution;
    expect(probe.snapshot().staleGuard).toMatchObject({ sessionId: 'real-session-A', ownsSession: false, afterRelease: true });
    expect(probe.snapshot().guardDiagnostics).toEqual(expect.arrayContaining([expect.objectContaining({
      sessionId: 'real-session-A', messageId: capture.capturedMessage.messageId,
      contextMapLookupMatched: true, selectedBatchTrackedAtEntry: true, exactSelectedExecution: true,
    })]));
    expect(probe.snapshot().guardInstallations).toEqual(expect.arrayContaining([expect.objectContaining({
      selectedSessionId: 'real-session-A', ownPropertyBeforeInstall: false, ownWrapperRetained: true,
    })]));
    expect(item.resolve.mock.calls[0][0].state).toBe('cancelled');
    probe.close();
    expect(Object.hasOwn(scheduler, '_ownsFlushSession')).toBe(false);
    expect(PageTranslationScheduler.prototype._executeBatchRequest).toBe(originalPrototypeExecute);
    expect(PageTranslationScheduler.prototype._ownsFlushSession).toBe(originalPrototypeGuard);
  });

  it('fails closed when release, exact ownership guard, batch settlement, or B-isolation evidence is absent', () => {
    const gate = {
      descriptor: { sessionId: 'A', messageId: 'm-A' }, status: 'released', captured: true, released: true,
      settled: true, success: true, error: null, releaseOrder: 3,
      events: [{ type: 'captured', sequence: 1 }, { type: 'released', sequence: 2 }, { type: 'settled', sequence: 3 }],
      deliveryIdentity: { responseIdentityPreserved: true },
    };
    const batch = { sessionId: 'A', messageId: 'm-A' };
    const valid = {
      gate, invalidation: { confirmed: true, order: 2 },
      guard: { observed: true, sessionId: 'A', messageId: 'm-A', ownsSession: false, afterRelease: true }, batch,
      acceptedAIds: [], acceptedBIds: [], expectedIds: [], domValues: [], bStillPending: true,
      schedulerBatchSettled: true, postInvalidationOk: true, domNoUnexpectedWrites: true, bStateStable: true,
    };
    expect(validateStaleSuccessEvidence(valid)).toMatchObject({ ok: true, issues: [] });
    expect(validateStaleSuccessEvidence({ ...valid, guard: null }).ok).toBe(false);
    expect(validateStaleSuccessEvidence({ ...valid, bStillPending: false }).ok).toBe(false);
    expect(validateStaleSuccessEvidence({ ...valid, acceptedAIds: ['target-1'] }).ok).toBe(false);
    expect(validateStaleSuccessEvidence({ ...valid, lateLifecycle: [{ action: 'page-translate-complete' }] }).ok).toBe(false);
    expect(validateStaleSuccessEvidence({ ...valid, batch: { ...batch, messageId: 'other' } }).ok).toBe(false);
    expect(validateStaleSuccessEvidence({ ...valid, gate: { ...gate, releaseOrder: 2 } }).ok).toBe(false);
    expect(validateStaleSuccessEvidence({ ...valid, gate: { ...gate, error: 'timeout' } }).ok).toBe(false);
    expect(validateStaleSuccessEvidence({ ...valid, gate: { ...gate, deliveryIdentity: { responseIdentityPreserved: false } } }).ok).toBe(false);
    expect(validateStaleSuccessEvidence({ ...valid, guard: { ...valid.guard, messageId: 'wrong' } }).ok).toBe(false);
    expect(validateStaleSuccessEvidence({ ...valid, invalidation: { confirmed: true, order: 4 } }).ok).toBe(false);
    expect(validateStaleSuccessEvidence({ ...valid, schedulerBatchSettled: false }).ok).toBe(false);
    expect(validateStaleSuccessEvidence({ ...valid, postInvalidationOk: false }).ok).toBe(false);
    expect(validateStaleSuccessEvidence({ ...valid, domNoUnexpectedWrites: false }).ok).toBe(false);
    expect(validateStaleSuccessEvidence({ ...valid, bStateStable: false }).ok).toBe(false);
    const full = { ...valid, expectedIds: ['target-1', 'target-2'], acceptedBIds: ['target-1', 'target-2'], domValues: [['target-1', 'B'], ['target-2', 'B']] };
    expect(validateStaleSuccessEvidence(full).ok).toBe(true);
    expect(validateStaleSuccessEvidence({ ...full, acceptedBIds: ['target-1', 'target-1'] }).ok).toBe(false);
    expect(validateStaleSuccessEvidence({ ...full, domValues: [['target-1', 'B']] }).ok).toBe(false);
  });

  it('fails closed when any actual runtime resource snapshot is unavailable or leaked', () => {
    const valid = {
      available: true,
      lifecycle: { activeIds: ['batch-B'] },
      service: {
        activeRequestIds: ['batch-B'],
        requests: [
          { messageId: 'batch-A', status: 'completed', operationOwned: false },
          { messageId: 'batch-B', status: 'pending', operationOwned: true },
        ],
      },
      queue: { depths: { edge: 0 }, processing: { edge: true }, retryTimeoutCount: 0 },
      rateLimit: { edge: { activeRequests: 1, queuedRequests: 0, isProcessingQueue: true } },
      lease: { activeOperationIds: ['batch-B'], activeOperationCount: 1, timerActive: true },
    };
    expect(validateRuntimeResources(valid, { activeMessageId: 'batch-B', terminalMessageIds: ['batch-A'], sessionIds: ['A', 'B'] }).ok).toBe(true);
    expect(validateRuntimeResources({ ...valid, queue: null }, { activeMessageId: 'batch-B' }).ok).toBe(false);
    expect(validateRuntimeResources({ ...valid, rateLimit: null }, { activeMessageId: 'batch-B' }).ok).toBe(false);
    expect(validateRuntimeResources({ ...valid, lifecycle: { activeIds: null } }, { activeMessageId: 'batch-B' }).ok).toBe(false);
    expect(validateRuntimeResources({ ...valid, lease: null }, { activeMessageId: 'batch-B' }).ok).toBe(false);
    expect(validateRuntimeResources({ ...valid, lease: { ...valid.lease, activeOperationCount: 0 } }, { activeMessageId: 'batch-B' }).ok).toBe(false);
    expect(validateRuntimeResources({ ...valid, lease: { activeOperationIds: [], activeOperationCount: 0, timerActive: false } }, { activeMessageId: 'batch-B' }).ok).toBe(false);
    const drained = {
      ...valid,
      available: true,
      lifecycle: { activeIds: [] },
      service: { activeRequestIds: [], requests: [
        { messageId: 'batch-A', status: 'completed', operationOwned: false },
        { messageId: 'batch-B', status: 'completed', operationOwned: false },
      ] },
      queue: { depths: { edge: 0 }, processing: { edge: false }, retryTimeoutCount: 0 },
      rateLimit: { edge: { activeRequests: 0, queuedRequests: 0, isProcessingQueue: false } },
      lease: { activeOperationIds: [], activeOperationCount: 0, timerActive: false },
    };
    expect(validateRuntimeResources(drained, { terminalMessageIds: ['batch-A', 'batch-B'], sessionIds: ['A', 'B'], final: true }).ok).toBe(true);
    expect(validateRuntimeResources({ ...drained, queue: null }, { terminalMessageIds: ['batch-A', 'batch-B'], sessionIds: ['A', 'B'], final: true }).ok).toBe(false);
  });

  it('routes Network events from a later test worker without borrowing the first worker session', () => {
    const recorded = [];
    const router = createWorkerNetworkEventRouter(event => recorded.push(event));
    const listeners = new Map();
    const attachWorker = (sessionId, targetId) => {
      expect(router.register(sessionId, { type: 'service_worker', targetId, url: `chrome-extension://${targetId}/worker.js` })).toBe(true);
      listeners.set(sessionId, router.observerForSession(sessionId));
    };
    const dispatch = event => [...listeners.values()].forEach(listener => listener(event));
    attachWorker('worker-first-unrelated', 'target-first');
    const reusedRequestId = 'network-request-1';
    dispatch({ sessionId: 'worker-first-unrelated', method: 'Network.loadingFinished', params: { requestId: reusedRequestId } });

    attachWorker('worker-actual-test', 'target-test');
    dispatch({ sessionId: 'worker-first-unrelated', method: 'Network.requestWillBeSent', params: { requestId: reusedRequestId } });
    dispatch({ sessionId: 'worker-actual-test', method: 'Network.requestWillBeSent', params: { requestId: reusedRequestId } });
    dispatch({ sessionId: 'worker-actual-test', method: 'Network.responseReceived', params: { requestId: reusedRequestId, response: { status: 200 } } });
    dispatch({ sessionId: 'worker-actual-test', method: 'Network.loadingFinished', params: { requestId: 'wrong-request' } });
    dispatch({ sessionId: 'worker-actual-test', method: 'Network.loadingFinished', params: { requestId: reusedRequestId } });

    const actual = validateWorkerNetworkCompletion({
      events: recorded, networkId: reusedRequestId, sessionId: 'worker-actual-test', targetId: 'target-test',
    });
    expect(actual).toMatchObject({ ok: true, issues: [] });
    expect(actual.matchedEvents).toHaveLength(3);
    expect(actual.matchedEvents.every(event => event.sessionId === 'worker-actual-test' && event.targetId === 'target-test')).toBe(true);
    expect(validateWorkerNetworkCompletion({
      events: recorded, networkId: reusedRequestId, sessionId: 'worker-first-unrelated', targetId: 'target-first',
    }).ok).toBe(false);
    expect(recorded.some(event => event.sessionId === 'worker-actual-test' && event.method === 'Network.loadingFinished'
      && event.params.requestId === 'wrong-request')).toBe(true);
  });

  it('distinguishes late A sibling roots from the exact trusted replacement B owner', () => {
    expect(classifyStaleSuccessProviderOwner({
      sessionId: 'A', trustedStartAccepted: true, currentOwnerSessionId: 'A', currentOwnerContextOwned: true,
    })).toMatchObject({ ok: true, role: 'initial-A', lockInitialSessionId: 'A' });
    expect(classifyStaleSuccessProviderOwner({
      sessionId: 'A', initialSessionId: 'A', replacementSessionId: null,
      initialSessionInvalidated: true, trustedStartAccepted: false, currentOwnerSessionId: 'B', currentOwnerContextOwned: true,
    })).toMatchObject({ ok: true, role: 'cancelled-A-sibling', waitForControllerAbort: true });
    expect(classifyStaleSuccessProviderOwner({
      sessionId: 'B', initialSessionId: 'A', replacementSessionId: null,
      initialSessionInvalidated: true, trustedStartAccepted: true, currentOwnerSessionId: 'B', currentOwnerContextOwned: true,
    })).toMatchObject({ ok: true, role: 'replacement-B', lockReplacementSessionId: 'B' });
    expect(classifyStaleSuccessProviderOwner({
      sessionId: 'B', initialSessionId: 'A', replacementSessionId: 'B',
      initialSessionInvalidated: true, trustedStartAccepted: true, currentOwnerSessionId: 'B', currentOwnerContextOwned: true,
    })).toMatchObject({ ok: true, role: 'replacement-B' });
    expect(classifyStaleSuccessProviderOwner({
      sessionId: 'C', initialSessionId: 'A', replacementSessionId: 'B',
      initialSessionInvalidated: true, trustedStartAccepted: true, currentOwnerSessionId: 'C', currentOwnerContextOwned: true,
    }).ok).toBe(false);
    expect(classifyStaleSuccessProviderOwner({
      sessionId: 'B', initialSessionId: 'A', replacementSessionId: null,
      initialSessionInvalidated: false, trustedStartAccepted: true, currentOwnerSessionId: 'B', currentOwnerContextOwned: true,
    }).ok).toBe(false);
  });

  const baseStaleScheduler = {
    translationSessionId: 'B', isTranslated: true, translatedCount: 0, failedCount: 0,
    totalTasks: 1000, activeFlushes: 1, sessionContextOwned: true, pendingSettlementCount: 25,
    batchTimerActive: true, completionTimerActive: true, discoveryPending: false,
    bridgeSessionOwned: true, bridgeSessionActive: true,
    bridgeDiscoveryPending: false, bridgeDiscoveryRunning: false, bridgeDiscoveryStarting: false,
    bridgeDiscoveryQueueDepth: 0, bridgeDiscoveryCancelled: false, bridgeDiscoveryFailed: false,
    queueIds: Array.from({ length: 975 }, (_, i) => `queued-${i}`),
    activeBatchIds: Array.from({ length: 25 }, (_, i) => `b-${i}`),
  };
  const makeStaleResources = activeIds => ({
    available: true,
    lifecycle: { activeIds },
    service: {
      activeRequestIds: activeIds,
      requests: [
        { messageId: 'batch-A', status: 'completed', operationOwned: false },
        ...activeIds.map(id => ({ messageId: id, status: id === 'batch-B' ? 'pending' : 'processing', operationOwned: true })),
      ],
    },
    queue: { depths: { edge: 0 }, processing: { edge: true }, retryTimeoutCount: 0 },
    rateLimit: { edge: { activeRequests: activeIds.length, queuedRequests: 0, isProcessingQueue: true } },
    lease: { activeOperationIds: activeIds, activeOperationCount: activeIds.length, timerActive: true },
  });
  const staleStabilityFixture = () => ({
    schedulerBefore: structuredClone(baseStaleScheduler),
    schedulerAfter: {
      ...baseStaleScheduler, translatedCount: 1, failedCount: 0, activeFlushes: 2, batchTimerActive: false,
      queueIds: baseStaleScheduler.queueIds.slice(0, 950),
      activeBatchIds: Array.from({ length: 50 }, (_, i) => `b-${i}`),
    },
    resourcesBefore: makeStaleResources(['batch-B']),
    resourcesAfter: makeStaleResources(['batch-B', 'batch-B2']),
    providerRootAfter: { sessionId: 'B', messageId: 'batch-B', status: 'pending' },
    controllerAfter: { sessionId: 'B', messageId: 'batch-B', aborted: false },
    heldRequest: { pageSessionId: 'B', batchMessageId: 'batch-B', released: false, handlerSettled: false },
    sessionId: 'B', messageId: 'batch-B', terminalMessageIds: ['batch-A'], sessionIds: ['A', 'B'],
  });

  it('accepts a legitimate second B batch while A reply is released when every request is attributed to B', () => {
    const result = validateReplacementStability({ ...staleStabilityFixture(), allowedConcurrentMessageIds: ['batch-B2'] });
    expect(result).toMatchObject({ ok: true, issues: [], pending: true, ownership: true });
  });

  it('rejects an extra active request that the B send log does not attribute', () => {
    const unattributed = validateReplacementStability(staleStabilityFixture());
    expect(unattributed.ok).toBe(false);
    expect(unattributed.issues).toEqual(expect.arrayContaining([
      expect.stringContaining('unrelated active lifecycle/service request exists during isolated probe'),
    ]));
    const wronglyAttributed = validateReplacementStability({ ...staleStabilityFixture(), allowedConcurrentMessageIds: ['batch-other'] });
    expect(wronglyAttributed.ok).toBe(false);
    expect(wronglyAttributed.issues).toEqual(expect.arrayContaining([
      expect.stringContaining('unrelated active lifecycle/service request exists during isolated probe'),
    ]));
  });

  it('fails closed on incorrect B ownership fields across A release', () => {
    const fixture = staleStabilityFixture();
    const cases = [
      [{ schedulerAfter: { ...fixture.schedulerAfter, translationSessionId: 'C' } }, 'B scheduler no longer owns its translation session'],
      [{ schedulerAfter: { ...fixture.schedulerAfter, isTranslated: false } }, 'B session is no longer translating'],
      [{ schedulerAfter: { ...fixture.schedulerAfter, sessionContextOwned: false } }, 'B scheduler lost session context ownership'],
      [{ schedulerAfter: { ...fixture.schedulerAfter, bridgeSessionOwned: false } }, 'B Bridge no longer owns the active session'],
      [{ schedulerAfter: { ...fixture.schedulerAfter, bridgeSessionActive: false } }, 'B Bridge no longer owns the active session'],
      [{ schedulerBefore: { ...fixture.schedulerBefore, totalTasks: 999 } }, 'B admitted target count changed during A reply release'],
      [{
        schedulerBefore: { ...fixture.schedulerBefore, translatedCount: 1 },
        schedulerAfter: { ...fixture.schedulerAfter, translatedCount: 0 },
      }, 'B settlement counters regressed during A reply release'],
    ];
    for (const [override, expectedIssue] of cases) {
      const result = validateReplacementStability({ ...fixture, allowedConcurrentMessageIds: ['batch-B2'], ...override });
      expect(result.ok).toBe(false);
      expect(result.ownership).toBe(false);
      expect(result.issues).toContain(expectedIssue);
    }
  });

  it('rejects an unexpected B cancellation across the held Fetch, controller, and provider root', () => {
    const fixture = staleStabilityFixture();
    const result = validateReplacementStability({
      ...fixture, allowedConcurrentMessageIds: ['batch-B2'],
      heldRequest: { ...fixture.heldRequest, released: true },
      controllerAfter: { ...fixture.controllerAfter, aborted: true },
      providerRootAfter: { ...fixture.providerRootAfter, status: 'rejected' },
    });
    expect(result.ok).toBe(false);
    expect(result.pending).toBe(false);
    expect(result.ownership).toBe(true);
    expect(result.issues).toEqual(expect.arrayContaining([
      'B held Fetch is not still pending for the exact locked session/message',
      'B provider root is not still pending for the exact locked session/message',
      'B controller is not still active for the exact locked session/message',
    ]));
  });

  it('fails closed when provider, resource, or held-request evidence is missing', () => {
    const fixture = staleStabilityFixture();
    const result = validateReplacementStability({
      ...fixture, schedulerAfter: null, resourcesAfter: { available: false },
      providerRootAfter: null, controllerAfter: null, heldRequest: null,
    });
    expect(result.ok).toBe(false);
    expect(result.pending).toBe(false);
    expect(result.ownership).toBe(false);
    expect(result.issues).toEqual(expect.arrayContaining([
      'B scheduler snapshot fields are unavailable',
      'B held Fetch is not still pending for the exact locked session/message',
      'B provider root is not still pending for the exact locked session/message',
      'B controller is not still active for the exact locked session/message',
    ]));
    expect(validateReplacementStability({ ...fixture, schedulerBefore: null }).ok).toBe(false);
  });

  it('records every page-batch send with its session id and ignores other actions', () => {
    const runtime = { sendMessage: () => Promise.resolve({ success: true }) };
    const scheduler = {
      _executeBatchRequest() { return Promise.resolve({ success: true }); },
      _ownsFlushSession() { return false; },
    };
    const probe = installSuccessfulReplyProbe({ runtime, scheduler });
    probe.arm();
    runtime.sendMessage({ action: 'page-translate-batch', messageId: 'batch-1', data: { sessionId: 'S1' } });
    runtime.sendMessage({ action: 'other-action', messageId: 'other-1', data: { sessionId: 'S1' } });
    runtime.sendMessage({ action: 'page-translate-batch', messageId: 'batch-2', data: { sessionId: 'S2' } });
    runtime.sendMessage({ action: 'page-translate-batch', data: { sessionId: 'S3' } });
    const sent = probe.snapshot().sentPageBatches;
    expect(sent.map(({ messageId, sessionId }) => ({ messageId, sessionId })))
      .toEqual([{ messageId: 'batch-1', sessionId: 'S1' }, { messageId: 'batch-2', sessionId: 'S2' }]);
    expect(sent.every(entry => Number.isInteger(entry.at))).toBe(true);
    probe.close();
  });

  it('allows only explicitly attributed additional active ids in runtime resources', () => {
    expect(validateRuntimeResources(makeStaleResources(['batch-B', 'batch-B2']), {
      activeMessageId: 'batch-B', additionalAllowedMessageIds: ['batch-B2'],
    }).ok).toBe(true);
    const unknown = validateRuntimeResources(makeStaleResources(['batch-B', 'unknown-1']), {
      activeMessageId: 'batch-B', additionalAllowedMessageIds: ['batch-B2'],
    });
    expect(unknown.ok).toBe(false);
    expect(unknown.issues).toContain('unrelated active lifecycle/service request exists during isolated probe');
  });

  it('extends attribution to service request records and the background operation lease', () => {
    const base = { activeMessageId: 'batch-B', terminalMessageIds: ['batch-A'], additionalAllowedMessageIds: ['batch-B2'] };

    // valid concurrent B operation present in all trackers plus an operation-owned record
    expect(validateRuntimeResources(makeStaleResources(['batch-B', 'batch-B2']), base).ok).toBe(true);

    // attributed id may appear in only one tracker (valid asynchronous transition)
    const leaseOnly = {
      ...makeStaleResources(['batch-B']),
      lease: { activeOperationIds: ['batch-B', 'batch-B2'], activeOperationCount: 2, timerActive: true },
    };
    expect(validateRuntimeResources(leaseOnly, base).ok).toBe(true);

    // lease count smaller than the id count is inconsistent
    const countTooSmall = validateRuntimeResources({
      ...makeStaleResources(['batch-B']),
      lease: { activeOperationIds: ['batch-B', 'batch-B2'], activeOperationCount: 1, timerActive: true },
    }, base);
    expect(countTooSmall.ok).toBe(false);
    expect(countTooSmall.issues).toContain('BackgroundOperationLease ID/count accounting is inconsistent');

    // lease count larger than the id count is a valid reference count
    expect(validateRuntimeResources({
      ...makeStaleResources(['batch-B']),
      lease: { activeOperationIds: ['batch-B'], activeOperationCount: 2, timerActive: true },
    }, { ...base, terminalMessageIds: [] }).ok).toBe(true);

    // unknown id in the lease
    const leaseLeak = validateRuntimeResources({
      ...makeStaleResources(['batch-B']),
      lease: { activeOperationIds: ['batch-B', 'unexpected-A'], activeOperationCount: 2, timerActive: true },
    }, base);
    expect(leaseLeak.ok).toBe(false);
    expect(leaseLeak.issues).toContain('unrelated active background operation lease ID exists during isolated probe');

    // unknown active, operation-owned service request record
    const recordLeak = validateRuntimeResources({
      ...makeStaleResources(['batch-B']),
      service: {
        activeRequestIds: ['batch-B'],
        requests: [
          { messageId: 'batch-A', status: 'completed', operationOwned: false },
          { messageId: 'batch-B', status: 'pending', operationOwned: true },
          { messageId: 'unexpected-A', status: 'processing', operationOwned: true },
        ],
      },
    }, base);
    expect(recordLeak.ok).toBe(false);
    expect(recordLeak.issues).toContain('unrelated active service request record exists during isolated probe');

    // terminal message id must not remain in the lease either
    const terminalLeak = validateRuntimeResources({
      ...makeStaleResources(['batch-B']),
      lease: { activeOperationIds: ['batch-B', 'batch-A'], activeOperationCount: 2, timerActive: true },
    }, base);
    expect(terminalLeak.ok).toBe(false);
    expect(terminalLeak.issues).toContain('terminal request remains active: batch-A');
  });

  it('waits for read-only B discovery completion before treating its counters and queue as a release baseline', () => {
    const ready = {
      translationSessionId: 'B', isTranslated: true, sessionContextOwned: true, bridgeSessionOwned: true, bridgeSessionActive: true,
      discoveryPending: false, bridgeDiscoveryPending: false, bridgeDiscoveryRunning: false, bridgeDiscoveryStarting: false,
      bridgeDiscoveryQueueDepth: 0, bridgeDiscoveryCancelled: false, bridgeDiscoveryFailed: false,
      totalTasks: 1000, queueIds: Array.from({ length: 975 }, (_, i) => `queued-${i}`),
      activeBatchIds: Array.from({ length: 25 }, (_, i) => `active-${i}`), pendingSettlementCount: 0,
      translatedCount: 0, failedCount: 0,
    };
    expect(validateReplacementDiscoverySnapshot({ snapshot: ready, sessionId: 'B', targetCount: 1000, firstBatchSize: 25 }).ok).toBe(true);
    expect(validateReplacementDiscoverySnapshot({
      snapshot: {
        ...ready, totalTasks: 334,
        queueIds: Array.from({ length: 284 }, (_, i) => `queued-${i}`),
        activeBatchIds: Array.from({ length: 50 }, (_, i) => `active-${i}`),
      },
      sessionId: 'B', targetCount: 334, firstBatchSize: 25, allowConcurrentBatches: true,
    }).ok).toBe(true);
    expect(validateReplacementDiscoverySnapshot({ snapshot: { ...ready, discoveryPending: true }, sessionId: 'B', targetCount: 1000, firstBatchSize: 25 }).ok).toBe(false);
    expect(validateReplacementDiscoverySnapshot({ snapshot: { ...ready, discoveryPending: null }, sessionId: 'B', targetCount: 1000, firstBatchSize: 25 }).ok).toBe(false);
    expect(validateReplacementDiscoverySnapshot({ snapshot: { ...ready, totalTasks: 722, queueIds: ready.queueIds.slice(0, 697) }, sessionId: 'B', targetCount: 1000, firstBatchSize: 25 }).ok).toBe(false);
    expect(validateReplacementDiscoverySnapshot({
      snapshot: ready, sessionId: 'B', targetCount: 1000, firstBatchSize: 25,
      settlementOperations: [{ kind: 'scheduler.settlement', sessionId: 'B', outcome: 'accepted', changed: true }],
    }).ok).toBe(false);
    expect(validateReplacementDiscoverySnapshot({
      snapshot: {
        ...ready, queueIds: ready.queueIds.slice(0, 950),
        activeBatchIds: Array.from({ length: 50 }, (_, i) => `active-${i}`),
      },
      sessionId: 'B', targetCount: 1000, firstBatchSize: 25, allowConcurrentBatches: true,
    }).ok).toBe(true);
    expect(validateReplacementDiscoverySnapshot({
      snapshot: { ...ready, activeBatchIds: Array.from({ length: 50 }, (_, i) => `active-${i}`) },
      sessionId: 'B', targetCount: 1000, firstBatchSize: 25,
    }).ok).toBe(false);
  });

  it('keeps Custom response wire IDs separate from fixture target identity', () => {
    const response = mapCustomStaleSuccessResponse({
      ids: ['wire-z', 'wire-a'], texts: ['source z', 'source a'],
    }, 'B');
    const translations = JSON.parse(response.choices[0].message.content).translations;
    expect(translations).toEqual([
      { id: 'wire-a', text: 'fixture translation B: source a' },
      { id: 'wire-z', text: 'fixture translation B: source z' },
    ]);
    expect(() => mapCustomStaleSuccessResponse({ ids: ['wire-z'], texts: [] }, 'B')).toThrow();
    expect(() => mapCustomStaleSuccessResponse({ ids: ['wire-z'], texts: ['source z'] }, 'C')).toThrow();
  });

  it('matches Custom physical roots by session, wire IDs, and exact source texts', () => {
    const customBody = wireId => JSON.stringify({
      messages: [
        { role: 'system', content: 'Translate.' },
        { role: 'user', content: JSON.stringify({ translations: [{ id: wireId, text: 'overlapping source' }] }) },
      ],
    });
    const roots = [
      { sessionId: 'A', messageId: 'message-A', ids: ['wire-A'], texts: ['overlapping source'] },
      { sessionId: 'B', messageId: 'message-B', ids: ['wire-B'], texts: ['overlapping source'] },
    ];
    expect(matchProviderPhysicalRoot({
      url: CUSTOM_FIXTURE_URL, body: customBody('wire-A'), sessionId: 'A', roots,
    })).toBe('message-A');
    expect(matchProviderPhysicalRoot({
      url: CUSTOM_FIXTURE_URL, body: customBody('wire-B'), sessionId: 'B', roots,
    })).toBe('message-B');
    expect(matchProviderPhysicalRoot({
      url: CUSTOM_FIXTURE_URL, body: customBody('wire-A'), sessionId: 'A', roots: [...roots, roots[0]],
    })).toBeNull();
    expect(matchProviderPhysicalRoot({
      url: CUSTOM_FIXTURE_URL,
      body: JSON.stringify({ messages: [{ role: 'user', content: '{"translations":[{"id":"x","text":"a"},{"id":"x","text":"b"}]}' }] }),
      sessionId: 'A', roots,
    })).toBeNull();
    expect(matchProviderPhysicalRoot({
      url: CUSTOM_FIXTURE_URL, body: '{malformed', sessionId: 'A', roots,
    })).toBeNull();
  });

  it('selects exactly one Custom physical operation for A and B despite shared text', () => {
    const requestBody = id => JSON.stringify({
      messages: [{ role: 'user', content: JSON.stringify({ translations: [{ id, text: 'same source' }] }) }],
    });
    const operations = [
      { kind: 'provider.physical', sessionId: 'A', messageId: 'm-A', status: 'pending', requestBody: requestBody('wire-A') },
      { kind: 'provider.physical', sessionId: 'B', messageId: 'm-B', status: 'pending', requestBody: requestBody('wire-B') },
    ];
    const selectedA = selectCustomPhysicalOperation({
      operations, sessionId: 'A', messageId: 'm-A', wireIds: ['wire-A'], texts: ['same source'],
    });
    const selectedB = selectCustomPhysicalOperation({
      operations, sessionId: 'B', messageId: 'm-B', wireIds: ['wire-B'], texts: ['same source'],
    });
    expect(selectedA).toMatchObject({ ok: true, operation: operations[0] });
    expect(selectedB).toMatchObject({ ok: true, operation: operations[1] });
    expect(selectCustomPhysicalOperation({
      operations: [...operations, operations[0]], sessionId: 'A', messageId: 'm-A',
      wireIds: ['wire-A'], texts: ['same source'],
    }).ok).toBe(false);
    expect(selectCustomPhysicalOperation({
      operations: [{ ...operations[0], requestBody: '{malformed' }],
      sessionId: 'A', messageId: 'm-A', wireIds: ['wire-A'], texts: ['same source'],
    }).ok).toBe(false);
    expect(selectCustomPhysicalOperation({
      operations, sessionId: 'A', messageId: 'm-unknown', wireIds: ['wire-A'], texts: ['same source'],
    }).ok).toBe(false);
  });

  it('keeps CDP Fetch session separate from the Page owner during Custom root correlation', () => {
    const cdpSessionId = 'cdp-worker-session';
    const pageOwnerId = 'page-owner-A';
    const root = {
      sessionId: pageOwnerId, messageId: 'batch-A', ids: ['wire-A'], texts: ['source'],
      status: 'pending', controllerAborted: false,
    };
    const operations = [{ kind: 'provider.physical', sessionId: pageOwnerId, messageId: 'batch-A',
      url: CUSTOM_FIXTURE_URL, method: 'POST', status: 'pending',
      requestBody: JSON.stringify({ messages: [{ role: 'user', content: '{"translations":[{"id":"wire-A","text":"source"}]}' }] }) }];
    const selected = selectCustomProviderRoot({
      roots: [root], operations, wireIds: ['wire-A'], texts: ['source'], url: CUSTOM_FIXTURE_URL, method: 'POST',
    });
    expect(cdpSessionId).not.toBe(selected.root.sessionId);
    expect(selected.root).toBe(root);
    const operation = selectCustomPhysicalOperation({
       operations,
      sessionId: selected.root.sessionId, messageId: selected.root.messageId,
      wireIds: ['wire-A'], texts: ['source'],
    });
    expect(operation.ok).toBe(true);
    expect(selectCustomProviderRoot({
      roots: [root, { ...root, sessionId: 'page-owner-B', messageId: 'batch-B' }],
      operations, url: CUSTOM_FIXTURE_URL, method: 'POST',
      wireIds: ['wire-A'], texts: ['source'],
    }).root).toBe(root);
  });

  it('selects only uniquely owned exact Custom roots, including already-aborted or settled siblings', () => {
    const root = {
      sessionId: 'page-owner-A', messageId: 'batch-A', ids: ['wire-A'], texts: ['source'],
      status: 'pending', controllerAborted: true,
    };
    const operations = [{ kind: 'provider.physical', sessionId: root.sessionId, messageId: root.messageId,
      url: CUSTOM_FIXTURE_URL, method: 'POST', status: 'pending',
      requestBody: JSON.stringify({ messages: [{ role: 'user', content: '{"translations":[{"id":"wire-A","text":"source"}]}' }] }) }];
    const select = (roots, ops = operations, url = CUSTOM_FIXTURE_URL, method = 'POST') =>
      selectCustomProviderRoot({ roots, operations: ops, wireIds: ['wire-A'], texts: ['source'], url, method });
    expect(select([root])).toMatchObject({
      root, matches: [root], issues: [],
    });
    const settled = { ...root, status: 'rejected', controllerAborted: false };
    expect(select([settled]).root).toBe(settled);
    for (const cancelledRoot of [root, settled]) {
      const selected = select([cancelledRoot]).root;
      expect(classifyStaleSuccessProviderOwner({
        sessionId: selected.sessionId, initialSessionId: 'page-owner-A', replacementSessionId: 'page-owner-B',
        trustedStartAccepted: false, currentOwnerSessionId: 'page-owner-B', currentOwnerContextOwned: true,
        initialSessionInvalidated: true,
      })).toMatchObject({ ok: true, role: 'cancelled-A-sibling', waitForControllerAbort: true });
    }
    expect(select([{ ...settled, controllerAborted: null }]).root).toMatchObject({ status: 'rejected' });
    expect(select([{ ...settled, status: 'unknown' }]).root).toBeNull();
    expect(select([{ ...root, ids: undefined }]).root).toMatchObject({ sessionId: root.sessionId });
    expect(select([{ ...root, ids: ['page-item-id-not-wire-id'] }]).root).toMatchObject({ sessionId: root.sessionId });
    expect(select([root, { ...root, sessionId: 'page-owner-B', messageId: 'batch-B' }]).root).toBe(root);
    expect(select([root, { ...root, messageId: 'different-message-same-session' }]).root).toBe(root);
    expect(select([{ ...root, sessionId: '' }]).root).toBeNull();
    expect(select([root], [...operations, { ...operations[0], sessionId: 'page-owner-B', messageId: 'batch-B' }]).root).toBe(root);
    expect(select([root], [{ ...operations[0], messageId: null }]).root).toBeNull();
    expect(select([root], [{ ...operations[0], requestBody: '{"translations":[]}' }]).root).toBeNull();
    expect(select([root], [{ ...operations[0], method: 'GET' }]).root).toBeNull();
    expect(select([root], operations, 'https://other.invalid/chat', 'POST').root).toBeNull();
    expect(selectCustomProviderRoot({
      roots: [root], operations, wireIds: ['wire-A', 'wire-A'], texts: ['source', 'source'],
      url: CUSTOM_FIXTURE_URL, method: 'POST',
    }).root).toBeNull();
  });

  it('selects the unique pending exact Custom operation and fails closed on ambiguity', () => {
    const rootA = {
      sessionId: 'owner-A', messageId: 'batch-A', texts: ['same source'],
      status: 'rejected', controllerAborted: true,
    };
    const rootB = {
      sessionId: 'owner-B', messageId: 'batch-B', texts: ['same source'],
      status: 'pending', controllerAborted: false,
    };
    const rootC = {
      sessionId: 'owner-C', messageId: 'batch-C', texts: ['same source'],
      status: 'pending', controllerAborted: false,
    };
    const operation = (sessionId, messageId, status) => ({
      kind: 'provider.physical', sessionId, messageId, status,
      url: CUSTOM_FIXTURE_URL, method: 'POST',
      requestBody: JSON.stringify({ messages: [{ role: 'user', content: '{"translations":[{"id":"wire-1","text":"same source"}]}' }] }),
    });
    const select = (roots, operations) => selectCustomProviderRoot({
      roots, operations, wireIds: ['wire-1'], texts: ['same source'], url: CUSTOM_FIXTURE_URL, method: 'POST',
    });
    const historicalA = operation(rootA.sessionId, rootA.messageId, 'rejected');
    const pendingB = operation(rootB.sessionId, rootB.messageId, 'pending');
    expect(select([rootA, rootB], [historicalA, pendingB]).root).toBe(rootB);
    expect(select([rootA], [historicalA]).root).toBe(rootA);
    const currentSettledB = { ...rootB, status: 'fulfilled' };
    expect(select([currentSettledB], [
      historicalA, operation(rootB.sessionId, rootB.messageId, 'fulfilled'),
    ]).root).toBe(currentSettledB);
    expect(select([currentSettledB], [
      operation(rootA.sessionId, rootA.messageId, 'pending'),
      operation(rootB.sessionId, rootB.messageId, 'fulfilled'),
    ]).root).toBe(currentSettledB);
    const cancelledSibling = { ...rootA, status: 'pending' };
    expect(select([cancelledSibling], [operation(cancelledSibling.sessionId, cancelledSibling.messageId, 'pending')]).root)
      .toBe(cancelledSibling);
    expect(select([rootB, rootC], [pendingB, operation(rootC.sessionId, rootC.messageId, 'pending')]).root).toBeNull();
    expect(select([rootA, { ...rootC, status: 'fulfilled' }], [
      historicalA, operation(rootC.sessionId, rootC.messageId, 'fulfilled'),
    ]).root).toBeNull();
    expect(select([rootA], [pendingB, { ...historicalA, messageId: null }]).root).toBeNull();
    expect(select([{ ...rootA, texts: ['different source'] }], [historicalA]).root).toBeNull();
    expect(select([rootA], [{ ...historicalA, status: 'unknown' }]).root).toBeNull();
  });

  it('does not rescue a rejected Custom selector with a generic text-only root candidate', () => {
    const textOnlyRoot = { sessionId: 'owner', messageId: 'batch', texts: ['same source'], status: 'pending' };
    const selection = { root: null, matches: [], issues: ['ambiguous'] };
    expect(resolveCustomProviderRoot(selection, [textOnlyRoot])).toBeNull();
    expect(resolveCustomProviderRoot(null, [textOnlyRoot])).toBe(textOnlyRoot);
  });

  it('preserves provider timing beneath the successful-reply wrapper and restores that wrapper', async () => {
    const timings = [];
    const runtime = { sendMessage() { return Promise.resolve({ success: true }); } };
    const scheduler = {
      _executeBatchRequest() { return Promise.resolve('result'); },
      _ownsFlushSession() { return false; },
    };
    expect(installTimedCallThrough(scheduler, '_executeBatchRequest', () => 'start', token => timings.push(token))).toBe(true);
    const timingWrapper = scheduler._executeBatchRequest;
    const probe = installSuccessfulReplyProbe({ runtime, scheduler });
    expect(scheduler._executeBatchRequest).not.toBe(timingWrapper);
    await expect(scheduler._executeBatchRequest()).resolves.toBe('result');
    probe.close('test-cleanup');
    expect(timings).toEqual(['start']);
    expect(scheduler._executeBatchRequest).toBe(timingWrapper);
    expect(probe.snapshot().wrappersRestored).toBe(true);
  });

  it('requires A Custom siblings to abort, fail and drain before releasing the selected reply', () => {
    const sibling = {
      role: 'stale-A-sibling', messageId: 'sibling-A', invalidationSequence: 7,
      controllerAborted: true, releaseAction: 'fail', releaseOutcome: { ok: true },
      handlerSettled: true, settledOrder: 9,
    };
    expect(validateStaleSiblingDrain({
      siblings: [sibling], invalidationSequence: 7, invalidationOrder: 8, aReplyReleaseOrder: 10,
    }).ok).toBe(false);
    expect(validateStaleSiblingDrain({
      siblings: [{ ...sibling, releaseClassification: {
        ok: true, classification: 'network-loadingFailed-canceled-with-provider-settlement',
      } }],
      invalidationSequence: 7, invalidationOrder: 8, aReplyReleaseOrder: 10,
    })).toMatchObject({ ok: true, issues: [] });
    expect(validateStaleSiblingDrain({
      siblings: [{ ...sibling, releaseOutcome: { ok: false, error: 'Invalid InterceptionId.' },
        releaseClassification: { ok: true, classification: 'network-loadingFailed-canceled-with-provider-settlement' } }],
      invalidationSequence: 7, invalidationOrder: 8, aReplyReleaseOrder: 10,
    }).ok).toBe(true);
    for (const override of [
      { controllerAborted: false }, { releaseAction: 'fulfill' },
      { handlerSettled: false }, { settledOrder: 10 }, { invalidationSequence: 6 },
    ]) {
      expect(validateStaleSiblingDrain({
        siblings: [{ ...sibling, ...override }], invalidationSequence: 7, invalidationOrder: 8, aReplyReleaseOrder: 10,
      }).ok).toBe(false);
    }
    expect(validateStaleSiblingDrain({
      siblings: [{ ...sibling, releaseOutcome: { ok: false, error: 'Invalid InterceptionId.' },
        releaseClassification: { ok: false, classification: 'unclassified-cdp-release-error' } }],
      invalidationSequence: 7, invalidationOrder: 8, aReplyReleaseOrder: 10,
    }).ok).toBe(false);
    expect(validateStaleSiblingDrain({ siblings: [], invalidationSequence: 7, invalidationOrder: 8, aReplyReleaseOrder: 10 }).ok).toBe(false);
  });

  it('classifies invalid Fetch IDs only with exact aborted cancellation evidence', () => {
    const evidence = {
      heldRequestId: 'fetch-1', matchedRequestId: 'fetch-1',
      releaseOutcome: { ok: false, error: 'Invalid InterceptionId.' },
      networkCanceled: true, controllerAborted: true, cancelTargetMatched: true,
      providerRootStatus: 'rejected', physicalStatus: 'rejected',
      physicalControllerAborted: true, controllerAbortSequence: 2,
      providerRootSettledSequence: 3, physicalSettledSequence: 4,
      requireExactCorrelation: true,
      correlation: {
        fetchRequestId: 'fetch-1', fetchSessionId: 'cdp-1', fetchTargetId: 'target-1',
        networkSessionId: 'cdp-1', networkTargetId: 'target-1', networkId: 'network-1',
        pageSessionId: 'page-1', providerMessageId: 'message-1',
        controllerSessionId: 'page-1', controllerMessageId: 'message-1',
        rootSessionId: 'page-1', rootMessageId: 'message-1',
        physicalSessionId: 'page-1', physicalMessageId: 'message-1',
        invalidationObserved: true, networkEventMatched: true, networkCanceled: true,
      },
    };
    expect(classifyHeldFetchRelease(evidence).ok).toBe(true);
    const acknowledged = classifyHeldFetchRelease({ ...evidence, releaseOutcome: { ok: true } });
    expect(acknowledged).toMatchObject({
      ok: true, classification: 'network-loadingFailed-canceled-with-provider-settlement', issues: [],
    });
    expect(classifyHeldFetchRelease({
      ...evidence, releaseOutcome: { ok: true }, networkCanceled: false,
      correlation: { ...evidence.correlation, networkCanceled: false },
    }).ok).toBe(false);
    expect(classifyHeldFetchRelease({
      ...evidence, releaseOutcome: { ok: true }, correlation: { ...evidence.correlation, providerMessageId: 'wrong' },
    }).ok).toBe(false);
    expect(classifyHeldFetchRelease({
      ...evidence, releaseOutcome: { ok: true }, providerRootStatus: 'pending',
    }).ok).toBe(false);
    expect(classifyHeldFetchRelease({
      ...evidence,
      matchedRequestId: 'unrelated-fetch',
      correlation: { ...evidence.correlation, providerMessageId: 'different-message' },
    }).ok).toBe(false);
    expect(classifyHeldFetchRelease({
      ...evidence, networkCanceled: false,
      correlation: { ...evidence.correlation, networkCanceled: false },
    }).ok).toBe(false);
    expect(classifyHeldFetchRelease({
      ...evidence, requireExactCorrelation: false, networkCanceled: true,
    }).ok).toBe(true);
    expect(classifyHeldFetchRelease({
      ...evidence, requireExactCorrelation: false, releaseOutcome: { ok: true }, networkCanceled: false,
    }).ok).toBe(false);
    expect(isValidatedStaleCancellation({ lateCancelledA: true })).toBe(false);
    expect(isValidatedStaleCancellation({
      lateCancelledA: true,
      lateCancelledAClassification: { ok: true, classification: 'network-loadingFailed-canceled-with-provider-settlement' },
    })).toBe(true);
  });

  it('waits for correlated Network cancellation and terminal provider settlement before classifying a Fetch release', async () => {
    let reads = 0;
    const networkEvents = [];
    const evidence = await waitForHeldFetchCancellationEvidence({
      sessionId: 'page-1', networkSessionId: 'cdp-1', messageId: 'message-1', targetId: 'target-1', networkId: 'network-1',
      networkEvents: () => networkEvents,
      snapshotWorker: async () => {
        reads += 1;
        const settled = reads > 1;
        if (settled) networkEvents.push({
          sessionId: 'cdp-1', targetId: 'target-1', method: 'Network.loadingFailed',
          params: { requestId: 'network-1', canceled: true, errorText: 'net::ERR_ABORTED' },
        });
        return { probe: {
          providerRoots: [{ sessionId: 'page-1', messageId: 'message-1', status: settled ? 'rejected' : 'pending' }],
          ledger: { operations: [
            { kind: 'provider.physical', sessionId: 'page-1', messageId: 'message-1',
              status: settled ? 'rejected' : 'pending', controllerAbortedAtEnd: settled },
            { kind: 'controller.abort', sessionId: 'page-1', messageId: 'message-1', sequence: 2 },
          ] },
        } };
      },
      until: async (read) => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const value = await read();
          if (value) return value;
        }
        throw new Error('timed out');
      },
    });
    expect(reads).toBe(2);
    expect(evidence.networkEvent.params.canceled).toBe(true);
    expect(evidence.root.status).toBe('rejected');
    await expect(waitForHeldFetchCancellationEvidence({
      sessionId: 'page-1', networkSessionId: 'cdp-1', messageId: 'message-1', targetId: 'target-1', networkId: 'network-1',
      networkEvents: () => [{ sessionId: 'cdp-1', targetId: 'target-1', method: 'Network.loadingFailed',
        params: { requestId: 'network-1', canceled: false, errorText: 'net::ERR_FAILED' } }],
      snapshotWorker: async () => ({ probe: { providerRoots: [], ledger: { operations: [] } } }),
      until: async read => read(),
    })).rejects.toThrow('contradictory correlated Network cancellation');
  });

  it('accepts attributed B writes and explicit Restore while rejecting transient A/unowned values in one observer batch', () => {
    const ledger = createRawDOMMutationEvidence();
    const paragraph = { nodeType: 1, dataset: { benchId: 'target-1' } };
    const text = value => ({ nodeType: 3, nodeValue: value, textContent: value, parentElement: paragraph });
    const targetIdForNode = node => node === paragraph || node?.parentElement === paragraph ? 'target-1' : null;
    const source = 'source text';
    const translatedB = '\u200efixture translation B: source text';
    ledger.begin();
    ledger.capture([{ type: 'childList', target: paragraph, removedNodes: [text(source)], addedNodes: [text(translatedB)] }], { targetIdForNode });
    expect(ledger.snapshot().active).toBe(true);
    // A later delivery after final-resource drainage still belongs to this capture window.
    ledger.capture([{ type: 'childList', target: paragraph, removedNodes: [text(translatedB)], addedNodes: [text(source)] }], { targetIdForNode });
    const restored = ledger.finish([], { targetIdForNode });
    expect(validateRawDOMMutationEvidence({ evidence: restored, targets: [{ id: 'target-1', source }], mode: 'replacement' }).ok).toBe(true);

    ledger.begin();
    const character = { nodeType: 3, nodeValue: source, parentElement: paragraph };
    const transientA = '\u200efixture translation A: source text';
    ledger.capture([
      { type: 'characterData', target: character, oldValue: source },
      { type: 'characterData', target: character, oldValue: transientA },
    ], { targetIdForNode });
    const revertedA = ledger.finish([], { targetIdForNode });
    expect(validateRawDOMMutationEvidence({ evidence: revertedA, targets: [{ id: 'target-1', source }], mode: 'replacement' }).ok).toBe(false);

    ledger.begin();
    ledger.capture([
      { type: 'childList', target: paragraph, removedNodes: [text(source)], addedNodes: [text('unowned temporary text')] },
      { type: 'childList', target: paragraph, removedNodes: [text('unowned temporary text')], addedNodes: [text(source)] },
    ], { targetIdForNode });
    const revertedUnknown = ledger.finish([], { targetIdForNode });
    expect(validateRawDOMMutationEvidence({ evidence: revertedUnknown, targets: [{ id: 'target-1', source }], mode: 'stop' }).ok).toBe(false);
  });

  it('opens cleanup only with observed production invalidation evidence, not command acknowledgement alone', () => {
    const actual = { kind: 'session.invalidation', sessionId: 'A', capturedSessionActive: false, discoveryCancelled: true };
    expect(validateCleanupInvalidation({ sessionId: 'A', operations: [actual] })).toMatchObject({ ok: true, event: actual });
    expect(validateCleanupInvalidation({ sessionId: 'A', operations: [] }).ok).toBe(false);
    expect(validateCleanupInvalidation({ sessionId: 'A', operations: [{ ...actual, capturedSessionActive: true }] }).ok).toBe(false);
    expect(validateCleanupInvalidation({ sessionId: 'B', operations: [actual] }).ok).toBe(false);
    expect(gateCleanupDisposition({ restoreInvalidation: { ok: true }, stopInvalidation: { ok: false } }))
      .toMatchObject({ safeToOpen: true, path: 'confirmed-restore-invalidation' });
    expect(gateCleanupDisposition({ restoreInvalidation: { ok: false }, stopInvalidation: { ok: true } }))
      .toMatchObject({ safeToOpen: true, path: 'confirmed-stop-fallback' });
    expect(gateCleanupDisposition({ restoreInvalidation: { ok: false }, stopInvalidation: { ok: false }, contextReachable: true }))
      .toMatchObject({ safeToOpen: false, path: 'dispose-context-before-gate-open' });
  });

  it('fails closed on unavailable reply snapshots before A session ID is known', () => {
    expect(resolveCleanupSessionEvidence({ snapshotAvailable: false, replySnapshot: null, pageStartAttempted: true }).ok).toBe(false);
    expect(resolveCleanupSessionEvidence({ snapshotAvailable: true, replySnapshot: { gate: null }, pageStartAttempted: true }).ok).toBe(false);
    expect(resolveCleanupSessionEvidence({ snapshotAvailable: true, replySnapshot: { gate: null }, pageStartAttempted: false }))
      .toMatchObject({ ok: true, sessionId: null, noGatePending: true });
    expect(resolveCleanupSessionEvidence({ snapshotAvailable: true, replySnapshot: { gate: { descriptor: { sessionId: 'A' }, pending: true } }, pageStartAttempted: true }))
      .toMatchObject({ ok: true, sessionId: 'A', noGatePending: false });
  });

  it('never opens a held reply after failed Restore/Stop while A remains active, but uses a confirmed Stop fallback', async () => {
    const blockedEvents = [];
    const failedClosed = await teardownSuccessfulReplyGate({
      preferStopFirst: true,
      stop: async () => { blockedEvents.push('stop'); return { success: false }; },
      restore: async () => { blockedEvents.push('restore'); return { success: false }; },
      confirmInvalidation: async () => ({ ok: false, issues: ['A still active'] }),
      openGate: async () => blockedEvents.push('open'),
      disposeContext: async () => blockedEvents.push('dispose'),
    });
    expect(failedClosed.safeToOpen).toBe(false);
    expect(failedClosed.path).toBe('dispose-context-before-gate-open');
    expect(blockedEvents).toEqual(['stop', 'restore', 'stop', 'dispose']);

    const fallbackEvents = [];
    let stopCount = 0;
    const fallback = await teardownSuccessfulReplyGate({
      restore: async () => { fallbackEvents.push('restore'); return { success: false }; },
      confirmInvalidation: async () => ({ ok: stopCount > 0, issues: stopCount ? [] : ['A still active'] }),
      stop: async () => { stopCount++; fallbackEvents.push('stop'); return { success: true }; },
      openGate: async () => fallbackEvents.push('open'),
      disposeContext: async () => fallbackEvents.push('dispose'),
    });
    expect(fallback.safeToOpen).toBe(true);
    expect(fallback.path).toBe('confirmed-stop-fallback');
    expect(fallbackEvents).toEqual(['restore', 'stop', 'open']);

    const openFailure = [];
    const failedOpen = await teardownSuccessfulReplyGate({
      restoreNeeded: false,
      confirmInvalidation: async () => ({ ok: true, event: { sessionId: 'A' } }),
      openGate: async () => { openFailure.push('open'); throw new Error('content context lost'); },
      disposeContext: async () => openFailure.push('dispose'),
    });
    expect(failedOpen.safeToOpen).toBe(false);
    expect(openFailure).toEqual(['open', 'dispose']);
  });

  it('disposes instead of opening when the gate snapshot is unavailable before A ID is known', async () => {
    const events = [];
    const missingSnapshot = resolveCleanupSessionEvidence({ snapshotAvailable: false, replySnapshot: null, pageStartAttempted: true });
    expect(missingSnapshot.ok).toBe(false);
    const result = await teardownSuccessfulReplyGate({
      restoreNeeded: false,
      stop: async () => { events.push('stop'); return { success: false }; },
      confirmInvalidation: async () => ({ ok: false, issues: missingSnapshot.issues }),
      openGate: async () => events.push('open'),
      disposeContext: async () => events.push('dispose'),
    });
    expect(result.safeToOpen).toBe(false);
    expect(events).not.toContain('open');
    expect(events.at(-1)).toBe('dispose');
  });

  it('opens a pending reply unchanged during teardown without cancelling its source promise', async () => {
    const source = deferred();
    const runtime = { sendMessage() { return source.promise; } };
    const context = {};
    const scheduler = {
      translationSessionId: 'A',
      sessionContext: context,
      _executeBatchRequest(batch, config, context, sessionId) {
        return runtime.sendMessage({ action: 'page-translate-batch', messageId: 'batch-cleanup', data: { sessionId, text: JSON.stringify(batch) } });
      },
      _ownsFlushSession() { return false; },
    };
    const originalSend = runtime.sendMessage;
    const originalExecute = scheduler._executeBatchRequest;
    const originalOwns = scheduler._ownsFlushSession;
    const probe = installSuccessfulReplyProbe({ runtime, scheduler, timeoutMs: 1_000 });
    probe.arm();
    const pending = scheduler._executeBatchRequest([{ id: 'target-1', text: 'source' }], {}, context, 'A');
    expect(probe.snapshot().gate.status).toBe('pending');
    probe.close('teardown');
    expect(probe.snapshot().gate).toMatchObject({ status: 'closed', pending: true, settled: false });
    expect(probe.snapshot().wrappersRestored).toBe(false);
    expect(runtime.sendMessage).not.toBe(originalSend);
    const response = { success: true, translatedText: 'source response' };
    source.resolve(response);
    await expect(pending).resolves.toBe(response);
    await Promise.resolve();
    expect(probe.snapshot().gate).toMatchObject({ status: 'closed', pending: false, settled: true });
    expect(probe.snapshot().wrappersRestored).toBe(true);
    expect(runtime.sendMessage).toBe(originalSend);
    expect(scheduler._executeBatchRequest).toBe(originalExecute);
    expect(scheduler._ownsFlushSession).toBe(originalOwns);
  });

  it('restores only its own wrappers and forwards unmatched/non-success outcomes unchanged', async () => {
    const rejected = new Error('native response rejection');
    const source = deferred();
    const runtime = { sendMessage: function () { return source.promise; } };
    const originalSend = runtime.sendMessage;
    const scheduler = {
      _executeBatchRequest(batch, config, context, sessionId) {
        return runtime.sendMessage({ action: 'OTHER_ACTION', messageId: 'other', data: { sessionId } });
      },
      _ownsFlushSession() { return true; },
    };
    const originalExecute = scheduler._executeBatchRequest;
    const probe = installSuccessfulReplyProbe({ runtime, scheduler, timeoutMs: 1_000 });
    probe.arm();
    const pending = scheduler._executeBatchRequest([], {}, {}, 'A');
    expect(probe.snapshot().gate).toBeNull();
    expect(probe.snapshot().guardDiagnostics).toEqual([]);
    source.reject(rejected);
    await expect(pending).rejects.toBe(rejected);
    runtime.sendMessage = function laterOwner() {};
    probe.close('test-cleanup');
    expect(runtime.sendMessage.name).toBe('laterOwner');
    expect(probe.snapshot().wrappersRestored).toBe(false);
    expect(probe.snapshot().instrumentationErrors).toContain(
      'Could not restore owned sendMessage wrapper; a later owner remains installed',
    );
    expect(scheduler._executeBatchRequest).toBe(originalExecute);
    expect(originalSend).not.toBe(runtime.sendMessage);
  });

  it('attributes async pre-dispatch batches uniquely across concurrent executions and filtered membership', async () => {
    const selectedPreDispatch = deferred();
    const siblingPreDispatch = deferred();
    const selectedReply = deferred();
    const siblingReply = deferred();
    const captured = deferred();
    const runtime = {
      sendMessage: vi.fn((message) => (
        message.messageId === 'batch-selected' ? selectedReply.promise : siblingReply.promise
      )),
    };
    const context = Symbol('concurrent-session-A');
    const scheduler = {
      translationSessionId: 'session-A',
      sessionContext: context,
      async _executeBatchRequest(batch, config, flushContext, sessionId) {
        if (config.role === 'selected') {
          await selectedPreDispatch.promise;
          // Simulate pre-dispatch filtering (e.g. same-language guard skipping batch[0])
          const filtered = batch.slice(1);
          const response = await runtime.sendMessage({
            action: 'page-translate-batch',
            messageId: 'batch-selected',
            data: { sessionId, text: JSON.stringify(filtered) },
          });
          return { response, owns: this._ownsFlushSession(sessionId, flushContext) };
        }
        await siblingPreDispatch.promise;
        const response = await runtime.sendMessage({
          action: 'page-translate-batch',
          messageId: 'batch-sibling',
          data: { sessionId, text: JSON.stringify(batch) },
        });
        return { response, owns: this._ownsFlushSession(sessionId, flushContext) };
      },
      _ownsFlushSession() { return false; },
    };

    const probe = installSuccessfulReplyProbe({
      runtime,
      scheduler,
      timeoutMs: 1_000,
      gateFactory: options => createSuccessfulReplyGate({
        ...options,
        onEvent: event => {
          options.onEvent(event);
          if (event.type === 'captured') captured.resolve();
        },
      }),
    });
    probe.arm();

    const selectedBatch = [
      { id: 'target-skip', text: 'same-language skipped item' },
      { id: 'target-keep', text: 'foreign item to translate' },
    ];
    const siblingBatch = [{ id: 'target-sibling', text: 'concurrent sibling item' }];
    const selectedExec = scheduler._executeBatchRequest(selectedBatch, { role: 'selected' }, context, 'session-A');
    const siblingExec = scheduler._executeBatchRequest(siblingBatch, { role: 'sibling' }, context, 'session-A');

    // Sibling dispatches and completes BEFORE selectedBatch finishes async pre-dispatch work
    siblingPreDispatch.resolve();
    siblingReply.resolve({ success: true, translatedText: 'sibling ok' });
    await expect(siblingExec).resolves.toMatchObject({ response: { success: true, translatedText: 'sibling ok' } });
    expect(probe.snapshot().gate).toBeNull();

    // Now selectedBatch finishes async pre-dispatch work and dispatches its filtered subset
    selectedPreDispatch.resolve();
    selectedReply.resolve({ success: true, translatedText: 'selected ok' });
    await captured.promise;

    const preRelease = probe.snapshot();
    expect(preRelease.selectedBatch).toMatchObject({
      sessionId: 'session-A',
      messageId: 'batch-selected',
      members: selectedBatch,
      dispatchedMembers: [{ id: 'target-keep', text: 'foreign item to translate' }],
    });
    expect(preRelease.capturedMessage).toMatchObject({
      action: 'page-translate-batch',
      messageId: 'batch-selected',
      sessionId: 'session-A',
      members: [{ id: 'target-keep', text: 'foreign item to translate' }],
    });
    expect(validateSuccessfulReplyCapture({
      expectedSessionId: 'session-A',
      selectedBatch: preRelease.selectedBatch,
      capturedMessage: preRelease.capturedMessage,
      gateSnapshot: preRelease.gate,
    })).toMatchObject({ ok: true, issues: [] });

    expect(probe.release()).toBe(true);
    await expect(selectedExec).resolves.toMatchObject({ response: { success: true, translatedText: 'selected ok' }, owns: false });
    expect(probe.snapshot().staleGuard).toMatchObject({
      sessionId: 'session-A',
      messageId: 'batch-selected',
      ownsSession: false,
      afterRelease: true,
    });
    probe.close();
  });

  it('rejects ambiguous async attribution when two concurrent executions match the same message', async () => {
    const gateA = deferred();
    const gateB = deferred();
    const runtime = {
      sendMessage: vi.fn(() => Promise.resolve({ success: true, translatedText: 'ok' })),
    };
    const context = Symbol('ambiguous-session-A');
    const scheduler = {
      translationSessionId: 'session-A',
      sessionContext: context,
      async _executeBatchRequest(batch, config, _flushContext, sessionId) {
        await (config.first ? gateA.promise : gateB.promise);
        return runtime.sendMessage({
          action: 'page-translate-batch',
          messageId: config.first ? 'batch-1' : 'batch-2',
          data: { sessionId, text: JSON.stringify(batch) },
        });
      },
      _ownsFlushSession() { return false; },
    };

    const probe = installSuccessfulReplyProbe({ runtime, scheduler, timeoutMs: 1_000 });
    probe.arm();

    const duplicateItems = [{ id: 'dup-1', text: 'identical text' }];
    const exec1 = scheduler._executeBatchRequest(duplicateItems, { first: true }, context, 'session-A');
    const exec2 = scheduler._executeBatchRequest(duplicateItems, { first: false }, context, 'session-A');

    // Both executions yield before dispatch with identical (sessionId, id, text)
    gateA.resolve();
    await exec1;
    const afterAmbiguous = probe.snapshot();
    expect(afterAmbiguous.gate).toBeNull();
    expect(afterAmbiguous.capturedMessage).toBeNull();
    expect(afterAmbiguous.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'batch-attribution-ambiguous', messageId: 'batch-1', candidateCount: 2, includesSelectedBatch: true }),
    ]));
    expect(afterAmbiguous.instrumentationErrors).toEqual(expect.arrayContaining([
      expect.stringContaining('Ambiguous scheduler batch attribution for message batch-1'),
    ]));

    gateB.resolve();
    await exec2;
    probe.close();
  });
});
