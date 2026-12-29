import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Keep the coordinator, CustomProvider, parser, retry queue and HTTP limiter real.
// Only browser/settings boundaries and the physical HTTP response are fixtures.
vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: { getBrowserInfo: vi.fn(), getManifest: () => ({ version: '1.0.0' }) },
    storage: { local: { get: vi.fn(), set: vi.fn() } },
    tabs: { sendMessage: vi.fn() },
    i18n: {
      getUILanguage: () => 'en',
      detectLanguage: vi.fn(async text => {
        if (typeof settings.detectionResult === 'function') return settings.detectionResult(text);
        if (settings.detectionResult) return settings.detectionResult;
        const language = /[\u3040-\u30ff]/.test(text) ? 'ja'
          : /[\uac00-\ud7af]/.test(text) ? 'ko'
            : /[\u0400-\u04ff]/.test(text) ? 'ru'
              : /[\u0600-\u06ff]/.test(text) ? 'fa'
                : /[\u0900-\u097f]/.test(text) ? 'hi'
                  : /[\u0370-\u03ff]/.test(text) ? 'el'
                    : 'en';
        return {
          isReliable: true,
          languages: [{ language, percentage: 100 }],
        };
      }),
    },
  },
}));
vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ init: vi.fn(), debug: vi.fn(), debugLazy: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('@/shared/storage/core/StorageCore.js', () => ({
  storageManager: {
    get: vi.fn(async defaults => ({ ...defaults, CUSTOM_API_KEY: settings.keys.join('\n') })),
    set: vi.fn(),
  },
}));
const settings = vi.hoisted(() => ({ level: 5, keys: ['fixture-key'], deepseekKeys: ['fixture-deepseek-key'], deeplKeys: ['fixture-deepl-key'], deeplTier: 'free', deeplFormality: 'default', bilingual: false, bilingualModes: {}, detectionResult: null, responseDelay: null }));
vi.mock('@/shared/config/config.js', async importOriginal => ({
  ...await importOriginal(),
  getCustomApiKeysAsync: vi.fn(async () => settings.keys),
  getCustomApiUrlAsync: vi.fn(async () => 'https://fixture.invalid/v1/chat/completions'),
  getCustomApiModelAsync: vi.fn(async () => 'fixture-model'),
  getDeepSeekApiKeysAsync: vi.fn(async () => settings.deepseekKeys),
  getDeepSeekApiUrlAsync: vi.fn(async () => 'https://api.deepseek.com/chat/completions'),
  getDeepSeekApiModelAsync: vi.fn(async () => 'deepseek-flash'),
  getDeepSeekThinkingModeAsync: vi.fn(async () => 'disabled'),
  getOpenAIApiKeysAsync: vi.fn(async () => ['fixture-openai-key']),
  getOpenAIModelAsync: vi.fn(async () => 'gpt-4o-2024-11-20'),
  getOpenRouterApiKeysAsync: vi.fn(async () => ['fixture-openrouter-key']),
  getOpenRouterApiModelAsync: vi.fn(async () => 'fixture-openrouter-model'),
  getRequestyApiKeysAsync: vi.fn(async () => ['fixture-requesty-key']),
  getRequestyApiModelAsync: vi.fn(async () => 'fixture-requesty-model'),
  getTrustedRouterApiKeysAsync: vi.fn(async () => ['fixture-trustedrouter-key']),
  getTrustedRouterApiModelAsync: vi.fn(async () => 'fixture-trustedrouter-model'),
  getWebAIApiUrlAsync: vi.fn(async () => 'https://webai.invalid/translate'),
  getWebAIApiModelAsync: vi.fn(async () => 'fixture-webai-model'),
  getDeeplApiKeysAsync: vi.fn(async () => settings.deeplKeys),
  getDeeplApiTierAsync: vi.fn(async () => settings.deeplTier),
  getDeeplFormalityAsync: vi.fn(async () => settings.deeplFormality),
  getDeeplFreeApiUrlAsync: vi.fn(async () => 'https://api-free.deepl.com/v2/translate'),
  getDeeplProApiUrlAsync: vi.fn(async () => 'https://api.deepl.com/v2/translate'),
  getProviderOptimizationLevelAsync: vi.fn(async () => settings.level),
  getGoogleTranslateUrlAsync: vi.fn(async () => 'https://translate.google.com/translate_a/single'),
  getGoogleTranslateV2UrlAsync: vi.fn(async () => 'https://translate.google.com/translate_a/single'),
  getBilingualTranslationEnabledAsync: vi.fn(async () => settings.bilingual),
  getBilingualTranslationModesAsync: vi.fn(async () => settings.bilingualModes),
  getAIConversationHistoryEnabledAsync: vi.fn(async () => false),
}));
vi.mock('@/shared/proxy/ProxyManager.js', () => ({
  proxyManager: { fetch: vi.fn(), setConfig: vi.fn() },
}));

import { UnifiedModeCoordinator } from './UnifiedModeCoordinator.js';
import { CustomProvider, clearCustomResponseFormatSupportCache } from '@/features/translation/providers/CustomProvider.js';
import { DeepSeekProvider } from '@/features/translation/providers/DeepSeek.js';
import { OpenAIProvider } from '@/features/translation/providers/OpenAI.js';
import { OpenRouterProvider } from '@/features/translation/providers/OpenRouter.js';
import { RequestyProvider } from '@/features/translation/providers/Requesty.js';
import { TrustedRouterProvider } from '@/features/translation/providers/TrustedRouter.js';
import { WebAIProvider } from '@/features/translation/providers/WebAI.js';
import { GoogleTranslateProvider } from '@/features/translation/providers/GoogleTranslate.js';
import { GoogleTranslateV2Provider } from '@/features/translation/providers/GoogleTranslateV2Provider.js';
import { MicrosoftEdgeProvider } from '@/features/translation/providers/MicrosoftEdgeProvider.js';
import { YandexTranslateProvider } from '@/features/translation/providers/YandexTranslate.js';
import { DeepLTranslateProvider } from '@/features/translation/providers/DeepLTranslate.js';
import { queueManager } from '@/features/translation/core/QueueManager.js';
import { rateLimitManager } from '@/features/translation/core/RateLimitManager.js';
import { TranslationMode } from '@/shared/config/config.js';
import { proxyManager } from '@/shared/proxy/ProxyManager.js';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';
import { LanguageDetectionService } from '@/shared/services/LanguageDetectionService.js';
import { TRANSLATION_BATCH_EXECUTION_TIMEOUT_MS } from '@/shared/constants/translation.js';

