import { describe, it, expect, vi, beforeEach } from 'vitest';

// Seam-level regression: OptimizedJsonHandler → real BaseProvider.translate →
// real ProviderCoordinator.execute → real LanguageSwappingService →
// LanguageDetectionService. The only stubs are the leaf boundaries that the
// production system does not own deterministically:
//   - OperationSourceLanguageResolver gate result (denied AUTO path)
    //   - LanguageDetectionService.detectDetailed return value (browser/statistical leaf)
// provider.translate and ProviderCoordinator.execute are NOT mocked, so the
// swap/detect guard under test runs through its real control flow.

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: { getBrowserInfo: vi.fn(), getManifest: () => ({ version: '1.0.0' }) },
    storage: { local: { get: vi.fn(), set: vi.fn() } },
    tabs: { sendMessage: vi.fn() },
    i18n: { detectLanguage: vi.fn() },
  },
}));

vi.mock('@/shared/proxy/ProxyManager.js', () => ({
  proxyManager: {
    fetch: vi.fn(),
    setConfig: vi.fn(),
    testConnection: vi.fn(),
  },
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({
    init: vi.fn(),
    debug: vi.fn(),
    debugLazy: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('@/features/translation/core/TranslationStatsManager.js', () => ({
  statsManager: {
    getSessionSummary: vi.fn(() => ({ chars: 100, originalChars: 80 })),
    printSummary: vi.fn(),
    recordRequest: vi.fn(() => ({ globalCallId: 1, sessionCallId: 1 })),
    recordSuccess: vi.fn(),
    recordError: vi.fn(),
  },
}));

const resolveOperationSourceLanguage = vi.hoisted(() => vi.fn());

vi.mock('@/features/translation/core/OperationSourceLanguageResolver.js', () => ({
  resolveOperationSourceLanguage,
}));

vi.mock('@/shared/config/config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    // Bilingual toggles are mutable so each test pins its own state.
    getBilingualTranslationEnabledAsync: vi.fn(),
    getBilingualTranslationModesAsync: vi.fn(),
    getAIConversationHistoryEnabledAsync: vi.fn().mockResolvedValue(false),
    getProviderOptimizationLevelAsync: vi.fn().mockResolvedValue(3),
  };
});

import { OptimizedJsonHandler } from './OptimizedJsonHandler.js';
import { BaseProvider } from '@/features/translation/providers/BaseProvider.js';
import { queueManager } from '@/features/translation/core/QueueManager.js';
import { rateLimitManager } from '@/features/translation/core/RateLimitManager.js';
import { LanguageSwappingService } from '@/features/translation/providers/LanguageSwappingService.js';
import { LanguageDetectionService } from '@/shared/services/LanguageDetectionService.js';
import { proxyManager } from '@/shared/proxy/ProxyManager.js';
import browser from 'webextension-polyfill';
import { TranslationMode, getAIConversationHistoryEnabledAsync, getBilingualTranslationEnabledAsync, getBilingualTranslationModesAsync } from '@/shared/config/config.js';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';

// 'select-element' is the real MessageContexts.SELECT_ELEMENT value that
// TranslationMode.Select_Element maps to.
const SELECT_ELEMENT_MODE = 'select-element';

class RecordingProvider extends BaseProvider {
  static batchStrategy = 'none';
  static isAI = false;

  constructor() {
    super('IntegrationProvider');
    this.batchCalls = [];
  }

  async _batchTranslate(texts, sourceLang, targetLang) {
    this.batchCalls.push([sourceLang, targetLang, texts.slice()]);
    return texts.map((text) => `[tr]${typeof text === 'object' ? (text.t ?? text.text) : text}`);
  }
}

class RecordingAIProvider extends RecordingProvider {
  static isAI = true;

  constructor() {
    super();
    this.providerName = 'OpenAI';
  }
}

// Real provider reaching the fetch boundary. _batchTranslate executes through the
// real ProviderRequestEngine (executeRequest → executeApiCall → proxyManager.fetch)
// so a timeout's shared abort signal can be observed at the physical HTTP seam.
class FetchSignalProvider extends BaseProvider {
  static batchStrategy = 'json';
  static isAI = true;

  constructor() {
    super('FetchSignalProvider');
  }

  async _batchTranslate(texts, sourceLang, targetLang, translateMode, engine, messageId, abortController, priority, sessionId, expectedFormat, options = {}) {
    return this._executeRequest({
      url: 'https://fetch-signal.test/translate',
      fetchOptions: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texts }),
      },
      extractResponse: (data) => data.results || [],
      context: 'structured-batch',
      abortController,
      sessionId,
      callPurpose: options.callPurpose,
    });
  }
}

class CircuitFailureProvider extends BaseProvider {
  static batchStrategy = 'none';
  static isAI = false;

  constructor() {
    super('CircuitIntegrationProvider');
    this.physicalAttempts = 0;
  }

  async _batchTranslate(_texts, _sourceLang, _targetLang, _mode, _engine, messageId, abortController, priority, sessionId) {
    return this._executeWithRateLimit(
      async () => {
        this.physicalAttempts++;
        throw Object.assign(new Error('HTTP 500'), {
          type: ErrorTypes.SERVER_ERROR,
          statusCode: 500,
        });
      },
      'circuit-integration',
      priority,
      { messageId, abortController, sessionId },
    );
  }
}

function buildHarness(ProviderClass = RecordingProvider, { abortController: suppliedAbortController } = {}) {
  const provider = new ProviderClass();
  const abortController = suppliedAbortController ?? {
    signal: {
      aborted: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
    abort: vi.fn(function () {
      this.signal.aborted = true;
    }),
  };

  const engine = {
    lifecycleRegistry: {
      getAbortController: vi.fn(() => abortController),
      registerRequest: vi.fn(() => abortController),
      unregisterRequest: vi.fn(),
    },
    createIntelligentBatches: vi.fn((segments) => [[segments[0]], [segments[1]]]),
    isCancelled: vi.fn(() => false),
  };

  // Keep real implementations; only count and force a deterministic leaf result.
  const swapSpy = vi.spyOn(LanguageSwappingService, 'applyLanguageSwapping');
  const detectSpy = vi.spyOn(LanguageDetectionService, 'detectDetailed').mockResolvedValue({
    language: 'en', confidence: 'high', provenance: 'statistical', reliable: true, percentage: 100,
  });
  const translateSpy = vi.spyOn(provider, 'translate');

  return {
    provider,
    handler: new OptimizedJsonHandler(),
    engine,
    abortController,
    swapSpy,
    detectSpy,
    translateSpy,
  };
}

function runOperation({ provider, handler, engine, operationDetectionInput, text, sender = {} }) {
  return handler.execute(
    engine,
    {
      text: text ?? JSON.stringify(['hello world one', 'hello world two']),
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
      mode: TranslationMode.Select_Element,
      messageId: 'msg-integration',
      sessionId: 'sess-integration',
      options: {},
      operationDetectionInput,
    },
    provider,
    'auto',
    'fa',
    'msg-integration',
    sender,
  );
}

describe('OptimizedJsonHandler → ProviderCoordinator integration', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resolveOperationSourceLanguage.mockReset();
    browser.i18n.detectLanguage.mockReset();
    browser.tabs.sendMessage.mockClear();
    resolveOperationSourceLanguage.mockResolvedValue({
      canBypassSequentialGate: false,
      bypassReason: 'LOW_CONFIDENCE',
    });
    getBilingualTranslationEnabledAsync.mockResolvedValue(false);
    getBilingualTranslationModesAsync.mockResolvedValue({});
    getAIConversationHistoryEnabledAsync.mockResolvedValue(false);
  });

  it('runs one trusted detection and one swap entry on batch 1 when bilingual is enabled', async () => {
    // ProviderCoordinator shares its single trusted result with swapping and
    // batch 2 inherits the resolved pair.
    getBilingualTranslationEnabledAsync.mockResolvedValue(true);
    getBilingualTranslationModesAsync.mockResolvedValue({ [SELECT_ELEMENT_MODE]: true });

    const { provider, handler, engine, swapSpy, detectSpy, translateSpy } = buildHarness();
    const result = await runOperation({ provider, handler, engine });

    expect(result.success).toBe(true);

    // Batch 1 entered the provider unresolved (AUTO); batch 2 inherited the
    // pair resolved by batch 1's response lifecycle.
    expect(translateSpy).toHaveBeenCalledTimes(2);
    expect(translateSpy.mock.calls[0].slice(1, 3)).toEqual(['auto', 'fa']);
    expect(translateSpy.mock.calls[0][3].languagePairResolved).toBeUndefined();
    expect(translateSpy.mock.calls[1].slice(1, 3)).toEqual(['en', 'fa']);
    expect(translateSpy.mock.calls[1][3].languagePairResolved).toBe(true);

    // LanguageSwappingService ran on batch 1 only. Pre-fix, batch 2 would
    // re-enter it (swapSpy === 2).
    expect(swapSpy).toHaveBeenCalledTimes(1);

    expect(detectSpy).toHaveBeenCalledTimes(1);
    expect(detectSpy.mock.invocationCallOrder.every((order) => order < translateSpy.mock.invocationCallOrder[1])).toBe(true);

    // Both provider executions ultimately received the resolved source/target.
    expect(provider.batchCalls).toHaveLength(2);
    provider.batchCalls.forEach(([source, target]) => {
      expect(source).toBe('en');
      expect(target).toBe('fa');
    });
  });

  it.each([false, true])('keeps an operation-level recovered pair across batches (history=%s) without bypassing first-batch sequencing', async (historyEnabled) => {
    getAIConversationHistoryEnabledAsync.mockResolvedValue(historyEnabled);
    resolveOperationSourceLanguage.mockResolvedValue({
      canBypassSequentialGate: false,
      bypassReason: 'MIXED_LANGUAGE_RISK',
      mixedLanguageRisk: true,
      directionRecoveryApplied: true,
      recoveredPair: { sourceLanguage: 'fa', targetLanguage: 'en' },
    });
    const { provider, handler, engine, swapSpy, detectSpy, translateSpy } = buildHarness();

    const result = await runOperation({ provider, handler, engine });

    expect(result.success).toBe(true);
    expect(translateSpy).toHaveBeenCalledTimes(2);
    expect(provider.batchCalls).toHaveLength(2);
    provider.batchCalls.forEach(([source, target]) => {
      expect([source, target]).toEqual(['fa', 'en']);
    });
    expect(translateSpy.mock.calls.map(([, source, target, options]) => [
      source, target, options.languagePairResolved,
    ])).toEqual([
      ['fa', 'en', true],
      ['fa', 'en', true],
    ]);
    expect(swapSpy).not.toHaveBeenCalled();
    expect(detectSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['original Persian Language reproduction', 'این یک آزمایش برای جابه‌جایی Language می‌باشد.', ['این یک آزمایش برای جابه‌جایی Language می‌باشد.']],
    ['inline-formatted eligible units', 'این یک آزمایش برای جابه‌جایی Language می‌باشد.', ['این یک آزمایش برای جابه‌جایی ', 'Language', ' می‌باشد.']],
  ])('recovers real Select Element direction for %s and keeps one pair through ordered batches', async (_label, fullInput, units) => {
    const { resolveOperationSourceLanguage: realResolver } = await vi.importActual('@/features/translation/core/OperationSourceLanguageResolver.js');
    resolveOperationSourceLanguage.mockImplementation(realResolver);
    getBilingualTranslationEnabledAsync.mockResolvedValue(true);
    getBilingualTranslationModesAsync.mockResolvedValue({ [SELECT_ELEMENT_MODE]: true });

    const { provider, handler, engine, swapSpy, detectSpy, translateSpy } = buildHarness();
    detectSpy.mockRestore();
    engine.createIntelligentBatches.mockImplementation((segments) => segments.map((segment) => [segment]));
    const firstBatchStarted = deferred();
    const releaseFirstBatch = deferred();
    const originalBatchTranslate = provider._batchTranslate.bind(provider);
    provider._batchTranslate = async (...args) => {
      if (provider.batchCalls.length === 0) {
        firstBatchStarted.resolve();
        await releaseFirstBatch.promise;
      }
      return originalBatchTranslate(...args);
    };
    browser.i18n.detectLanguage.mockImplementation(async (sample) => {
      if (sample === fullInput) {
        return { isReliable: false, languages: [{ language: 'fa', percentage: 70 }, { language: 'en', percentage: 30 }] };
      }
      return { isReliable: true, languages: [{ language: 'fa', percentage: 100 }] };
    });

    const execution = runOperation({
      provider,
      handler,
      engine,
      operationDetectionInput: fullInput,
      text: JSON.stringify(units),
      sender: { tab: { id: 42 }, frameId: 3 },
    });
    await firstBatchStarted.promise;
    expect(translateSpy).toHaveBeenCalledTimes(1);
    expect(translateSpy.mock.calls[0].slice(1, 3)).toEqual(['fa', 'en']);
    expect(translateSpy.mock.calls[0][3]).toMatchObject({ languagePairResolved: true, mixedLanguageRisk: true });
    expect(provider.batchCalls).toHaveLength(0);
    releaseFirstBatch.resolve();

    const result = await execution;
    expect(result.success).toBe(true);
    expect(translateSpy).toHaveBeenCalledTimes(units.length);
    expect(translateSpy.mock.calls.map(([, source, target, options]) => [
      source, target, options.languagePairResolved, options.mixedLanguageRisk,
    ])).toEqual(Array.from({ length: units.length }, () => ['fa', 'en', true, true]));
    expect(provider.batchCalls).toHaveLength(units.length);
    provider.batchCalls.forEach(([source, target]) => expect([source, target]).toEqual(['fa', 'en']));
    expect(browser.tabs.sendMessage).toHaveBeenCalledTimes(units.length);
    browser.tabs.sendMessage.mock.calls.forEach(([tabId, message, frame]) => {
      expect(tabId).toBe(42);
      expect(frame).toEqual({ frameId: 3 });
      expect(message.data).toMatchObject({ sourceLanguage: 'fa', targetLanguage: 'en' });
    });
    expect(swapSpy).toHaveBeenCalledTimes(1);
    expect(browser.i18n.detectLanguage).toHaveBeenCalledTimes(2);

    const resolution = await resolveOperationSourceLanguage.mock.results[0].value;
    expect(resolution).toMatchObject({
      effectiveSourceLanguage: 'fa',
      effectiveTargetLanguage: 'en',
      directionRecoveryApplied: true,
      recoveredPair: { sourceLanguage: 'fa', targetLanguage: 'en' },
      mixedLanguageRisk: true,
      canBypassSequentialGate: false,
      detection: { provenance: 'statistical', reliable: false, mixedLanguage: true },
    });
    expect(result).toMatchObject({ sourceLanguage: 'fa', targetLanguage: 'en' });
  });

  it('does not dispatch or return a stale pair when cancelled during secondary recovery detection', async () => {
    const { resolveOperationSourceLanguage: realResolver } = await vi.importActual('@/features/translation/core/OperationSourceLanguageResolver.js');
    resolveOperationSourceLanguage.mockImplementation(realResolver);
    getBilingualTranslationEnabledAsync.mockResolvedValue(true);
    getBilingualTranslationModesAsync.mockResolvedValue({ [SELECT_ELEMENT_MODE]: true });
    const fullInput = 'این یک آزمایش برای جابه‌جایی Language می‌باشد.';
    const secondaryDetection = deferred();
    const { provider, handler, engine, abortController, detectSpy, translateSpy } = buildHarness(
      RecordingProvider,
      { abortController: new AbortController() },
    );
    detectSpy.mockRestore();
    browser.i18n.detectLanguage.mockImplementation((sample) => {
      if (sample === fullInput) {
        return Promise.resolve({ isReliable: false, languages: [{ language: 'fa', percentage: 70 }, { language: 'en', percentage: 30 }] });
      }
      return secondaryDetection.promise;
    });

    const execution = runOperation({
      provider, handler, engine, operationDetectionInput: fullInput,
      text: JSON.stringify([fullInput]),
    });
    await vi.waitFor(() => expect(browser.i18n.detectLanguage).toHaveBeenCalledTimes(2));
    const resolverSettlement = resolveOperationSourceLanguage.mock.results[0].value;
    expect(browser.i18n.detectLanguage.mock.results[1].type).toBe('return');
    let resolverSettled = false;
    resolverSettlement.then(() => { resolverSettled = true; }, () => { resolverSettled = true; });
    await Promise.resolve();
    expect(resolverSettled).toBe(false);
    abortController.abort('user-cancelled');
    const result = await execution;
    expect(result).toMatchObject({
      success: false,
      error: { type: ErrorTypes.USER_CANCELLED, isCancelled: true },
    });
    expect(translateSpy).not.toHaveBeenCalled();

    secondaryDetection.resolve({ isReliable: true, languages: [{ language: 'fa', percentage: 100 }] });
    await expect(resolverSettlement).rejects.toMatchObject({ type: ErrorTypes.USER_CANCELLED });

    expect(translateSpy).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty('sourceLanguage');
    expect(result).not.toHaveProperty('targetLanguage');
  });

  it('passes the recovered pair to AI provider batches without enabling trusted AUTO bypass', async () => {
    resolveOperationSourceLanguage.mockResolvedValue({
      canBypassSequentialGate: false,
      bypassReason: 'MIXED_LANGUAGE_RISK',
      mixedLanguageRisk: true,
      directionRecoveryApplied: true,
      recoveredPair: { sourceLanguage: 'fa', targetLanguage: 'en' },
    });
    const { provider, handler, engine, detectSpy, translateSpy } = buildHarness(RecordingAIProvider);

    const result = await runOperation({ provider, handler, engine });

    expect(result.success).toBe(true);
    expect(provider.batchCalls).toHaveLength(2);
    provider.batchCalls.forEach(([source, target]) => {
      expect([source, target]).toEqual(['fa', 'en']);
    });
    expect(translateSpy.mock.calls.map(([, source, target, options]) => [
      source, target, options.languagePairResolved,
    ])).toEqual([
      ['fa', 'en', true],
      ['fa', 'en', true],
    ]);
    expect(detectSpy).not.toHaveBeenCalled();
  });

  it('runs one swap entry and one detect entry on batch 1 when bilingual is disabled', async () => {
    // Bilingual OFF: swap entry still runs on batch 1 but early-returns without
    // internal detection; ProviderCoordinator performs the single auto-detect
    // fallback. Covers the swap-only suppression contract.
    getBilingualTranslationEnabledAsync.mockResolvedValue(false);
    getBilingualTranslationModesAsync.mockResolvedValue({});

    const { provider, handler, engine, swapSpy, detectSpy, translateSpy } = buildHarness();
    const result = await runOperation({ provider, handler, engine });

    expect(result.success).toBe(true);

    expect(translateSpy).toHaveBeenCalledTimes(2);
    expect(translateSpy.mock.calls[0].slice(1, 3)).toEqual(['auto', 'fa']);
    expect(translateSpy.mock.calls[0][3].languagePairResolved).toBeUndefined();
    expect(translateSpy.mock.calls[1].slice(1, 3)).toEqual(['en', 'fa']);
    expect(translateSpy.mock.calls[1][3].languagePairResolved).toBe(true);

    expect(swapSpy).toHaveBeenCalledTimes(1);
    expect(detectSpy).toHaveBeenCalledTimes(1);

    expect(provider.batchCalls).toHaveLength(2);
    provider.batchCalls.forEach(([source, target]) => {
      expect(source).toBe('en');
      expect(target).toBe('fa');
    });
  });
});

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