describe('Page → Custom and DeepSeek provider physical concurrency', () => {
  let coordinator, engine, state, active, maximum, attempts, completions, controllers;

  beforeEach(async () => {
    vi.clearAllMocks();
    queueManager.cleanup();
    rateLimitManager.providerStates.forEach(providerState => clearTimeout(providerState.nextProcessTimer));
    rateLimitManager.providerStates.clear();
    settings.level = 5;
    settings.keys = ['fixture-key'];
    settings.bilingual = false;
    settings.bilingualModes = { [TranslationMode.Page]: false };
    settings.detectionResult = null;
    settings.responseDelay = null;
    await rateLimitManager.reloadConfigurations();
    state = rateLimitManager.providerStates.get('Custom');
    clearCustomResponseFormatSupportCache();
    coordinator = new UnifiedModeCoordinator();
    const provider = new CustomProvider();
    controllers = new Map();
    engine = {
      getProvider: async () => provider,
      lifecycleRegistry: {
        registerRequest: messageId => {
          const controller = new AbortController();
          controllers.set(messageId, controller);
          return controller;
        },
        unregisterRequest: vi.fn(),
      },
    };
    active = 0; maximum = 0; attempts = []; completions = [];
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });

  afterEach(() => {
    queueManager.cleanup();
    rateLimitManager.providerStates.forEach(providerState => clearTimeout(providerState.nextProcessTimer));
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const runBatch = (index, { sourceLanguage = 'en', targetLanguage = 'ja', alreadyTranslated = false, text, texts, providerId = 'custom' } = {}) => coordinator.processRequest({
    mode: TranslationMode.Page,
    messageId: `request-${index}`,
    data: {
      provider: providerId, sourceLanguage, targetLanguage, sessionId: 'page-session',
      text: JSON.stringify([0, 1].map(unit => ({ id: `unit-${index}-${unit}`, text: alreadyTranslated
        ? `すでに翻訳されたナビゲーション項目 ${index}/${unit}` : texts?.[unit] ?? text ?? `Source ${index}/${unit}` }))),
    },
  }, { translationEngine: engine });

  const runSubtitle = (index, providerId = 'custom') => coordinator.processRequest({
    mode: TranslationMode.Subtitle,
    messageId: `subtitle-${index}`,
    data: {
      provider: providerId,
      sourceLanguage: 'en',
      targetLanguage: 'ja',
      items: [{ id: `cue-${index}`, text: `Subtitle ${index} source` }],
    },
  }, { translationEngine: engine });

  const installHttp = responseForAttempt => {
    proxyManager.fetch.mockImplementation(async (_url, options) => {
      const body = JSON.parse(options.body);
      const content = body.messages.at(-1).content;
      let units;
      try { units = JSON.parse(content).translations; } catch { units = [{ id: '0', text: content }]; }
      const record = { units, systemPrompt: body.messages[0]?.content, start: Date.now(), end: null, aborted: options.signal?.aborted };
      attempts.push(record);
      active++;
      maximum = Math.max(maximum, active);
      const attemptIndex = attempts.length - 1;
      const responseDelay = typeof settings.responseDelay === 'function'
        ? settings.responseDelay(record, attemptIndex)
        : settings.responseDelay ?? (100 + (4 - attemptIndex % 5) * 10);
      await new Promise(resolve => setTimeout(resolve, responseDelay));
      active--;
      record.end = Date.now();
      completions.push(attemptIndex);
      const fixture = responseForAttempt?.(record, attemptIndex) || {};
      const responseContent = fixture.content ?? JSON.stringify({ translations: [...units].reverse().map(unit => ({ id: unit.id, text: `訳 ${unit.text}` })) });
      const status = fixture.status || 200;
      const data = status === 200
        ? { choices: [{ finish_reason: 'stop', message: { content: responseContent } }] }
        : { error: { message: fixture.error || 'Rate limit exceeded' } };
      return {
        ok: status === 200, status, statusText: status === 200 ? 'OK' : 'Too Many Requests',
        headers: new Map([['content-type', 'application/json'], ...(fixture.retryAfter ? [['Retry-After', fixture.retryAfter]] : [])]),
        json: async () => data,
        clone() { return this; },
      };
    });
  };

  const assertMapped = results => results.forEach((result, index) => {
    expect(result.success).toBe(true);
    expect(JSON.parse(result.translatedText)).toEqual([0, 1].map(unit => ({ id: `unit-${index}-${unit}`, text: `訳 Source ${index}/${unit}` })));
  });

  const advance = async milliseconds => {
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(milliseconds);
  };

  it.each([[3, 3], [5, 4]])('achieves level %s concurrency %s and maps reversed HTTP/items correctly', async (level, cap) => {
    settings.level = level;
    installHttp();
    const pending = Array.from({ length: 8 }, (_, index) => runBatch(index));
    await advance(5000);
    const results = await Promise.all(pending);
    expect(maximum).toBe(cap);
    expect(attempts).toHaveLength(8);
    expect(completions[0]).not.toBe(0);
    assertMapped(results);
    expect(queueManager.getQueueStatus('Custom::parallel').total).toBe(0);
    expect(state.activeRequests).toBe(0);
  });

  it('shares the Level 3 physical limit between Page and Subtitle requests', async () => {
    settings.level = 3;
    settings.responseDelay = (_record, index) => index === 0 ? 100 : 1000;
    installHttp();
    const pages = [runBatch(0), runBatch(1), runBatch(2)];
    const subtitles = [runSubtitle(0), runSubtitle(1)];

    await advance(0);
    expect(state.config.maxConcurrent).toBe(3);
    expect(attempts).toHaveLength(3);
    expect(state.activeRequests).toBe(3);
    await advance(100);

    const subtitleAttempt = attempts.find(attempt => attempt.units.some(unit => unit.text === 'Subtitle 0 source'));
    expect(subtitleAttempt).toBeDefined();
    expect(attempts.slice(0, 3).some(attempt =>
      attempt.units.some(unit => unit.text.startsWith('Source '))
      && attempt.start < subtitleAttempt.start
      && attempt.end === null
    )).toBe(true);

    await advance(5000);
    assertMapped(await Promise.all(pages));
    expect((await Promise.all(subtitles)).map(result => result.results[0])).toEqual([
      { id: 'cue-0', text: '訳 Subtitle 0 source' },
      { id: 'cue-1', text: '訳 Subtitle 1 source' },
    ]);
    expect(maximum).toBe(3);
    expect(state.activeRequests).toBe(0);
    expect(Object.values(state.queues).every(queue => queue.length === 0)).toBe(true);
    expect(queueManager.getQueueStatus('Custom::parallel').total).toBe(0);
  });

  it('shares DeepSeek Level 3 physical capacity across Page and Subtitle requests', async () => {
    settings.level = 3;
    settings.deepseekKeys = ['fixture-deepseek-key'];
    const provider = new DeepSeekProvider();
    engine.getProvider = async () => provider;
    state = rateLimitManager.providerStates.get('DeepSeek');
    installHttp();

    const pages = [runBatch(0, { providerId: 'deepseek' }), runBatch(1, { providerId: 'deepseek' })];
    const subtitles = [runSubtitle(0, 'deepseek'), runSubtitle(1, 'deepseek')];
    await advance(5000);

    expect(state.config.maxConcurrent).toBe(3);
    expect(maximum).toBe(3);
    expect(attempts).toHaveLength(4);
    expect(attempts.every(attempt => attempt.end !== null)).toBe(true);
    expect(attempts.every(attempt => attempt.aborted === false)).toBe(true);
    assertMapped(await Promise.all(pages));
    expect((await Promise.all(subtitles)).map(result => result.results[0])).toEqual([
      { id: 'cue-0', text: '訳 Subtitle 0 source' },
      { id: 'cue-1', text: '訳 Subtitle 1 source' },
    ]);
    expect(state.activeRequests).toBe(0);
    expect(Object.values(state.queues).every(queue => queue.length === 0)).toBe(true);
    expect(queueManager.getQueueStatus('DeepSeek::parallel').total).toBe(0);
    expect(engine.lifecycleRegistry.unregisterRequest).toHaveBeenCalledTimes(4);
  });

  it('shares OpenAI Level 3 physical capacity across Page and Subtitle requests', async () => {
    settings.level = 3;
    const provider = new OpenAIProvider();
    engine.getProvider = async () => provider;
    state = rateLimitManager.providerStates.get('OpenAI');
    installHttp();

    const pages = [runBatch(0, { providerId: 'openai' }), runBatch(1, { providerId: 'openai' })];
    const subtitles = [runSubtitle(0, 'openai'), runSubtitle(1, 'openai')];
    await advance(5000);

    expect(state.config.maxConcurrent).toBe(3);
    expect(maximum).toBe(3);
    expect(attempts).toHaveLength(4);
    expect(attempts.every(attempt => attempt.end !== null)).toBe(true);
    expect(attempts.every(attempt => attempt.aborted === false)).toBe(true);
    assertMapped(await Promise.all(pages));
    expect((await Promise.all(subtitles)).map(result => result.results[0])).toEqual([
      { id: 'cue-0', text: '訳 Subtitle 0 source' },
      { id: 'cue-1', text: '訳 Subtitle 1 source' },
    ]);
    expect(state.activeRequests).toBe(0);
    expect(Object.values(state.queues).every(queue => queue.length === 0)).toBe(true);
    expect(queueManager.getQueueStatus('OpenAI::parallel').total).toBe(0);
    expect(engine.lifecycleRegistry.unregisterRequest).toHaveBeenCalledTimes(4);
  });

  it('loads WebAI Level 3 concurrency into the real shared rate limiter', async () => {
    settings.level = 3;
    await rateLimitManager.reloadConfigurations();

    state = rateLimitManager.providerStates.get('WebAI');
    expect(state.config.maxConcurrent).toBe(4);
  });

  it('shares WebAI Level 3 physical capacity across Page and Subtitle requests', async () => {
    settings.level = 3;
    await rateLimitManager.reloadConfigurations();
    const provider = new WebAIProvider();
    engine.getProvider = async () => provider;
    state = rateLimitManager.providerStates.get('WebAI');
    const webaiAttempts = [];
    proxyManager.fetch.mockImplementation(async (_url, options) => {
      const body = JSON.parse(options.body);
      const userText = body.message.split('Text to translate:\n').at(-1);
      const payload = JSON.parse(userText);
      const units = payload.translations;
      const record = { units, start: Date.now(), end: null };
      webaiAttempts.push(record);
      active++;
      maximum = Math.max(maximum, active);
      await new Promise(resolve => setTimeout(resolve, 100));
      active--;
      record.end = Date.now();
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: new Map([['content-type', 'application/json']]),
        json: async () => ({
          response: JSON.stringify({
            translations: units.map(({ id, text }) => ({ id, text: `訳 ${text}` })),
          }),
        }),
        clone() { return this; },
      };
    });

    const pages = [];
    const subtitles = [];
    for (let index = 0; index < 2; index++) {
      pages.push(runBatch(index, { providerId: 'webai' }));
      subtitles.push(runSubtitle(index, 'webai'));
    }
    for (let index = 2; index < 6; index++) {
      pages.push(runBatch(index, { providerId: 'webai' }));
    }
    await advance(5000);

    expect(state.config.maxConcurrent).toBe(4);
    expect(webaiAttempts).toHaveLength(8);
    expect(maximum).toBe(4);
    const pageAttempts = webaiAttempts.filter(({ units }) => units.some(({ text }) => text.startsWith('Source ')));
    const subtitleAttempts = webaiAttempts.filter(({ units }) => units.some(({ text }) => text.startsWith('Subtitle ')));
    expect(pageAttempts.some(page => subtitleAttempts.some(subtitle =>
      page.start < subtitle.end && subtitle.start < page.end
    ))).toBe(true);
    assertMapped(await Promise.all(pages));
    expect((await Promise.all(subtitles)).map(result => result.results[0])).toEqual([
      { id: 'cue-0', text: '訳 Subtitle 0 source' },
      { id: 'cue-1', text: '訳 Subtitle 1 source' },
    ]);
    expect(state.activeRequests).toBe(0);
    expect(Object.values(state.queues).every(queue => queue.length === 0)).toBe(true);
  });

  it.each([
    ['OpenRouter', OpenRouterProvider, 'openrouter'],
    ['Requesty', RequestyProvider, 'requesty'],
    ['TrustedRouter', TrustedRouterProvider, 'trustedrouter'],
  ])('shares %s Level 3 physical capacity across Page and Subtitle requests', async (providerName, Provider, providerId) => {
    settings.level = 3;
    const provider = new Provider();
    engine.getProvider = async () => provider;
    state = rateLimitManager.providerStates.get(providerName);
    installHttp();

    const pages = [runBatch(0, { providerId }), runBatch(1, { providerId })];
    const subtitles = [runSubtitle(0, providerId), runSubtitle(1, providerId)];
    await advance(5000);

    expect(state.config.maxConcurrent).toBe(3);
    expect(maximum).toBe(3);
    expect(attempts).toHaveLength(4);
    expect(attempts.every(attempt => attempt.end !== null)).toBe(true);
    expect(attempts.every(attempt => attempt.aborted === false)).toBe(true);
    assertMapped(await Promise.all(pages));
    expect((await Promise.all(subtitles)).map(result => result.results[0])).toEqual([
      { id: 'cue-0', text: '訳 Subtitle 0 source' },
      { id: 'cue-1', text: '訳 Subtitle 1 source' },
    ]);
    expect(state.activeRequests).toBe(0);
    expect(Object.values(state.queues).every(queue => queue.length === 0)).toBe(true);
    expect(queueManager.getQueueStatus(`${providerName}::parallel`).total).toBe(0);
    expect(engine.lifecycleRegistry.unregisterRequest).toHaveBeenCalledTimes(4);
  });

  it('respects an explicit concurrency limit of one', async () => {
    state.isManualConfig = true;
    state.config.maxConcurrent = 1;
    installHttp();
    const pending = Array.from({ length: 4 }, (_, index) => runBatch(index));
    await advance(5000);
    assertMapped(await Promise.all(pending));
    expect(maximum).toBe(1);
    expect(attempts).toHaveLength(4);
  });

  it('keeps an already-Japanese AUTO batch on AUTO while resolving English siblings independently in parallel', async () => {
    installHttp();
    const provider = await engine.getProvider();
    const calls = vi.spyOn(provider, 'translate');
    const detections = vi.spyOn(LanguageDetectionService, 'detectDetailed');
    const pending = Array.from({ length: 4 }, (_, index) => runBatch(index, { sourceLanguage: 'auto', alreadyTranslated: index === 0 }));
    for (let step = 0; step < 20 && attempts.length < 4; step++) await advance(0);
    expect(attempts).toHaveLength(4);
    for (let step = 0; step < 20; step++) await advance(50);
    const results = await Promise.all(pending);
    expect(results.every(result => result.success)).toBe(true);
    expect(attempts).toHaveLength(4);
    expect(calls.mock.calls.map(call => call[1])).toEqual(['auto', 'en', 'en', 'en']);
    expect(calls.mock.calls.every(call => call[3]?.languagePairResolved === true)).toBe(true);
    expect(detections).toHaveBeenCalledTimes(4);
    results.forEach((result, index) => {
      const original = index === 0 ? `すでに翻訳されたナビゲーション項目 ${index}/0` : `Source ${index}/0`;
      expect(JSON.parse(result.translatedText)[0]).toEqual({ id: `unit-${index}-0`, text: `訳 ${original}` });
    });
    expect(maximum).toBeGreaterThan(1);
    expect(maximum).toBeLessThanOrEqual(4);
  });

  it('locally resolves a reliable AUTO pair and fills physical capacity before the first response', async () => {
    settings.responseDelay = 10000;
    installHttp();
    const provider = await engine.getProvider();
    const calls = vi.spyOn(provider, 'translate');
    const detections = vi.spyOn(LanguageDetectionService, 'detectDetailed');
    const representativeText = 'A reliable English source sentence for page translation. '.repeat(8);
    const pending = Array.from({ length: 8 }, (_, index) => runBatch(index, {
      sourceLanguage: 'auto', text: representativeText,
    }));

    for (let step = 0; step < 20 && attempts.length < 4; step++) await advance(0);
    expect(attempts).toHaveLength(4);
    expect(attempts.every(attempt => attempt.end === null)).toBe(true);
    expect(maximum).toBe(4);
    expect(calls.mock.calls.slice(0, 4).map(call => call.slice(1, 3))).toEqual(Array(4).fill(['en', 'ja']));
    expect(await detections.mock.results[0].value).toMatchObject({
      language: 'en', provenance: 'statistical', confidence: 'high', reliable: true,
    });

    await advance(25000);
    expect((await Promise.all(pending)).every(result => result.success)).toBe(true);
    expect(attempts).toHaveLength(8);
    expect(detections).toHaveBeenCalledTimes(8);
    expect(state.activeRequests).toBe(0);
  });

  it.each([
    ['insufficient text', ' '],
    ['unreliable browser detection', 'A reliable English source sentence. '.repeat(8)],
    ['mixed-script text', 'English words mixed with 日本語 markers. '.repeat(8)],
    ['ambiguous browser detection', 'A reliable English source sentence. '.repeat(8)],
  ])('preserves AUTO per batch without redundant detection or serialization for %s', async (reason, text) => {
    if (reason === 'unreliable browser detection') {
      settings.detectionResult = { isReliable: false, languages: [{ language: 'en', percentage: 70 }] };
    }
    if (reason === 'ambiguous browser detection') {
      settings.detectionResult = { isReliable: false, languages: [
        { language: 'en', percentage: 51 }, { language: 'fr', percentage: 49 },
      ] };
    }
    installHttp();
    const provider = await engine.getProvider();
    const calls = vi.spyOn(provider, 'translate');
    const texts = reason === 'mixed-script text'
      ? ['English source text for the first unit. '.repeat(8), '日本語の本文です。'.repeat(30)]
      : undefined;
    const detections = vi.spyOn(LanguageDetectionService, 'detectDetailed');
    const pending = Array.from({ length: 4 }, (_, index) => runBatch(index, { sourceLanguage: 'auto', text, texts }));

    for (let step = 0; step < 20 && attempts.length < 4; step++) await advance(0);
    expect(attempts).toHaveLength(4);
    expect(calls.mock.calls.map(call => call.slice(1, 3))).toEqual(Array(4).fill(['auto', 'ja']));
    expect(calls.mock.calls.every(call => call[3]?.languagePairResolved === true)).toBe(true);
    if (reason === 'mixed-script text') {
      expect(calls.mock.calls.every(call => call[3]?.mixedLanguageRisk === true)).toBe(true);
      expect(attempts.every(attempt => attempt.systemPrompt.includes('multiple source languages'))).toBe(true);
    }
    const detection = await detections.mock.results[0].value;
    if (reason === 'unreliable browser detection' || reason === 'ambiguous browser detection') {
      expect(detection).toMatchObject({ language: 'en', confidence: 'low', reliable: false, provenance: 'statistical' });
    } else if (reason === 'mixed-script text') {
      expect(detection).toMatchObject({ language: 'ja', provenance: 'statistical', confidence: 'high', reliable: true });
    }
    for (let step = 0; step < 20; step++) await advance(50);
    expect((await Promise.all(pending)).every(result => result.success)).toBe(true);
    expect(attempts).toHaveLength(4);
    expect(detections).toHaveBeenCalledTimes(4);
    expect(state.activeRequests).toBe(0);
  });

  it('resolves multilingual AI Page batches independently across scripts with isolated mixed-language prompts', async () => {
    installHttp();
    const provider = await engine.getProvider();
    const calls = vi.spyOn(provider, 'translate');
    const detections = vi.spyOn(LanguageDetectionService, 'detectDetailed');
    const batches = [
      runBatch(0, { sourceLanguage: 'auto', targetLanguage: 'fa', text: 'This paragraph is written in English for testing.' }),
      runBatch(1, { sourceLanguage: 'auto', targetLanguage: 'fa', text: 'این پاراگراف به زبان فارسی نوشته شده است.' }),
      runBatch(2, { sourceLanguage: 'auto', targetLanguage: 'fa', text: 'これは日本語のテスト文章です。' }),
      runBatch(3, { sourceLanguage: 'auto', targetLanguage: 'fa', text: 'Это предложение написано на русском языке.' }),
      runBatch(4, { sourceLanguage: 'auto', targetLanguage: 'fa', text: '한국어로 작성된 페이지 문단입니다.' }),
      runBatch(5, { sourceLanguage: 'auto', targetLanguage: 'fa', texts: ['English heading', 'متن فارسی ترکیبی'] }),
    ];

    for (let step = 0; step < 20; step++) await advance(100);
    const results = await Promise.all(batches);
    expect(results.every(result => result.success)).toBe(true);

    const callByPayload = snippet => calls.mock.calls.find(([payload]) => payload.some(item => item.includes(snippet)));
    expect(callByPayload('English for testing').slice(1, 3)).toEqual(['en', 'fa']);
    expect(callByPayload('زبان فارسی').slice(1, 3)).toEqual(['auto', 'fa']);
    expect(callByPayload('日本語のテスト').slice(1, 3)).toEqual(['ja', 'fa']);
    expect(callByPayload('русском языке').slice(1, 3)).toEqual(['ru', 'fa']);
    expect(callByPayload('한국어로 작성된').slice(1, 3)).toEqual(['ko', 'fa']);
    expect(callByPayload('English heading').slice(1, 3)).toEqual(['auto', 'fa']);

    expect(callByPayload('English heading')[3]?.mixedLanguageRisk).toBe(true);
    ['English for testing', 'زبان فارسی', '日本語のテスト', 'русском языке', '한국어로 작성된'].forEach(snippet => {
      expect(callByPayload(snippet)[3]?.mixedLanguageRisk).toBeUndefined();
    });
    expect(calls.mock.calls.every(call => call[3]?.languagePairResolved === true)).toBe(true);
    expect(detections).toHaveBeenCalledTimes(6);

    const mixedAttempt = attempts.find(attempt => attempt.units.some(unit => unit.text === 'English heading'));
    const russianAttempt = attempts.find(attempt => attempt.units.some(unit => unit.text.includes('русском')));
    expect(mixedAttempt.systemPrompt).toContain('multiple source languages');
    expect(russianAttempt.systemPrompt).not.toContain('multiple source languages');
    expect(state.activeRequests).toBe(0);
  });

  it('keeps Page AUTO translation forward-only with legacy Bilingual settings enabled', async () => {
    settings.bilingual = true;
    settings.bilingualModes = { [TranslationMode.Page]: true };
    settings.responseDelay = 10000;
    installHttp();
    const provider = await engine.getProvider();
    const calls = vi.spyOn(provider, 'translate');
    const detections = vi.spyOn(LanguageDetectionService, 'detectDetailed');
    const representativeText = 'This English sample verifies safe AUTO source resolution and Page concurrency. '.repeat(8);
    const pending = Array.from({ length: 4 }, (_, index) => runBatch(index, {
      sourceLanguage: 'auto', targetLanguage: 'fa', text: representativeText,
    }));

    for (let step = 0; step < 20 && attempts.length < 4; step++) await advance(0);
    expect(attempts).toHaveLength(4);
    expect(attempts.every(attempt => attempt.end === null)).toBe(true);
    expect(calls.mock.calls.slice(0, 4).map(call => call.slice(1, 3))).toEqual(Array(4).fill(['en', 'fa']));
    expect(await detections.mock.results[0].value).toMatchObject({ language: 'en', provenance: 'statistical', confidence: 'high', reliable: true });
    await advance(15000);
    expect((await Promise.all(pending)).every(result => result.success)).toBe(true);
    expect(attempts).toHaveLength(4);
    expect(detections).toHaveBeenCalledTimes(4);
    expect(state.activeRequests).toBe(0);
  });

  it('does not reverse trusted Persian AUTO input in Page with legacy Bilingual settings', async () => {
    settings.bilingual = true;
    settings.bilingualModes = { [TranslationMode.Page]: true };
    installHttp();
    const provider = await engine.getProvider();
    const translate = vi.spyOn(provider, 'translate');
    const detections = vi.spyOn(LanguageDetectionService, 'detectDetailed');
    const result = runBatch(0, {
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
      text: 'متن فارسی برای آزمون ترجمه صفحه. '.repeat(8),
    });

    await advance(1000);
    expect((await result).success).toBe(true);
    expect(translate).toHaveBeenCalled();
    expect(translate.mock.calls[0].slice(1, 3)).toEqual(['auto', 'fa']);
    expect(detections).toHaveBeenCalledTimes(1);
  });

  it('dispatches repeated same-as-target AUTO batches concurrently with one transport and one detection per batch', async () => {
    installHttp();
    const provider = await engine.getProvider();
    const calls = vi.spyOn(provider, 'translate');
    const detections = vi.spyOn(LanguageDetectionService, 'detectDetailed');
    const pending = Array.from({ length: 8 }, (_, index) => runBatch(index, { sourceLanguage: 'auto', alreadyTranslated: true }));
    await advance(5000);
    const results = await Promise.all(pending);
    expect(results.every(result => result.success)).toBe(true);
    expect(attempts).toHaveLength(8);
    expect(calls.mock.calls.map(call => call[1])).toEqual(Array(8).fill('auto'));
    expect(detections).toHaveBeenCalledTimes(8);
    expect(maximum).toBeGreaterThan(1);
    expect(maximum).toBeLessThanOrEqual(4);
    results.forEach((result, index) => {
      expect(JSON.parse(result.translatedText)[0]).toEqual({ id: `unit-${index}-0`, text: `訳 すでに翻訳されたナビゲーション項目 ${index}/0` });
    });
    expect(state.activeRequests).toBe(0);
  });

  it.each([[3, 3], [5, 4]])('shares physical 429 cooldown with queued batches and the bounded queue retry at level %s', async (level, cap) => {
    settings.level = level;
    installHttp((_record, index) => index === 0 ? { status: 429, retryAfter: '5' } : {});
    const pending = Array.from({ length: 8 }, (_, index) => runBatch(index));
    await advance(20000);
    assertMapped(await Promise.all(pending));
    expect(maximum).toBe(cap);
    expect(attempts).toHaveLength(9);
    const deadline = attempts[0].end + 5000;
    attempts.filter(attempt => attempt.start >= attempts[0].end).forEach(attempt => expect(attempt.start).toBeGreaterThanOrEqual(deadline));
    expect(state.activeRequests).toBe(0);
  });

  it('honors shared Retry-After even when API-key failover consumes the 429', async () => {
    settings.keys = ['fixture-first-key', 'fixture-second-key'];
    installHttp((_record, index) => index === 0 ? { status: 429, retryAfter: '5' } : {});
    const pending = Array.from({ length: 8 }, (_, index) => runBatch(index));
    await advance(20000);
    assertMapped(await Promise.all(pending));
    expect(attempts).toHaveLength(9);
    expect(state.performanceStats.failedRequests).toBe(0);
    const deadline = attempts[0].end + 5000;
    attempts.filter(attempt => attempt.start >= attempts[0].end).forEach(attempt => expect(attempt.start).toBeGreaterThanOrEqual(deadline));
    expect(maximum).toBe(4);
  });

  it('retains a cancelled live HTTP slot until an abort-ignoring response settles', async () => {
    state.isManualConfig = true;
    state.config.maxConcurrent = 1;
    installHttp();
    const first = runBatch(0);
    const second = runBatch(1);
    await advance(0);
    expect(attempts).toHaveLength(1);
    controllers.get('request-0').abort('user-cancelled');
    await advance(139);
    expect(attempts).toHaveLength(1);
    expect(state.activeRequests).toBe(1);
    await advance(1000);
    expect(await first).toMatchObject({ success: false });
    const result = await second;
    expect(result.success).toBe(true);
    expect(JSON.parse(result.translatedText)[0]).toEqual({ id: 'unit-1-0', text: '訳 Source 1/0' });
    expect(attempts).toHaveLength(2);
    expect(maximum).toBe(1);
    expect(state.activeRequests).toBe(0);
  });

  it.each([[3, 3], [5, 4]])('repairs malformed JSON under the level %s physical cap without resending successful siblings', async (level, cap) => {
    settings.level = level;
    installHttp((_record, index) => index === 0 ? { content: 'unparseable output' } : {});
    const pending = Array.from({ length: 8 }, (_, index) => runBatch(index));
    await advance(10000);
    assertMapped(await Promise.all(pending));
    expect(maximum).toBe(cap);
    expect(attempts.length).toBeGreaterThan(8);
    expect(attempts.length).toBeLessThanOrEqual(10);
    for (let index = 1; index < 8; index++) {
      expect(attempts.filter(attempt => attempt.units.some(unit => unit.text === `Source ${index}/0`))).toHaveLength(1);
    }
    expect(state.activeRequests).toBe(0);
  });

  it('does not retry a permanent failed batch or lose successful sibling mappings', async () => {
    installHttp((_record, index) => index === 0 ? { status: 400, error: 'Invalid request parameters' } : {});
    const pending = Array.from({ length: 8 }, (_, index) => runBatch(index));
    await advance(10000);
    const results = await Promise.all(pending);
    expect(results[0]).toMatchObject({ success: false, errorType: ErrorTypes.HTTP_ERROR });
    results.slice(1).forEach((result, index) => {
      expect(JSON.parse(result.translatedText)[0]).toEqual({ id: `unit-${index + 1}-0`, text: `訳 Source ${index + 1}/0` });
    });
    expect(attempts).toHaveLength(8);
    expect(maximum).toBe(4);
  });
});

describe('Page and Subtitle → MicrosoftEdgeProvider shared physical concurrency', () => {
  let coordinator, engine, providerState, active, maximum, peakTexts, requests, controllers;

  beforeEach(async () => {
    vi.clearAllMocks();
    queueManager.cleanup();
    rateLimitManager.providerStates.forEach(state => clearTimeout(state.nextProcessTimer));
    rateLimitManager.providerStates.clear();
    settings.level = 3;
    settings.keys = [];
    settings.bilingual = false;
    settings.bilingualModes = { [TranslationMode.Page]: false };
    settings.detectionResult = null;
    await rateLimitManager.reloadConfigurations();
    coordinator = new UnifiedModeCoordinator();
    const provider = new MicrosoftEdgeProvider();
    controllers = new Map();
    engine = {
      getProvider: async () => provider,
      lifecycleRegistry: {
        registerRequest: messageId => {
          const controller = new AbortController();
          controllers.set(messageId, controller);
          return controller;
        },
        unregisterRequest: vi.fn(),
      },
    };
    providerState = rateLimitManager.providerStates.get('MicrosoftEdge');
    active = 0;
    maximum = 0;
    peakTexts = [];
    requests = [];
    vi.useFakeTimers();
    proxyManager.fetch.mockImplementation(async (_url, options) => {
      const texts = JSON.parse(options.body);
      const request = { texts, url: _url, released: false };
      requests.push(request);
      active++;
      if (active > maximum) {
        maximum = active;
        peakTexts = requests.filter(candidate => !candidate.released).map(candidate => candidate.texts[0]);
      }
      const response = await new Promise(resolve => {
        request.release = (status = 200, retryAfter) => {
          request.released = true;
          active--;
          resolve({ status, retryAfter });
        };
      });
      return {
        ok: response.status === 200,
        status: response.status,
        statusText: response.status === 429 ? 'Too Many Requests' : 'OK',
        headers: new Map([['content-type', 'application/json'], ...(response.retryAfter ? [['Retry-After', response.retryAfter]] : [])]),
        json: async () => response.status === 200 ? texts.map(text => ({
          translations: [{ text: `translated:${text}` }],
          detectedLanguage: { language: 'en' },
        })) : { message: 'Too many requests' },
        clone() { return this; },
      };
    });
  });

  afterEach(() => {
    requests.filter(request => !request.released).forEach(request => request.release());
    queueManager.cleanup();
    rateLimitManager.providerStates.forEach(state => clearTimeout(state.nextProcessTimer));
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const pageRequest = (index, { sourceLanguage = 'en', targetLanguage = 'fa', texts = [`Page ${index} source`], sessionId = 'edge-page-session' } = {}) => coordinator.processRequest({
    mode: TranslationMode.Page,
    messageId: `edge-page-${index}`,
    data: {
      provider: 'edge',
      sessionId,
      sourceLanguage,
      targetLanguage,
      text: JSON.stringify(texts.map((text, itemIndex) => ({
        id: `page-${index}${texts.length > 1 ? `-${itemIndex}` : ''}`,
        text,
      }))),
    },
  }, { translationEngine: engine });

  const subtitleRequest = index => coordinator.processRequest({
    mode: TranslationMode.Subtitle,
    messageId: `edge-subtitle-${index}`,
    data: {
      provider: 'edge',
      sourceLanguage: 'en',
      targetLanguage: 'fa',
      items: [{ id: `cue-${index}`, text: `Subtitle ${index} source` }],
    },
  }, { translationEngine: engine });

  const pumpUntil = async (predicate, message) => {
    for (let turn = 0; turn < 60 && !predicate(); turn++) {
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(predicate(), `${message}; requests=${requests.length}, active=${active}`).toBe(true);
  };

  const release = async texts => {
    const request = requests.find(candidate => candidate.texts[0] === texts);
    expect(request, `missing pending request for ${texts}`).toBeDefined();
    request.release();
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
  };

  it('keeps Page AUTO per-item on Edge wire across concurrent batches despite local and response detection', async () => {
    settings.detectionResult = { isReliable: true, languages: [{ language: 'en', percentage: 100 }] };
    const detections = vi.spyOn(LanguageDetectionService, 'detectDetailed');
    const provider = await engine.getProvider();
    const translate = vi.spyOn(provider, 'translate');
    const firstTexts = ['English-first content', '简体中文内容', 'mixed English 内容', 'x'];
    const secondTexts = ['繁體中文內容', 'Chinese-first English', 'mixed 中文 English', '?'];
    const batches = [
      pageRequest(20, { sourceLanguage: 'auto', targetLanguage: 'ja', texts: firstTexts, sessionId: 'edge-per-item' }),
      pageRequest(21, { sourceLanguage: 'auto', targetLanguage: 'zh-TW', texts: secondTexts, sessionId: 'edge-per-item' }),
    ];
    await pumpUntil(() => requests.length === 2, 'both AUTO Page batches should dispatch independently');

    expect(detections).not.toHaveBeenCalled();
    expect(translate.mock.calls.map(call => call.slice(1, 3))).toEqual([
      ['auto', 'ja'],
      ['auto', 'zh-TW'],
    ]);
    expect(requests).toHaveLength(2);
    expect(maximum).toBe(2);
    expect(requests.map(request => request.texts)).toEqual([firstTexts, secondTexts]);
    expect(requests.map(request => new URL(request.url).searchParams.get('to'))).toEqual(['ja', 'zh-Hant']);
    expect(requests.every(request => !new URL(request.url).searchParams.has('from'))).toBe(true);

    requests.slice().forEach(request => request.release());
    expect((await Promise.all(batches)).every(result => result.success)).toBe(true);
    expect(requests).toHaveLength(2);
    expect(providerState.activeRequests).toBe(0);
  });

  it.each([
    {
      order: 'English then Chinese',
      firstTexts: ['English homogeneous batch'],
      secondTexts: ['简体中文批次', '繁體中文批次'],
    },
    {
      order: 'Chinese then English',
      firstTexts: ['简体中文批次', '繁體中文批次'],
      secondTexts: ['English homogeneous batch'],
    },
  ])('keeps sequential Page AUTO batches independent on Edge ($order)', async ({ firstTexts, secondTexts }) => {
    const sessionId = 'edge-sequential-per-item';
    const detections = vi.spyOn(LanguageDetectionService, 'detectDetailed');
    const provider = await engine.getProvider();
    const translate = vi.spyOn(provider, 'translate');
    const assertBatchResult = (result, index, texts) => {
      expect(JSON.parse(result.translatedText)).toEqual(texts.map((text, itemIndex) => ({
        id: `page-${index}${texts.length > 1 ? `-${itemIndex}` : ''}`,
        text: `translated:${text}`,
      })));
    };

    const first = pageRequest(24, { sourceLanguage: 'auto', sessionId, texts: firstTexts });
    await pumpUntil(() => requests.length === 1, 'the first homogeneous batch should reach Edge');
    expect(requests[0].texts).toEqual(firstTexts);
    expect(new URL(requests[0].url).searchParams.get('to')).toBe('fa');
    expect(new URL(requests[0].url).searchParams.has('from')).toBe(false);
    requests[0].release();
    const firstResult = await first;
    expect(firstResult.success).toBe(true);
    assertBatchResult(firstResult, 24, firstTexts);

    const second = pageRequest(25, { sourceLanguage: 'auto', sessionId, texts: secondTexts });
    await pumpUntil(() => requests.length === 2, 'the later different-language batch should reach Edge');
    expect(requests[1].texts).toEqual(secondTexts);
    expect(new URL(requests[1].url).searchParams.get('to')).toBe('fa');
    expect(new URL(requests[1].url).searchParams.has('from')).toBe(false);
    requests[1].release();
    const secondResult = await second;
    expect(secondResult.success).toBe(true);
    assertBatchResult(secondResult, 25, secondTexts);

    expect(detections).not.toHaveBeenCalled();
    expect(translate.mock.calls.map(call => call.slice(1, 3))).toEqual([
      ['auto', 'fa'],
      ['auto', 'fa'],
    ]);
    expect(requests).toHaveLength(2);
  });

  it('retains explicit Edge source on the wire', async () => {
    const batch = pageRequest(22, { sourceLanguage: 'en', targetLanguage: 'fa' });
    await pumpUntil(() => requests.length === 1, 'explicit Page source should dispatch');
    const url = new URL(requests[0].url);
    expect(url.searchParams.get('from')).toBe('en');
    expect(url.searchParams.get('to')).toBe('fa');
    requests[0].release();
    expect((await batch).success).toBe(true);
  });

  it('cancels an in-flight AUTO Page batch without starting another provider request', async () => {
    const batch = coordinator.processRequest({
      mode: TranslationMode.Page,
      messageId: 'edge-auto-cancel',
      data: {
        provider: 'edge',
        sessionId: 'edge-auto-cancel-session',
        sourceLanguage: 'auto',
        targetLanguage: 'fa',
        text: JSON.stringify([{ id: 'cancel', text: 'English short text' }]),
      },
    }, { translationEngine: engine });
    await pumpUntil(() => requests.length === 1, 'AUTO Edge request should start');
    controllers.get('edge-auto-cancel').abort('user-cancelled');
    expect((await batch).success).toBe(false);
    expect(requests).toHaveLength(1);
    requests[0].release();
    await pumpUntil(() => providerState.activeRequests === 0, 'cancelled transport should release its physical slot');
    expect(requests).toHaveLength(1);
  });

  it('uses the bounded Edge HTTP 429 retry for AUTO without extra successful requests', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const batch = pageRequest(23, {
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
      texts: ['English-first text', '简体中文', '繁體中文', 'mixed English 中文', '?'],
      sessionId: 'edge-auto-retry',
    });
    await pumpUntil(() => requests.length === 1, 'AUTO Edge request should reach HTTP');
    requests[0].release(429, '1');
    await vi.advanceTimersByTimeAsync(15000);
    await pumpUntil(() => requests.length === 2, 'bounded queue retry should resend the failed HTTP request');
    expect(new URL(requests[1].url).searchParams.has('from')).toBe(false);
    expect(requests[1].texts).toEqual(requests[0].texts);
    requests[1].release();
    expect((await batch).success).toBe(true);
    expect(requests).toHaveLength(2);
    expect(providerState.activeRequests).toBe(0);
  });

  it('gives queued Subtitle work the next Level 1 slot before queued Page work', async () => {
    settings.level = 1;
    await rateLimitManager.reloadConfigurations();
    const providerLimit = providerState.config.maxConcurrent;
    expect(providerLimit).toBe(2);
    const pages = [0, 1, 2, 3].map(pageRequest);
    await pumpUntil(() => requests.length === 2, 'the first two Page HTTP requests should occupy Edge capacity');

    const subtitle = subtitleRequest(0);
    await pumpUntil(
      () => Object.values(providerState.queues).reduce((count, queue) => count + queue.length, 0) >= 3,
      'remaining Page and Subtitle physical requests should queue behind the shared Edge limit'
    );
    expect(requests).toHaveLength(2);
    expect(active).toBe(providerLimit);
    expect(maximum).toBe(providerLimit);

    await release('Page 1 source');
    await pumpUntil(() => requests.length === 3, 'a queued request should start after one Edge slot is released');
    expect(requests[2].texts).toEqual(['Subtitle 0 source']);

    await release('Subtitle 0 source');
    await pumpUntil(() => requests.length === 4, 'a queued Page request should start after Subtitle releases its slot');
    expect(requests[3].texts).toEqual(['Page 2 source']);
    await release('Page 2 source');
    await pumpUntil(() => requests.length === 5, 'the final Page request should start after capacity is released');
    await release('Page 3 source');
    await release('Page 0 source');

    const results = await Promise.all(pages);
    const subtitleResult = await subtitle;
    results.forEach((result, index) => {
      expect(result.success).toBe(true);
      expect(JSON.parse(result.translatedText)).toEqual([
        { id: `page-${index}`, text: `translated:Page ${index} source` },
      ]);
    });
    expect(subtitleResult.results).toEqual([
      { id: 'cue-0', text: 'translated:Subtitle 0 source' },
    ]);
    expect(maximum).toBe(providerLimit);
    expect(active).toBe(0);
    expect(providerState.activeRequests).toBe(0);
    expect(Object.values(providerState.queues).every(queue => queue.length === 0)).toBe(true);
  });

  it('shares Edge capacity across queued Page and Subtitle work and maps out-of-order completions', async () => {
    const providerLimit = providerState.config.maxConcurrent;
    expect(providerLimit).toBe(6);
    const pages = [0, 1, 2].map(pageRequest);
    await pumpUntil(() => requests.length === 3, 'three Page HTTP requests should occupy Page worker capacity');

    const subtitles = [subtitleRequest(0), subtitleRequest(1), subtitleRequest(2)];
    await pumpUntil(
      () => requests.some(request => request.texts[0].startsWith('Subtitle ')),
      'Subtitle HTTP requests should share Edge capacity with Page work'
    );
    pages.push(...[3, 4, 5, 6, 7].map(pageRequest));
    subtitles.push(subtitleRequest(3));
    expect(requests.length).toBeGreaterThan(3);
    expect(requests.length).toBeLessThan(pages.length + subtitles.length);
    expect(active).toBe(requests.length);
    expect(maximum).toBeLessThanOrEqual(providerLimit);
    expect(peakTexts.some(text => text.startsWith('Page '))).toBe(true);
    expect(peakTexts.some(text => text.startsWith('Subtitle '))).toBe(true);

    requests.slice().reverse().forEach(request => request.release());
    while (requests.length < 12) {
      const previousCount = requests.length;
      await pumpUntil(
        () => requests.length > previousCount,
        'queued Page and Subtitle requests should use released capacity'
      );
      requests.filter(request => !request.released).reverse().forEach(request => request.release());
    }

    const results = await Promise.all(pages);
    const subtitleResults = await Promise.all(subtitles);
    results.forEach((result, index) => {
      expect(result.success).toBe(true);
      expect(JSON.parse(result.translatedText)).toEqual([
        { id: `page-${index}`, text: `translated:Page ${index} source` },
      ]);
    });
    expect(subtitleResults.map(result => result.results)).toEqual([
      [{ id: 'cue-0', text: 'translated:Subtitle 0 source' }],
      [{ id: 'cue-1', text: 'translated:Subtitle 1 source' }],
      [{ id: 'cue-2', text: 'translated:Subtitle 2 source' }],
      [{ id: 'cue-3', text: 'translated:Subtitle 3 source' }],
    ]);
    expect(requests).toHaveLength(12);
    expect(maximum).toBe(providerLimit);
    expect(active).toBe(0);
    expect(providerState.activeRequests).toBe(0);
    expect(Object.values(providerState.queues).every(queue => queue.length === 0)).toBe(true);
    expect(queueManager.getQueueStatus('MicrosoftEdge::parallel').total).toBe(0);
    expect(queueManager.getQueueStatus('MicrosoftEdge').total).toBe(0);
  });
});

describe('Page → Google Classic bounded physical concurrency', () => {
  let coordinator, engine, providerState, active, maximum, requests, controllers;

  beforeEach(async () => {
    vi.clearAllMocks();
    queueManager.cleanup();
    rateLimitManager.providerStates.forEach(state => clearTimeout(state.nextProcessTimer));
    rateLimitManager.providerStates.clear();
    settings.level = 5;
    settings.keys = [];
    settings.bilingual = false;
    settings.bilingualModes = { [TranslationMode.Page]: false };
    settings.detectionResult = null;
    await rateLimitManager.reloadConfigurations();
    coordinator = new UnifiedModeCoordinator();
    const provider = new GoogleTranslateProvider();
    controllers = new Map();
    engine = {
      getProvider: async () => provider,
      lifecycleRegistry: {
        registerRequest: messageId => {
          const controller = new AbortController();
          controllers.set(messageId, controller);
          return controller;
        },
        unregisterRequest: vi.fn(),
      },
    };
    providerState = rateLimitManager.providerStates.get('GoogleTranslate');
    providerState.isManualConfig = true;
    providerState.config.maxConcurrent = 2;
    active = 0;
    maximum = 0;
    requests = [];
    vi.useFakeTimers();
    proxyManager.fetch.mockImplementation(async (url, options) => {
      const parsedUrl = new URL(url);
      const query = new URLSearchParams(options.body).get('q');
      const request = {
        query,
        sl: parsedUrl.searchParams.get('sl'),
        tl: parsedUrl.searchParams.get('tl'),
        signal: options.signal,
        released: false,
        startedAt: Date.now(),
      };
      requests.push(request);
      active++;
      maximum = Math.max(maximum, active);
      const { status = 200, retryAfter, response = { sentences: [{ trans: `translated:${query}` }], src: 'en' } } = await new Promise(resolve => {
        request.release = fixture => {
          request.released = true;
          active--;
          resolve(fixture || {});
        };
      });
      return {
        ok: status === 200,
        status,
        statusText: status === 200 ? 'OK' : 'Too Many Requests',
        headers: new Map([['content-type', 'application/json'], ...(retryAfter ? [['Retry-After', retryAfter]] : [])]),
        json: async () => response,
        clone() { return this; },
      };
    });
  });

  afterEach(() => {
    requests.filter(request => !request.released).forEach(request => request.release());
    queueManager.cleanup();
    rateLimitManager.providerStates.forEach(state => clearTimeout(state.nextProcessTimer));
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const pageRequest = (index, text, sourceLanguage = 'en', targetLanguage = 'fa') => coordinator.processRequest({
    mode: TranslationMode.Page,
    messageId: `classic-page-${index}`,
    data: {
      provider: 'google',
      sessionId: 'classic-page-session',
      sourceLanguage,
      targetLanguage,
      text: JSON.stringify([{ id: `page-${index}`, text }]),
    },
  }, { translationEngine: engine });

  const pageBatchRequest = items => coordinator.processRequest({
    mode: TranslationMode.Page,
    messageId: 'classic-page-batch',
    data: {
      provider: 'google',
      sessionId: 'classic-page-session',
      sourceLanguage: 'en',
      targetLanguage: 'fa',
      text: JSON.stringify(items),
    },
  }, { translationEngine: engine });

  const subtitleRequest = (index = 0, text = 'subtitle source') => coordinator.processRequest({
    mode: TranslationMode.Subtitle,
    messageId: `classic-subtitle-${index}`,
    data: {
      provider: 'google',
      sourceLanguage: 'en',
      targetLanguage: 'fa',
      items: [{ id: `cue-${index}`, text }],
    },
  }, { translationEngine: engine });

  const pumpUntil = async (predicate, message) => {
    for (let turn = 0; turn < 60 && !predicate(); turn++) {
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(predicate(), `${message}; active=${providerState.activeRequests}; queues=${JSON.stringify(providerState.queues)}`).toBe(true);
  };

  it('shares physical capacity with Subtitle and maps out-of-order Page completions by item identity', async () => {
    const pages = [
      pageRequest(0, 'page source zero'),
      pageRequest(1, 'page source one'),
      pageRequest(2, 'page source two'),
    ];
    const subtitle = subtitleRequest();
    await pumpUntil(() => requests.length === 2, 'two requests should occupy the shared Google Classic limit');
    expect(active).toBe(2);
    expect(maximum).toBe(2);

    requests[1].release();
    await pumpUntil(() => requests.length === 3, 'a queued request should start when a provider slot is released');
    requests[2].release();
    await pumpUntil(() => requests.length === 4, 'the final request should start after the next slot release');
    requests[3].release();
    requests[0].release();

    const results = await Promise.all(pages);
    const subtitleResult = await subtitle;
    results.forEach((result, index) => {
      expect(result.success).toBe(true);
      expect(JSON.parse(result.translatedText)).toEqual([
        { id: `page-${index}`, text: `translated:page source ${['zero', 'one', 'two'][index]}` },
      ]);
    });
    expect(subtitleResult.results).toEqual([{ id: 'cue-0', text: 'translated:subtitle source' }]);
    expect(requests.some(request => request.query === 'subtitle source')).toBe(true);
    expect(maximum).toBe(2);
    expect(active).toBe(0);
    expect(providerState.activeRequests).toBe(0);
    expect(queueManager.getQueueStatus('GoogleTranslate::parallel').total).toBe(0);
    expect(queueManager.getQueueStatus('GoogleTranslate').total).toBe(0);
  });

  it('shares a six-slot Google Classic limit across Page and Subtitle work', async () => {
    settings.level = 3;
    providerState.isManualConfig = false;
    await rateLimitManager.reloadConfigurations();
    expect(providerState.optimizationLevel).toBe(3);
    expect(providerState.config.maxConcurrent).toBe(6);

    const pages = Array.from({ length: 5 }, (_, index) => pageRequest(index, `page source ${index}`));
    const subtitle = subtitleRequest(5, 'shared subtitle source');

    await pumpUntil(() => requests.length === 6, 'Page and Subtitle should share all six Level 3 provider slots');
    expect(providerState.config.maxConcurrent).toBe(6);
    expect(providerState.activeRequests).toBe(6);
    expect(active).toBe(6);
    expect(maximum).toBe(6);

    requests.forEach(request => request.release());
    expect((await Promise.all(pages)).every(result => result.success)).toBe(true);
    expect((await subtitle).success).toBe(true);
    expect(providerState.activeRequests).toBe(0);
  });

  it('maps recoverable collapsed Page results by item ID with one physical request', async () => {
    const pending = pageBatchRequest([
      { id: 'first-id', text: 'first source' },
      { id: 'second-id', text: 'second source' },
    ]);
    await pumpUntil(() => requests.length === 1, 'the collapsed Page batch should use one physical request');
    requests[0].release({
      response: [[['ترجمه اول [[---]]\nترجمه دوم', 'first source\n[[---]]\nsecond source']], null, 'en'],
    });

    const result = await pending;
    expect(result.success).toBe(true);
    expect(JSON.parse(result.translatedText)).toEqual([
      { id: 'first-id', text: 'ترجمه اول' },
      { id: 'second-id', text: 'ترجمه دوم' },
    ]);
    expect(requests).toHaveLength(1);
  });

  it('does not partially accept ambiguous collapsed Page mappings across retries', async () => {
    let settled = false;
    const pending = pageBatchRequest([
      { id: 'first-id', text: 'first source' },
      { id: 'second-id', text: 'second source' },
    ]).then(result => {
      settled = true;
      return result;
    });

    for (let attempt = 0; attempt < 5 && !settled; attempt++) {
      await pumpUntil(() => requests.length === attempt + 1 || settled, 'the next bounded parser attempt should start');
      if (settled) break;
      requests[attempt].release({
        response: [[['wrong first [[---]] wrong second', 'second source\n[[---]]\nfirst source']], null, 'en'],
      });
      await vi.advanceTimersByTimeAsync(60000);
    }

    const result = await pending;
    expect(result.success).toBe(false);
    expect(result.translatedText).not.toContain('wrong first');
    expect(result.translatedText).not.toContain('wrong second');
    expect(requests.length).toBeGreaterThan(1);
    expect(requests.every(request => request.released)).toBe(true);
  });

  it('keeps separate Subtitle operations on the existing serial provider queue', async () => {
    const subtitles = [
      subtitleRequest(0, 'first subtitle'),
      subtitleRequest(1, 'second subtitle'),
    ];
    await pumpUntil(() => requests.length === 1, 'the ordinary Google queue should start one Subtitle operation');
    expect(active).toBe(1);
    requests[0].release();
    await pumpUntil(() => requests.length === 2, 'the second Subtitle should start after the first settles');
    requests[1].release();
    expect((await Promise.all(subtitles)).every(result => result.success)).toBe(true);
    expect(maximum).toBe(1);
    expect(providerState.activeRequests).toBe(0);
    expect(queueManager.getQueueStatus('GoogleTranslate').total).toBe(0);
  });

  it('preserves AUTO per batch in parallel without redundant detection when browser detection is unreliable', async () => {
    settings.detectionResult = {
      isReliable: false,
      languages: [{ language: 'en', percentage: 50 }],
    };
    const provider = await engine.getProvider();
    const translate = vi.spyOn(provider, 'translate');
    const detections = vi.spyOn(LanguageDetectionService, 'detectDetailed');
    const pages = [
      pageRequest(0, 'An ambiguous sample.', 'auto'),
      pageRequest(1, 'Another ambiguous sample.', 'auto'),
    ];
    await pumpUntil(() => requests.length === 2, 'unresolved AUTO batches should dispatch independently without serialization');
    expect(translate).toHaveBeenCalledTimes(2);
    expect(translate.mock.calls.map(call => call[1])).toEqual(['auto', 'auto']);
    expect(requests.map(request => request.sl)).toEqual(['auto', 'auto']);
    expect(detections).toHaveBeenCalledTimes(2);
    requests.forEach(request => request.release());
    expect((await Promise.all(pages)).every(result => result.success)).toBe(true);
    expect(maximum).toBe(2);
    expect(providerState.activeRequests).toBe(0);
  });

  it('prevents sequential Google Classic Page AUTO batches from inheriting an earlier batch language across scripts', async () => {
    const detections = vi.spyOn(LanguageDetectionService, 'detectDetailed');
    const sequence = [
      { text: 'English header text on a multilingual page.', expectedSl: 'en' },
      { text: 'متن فارسی در ادامه همان صفحه باید با AUTO ارسال شود.', expectedSl: 'auto' },
      { text: '同じページの日本語セクションです。', expectedSl: 'ja' },
      { text: 'Раздел на русском языке на той же странице.', expectedSl: 'ru' },
    ];

    for (let index = 0; index < sequence.length; index++) {
      const pending = pageRequest(index, sequence[index].text, 'auto', 'fa');
      await pumpUntil(() => requests.length === index + 1, `batch ${index} should reach Google Classic`);
      expect(requests[index].sl).toBe(sequence[index].expectedSl);
      expect(requests[index].tl).toBe('fa');
      requests[index].release();
      expect((await pending).success).toBe(true);
    }

    expect(detections).toHaveBeenCalledTimes(sequence.length);
    expect(providerState.activeRequests).toBe(0);
  });

  it('locally resolves a concrete AUTO pair before dispatching Page siblings', async () => {
    const provider = await engine.getProvider();
    const translate = vi.spyOn(provider, 'translate');
    const sample = 'متن فارسی برای تشخیص زبان و ترجمه صفحه. '.repeat(8);
    const pages = [
      pageRequest(0, sample, 'auto', 'en'),
      pageRequest(1, sample, 'auto', 'en'),
    ];
    await pumpUntil(() => requests.length === 2, 'both Page batches should dispatch with a locally resolved pair');
    expect(translate.mock.calls.slice(0, 2).map(call => call.slice(1, 3))).toEqual([
      ['fa', 'en'],
      ['fa', 'en'],
    ]);
    requests.forEach(request => request.release());
    expect((await Promise.all(pages)).every(result => result.success)).toBe(true);
    expect(providerState.activeRequests).toBe(0);
  });

  it.each([['with Retry-After', '1'], ['without Retry-After', undefined]])(
    'retries Google Classic HTTP 429 %s within QueueManager bounds',
    async (_label, retryAfter) => {
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      const pending = pageRequest(0, 'rate limited source');
      await pumpUntil(() => requests.length === 1, 'the initial request should reach mocked HTTP');
      const rateLimitedAt = Date.now();
      requests[0].release({
        status: 429,
        retryAfter,
        response: { error: { message: 'Too many requests' } },
      });
      await vi.advanceTimersByTimeAsync(15000);
      await pumpUntil(() => requests.length === 2, 'the bounded QueueManager retry should be sent');
      if (retryAfter) expect(requests[1].startedAt).toBeGreaterThanOrEqual(rateLimitedAt + 1000);
      requests[1].release();
      expect((await pending).success).toBe(true);
      expect(requests).toHaveLength(2);
      expect(providerState.activeRequests).toBe(0);
    }
  );

  it('shares Google Classic Retry-After cooldown with queued Page and Subtitle requests', async () => {
    const limited = pageRequest(0, 'limited source');
    const subtitle = subtitleRequest();
    const queued = pageRequest(2, 'queued source');
    await pumpUntil(() => requests.length === 2, 'Page and Subtitle should fill the provider-global physical limit');
    const limitedRequest = requests.find(request => request.query === 'limited source');
    const cooldownStart = Date.now();
    limitedRequest.release({
      status: 429,
      retryAfter: '1',
      response: { error: { message: 'Too many requests' } },
    });
    requests.find(request => request.query === 'subtitle source').release();
    await vi.advanceTimersByTimeAsync(999);
    expect(requests).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(10000);
    await pumpUntil(() => requests.length === 4, 'both the bounded retry and queued Page request should resume after the shared deadline');
    expect(requests.slice(2).every(request => request.startedAt >= cooldownStart + 1000)).toBe(true);
    requests.slice(2).forEach(request => request.release());
    expect((await Promise.all([limited, subtitle, queued])).every(result => result.success)).toBe(true);
    expect(providerState.activeRequests).toBe(0);
    expect(active).toBe(0);
  });

  it('holds a cancelled HTTP slot until the transport settles, then releases queued capacity', async () => {
    providerState.config.maxConcurrent = 1;
    const first = pageRequest(0, 'cancelled source');
    const second = pageRequest(1, 'queued source');
    let firstSettled = false;
    first.then(() => { firstSettled = true; });
    await pumpUntil(() => requests.length === 1, 'the first request should acquire the only available slot');
    controllers.get('classic-page-0').abort('user-cancelled');
    await pumpUntil(() => firstSettled, 'the coordinator should settle the cancelled operation');
    expect(requests).toHaveLength(1);
    expect(active).toBe(1);

    requests[0].release();
    await pumpUntil(() => requests.length === 2, 'the queued request should start after transport settlement');
    requests[1].release();
    expect((await first).success).toBe(false);
    expect((await second).success).toBe(true);
    expect(providerState.activeRequests).toBe(0);
    expect(active).toBe(0);
  });
});

describe('Page → YandexTranslateProvider bounded physical concurrency', () => {
  let coordinator, engine, providerState, requests, active, maximum, controllers;

  beforeEach(async () => {
    vi.clearAllMocks();
    queueManager.cleanup();
    rateLimitManager.providerStates.forEach(state => clearTimeout(state.nextProcessTimer));
    rateLimitManager.providerStates.clear();
    settings.level = 5;
    settings.keys = [];
    settings.bilingual = false;
    settings.bilingualModes = { [TranslationMode.Page]: false };
    settings.detectionResult = null;
    await rateLimitManager.reloadConfigurations();
    coordinator = new UnifiedModeCoordinator();
    const provider = new YandexTranslateProvider();
    controllers = new Map();
    engine = {
      getProvider: async () => provider,
      lifecycleRegistry: {
        registerRequest: messageId => {
          const controller = new AbortController();
          controllers.set(messageId, controller);
          return controller;
        },
        unregisterRequest: vi.fn(),
      },
    };
    providerState = rateLimitManager.providerStates.get('YandexTranslate');
    providerState.isManualConfig = true;
    providerState.config.maxConcurrent = 2;
    requests = [];
    active = 0;
    maximum = 0;
    vi.useFakeTimers();
    proxyManager.fetch.mockImplementation(async (_url, options) => {
      const body = new URLSearchParams(options.body);
      const texts = body.getAll('text');
      const request = { lang: body.get('lang'), texts, signal: options.signal, released: false, startedAt: Date.now() };
      requests.push(request);
      active++;
      maximum = Math.max(maximum, active);
      const response = await new Promise(resolve => {
        request.release = (data = {}) => {
          request.released = true;
          active--;
          resolve(data);
        };
      });
      return {
        ok: response.status !== 429,
        status: response.status || 200,
        statusText: response.status === 429 ? 'Too Many Requests' : 'OK',
        headers: new Map([['content-type', 'application/json'], ...(response.retryAfter ? [['Retry-After', response.retryAfter]] : [])]),
        json: async () => response.body || {
          code: 200,
          lang: 'en-fa',
          text: texts.map(text => `translated:${text}`),
        },
        clone() { return this; },
      };
    });
  });

  afterEach(() => {
    requests.filter(request => !request.released).forEach(request => request.release());
    queueManager.cleanup();
    rateLimitManager.providerStates.forEach(state => clearTimeout(state.nextProcessTimer));
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const pageRequest = (index, sourceLanguage = 'en') => coordinator.processRequest({
    mode: TranslationMode.Page,
    messageId: `yandex-page-${index}`,
    data: {
      provider: 'yandex',
      sourceLanguage,
      targetLanguage: 'fa',
      sessionId: 'yandex-page-session',
      text: JSON.stringify([{ id: `page-${index}`, text: `page source ${index}` }]),
    },
  }, { translationEngine: engine });

  const subtitleRequest = (index = 0, text = 'subtitle source') => coordinator.processRequest({
    mode: TranslationMode.Subtitle,
    messageId: `yandex-subtitle-${index}`,
    data: {
      provider: 'yandex',
      sourceLanguage: 'en',
      targetLanguage: 'fa',
      items: [{ id: `cue-${index}`, text }],
    },
  }, { translationEngine: engine });

  const pumpUntil = async predicate => {
    for (let turn = 0; turn < 60 && !predicate(); turn++) {
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(predicate()).toBe(true);
  };

  it('shares Page and Subtitle capacity and maps out-of-order Page completion by IDs', async () => {
    const pages = [pageRequest(0), pageRequest(1), pageRequest(2)];
    const subtitle = subtitleRequest();
    await pumpUntil(() => requests.length === 2);
    expect(active).toBe(2);
    expect(maximum).toBe(2);

    requests[1].release();
    await pumpUntil(() => requests.length === 3);
    requests[2].release();
    await pumpUntil(() => requests.length === 4);
    requests[3].release();
    requests[0].release();

    const results = await Promise.all(pages);
    expect(results.map(result => JSON.parse(result.translatedText))).toEqual(
      [0, 1, 2].map(index => [{ id: `page-${index}`, text: `translated:page source ${index}` }])
    );
    expect((await subtitle).results).toEqual([{ id: 'cue-0', text: 'translated:subtitle source' }]);
    expect(maximum).toBe(2);
    expect(providerState.activeRequests).toBe(0);
    expect(queueManager.getQueueStatus('YandexTranslate::parallel').total).toBe(0);
  });

  it('shares six Level 3 physical request slots across Page and Subtitle', async () => {
    settings.level = 3;
    providerState.isManualConfig = false;
    await rateLimitManager.reloadConfigurations();
    providerState = rateLimitManager.providerStates.get('YandexTranslate');
    expect(providerState.config.maxConcurrent).toBe(6);

    const pages = Array.from({ length: 7 }, (_, index) => pageRequest(index));
    const subtitles = [subtitleRequest(), subtitleRequest(1, 'subtitle source 1')];
    const allRequests = [...pages, ...subtitles];
    await pumpUntil(() => requests.length === 6, 'Level 3 Page and Subtitle requests should fill the shared provider limit');
    expect(requests).toHaveLength(6);
    expect(active).toBe(6);
    expect(maximum).toBe(6);
    expect(providerState.activeRequests).toBe(6);

    requests[0].release();
    await pumpUntil(() => requests.length === 7, 'queued Page or Subtitle work should start after a shared slot is released');
    expect(active).toBe(6);
    expect(maximum).toBe(6);

    requests.filter(request => !request.released).forEach(request => request.release());
    await pumpUntil(() => requests.length === allRequests.length, 'all queued Page and Subtitle work should eventually start');
    requests.filter(request => !request.released).forEach(request => request.release());
    expect((await Promise.all(allRequests)).every(result => result.success)).toBe(true);
    expect(providerState.activeRequests).toBe(0);
    expect(queueManager.getQueueStatus('YandexTranslate::parallel').total).toBe(0);
  });

  it('dispatches unresolved AUTO batches independently in parallel without redundant detection', async () => {
    settings.detectionResult = { isReliable: false, languages: [{ language: 'en', percentage: 50 }] };
    const provider = await engine.getProvider();
    const translate = vi.spyOn(provider, 'translate');
    const detections = vi.spyOn(LanguageDetectionService, 'detectDetailed');
    const pages = [pageRequest(0, 'auto'), pageRequest(1, 'auto')];
    await pumpUntil(() => requests.length === 2);
    expect(translate).toHaveBeenCalledTimes(2);
    expect(translate.mock.calls.map(call => call[1])).toEqual(['auto', 'auto']);
    expect(requests.map(request => request.lang)).toEqual(['fa', 'fa']);
    expect(detections).toHaveBeenCalledTimes(2);
    requests.forEach(request => request.release());
    expect((await Promise.all(pages)).every(result => result.success)).toBe(true);
    expect(providerState.activeRequests).toBe(0);
  });

  it('uses a local AUTO source resolution for parallel Page batches', async () => {
    const sample = 'متن فارسی برای تشخیص زبان و ترجمه صفحه. '.repeat(8);
    const resolvedPages = [0, 1].map(index => coordinator.processRequest({
      mode: TranslationMode.Page,
      messageId: `yandex-auto-local-${index}`,
      data: {
        provider: 'yandex', sourceLanguage: 'auto', targetLanguage: 'en', sessionId: 'yandex-auto-session',
        text: JSON.stringify([{ id: `auto-${index}`, text: sample }]),
      },
    }, { translationEngine: engine }));
    await pumpUntil(() => requests.length === 2);
    expect(requests.map(request => request.lang)).toEqual(['fa-en', 'fa-en']);
    expect(requests.map(request => request.texts)).toEqual([[sample], [sample]]);
    requests.forEach(request => request.release());
    expect((await Promise.all(resolvedPages)).every(result => result.success)).toBe(true);
  });

  it('does not retry an HTTP-200 JSON API error code as a rate limit', async () => {
    const pending = pageRequest(0);
    await pumpUntil(() => requests.length === 1);
    requests[0].release({ body: { code: 401, text: ['not translated'], lang: 'en-fa' } });
    const result = await pending;
    expect(result.success).toBe(false);
    expect(requests).toHaveLength(1);
    expect(providerState.activeRequests).toBe(0);
  });

  it('characterizes HTTP-200 JSON code 429 separately from physical HTTP 429', async () => {
    const invalidBody = pageRequest(0);
    await pumpUntil(() => requests.length === 1);
    const startedAt = requests[0].startedAt;
    const retryAtBefore = providerState.retryAt;
    requests[0].release({ retryAfter: '10', body: { code: 429, text: [], lang: 'en-fa' } });
    expect(providerState.retryAt).toBe(retryAtBefore);
    await vi.advanceTimersByTimeAsync(30000);
    await pumpUntil(() => requests.length === 2);
    expect(requests[1].startedAt).toBeLessThan(startedAt + 10000);
    requests[1].release({ body: { code: 429, text: [], lang: 'en-fa' } });
    await vi.advanceTimersByTimeAsync(30000);
    const result = await invalidBody;
    expect(result.success).toBe(false);
    expect(requests).toHaveLength(2);
    expect(providerState.activeRequests).toBe(0);
  });

  it('keeps cancelled active transport capacity until settlement, then dispatches queued work', async () => {
    providerState.config.maxConcurrent = 1;
    const first = pageRequest(0);
    const second = pageRequest(1);
    let settled = false;
    first.then(() => { settled = true; });
    await pumpUntil(() => requests.length === 1);
    controllers.get('yandex-page-0').abort('user-cancelled');
    await pumpUntil(() => settled);
    expect(requests).toHaveLength(1);
    expect(active).toBe(1);
    requests[0].release();
    await pumpUntil(() => requests.length === 2);
    requests[1].release();
    expect((await first).success).toBe(false);
    expect((await second).success).toBe(true);
    expect(providerState.activeRequests).toBe(0);
    expect(active).toBe(0);
  });

  it('cancels a queued Page operation without sending HTTP or leaking its queue slot', async () => {
    providerState.config.maxConcurrent = 1;
    const first = pageRequest(0);
    const second = pageRequest(1);
    await pumpUntil(() => requests.length === 1);
    controllers.get('yandex-page-1').abort('user-cancelled');
    expect((await second).success).toBe(false);
    expect(requests).toHaveLength(1);
    expect(providerState.activeRequests).toBe(1);
    expect(queueManager.getQueueStatus('YandexTranslate::parallel').total).toBe(1);
    requests[0].release();
    expect((await first).success).toBe(true);
    expect(requests).toHaveLength(1);
    expect(providerState.activeRequests).toBe(0);
    await pumpUntil(() => queueManager.getQueueStatus('YandexTranslate::parallel').total === 0);
    expect(active).toBe(0);
  });

  it('retains the physical slot until transport settlement, then releases it', async () => {
    providerState.config.maxConcurrent = 1;
    const first = pageRequest(0);
    await pumpUntil(() => requests.length === 1);
    await vi.advanceTimersByTimeAsync(TRANSLATION_BATCH_EXECUTION_TIMEOUT_MS);
    const timedOut = await first;
    expect(timedOut.success).toBe(false);
    expect(requests).toHaveLength(1);
    expect(active).toBe(1);
    expect(providerState.activeRequests).toBe(1);

    requests[0].release();
    await pumpUntil(() => providerState.activeRequests === 0);
    expect((await first).success).toBe(false);
    expect(requests).toHaveLength(1);
    expect(active).toBe(0);
    expect(queueManager.getQueueStatus('YandexTranslate::parallel').total).toBe(0);
  });

  it('cancels a queued unresolved AUTO batch while its sibling is awaiting transport', async () => {
    providerState.config.maxConcurrent = 1;
    settings.detectionResult = { isReliable: false, languages: [{ language: 'en', percentage: 50 }] };
    const first = pageRequest(0, 'auto');
    const second = pageRequest(1, 'auto');
    await pumpUntil(() => requests.length === 1);
    controllers.get('yandex-page-1').abort('user-cancelled');
    expect((await second).success).toBe(false);
    expect(requests).toHaveLength(1);
    requests[0].release();
    expect((await first).success).toBe(true);
    expect(requests).toHaveLength(1);
    expect(providerState.activeRequests).toBe(0);
    await pumpUntil(() => queueManager.getQueueStatus('YandexTranslate::parallel').total === 0);
  });

  it('keeps separate Subtitle operations on the ordinary serial provider queue', async () => {
    const subtitles = [subtitleRequest(), coordinator.processRequest({
      mode: TranslationMode.Subtitle,
      messageId: 'yandex-subtitle-1',
      data: {
        provider: 'yandex', sourceLanguage: 'en', targetLanguage: 'fa',
        items: [{ id: 'cue-1', text: 'second subtitle source' }],
      },
    }, { translationEngine: engine })];
    await pumpUntil(() => requests.length === 1);
    expect(requests[0].texts).toEqual(['subtitle source']);
    requests[0].release();
    await pumpUntil(() => requests.length === 2);
    expect(requests[1].texts).toEqual(['second subtitle source']);
    requests[1].release();
    expect((await Promise.all(subtitles)).every(result => result.success)).toBe(true);
    expect(maximum).toBe(1);
    expect(providerState.activeRequests).toBe(0);
    expect(queueManager.getQueueStatus('YandexTranslate').total).toBe(0);
  });

  it.each([['with Retry-After', '1'], ['without Retry-After', undefined]])(
    'retries a physical HTTP 429 %s within the configured retry bound',
    async (_label, retryAfter) => {
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      const pending = pageRequest(0);
      await pumpUntil(() => requests.length === 1);
      const limitedAt = Date.now();
      requests[0].release({ status: 429, retryAfter, body: { code: 429, text: [] } });
      await vi.advanceTimersByTimeAsync(15000);
      await pumpUntil(() => requests.length === 2);
      if (retryAfter) expect(requests[1].startedAt).toBeGreaterThanOrEqual(limitedAt + 1000);
      requests[1].release();
      expect((await pending).success).toBe(true);
      expect(requests).toHaveLength(2);
      expect(providerState.activeRequests).toBe(0);
    }
  );

  it('shares a Retry-After cooldown across Page and Subtitle work', async () => {
    const limited = pageRequest(0);
    const subtitle = subtitleRequest();
    const queued = pageRequest(2);
    await pumpUntil(() => requests.length === 2);
    const firstRequest = requests.find(request => request.texts[0] === 'page source 0');
    const cooldownStart = Date.now();
    firstRequest.release({ status: 429, retryAfter: '1', body: { code: 429, text: [] } });
    requests.find(request => request.texts[0] === 'subtitle source').release();
    await vi.advanceTimersByTimeAsync(999);
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10000);
    await pumpUntil(() => requests.length === 4);
    expect(requests.slice(2).every(request => request.startedAt >= cooldownStart + 1000)).toBe(true);
    requests.slice(2).forEach(request => request.release());
    expect((await Promise.all([limited, subtitle, queued])).every(result => result.success)).toBe(true);
    expect(providerState.activeRequests).toBe(0);
    expect(active).toBe(0);
  });

  it('stops physical RATE_LIMIT_REACHED retries at the configured maxExecutions count', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const pending = pageRequest(0);
    for (let attempt = 0; attempt < 3; attempt++) {
      await pumpUntil(() => requests.length === attempt + 1);
      requests[attempt].release({ status: 429, body: { code: 429, text: [] } });
      await vi.advanceTimersByTimeAsync(30000);
    }
    const result = await pending;
    expect(result.success).toBe(false);
    expect(requests).toHaveLength(3);
    expect(active).toBe(0);
    expect(providerState.activeRequests).toBe(0);
    await pumpUntil(() => queueManager.getQueueStatus('YandexTranslate::parallel').total === 0);
  });
});

describe('Page → GoogleTranslateV2Provider physical concurrency', () => {
  let coordinator, engine, providerState, active, maximum, attempts, completions, releases, controllers, failureSource;

  beforeEach(async () => {
    vi.clearAllMocks();
    queueManager.cleanup();
    rateLimitManager.providerStates.forEach(providerState => clearTimeout(providerState.nextProcessTimer));
    rateLimitManager.providerStates.clear();
    settings.level = 3;
    settings.keys = ['fixture-key'];
    settings.bilingual = false;
    settings.bilingualModes = { [TranslationMode.Page]: false };
    settings.detectionResult = null;
    settings.responseDelay = null;
    await rateLimitManager.reloadConfigurations();
    coordinator = new UnifiedModeCoordinator();
    const provider = new GoogleTranslateV2Provider();
    controllers = new Map();
    failureSource = null;
    engine = {
      getProvider: async () => provider,
      lifecycleRegistry: {
        registerRequest: messageId => {
          const controller = new AbortController();
          controllers.set(messageId, controller);
          return controller;
        },
        unregisterRequest: vi.fn(),
      },
    };
    providerState = rateLimitManager.providerStates.get('GoogleTranslateV2');
    active = 0;
    maximum = 0;
    attempts = [];
    completions = [];
    releases = [];
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    proxyManager.fetch.mockImplementation(async (url, options) => {
      const parsedUrl = new URL(url);
      const source = new URLSearchParams(options.body).get('q');
      const record = {
        source,
        sl: parsedUrl.searchParams.get('sl'),
        tl: parsedUrl.searchParams.get('tl'),
        start: Date.now(),
        end: null,
      };
      attempts.push(record);
      active++;
      maximum = Math.max(maximum, active);
      await new Promise(resolve => releases.push(resolve));
      active--;
      record.end = Date.now();
      completions.push(record.source);
      const failed = source === failureSource;
      return {
        ok: !failed,
        status: failed ? 401 : 200,
        statusText: failed ? 'Unauthorized' : 'OK',
        headers: new Map([['content-type', 'application/json']]),
        json: async () => failed
          ? { error: { message: 'Invalid API key' } }
          : [[[`translated:${source}`, source]], null, 'en'],
        clone() { return this; },
      };
    });
  });

  afterEach(() => {
    releases.forEach(release => release());
    queueManager.cleanup();
    rateLimitManager.providerStates.forEach(state => clearTimeout(state.nextProcessTimer));
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const pageRequest = (messageId, { sessionId = 'google-page-session', sourceLanguage = 'en', targetLanguage = 'ja', text = messageId, texts } = {}) => coordinator.processRequest({
    mode: TranslationMode.Page,
    messageId,
    data: {
      provider: 'googlev2',
      sessionId,
      sourceLanguage,
      targetLanguage,
      text: JSON.stringify(texts
        ? texts.map((value, idx) => ({ id: `${messageId}-${idx}`, text: value }))
        : [{ id: messageId, text }]),
    },
  }, { translationEngine: engine });

  const pumpUntil = async predicate => {
    for (let turn = 0; turn < 40 && !predicate(); turn++) {
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(predicate(), JSON.stringify({
      active,
      maximum,
      attempts: attempts.map(attempt => ({ source: attempt.source, sl: attempt.sl, tl: attempt.tl, end: attempt.end })),
      providerActiveRequests: providerState.activeRequests,
    })).toBe(true);
  };

  it('overlaps Page batches across sessions, shares provider capacity, and maps reverse completions', async () => {
    providerState.config.maxConcurrent = 4;
    const batchRows = [
      ['session-a', 'a-1', 'source-a-1'],
      ['session-a', 'a-2', 'source-a-2'],
      ['session-b', 'b-1', 'source-b-1'],
      ['session-b', 'b-2', 'source-b-2'],
      ['session-a', 'a-3', 'source-a-3'],
      ['session-b', 'b-3', 'source-b-3'],
    ];
    const runBatch = ([sessionId, id, text]) => coordinator.processRequest({
      mode: TranslationMode.Page,
      messageId: id,
      data: {
        provider: 'googlev2',
        sessionId,
        sourceLanguage: 'en',
        targetLanguage: 'ja',
        text: JSON.stringify([{ id, text }]),
      },
    }, { translationEngine: engine });
    const requests = batchRows.slice(0, 4).map(runBatch);

    for (let turn = 0; turn < 40 && attempts.length < 4; turn++) {
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(0);
    }

    const limit = providerState.config.maxConcurrent;
    expect(limit).toBe(4);
    expect(attempts).toHaveLength(4);
    expect(active).toBe(4);
    expect(maximum).toBe(limit);
    expect(providerState.activeRequests).toBe(limit);
    expect(attempts.every(attempt => attempt.end === null)).toBe(true);
    const initiallyInFlightSources = attempts.map(attempt => attempt.source);
    expect(initiallyInFlightSources.filter(source => source.startsWith('source-a-'))).toHaveLength(2);
    expect(initiallyInFlightSources.filter(source => source.startsWith('source-b-'))).toHaveLength(2);
    requests.push(...batchRows.slice(4).map(runBatch));

    releases[0]();
    for (let turn = 0; turn < 40 && attempts.length < 5; turn++) {
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(attempts).toHaveLength(5);
    expect(active).toBe(limit);
    expect(maximum).toBe(limit);
    releases[4]();
    for (let turn = 0; turn < 40 && attempts.length < 6; turn++) {
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(attempts).toHaveLength(6);
    expect(active).toBe(limit);

    for (let index = releases.length - 1; index >= 1; index--) {
      releases[index]();
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(0);
    }
    for (let turn = 0; turn < 40 && providerState.activeRequests !== 0; turn++) {
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(0);
    }

    const results = await Promise.all(requests);
    expect(completions).toEqual([
      attempts[0].source,
      attempts[4].source,
      attempts[5].source,
      ...attempts.slice(1, 4).map(attempt => attempt.source).reverse(),
    ]);
    expect(results.map(result => JSON.parse(result.translatedText))).toEqual([
      [{ id: 'a-1', text: 'translated:source-a-1' }],
      [{ id: 'a-2', text: 'translated:source-a-2' }],
      [{ id: 'b-1', text: 'translated:source-b-1' }],
      [{ id: 'b-2', text: 'translated:source-b-2' }],
      [{ id: 'a-3', text: 'translated:source-a-3' }],
      [{ id: 'b-3', text: 'translated:source-b-3' }],
    ]);
    expect(attempts).toHaveLength(6);
    expect(maximum).toBe(limit);
    expect(active).toBe(0);
    expect(providerState.activeRequests).toBe(0);
    expect(queueManager.getQueueStatus('GoogleTranslateV2::parallel').total).toBe(0);
  });

  it('maps a valid multi-item V2 response to Page IDs from one physical request', async () => {
    proxyManager.fetch.mockImplementation(async (_url, options) => {
      const source = new URLSearchParams(options.body).get('q');
      attempts.push({ source, start: Date.now(), end: Date.now() });
      const sourceItems = source.split('\n[[---]]\n');
      const translatedItems = sourceItems.map(text => `translated:${text}`);
      return {
        ok: true,
        status: 200,
        headers: new Map([['content-type', 'application/json']]),
        json: async () => [[[translatedItems.join(' [[---]]\n'), sourceItems.join('\n[[---]]\n')], null], null, 'en'],
        clone() { return this; },
      };
    });
    const resultPromise = coordinator.processRequest({
      mode: TranslationMode.Page,
      messageId: 'multi-item-page',
      data: {
        provider: 'googlev2',
        sessionId: 'multi-item-session',
        sourceLanguage: 'en',
        targetLanguage: 'ja',
        text: JSON.stringify([{ id: 'page-a', text: 'first' }, { id: 'page-b', text: 'second' }]),
      },
    }, { translationEngine: engine });

    await pumpUntil(() => attempts.length === 1);
    const result = await resultPromise;
    expect(result.success).toBe(true);
    expect(JSON.parse(result.translatedText)).toEqual([
      { id: 'page-a', text: 'translated:first' },
      { id: 'page-b', text: 'translated:second' },
    ]);
    expect(attempts).toHaveLength(1);
  });

  it('rejects ambiguous multi-item V2 output without accepting partial Page results', async () => {
    proxyManager.fetch.mockImplementation(async (_url, options) => {
      const source = new URLSearchParams(options.body).get('q');
      attempts.push({ source, start: Date.now(), end: Date.now() });
      const [first] = source.split('\n[[---]]\n');
      return {
        ok: true,
        status: 200,
        headers: new Map([['content-type', 'application/json']]),
        json: async () => [[['translated:first', first]], null, 'en'],
        clone() { return this; },
      };
    });
    const resultPromise = coordinator.processRequest({
      mode: TranslationMode.Page,
      messageId: 'ambiguous-multi-item-page',
      data: {
        provider: 'googlev2',
        sessionId: 'ambiguous-multi-item-session',
        sourceLanguage: 'en',
        targetLanguage: 'ja',
        text: JSON.stringify([{ id: 'page-a', text: 'first' }, { id: 'page-b', text: 'second' }]),
      },
    }, { translationEngine: engine });

    await pumpUntil(() => attempts.length === 1);
    let result;
    let settled = false;
    resultPromise.then(value => {
      result = value;
      settled = true;
    });
    for (let retry = 0; retry < 10 && !settled; retry++) {
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.dynamicImportSettled();
    }
    expect(settled).toBe(true);
    expect(result.success).toBe(false);
    expect(result.translatedText).not.toContain('translated:first');
    expect(attempts.length).toBeGreaterThan(1);
    expect(attempts.every(attempt => attempt.source === attempts[0].source)).toBe(true);
  });

  it('keeps sequential Google V2 Page AUTO batches scoped to each batch (live audit: English then Persian)', async () => {
    const detection = vi.spyOn(LanguageDetectionService, 'detectDetailed');
    const sessionId = 'google-v2-live-audit';

    const englishBatch = pageRequest('audit-en', {
      sessionId,
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
      text: 'This English batch resolves to English into Persian.',
    });
    await pumpUntil(() => attempts.length === 1);
    expect(attempts[0]).toMatchObject({ sl: 'en', tl: 'fa' });
    releases[0]();
    expect((await englishBatch).success).toBe(true);

    const persianBatch = pageRequest('audit-fa', {
      sessionId,
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
      text: 'این متن فارسی در همان نشست نباید زبان مبدا انگلیسی را به ارث ببرد.',
    });
    await pumpUntil(() => attempts.length === 2);
    expect(attempts[1]).toMatchObject({ sl: 'auto', tl: 'fa' });
    releases[1]();
    expect((await persianBatch).success).toBe(true);

    const japaneseBatch = pageRequest('audit-ja', {
      sessionId,
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
      text: '同じページの日本語テキストは日本語として解決されます。',
    });
    await pumpUntil(() => attempts.length === 3);
    expect(attempts[2]).toMatchObject({ sl: 'ja', tl: 'fa' });
    releases[2]();
    expect((await japaneseBatch).success).toBe(true);

    expect(detection).toHaveBeenCalledTimes(3);
    expect(providerState.activeRequests).toBe(0);
  });

  it('resolves concurrent Google V2 Page AUTO batches independently across scripts, mixed batches, and uncertain detection', async () => {
    providerState.config.maxConcurrent = 6;
    settings.detectionResult = text => {
      if (text.includes('ambiguous')) {
        return { isReliable: false, languages: [{ language: 'en', percentage: 55 }, { language: 'de', percentage: 45 }] };
      }
      if (/[\u0400-\u04ff]/.test(text)) return { isReliable: true, languages: [{ language: 'ru', percentage: 100 }] };
      if (/[\u0900-\u097f]/.test(text)) return { isReliable: true, languages: [{ language: 'hi', percentage: 100 }] };
      if (/[\u0600-\u06ff]/.test(text)) return { isReliable: true, languages: [{ language: 'fa', percentage: 100 }] };
      return { isReliable: true, languages: [{ language: 'en', percentage: 100 }] };
    };
    const detection = vi.spyOn(LanguageDetectionService, 'detectDetailed');
    const sessionId = 'google-v2-concurrent-multi';
    const requests = [
      pageRequest('multi-en', { sessionId, sourceLanguage: 'auto', targetLanguage: 'fa', text: 'English concurrent section' }),
      pageRequest('multi-fa', { sessionId, sourceLanguage: 'auto', targetLanguage: 'fa', text: 'بخش همزمان فارسی در همین صفحه' }),
      pageRequest('multi-ru', { sessionId, sourceLanguage: 'auto', targetLanguage: 'fa', text: 'Параллельный раздел на русском языке' }),
      pageRequest('multi-hi', { sessionId, sourceLanguage: 'auto', targetLanguage: 'fa', text: 'यह हिंदी भाषा का अनुभाग है' }),
      pageRequest('multi-mixed', { sessionId, sourceLanguage: 'auto', targetLanguage: 'fa', texts: ['English line', 'خط فارسی'] }),
      pageRequest('multi-uncertain', { sessionId, sourceLanguage: 'auto', targetLanguage: 'fa', text: 'ambiguous text sample' }),
    ];

    await pumpUntil(() => attempts.length === 6);
    expect(maximum).toBe(6);
    expect(detection).toHaveBeenCalledTimes(6);

    const byPrefix = prefix => attempts.find(attempt => attempt.source.includes(prefix));
    expect(byPrefix('English concurrent')).toMatchObject({ sl: 'en', tl: 'fa' });
    expect(byPrefix('بخش همزمان فارسی')).toMatchObject({ sl: 'auto', tl: 'fa' });
    expect(byPrefix('Параллельный раздел')).toMatchObject({ sl: 'ru', tl: 'fa' });
    expect(byPrefix('यह हिंदी भाषा')).toMatchObject({ sl: 'hi', tl: 'fa' });
    expect(byPrefix('English line')).toMatchObject({ sl: 'auto', tl: 'fa' });
    expect(byPrefix('ambiguous text')).toMatchObject({ sl: 'auto', tl: 'fa' });

    releases.forEach(release => release());
    await pumpUntil(() => providerState.activeRequests === 0);
    const results = await Promise.all(requests);
    expect(results.every(result => result.success)).toBe(true);
  });

  it('preserves AUTO without serialization or redundant detection when local detection is unknown or insufficient', async () => {
    const detection = vi.spyOn(LanguageDetectionService, 'detectDetailed')
      .mockResolvedValue({ language: null, confidence: 'unknown', provenance: 'unknown', reliable: false });
    const requests = [
      pageRequest('auto-first', { sourceLanguage: 'auto', text: 'x' }),
      pageRequest('auto-sibling-1', { sourceLanguage: 'auto', text: 'y' }),
      pageRequest('auto-sibling-2', { sourceLanguage: 'auto', text: 'z' }),
    ];

    await pumpUntil(() => attempts.length === 3);
    expect(attempts.map(attempt => attempt.sl)).toEqual(['auto', 'auto', 'auto']);
    expect(detection).toHaveBeenCalledTimes(3);

    releases.forEach(release => release());
    await pumpUntil(() => providerState.activeRequests === 0);
    const results = await Promise.all(requests);
    expect(results.map(result => JSON.parse(result.translatedText))).toEqual([
      [{ id: 'auto-first', text: 'translated:x' }],
      [{ id: 'auto-sibling-1', text: 'translated:y' }],
      [{ id: 'auto-sibling-2', text: 'translated:z' }],
    ]);
  });

  it('incurs zero detection calls for explicit source language and exactly one call per AUTO batch across 20 batches', async () => {
    providerState.config.maxConcurrent = 6;
    const detection = vi.spyOn(LanguageDetectionService, 'detectDetailed');

    // Explicit source: 0 detection calls
    const explicitBatch = pageRequest('explicit-0', { sourceLanguage: 'de', targetLanguage: 'fa', text: 'Hallo Welt aus Berlin' });
    await pumpUntil(() => attempts.length === 1);
    expect(attempts[0]).toMatchObject({ sl: 'de', tl: 'fa' });
    expect(detection).not.toHaveBeenCalled();
    releases[0]();
    expect((await explicitBatch).success).toBe(true);

    // 20 AUTO batches: exactly 20 detection calls (1 per batch, 0 redundant ProviderCoordinator calls)
    const batchCount = 20;
    const pending = Array.from({ length: batchCount }, (_, idx) => pageRequest(`perf-${idx}`, {
      sessionId: 'perf-session',
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
      text: idx % 2 === 0 ? `English benchmark batch number ${idx}` : `متن فارسی آزمون کارایی شماره ${idx}`,
    }));
    while (attempts.length < 1 + batchCount) {
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(0);
      while (releases.length > 1) releases.pop()();
    }
    while (releases.length > 0) releases.pop()();
    const results = await Promise.all(pending);
    expect(results.every(result => result.success)).toBe(true);
    expect(detection).toHaveBeenCalledTimes(batchCount);
    expect(attempts.slice(1).filter(attempt => attempt.sl === 'en')).toHaveLength(batchCount / 2);
    expect(attempts.slice(1).filter(attempt => attempt.sl === 'auto')).toHaveLength(batchCount / 2);
    expect(providerState.activeRequests).toBe(0);
  });

  it('cancels queued Google V2 parallel work without taking or leaking a physical slot', async () => {
    providerState.config.maxConcurrent = 4;
    const requests = Array.from({ length: 5 }, (_, index) => pageRequest(`cancel-${index}`, {
      sessionId: 'cancel-session', text: `cancel-source-${index}`,
    }));
    await pumpUntil(() => attempts.length === 4);
    expect(providerState.activeRequests).toBe(4);

    controllers.get('cancel-4').abort('user-cancelled');
    const cancelled = await requests[4];
    expect(cancelled.success).toBe(false);
    expect(attempts).toHaveLength(4);
    expect(providerState.activeRequests).toBe(4);

    releases[0]();
    await pumpUntil(() => providerState.activeRequests === 3);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toHaveLength(4);
    expect(maximum).toBe(4);

    releases.slice(1, 4).forEach(release => release());
    await pumpUntil(() => providerState.activeRequests === 0);
    const completed = await Promise.all(requests.slice(0, 4));
    expect(completed.every(result => result.success)).toBe(true);
    expect(providerState.activeRequests).toBe(0);
    expect(queueManager.getQueueStatus('GoogleTranslateV2::parallel').total).toBe(0);
  });

  it('uses the Level 3 Google V2 provider limit across Page batches', async () => {
    const limit = providerState.config.maxConcurrent;
    expect(limit).toBe(6);
    const requests = Array.from({ length: limit + 1 }, (_, index) => pageRequest(`capacity-${index}`, {
      sessionId: `capacity-session-${index}`,
      text: `capacity-source-${index}`,
    }));

    await pumpUntil(() => attempts.length === limit);
    expect(active).toBe(limit);
    expect(maximum).toBe(limit);
    expect(providerState.activeRequests).toBe(limit);
    releases[0]();
    await pumpUntil(() => attempts.length === limit + 1);
    expect(active).toBe(limit);
    expect(maximum).toBe(limit);

    releases.slice(1).forEach(release => release());
    await pumpUntil(() => providerState.activeRequests === 0);
    expect((await Promise.all(requests)).every(result => result.success)).toBe(true);
  });

  it('keeps a Google V2 HTTP failure typed without corrupting successful siblings or limiter cleanup', async () => {
    failureSource = 'failure-source';
    const failedRequest = pageRequest('failure', { sessionId: 'failure-session', text: failureSource });
    const siblingRequest = pageRequest('sibling', { sessionId: 'failure-session', text: 'sibling-source' });
    await pumpUntil(() => attempts.length === 2);
    expect(active).toBe(2);

    releases[1]();
    releases[0]();
    await pumpUntil(() => providerState.activeRequests === 0);
    const [failed, sibling] = await Promise.all([failedRequest, siblingRequest]);
    expect(failed).toMatchObject({ success: false, errorType: ErrorTypes.API_KEY_INVALID });
    expect(sibling).toMatchObject({ success: true });
    expect(JSON.parse(sibling.translatedText)).toEqual([{ id: 'sibling', text: 'translated:sibling-source' }]);
    expect(completions).toEqual(['sibling-source', 'failure-source']);
    expect(active).toBe(0);
    expect(providerState.activeRequests).toBe(0);
    expect(queueManager.getQueueStatus('GoogleTranslateV2::parallel').status).toMatchObject({
      pending: 0, processing: 0, retrying: 0,
    });
  });
});

describe('Page → DeepLTranslateProvider bounded physical concurrency', () => {
  let coordinator, engine, providerState, controllers, requests, active, maximum;

  beforeEach(async () => {
    vi.clearAllMocks();
    queueManager.cleanup();
    rateLimitManager.providerStates.forEach(state => clearTimeout(state.nextProcessTimer));
    rateLimitManager.providerStates.clear();
    settings.level = 5;
    settings.deeplKeys = ['fixture-deepl-key'];
    settings.deeplTier = 'free';
    settings.deeplFormality = 'default';
    settings.detectionResult = null;
    settings.bilingual = false;
    settings.bilingualModes = { [TranslationMode.Page]: false };
    await rateLimitManager.reloadConfigurations();
    coordinator = new UnifiedModeCoordinator();
    const provider = new DeepLTranslateProvider();
    controllers = new Map();
    engine = {
      getProvider: async () => provider,
      lifecycleRegistry: {
        registerRequest: messageId => {
          const controller = new AbortController();
          controllers.set(messageId, controller);
          return controller;
        },
        unregisterRequest: vi.fn(),
      },
    };
    providerState = rateLimitManager.providerStates.get('DeepLTranslate');
    providerState.isManualConfig = true;
    providerState.config.maxConcurrent = 2;
    requests = [];
    active = 0;
    maximum = 0;
    vi.useFakeTimers();
    proxyManager.fetch.mockImplementation(async (url, options) => {
      const body = new URLSearchParams(options.body);
      const request = {
        url, body, texts: body.getAll('text'), signal: options.signal, released: false, startedAt: Date.now(),
      };
      requests.push(request);
      active++;
      maximum = Math.max(maximum, active);
      const response = await new Promise(resolve => {
        request.release = (status = 200, retryAfter) => {
          request.released = true;
          active--;
          resolve({ status, retryAfter });
        };
      });
      return {
        ok: response.status === 200,
        status: response.status,
        statusText: response.status === 200 ? 'OK' : response.status === 429 ? 'Too Many Requests' : 'Bad Request',
        headers: new Map([['content-type', 'application/json'], ...(response.retryAfter ? [['Retry-After', response.retryAfter]] : [])]),
        json: async () => response.status === 200
          ? { translations: request.texts.map(text => ({ text: `translated:${text}`, detected_source_language: 'EN' })) }
          : { message: 'request failed' },
        clone() { return this; },
      };
    });
  });

  afterEach(() => {
    requests.filter(request => !request.released).forEach(request => request.release());
    queueManager.cleanup();
    rateLimitManager.providerStates.forEach(state => clearTimeout(state.nextProcessTimer));
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const pageRequest = (index, sourceLanguage = 'en', text = `page source ${index}`, sessionId = 'deepl-page-session') => coordinator.processRequest({
    mode: TranslationMode.Page,
    messageId: `deepl-page-${index}`,
    data: {
      provider: 'deepl',
      sessionId,
      sourceLanguage,
      targetLanguage: 'ja',
      text: JSON.stringify([{ id: `page-${index}`, text }]),
    },
  }, { translationEngine: engine });

  const subtitleRequest = (index, text) => coordinator.processRequest({
    mode: TranslationMode.Subtitle,
    messageId: `deepl-subtitle-${index}`,
    data: {
      provider: 'deepl',
      sourceLanguage: 'en',
      targetLanguage: 'ja',
      items: [{ id: `cue-${index}`, text }],
    },
  }, { translationEngine: engine });

  const pumpUntil = async predicate => {
    for (let turn = 0; turn < 60 && !predicate(); turn++) {
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(predicate(), JSON.stringify({
      requests: requests.map(request => ({ texts: request.texts, released: request.released })),
      active, providerActiveRequests: providerState.activeRequests,
    })).toBe(true);
  };

  it('runs Page batches in parallel, maps reverse completion by stable IDs, and shares physical slots with Subtitle', async () => {
    const pages = [pageRequest(0), pageRequest(1), pageRequest(2)];
    await pumpUntil(() => requests.length === 2);
    expect(requests.map(request => request.texts[0])).toEqual(['page source 0', 'page source 1']);
    expect(requests.every(request => request.url === 'https://api-free.deepl.com/v2/translate')).toBe(true);
    expect(requests.every(request => request.body.get('source_lang') === 'EN' && request.body.get('target_lang') === 'JA')).toBe(true);
    expect(active).toBe(2);
    expect(maximum).toBe(2);

    const subtitle = subtitleRequest(0, 'subtitle source');
    await pumpUntil(() => Object.values(providerState.queues).reduce((count, queue) => count + queue.length, 0) >= 2);
    expect(requests).toHaveLength(2);
    requests[1].release();
    await pumpUntil(() => requests.length === 3);
    expect(requests[2].texts).toEqual(['subtitle source']);
    requests[2].release();
    await pumpUntil(() => requests.length === 4);
    expect(requests[3].texts).toEqual(['page source 2']);
    requests[3].release();
    requests[0].release();

    const results = await Promise.all(pages);
    expect(results.map(result => JSON.parse(result.translatedText))).toEqual([0, 1, 2].map(index => [
      { id: `page-${index}`, text: `translated:page source ${index}` },
    ]));
    expect((await subtitle).results).toEqual([{ id: 'cue-0', text: 'translated:subtitle source' }]);
    expect(maximum).toBe(2);
    expect(active).toBe(0);
    expect(providerState.activeRequests).toBe(0);
    expect(queueManager.getQueueStatus('DeepLTranslate::parallel').total).toBe(0);
    expect(queueManager.getQueueStatus('DeepLTranslate').total).toBe(0);
  });

  it('keeps concurrent Subtitle operations on the ordinary serial queue, without Page parallel dispatch', async () => {
    const provider = await engine.getProvider();
    const translate = vi.spyOn(provider, 'translate');
    const subtitles = [subtitleRequest(0, 'first subtitle'), subtitleRequest(1, 'second subtitle')];
    await pumpUntil(() => requests.length === 1);
    expect(requests[0].texts).toEqual(['first subtitle']);
    expect(translate.mock.calls[0][3]).not.toHaveProperty('parallelExecution');
    expect(active).toBe(1);
    requests[0].release();
    await pumpUntil(() => requests.length === 2);
    expect(requests[1].texts).toEqual(['second subtitle']);
    requests[1].release();
    expect((await Promise.all(subtitles)).every(result => result.success)).toBe(true);
    expect(maximum).toBe(1);
    expect(providerState.activeRequests).toBe(0);
  });

  it.each([
    ['reliable', { language: 'en', confidence: 'high', provenance: 'statistical', reliable: true }],
    ['unreliable', { language: null, confidence: 'unknown', provenance: 'unknown', reliable: false }],
  ])('dispatches independent AUTO Page batches with physical cancellation safety when local detection is %s', async (_reliability, detection) => {
    vi.spyOn(LanguageDetectionService, 'detectDetailed').mockResolvedValue(detection);
    const provider = await engine.getProvider();
    const translate = vi.spyOn(provider, 'translate');
    const cancelled = pageRequest(0, 'auto', 'cancelled source', 'deepl-independent-auto-session');
    const sibling = pageRequest(1, 'auto', 'sibling source', 'deepl-independent-auto-session');
    const queuedSibling = pageRequest(2, 'auto', 'queued sibling source', 'deepl-independent-auto-session');

    await pumpUntil(() => requests.length === 2);
    expect(translate).toHaveBeenCalledTimes(3);
    expect(translate.mock.calls.every(([, source]) => source === 'auto')).toBe(true);
    expect(requests.map(request => request.texts[0])).toEqual(['cancelled source', 'sibling source']);
    expect(requests.every(request => !request.body.has('source_lang'))).toBe(true);
    expect(requests.every(request => request.body.get('target_lang') === 'JA')).toBe(true);
    expect(LanguageDetectionService.detectDetailed).not.toHaveBeenCalled();
    expect(active).toBe(2);
    expect(providerState.activeRequests).toBe(2);

    let cancellationSettled = false;
    cancelled.then(() => { cancellationSettled = true; });
    controllers.get('deepl-page-0').abort('user-cancelled');
    await pumpUntil(() => cancellationSettled);
    expect((await cancelled).success).toBe(false);
    expect(requests).toHaveLength(2);
    expect(active).toBe(2);
    expect(providerState.activeRequests).toBe(2);

    requests[1].release();
    await pumpUntil(() => requests.length === 3);
    expect(requests[2].texts).toEqual(['queued sibling source']);
    expect(requests[2].body.has('source_lang')).toBe(false);
    expect(active).toBe(2);
    expect(providerState.activeRequests).toBe(2);

    requests[2].release();
    requests[0].release();
    const [cancelledResult, siblingResult, queuedSiblingResult] = await Promise.all([
      cancelled, sibling, queuedSibling,
    ]);
    expect(cancelledResult.success).toBe(false);
    expect([siblingResult, queuedSiblingResult].map(result => JSON.parse(result.translatedText))).toEqual([
      [{ id: 'page-1', text: 'translated:sibling source' }],
      [{ id: 'page-2', text: 'translated:queued sibling source' }],
    ]);
    await pumpUntil(() => providerState.activeRequests === 0
      && queueManager.getQueueStatus('DeepLTranslate::parallel').total === 0);
    expect(active).toBe(0);
    expect(providerState.activeRequests).toBe(0);
    expect(queueManager.getQueueStatus('DeepLTranslate::parallel').total).toBe(0);
    expect(engine.lifecycleRegistry.unregisterRequest).toHaveBeenCalledTimes(3);
  });

  it('settles cancellation and timeout without releasing an unsettled transport slot', async () => {
    const first = pageRequest(0);
    const second = pageRequest(1);
    let firstSettled = false;
    first.then(() => { firstSettled = true; });
    await pumpUntil(() => requests.length === 2);
    controllers.get('deepl-page-0').abort('user-cancelled');
    await pumpUntil(() => firstSettled);
    expect(active).toBe(2);
    expect(providerState.activeRequests).toBe(2);
    requests[0].release();
    await pumpUntil(() => providerState.activeRequests === 1);
    requests[1].release();
    expect((await first).success).toBe(false);
    expect((await second).success).toBe(true);
    expect(active).toBe(0);

    providerState.config.maxConcurrent = 1;
    const timedOut = pageRequest(2);
    await pumpUntil(() => requests.length === 3);
    await vi.advanceTimersByTimeAsync(TRANSLATION_BATCH_EXECUTION_TIMEOUT_MS);
    expect((await timedOut).success).toBe(false);
    expect(active).toBe(1);
    expect(providerState.activeRequests).toBe(1);
    requests[2].release();
    await pumpUntil(() => providerState.activeRequests === 0);
    expect(active).toBe(0);
    await pumpUntil(() => queueManager.getQueueStatus('DeepLTranslate::parallel').total === 0);
    expect(queueManager.getQueueStatus('DeepLTranslate::parallel').total).toBe(0);
  });

  it('cancels a queued Page batch before it can start physical HTTP', async () => {
    providerState.config.maxConcurrent = 1;
    const first = pageRequest(0);
    const queued = pageRequest(1);
    await pumpUntil(() => requests.length === 1);
    expect(requests[0].texts).toEqual(['page source 0']);

    controllers.get('deepl-page-1').abort('user-cancelled');
    expect((await queued).success).toBe(false);
    expect(requests).toHaveLength(1);
    expect(providerState.activeRequests).toBe(1);

    requests[0].release();
    expect((await first).success).toBe(true);
    await pumpUntil(() => queueManager.getQueueStatus('DeepLTranslate::parallel').total === 0);
    expect(requests).toHaveLength(1);
    expect(providerState.activeRequests).toBe(0);
  });

  it('honors DeepL Retry-After across queued Page and Subtitle requests', async () => {
    providerState.config.maxConcurrent = 1;
    const limited = pageRequest(0);
    const queuedPage = pageRequest(1);
    const queuedSubtitle = subtitleRequest(0, 'queued subtitle source');
    await pumpUntil(() => requests.length === 1);
    expect(requests[0].texts).toEqual(['page source 0']);
    const limitedAt = Date.now();

    requests[0].release(429, '5');
    await vi.advanceTimersByTimeAsync(4999);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    await pumpUntil(() => requests.length >= 2);
    expect(requests[1].startedAt).toBeGreaterThanOrEqual(limitedAt + 5000);
    requests[1].release();
    await pumpUntil(() => requests.length >= 3);
    expect(requests[2].startedAt).toBeGreaterThanOrEqual(limitedAt + 5000);
    requests[2].release();

    await vi.advanceTimersByTimeAsync(15000);
    await pumpUntil(() => requests.length >= 4);
    expect(requests.slice(1).every(request => request.startedAt >= limitedAt + 5000)).toBe(true);
    expect(requests.slice(1).flatMap(request => request.texts)).toEqual(expect.arrayContaining([
      'page source 1', 'queued subtitle source',
    ]));
    requests.slice(3).forEach(request => request.release());
    await vi.advanceTimersByTimeAsync(15000);
    await pumpUntil(() => providerState.activeRequests === 0);
    expect((await Promise.all([limited, queuedPage, queuedSubtitle])).every(result => result.success)).toBe(true);
    expect(active).toBe(0);
  });
});