describe('OptimizedJsonHandler physical abort propagation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    proxyManager.fetch.mockReset();
    proxyManager.setConfig.mockReset();
    proxyManager.testConnection.mockReset();
    resolveOperationSourceLanguage.mockResolvedValue({
      canBypassSequentialGate: false,
      bypassReason: 'LOW_CONFIDENCE',
    });
    getBilingualTranslationEnabledAsync.mockResolvedValue(false);
    getBilingualTranslationModesAsync.mockResolvedValue({});
  });

  it('timeout aborts the physical fetch through the shared AbortController signal', async () => {
    const provider = new FetchSignalProvider();
    const abortController = {
      signal: {
        aborted: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
      abort: vi.fn(function () {
        this.signal.aborted = true;
      }),
    };

    const engine = {
      lifecycleRegistry: {
        getAbortController: vi.fn(() => abortController),
        registerRequest: vi.fn(() => abortController),
        unregisterRequest: vi.fn(),
      },
      createIntelligentBatches: vi.fn((segments) => segments.map((segment) => [segment])),
      isCancelled: vi.fn(() => false),
    };
    const handler = new OptimizedJsonHandler();

    // Leaf network boundary hangs; the request can only terminate via the
    // shared abort signal reaching this fetch call.
    proxyManager.fetch.mockImplementation(() => new Promise(() => {}));

    const execution = handler.execute(
      engine,
      {
        text: JSON.stringify(['hello world']),
        sourceLanguage: 'en',
        targetLanguage: 'fa',
        mode: TranslationMode.Select_Element,
        messageId: 'msg-fetch-abort',
        sessionId: 'sess-fetch-abort',
        options: {},
      },
      provider,
      'en',
      'fa',
      'msg-fetch-abort',
      { tab: { id: 1 }, frameId: 0 },
      'unknown',
      { deadlineAt: Date.now() + 500 }
    );
    execution.catch(() => {});

    await vi.waitFor(() => expect(proxyManager.fetch).toHaveBeenCalledTimes(1));
    expect(proxyManager.fetch.mock.calls[0][1].signal).toBe(abortController.signal);
    expect(abortController.signal.aborted).toBe(false);

    await expect(execution).rejects.toMatchObject({ type: 'TRANSLATION_TIMEOUT' });

    // The same signal object handed to fetch transitioned to aborted.
    expect(proxyManager.fetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(engine.lifecycleRegistry.unregisterRequest).toHaveBeenCalledWith('msg-fetch-abort');
  });

  it('keeps timeout canonical when physical fetch rejects from shared abort', async () => {
    const provider = new FetchSignalProvider();
    const abortController = new AbortController();
    const engine = {
      lifecycleRegistry: {
        getAbortController: vi.fn(() => abortController),
        registerRequest: vi.fn(() => abortController),
        unregisterRequest: vi.fn(),
      },
      createIntelligentBatches: vi.fn((segments) => segments.map((segment) => [segment])),
      isCancelled: vi.fn(() => false),
    };

    proxyManager.fetch.mockImplementation((_url, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));

    const execution = new OptimizedJsonHandler().execute(
      engine,
      {
        text: JSON.stringify(['timeout me']),
        sourceLanguage: 'en',
        targetLanguage: 'fa',
        mode: TranslationMode.Select_Element,
        messageId: 'msg-timeout-abort-race',
        sessionId: 'sess-timeout-abort-race',
        options: {},
      },
      provider,
      'en',
      'fa',
      'msg-timeout-abort-race',
      { tab: { id: 1 }, frameId: 0 },
      'unknown',
      { deadlineAt: Date.now() + 25 },
    );

    await expect(execution).rejects.toMatchObject({ type: ErrorTypes.TRANSLATION_TIMEOUT });
    expect(abortController.signal.reason?.name).toBe('AbortError');
  });

  it('preserves circuit root cause and stops QueueManager retries after fail-fast abort', async () => {
    vi.useFakeTimers();
    const provider = new CircuitFailureProvider();
    const abortController = new AbortController();
    const providerName = provider.providerName;
    const queueName = `${providerName}::parallel`;
    const state = rateLimitManager._initializeProvider(providerName, { maxConcurrent: 3, delayBetweenRequests: 0 });
    state.isManualConfig = true;
    state.circuitBreakThreshold = 5;
    state.circuitRecoveryTime = 30000;

    const engine = {
      lifecycleRegistry: {
        getAbortController: vi.fn(() => abortController),
        registerRequest: vi.fn(() => abortController),
        unregisterRequest: vi.fn(),
      },
      createIntelligentBatches: vi.fn((segments) => segments.map((segment) => [segment])),
      isCancelled: vi.fn(() => false),
    };
    const handler = new OptimizedJsonHandler();
    const execution = handler.execute(
      engine,
      {
        text: JSON.stringify(['one', 'two', 'three']),
        sourceLanguage: 'en',
        targetLanguage: 'fa',
        mode: TranslationMode.Select_Element,
        messageId: 'msg-circuit-integration',
        sessionId: 'sess-circuit-integration',
        options: {},
      },
      provider,
      'en',
      'fa',
      'msg-circuit-integration',
      { tab: { id: 1 }, frameId: 0 },
    );
    execution.catch(() => {});

    try {
      for (let attempt = 0; attempt < 10; attempt++) {
        await vi.advanceTimersByTimeAsync(10000);
        await Promise.resolve();
      }

      const result = await execution;
      expect(result).toMatchObject({
        success: false,
        error: {
          type: ErrorTypes.CIRCUIT_BREAKER_OPEN,
          originalType: ErrorTypes.SERVER_ERROR,
          statusCode: 500,
        },
      });
      expect(result.success).not.toBe(true);

      const attemptsAtTerminality = provider.physicalAttempts;
      await vi.advanceTimersByTimeAsync(60000);
      expect(provider.physicalAttempts).toBe(attemptsAtTerminality);
      expect(abortController.signal.aborted).toBe(true);
      expect(queueManager.retryTimeouts.size).toBe(0);
    } finally {
      queueManager.retryTimeouts.forEach((timeout) => clearTimeout(timeout));
      queueManager.retryTimeouts.clear();
      queueManager.queues.delete(queueName);
      queueManager.processing.delete(queueName);
      rateLimitManager.providerStates.delete(providerName);
      vi.useRealTimers();
    }
  });
});
