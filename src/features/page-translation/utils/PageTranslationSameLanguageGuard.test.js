// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isScriptCompatibleWithTarget,
  languagesMatchTarget,
  measureTextLength,
  shouldSkipSameLanguageItem,
} from './PageTranslationSameLanguageGuard.js';
import { LanguageDetectionService } from '@/shared/services/LanguageDetectionService.js';
import { PageTranslationScheduler } from '../PageTranslationScheduler.js';
import { PageTranslationBridge } from '../PageTranslationBridge.js';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import * as UnifiedMessaging from '@/shared/messaging/core/UnifiedMessaging.js';
import { MainFrameAggregator } from '@/core/content-scripts/main/MainFrameAggregator.js';
import { MainFrameCoordinator } from '@/core/content-scripts/main/MainFrameCoordinator.js';
import { pageEventBus } from '@/core/PageEventBus.js';
import { PageTranslationManager } from '../PageTranslationManager.js';

vi.mock('webextension-polyfill', () => ({
  default: {
    i18n: {
      detectLanguage: vi.fn(async () => ({ isReliable: false, languages: [] })),
    },
    runtime: {
      id: 'test-ext',
      sendMessage: vi.fn(),
    },
  },
}));

describe('PageTranslationSameLanguageGuard (item-p4c-split)', () => {
  it('enforces BCP-47 subtag specificity without collapsing subtags', () => {
    expect(languagesMatchTarget('fa', 'fa')).toBe(true);
    expect(languagesMatchTarget('pt-br', 'pt')).toBe(true);
    expect(languagesMatchTarget('zh', 'zh-cn')).toBe(false);
    expect(languagesMatchTarget('zh-tw', 'zh-cn')).toBe(false);
    expect(languagesMatchTarget('zh-cn', 'zh-cn')).toBe(true);
    expect(languagesMatchTarget('ar', 'fa')).toBe(false);
  });

  it('checks script compatibility including multi-script native languages', () => {
    expect(isScriptCompatibleWithTarget('このページ翻訳ツールを毎日使っています', 'ja').compatible).toBe(true);
    expect(isScriptCompatibleWithTarget('한국어 웹 페이지 漢字 테스트', 'ko').compatible).toBe(true);
    expect(isScriptCompatibleWithTarget('برای رفع مشکل باید cache را پاک کنید', 'fa').compatible).toBe(false);
    expect(isScriptCompatibleWithTarget('12345 !!!', 'en').compatible).toBe(false);
  });

  it('enforces alphabetic and dense length gates', () => {
    expect(measureTextLength('من قبلا').meetsLengthGate).toBe(false);
    expect(measureTextLength('This sentence is long enough to check').meetsLengthGate).toBe(true);
    expect(measureTextLength('日本語の短い文テスト').meetsLengthGate).toBe(true);
    expect(measureTextLength('短い文').meetsLengthGate).toBe(false);
  });

  it('rejects short fragments, unreliable results, low purity, and split disagreements', async () => {
    const shortRes = await shouldSkipSameLanguageItem('من قبلا', 'fa', {
      detectNative: async () => ({ isReliable: true, languages: [{ language: 'fa', percentage: 100 }] }),
    });
    expect(shortRes.skip).toBe(false);
    expect(shortRes.reason).toBe('below-length-gate');
    expect(shortRes.calls).toBe(0);

    const lowPurityRes = await shouldSkipSameLanguageItem(
      'This sentence is definitely long enough to evaluate purity safely.',
      'en',
      { detectNative: async () => ({ isReliable: true, languages: [{ language: 'en', percentage: 90 }] }) },
    );
    expect(lowPurityRes.skip).toBe(false);
    expect(lowPurityRes.reason).toBe('low-purity:90');

    const mixedSplitRes = await shouldSkipSameLanguageItem(
      'The weather is warm; aber morgen regnet es.',
      'en',
      {
        detectNative: async (sample) => {
          if (sample.includes('aber morgen regnet es') && !sample.includes('The weather')) {
            return { isReliable: true, languages: [{ language: 'de', percentage: 98 }] };
          }
          return { isReliable: true, languages: [{ language: 'en', percentage: 98 }] };
        },
      },
    );
    expect(mixedSplitRes.skip).toBe(false);
    expect(mixedSplitRes.reason).toBe('split-disagree:de');

    const errRes = await shouldSkipSameLanguageItem(
      'This sentence is long enough and triggers a detector failure.',
      'en',
      { detectNative: async () => { throw new Error('boom'); } },
    );
    expect(errRes.skip).toBe(false);
    expect(errRes.reason).toBe('detection-error');
  });

  it('skips when script, length, reliability, purity, and both halves all agree', async () => {
    const res = await shouldSkipSameLanguageItem(
      'این یک جمله کامل فارسی است که هر دو نیمه آن به درستی فارسی تشخیص داده می شوند.',
      'fa',
      { detectNative: async () => ({ isReliable: true, languages: [{ language: 'fa', percentage: 100 }] }) },
    );
    expect(res).toEqual({ skip: true, reason: 'p4c-split-match', calls: 3 });
  });

  it('rejects 96% target / 4% foreign distributions on full-item and half-split detections', async () => {
    const text = 'This sentence is predominantly English with a short embedded foreign clause.';

    // 1. Full-item 96% en / 4% de distribution must reject immediately without split calls
    const fullMixed = await shouldSkipSameLanguageItem(text, 'en', {
      detectNative: async () => ({
        isReliable: true,
        languages: [
          { language: 'en', percentage: 96 },
          { language: 'de', percentage: 4 },
        ],
      }),
    });
    expect(fullMixed).toEqual({ skip: false, reason: 'mixed-language:de', calls: 1 });

    // 2. Full item 100% en, both halves report en as primary, but second half has 96% en / 4% fr
    let callIdx = 0;
    const halfMixed = await shouldSkipSameLanguageItem(text, 'en', {
      detectNative: async () => {
        callIdx += 1;
        if (callIdx === 1) {
          return { isReliable: true, languages: [{ language: 'en', percentage: 100 }] };
        }
        if (callIdx === 2) {
          return { isReliable: true, languages: [{ language: 'en', percentage: 100 }] };
        }
        return {
          isReliable: true,
          languages: [
            { language: 'en', percentage: 96 },
            { language: 'fr', percentage: 4 },
          ],
        };
      },
    });
    expect(halfMixed).toEqual({ skip: false, reason: 'split-mixed-language:fr', calls: 3 });

    // 3. Subtag mismatch in secondary language (zh-cn target, 96% zh-cn + 4% zh-tw) must reject
    const subtagMixed = await shouldSkipSameLanguageItem('这是一段用于测试中文简体和繁体混合检测的完整句子。', 'zh-cn', {
      detectNative: async () => ({
        isReliable: true,
        languages: [
          { language: 'zh-cn', percentage: 96 },
          { language: 'zh-tw', percentage: 4 },
        ],
      }),
    });
    expect(subtagMixed).toEqual({ skip: false, reason: 'mixed-language:zh-tw', calls: 1 });

    // 4. Zero-percentage secondary entry does not trigger mixed rejection; regional variant matching generic target passes
    const zeroAndRegional = await shouldSkipSameLanguageItem(
      'Esta frase completa em portugues deve ser reconhecida sem problemas.',
      'pt',
      {
        detectNative: async () => ({
          isReliable: true,
          languages: [
            { language: 'pt-BR', percentage: 96 },
            { language: 'pt-PT', percentage: 4 },
            { language: 'es', percentage: 0 },
          ],
        }),
      },
    );
    expect(zeroAndRegional).toEqual({ skip: true, reason: 'p4c-split-match', calls: 3 });
  });
});

describe('Phase 2 Scheduler & Bridge skip integration', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('skips confirmed same-language items without provider dispatch and completes cleanly', async () => {
    const events = [];
    const sendSpy = vi.spyOn(UnifiedMessaging, 'safeSendMessage').mockResolvedValue({
      success: true,
      translatedText: JSON.stringify([]),
    });
    vi.spyOn(LanguageDetectionService, 'detectNativeDetailed').mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'fa', percentage: 100 }],
    });

    const scheduler = new PageTranslationScheduler({
      onLifecycleEvent: (action, data) => events.push({ action, data }),
    });
    const ctx = { sessionId: 's1' };
    scheduler.setSettings({
      targetLanguage: 'fa',
      sourceLanguage: 'auto',
      translationApi: 'google-v2',
      lazyLoading: false,
      autoTranslateOnDOMChanges: false,
    });
    scheduler.setTranslationState(true, 's1', ctx);
    scheduler._getBatchConfig = async () => ({
      providerRegistryId: 'google-v2',
      targetLanguage: 'fa',
      chunkSize: 50,
      maxChars: 4000,
      isAI: false,
      lazyLoading: false,
    });

    const p = scheduler.enqueue(
      'این یک جمله کامل فارسی است که نباید به سرویس ترجمه ارسال شود.',
      ctx,
      1,
      null,
    );
    await scheduler.flush();
    const settlement = await p;

    expect(settlement.__pageTranslationSettlement).toBe(true);
    expect(settlement.state).toBe('skipped');
    expect(sendSpy).not.toHaveBeenCalled();
    expect(scheduler.skippedCount).toBe(1);
    expect(scheduler.translatedCount).toBe(0);
    expect(scheduler.failedCount).toBe(0);

    await new Promise(resolve => setTimeout(resolve, 600));
    const progressEvents = events.filter(e => e.action === MessageActions.PAGE_TRANSLATE_PROGRESS);
    expect(progressEvents.length).toBeGreaterThan(0);
    expect(progressEvents.at(-1).data).toMatchObject({
      skippedCount: 1,
      translatedCount: 0,
      failedCount: 0,
      totalCount: 1,
    });
    const completeEvent = events.find(e => e.action === MessageActions.PAGE_TRANSLATE_COMPLETE);
    expect(completeEvent).toBeDefined();
    expect(completeEvent.data.skippedCount).toBe(1);
    expect(completeEvent.data.translatedCount).toBe(0);
    expect(completeEvent.data.failedCount).toBe(0);
  });

  it('does NOT run same-language protection when sourceLanguage is explicit', async () => {
    const detectSpy = vi.spyOn(LanguageDetectionService, 'detectNativeDetailed');
    const sendSpy = vi.spyOn(UnifiedMessaging, 'safeSendMessage').mockResolvedValue({
      success: true,
      translatedText: JSON.stringify([{ id: '1', text: 'translated' }]),
    });

    const scheduler = new PageTranslationScheduler();
    const ctx = { sessionId: 's-explicit' };
    scheduler.setSettings({
      targetLanguage: 'en',
      sourceLanguage: 'fr',
      translationApi: 'google-v2',
      lazyLoading: false,
      autoTranslateOnDOMChanges: false,
    });
    scheduler.setTranslationState(true, 's-explicit', ctx);
    scheduler._getBatchConfig = async () => ({
      providerRegistryId: 'google-v2',
      targetLanguage: 'en',
      chunkSize: 50,
      maxChars: 4000,
      isAI: false,
      lazyLoading: false,
    });

    const p = scheduler.enqueue('This text would match en if auto protection ran.', ctx, 1, null);
    await scheduler.flush();
    const settlement = await p;

    expect(detectSpy).not.toHaveBeenCalled();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy.mock.calls[0][0].data.sourceLanguage).toBe('auto');
    expect(settlement.state).toBe('pending');
  });

  it('reports accurate mixed outcomes (translated + failed + skipped = totalCount)', async () => {
    const events = [];
    vi.spyOn(UnifiedMessaging, 'safeSendMessage').mockImplementation(async (message) => {
      const items = JSON.parse(message.data.text);
      return {
        success: true,
        translatedText: JSON.stringify(
          items.map((item, idx) => ({ id: item.id, text: idx === 0 ? 'ترجمه شده' : '' })),
        ),
      };
    });
    vi.spyOn(LanguageDetectionService, 'detectNativeDetailed').mockImplementation(async (sample) => {
      if (/[\u0600-\u06FF]/u.test(sample)) {
        return { isReliable: true, languages: [{ language: 'fa', percentage: 100 }] };
      }
      return { isReliable: true, languages: [{ language: 'en', percentage: 100 }] };
    });

    const scheduler = new PageTranslationScheduler({
      onLifecycleEvent: (action, data) => events.push({ action, data }),
    });
    const ctx = { sessionId: 's-mixed' };
    scheduler.setSettings({
      targetLanguage: 'fa',
      sourceLanguage: 'auto',
      translationApi: 'google-v2',
      lazyLoading: false,
      autoTranslateOnDOMChanges: false,
    });
    scheduler.setTranslationState(true, 's-mixed', ctx);
    scheduler._getBatchConfig = async () => ({
      providerRegistryId: 'google-v2',
      targetLanguage: 'fa',
      chunkSize: 50,
      maxChars: 4000,
      isAI: false,
      lazyLoading: false,
    });

    const pSkip = scheduler.enqueue('این یک جمله کامل فارسی است که نباید به سرویس ترجمه ارسال شود.', ctx, 1, null);
    const pOk = scheduler.enqueue('This English sentence should be translated normally.', ctx, 1, null);
    const pFail = scheduler.enqueue('Another English sentence that returns empty output.', ctx, 1, null);
    await scheduler.flush();

    const [sSkip, sOk, sFail] = await Promise.all([pSkip, pOk, pFail]);
    expect(sSkip.state).toBe('skipped');
    expect(sOk.settle('accepted')).toBe(true);
    expect(sFail.state).toBe('failed');

    expect(scheduler.totalTasks).toBe(3);
    expect(scheduler.skippedCount).toBe(1);
    expect(scheduler.translatedCount).toBe(1);
    expect(scheduler.failedCount).toBe(1);

    await new Promise(resolve => setTimeout(resolve, 600));
    const progressEvents = events.filter(e => e.action === MessageActions.PAGE_TRANSLATE_PROGRESS);
    expect(progressEvents.length).toBeGreaterThan(0);
    expect(progressEvents.at(-1).data).toMatchObject({
      skippedCount: 1,
      totalCount: 3,
    });
    const completeEvent = events.find(e => e.action === MessageActions.PAGE_TRANSLATE_COMPLETE);
    expect(completeEvent).toBeDefined();
    expect(completeEvent.data).toMatchObject({
      totalCount: 3,
      translatedCount: 1,
      failedCount: 1,
      skippedCount: 1,
    });
  });

  it('cancels safely and does not leak into a replacement session during async detection', async () => {
    let resolveDeferred;
    const deferred = new Promise(resolve => { resolveDeferred = resolve; });
    vi.spyOn(LanguageDetectionService, 'detectNativeDetailed').mockReturnValue(deferred);
    const sendSpy = vi.spyOn(UnifiedMessaging, 'safeSendMessage').mockResolvedValue({
      success: true,
      translatedText: JSON.stringify([{ id: '1', text: 'ok' }]),
    });

    const scheduler = new PageTranslationScheduler();
    const ctx1 = { sessionId: 's-old' };
    scheduler.setSettings({
      targetLanguage: 'fa',
      sourceLanguage: 'auto',
      translationApi: 'google-v2',
      lazyLoading: false,
      autoTranslateOnDOMChanges: false,
    });
    scheduler.setTranslationState(true, 's-old', ctx1);
    scheduler._getBatchConfig = async () => ({
      providerRegistryId: 'google-v2',
      targetLanguage: 'fa',
      chunkSize: 50,
      maxChars: 4000,
      isAI: false,
      lazyLoading: false,
    });

    const pOld = scheduler.enqueue('این یک جمله کامل فارسی است که در حال بررسی همزمان لغو می شود.', ctx1, 1, null);
    const flushPromise = scheduler.flush();
    await new Promise(resolve => setTimeout(resolve, 10));

    // Replace session while async detection is still pending
    const ctx2 = { sessionId: 's-new' };
    scheduler.setTranslationState(false, undefined, undefined, 'replaced');
    scheduler.setTranslationState(true, 's-new', ctx2);

    resolveDeferred({ isReliable: true, languages: [{ language: 'fa', percentage: 100 }] });
    await flushPromise;
    const sOld = await pOld;

    expect(sOld.state).toBe('cancelled');
    expect(sendSpy).not.toHaveBeenCalled();
    expect(scheduler.skippedCount).toBe(0);
    expect(scheduler.translatedCount).toBe(0);
    expect(scheduler.failedCount).toBe(0);
  });

  it('aggregates skippedCount across frames and counts processed = translated + failed + skipped', () => {
    const emitted = [];
    const prevBus = window.pageEventBus;
    window.pageEventBus = { emit: (action, payload) => emitted.push({ action, payload }) };
    try {
      const aggregator = new MainFrameAggregator(MessageActions);
      aggregator.updateFrameData(0, {
        translatedCount: 2,
        failedCount: 1,
        skippedCount: 2,
        totalCount: 5,
        status: 'translating',
        isTranslating: true,
        isTranslated: true,
      });
      aggregator.updateFrameData(7, {
        translatedCount: 0,
        failedCount: 0,
        skippedCount: 3,
        totalCount: 3,
        status: 'translating',
        isTranslating: true,
        isTranslated: false,
      });

      const status = aggregator.getGlobalPageTranslationStatus();
      expect(status.translatedCount).toBe(2);
      expect(status.failedCount).toBe(1);
      expect(status.skippedCount).toBe(5);
      expect(status.totalCount).toBe(8);
      // Both frames have processed === totalCount (5/5 and 3/3)
      expect(status.isTranslating).toBe(false);

      const restorePayload = aggregator.emitAggregateProgress(MessageActions.PAGE_RESTORE_COMPLETE);
      expect(restorePayload.skippedCount).toBe(0);
      expect(restorePayload.translatedCount).toBe(0);
      expect(restorePayload.failedCount).toBe(0);
    } finally {
      window.pageEventBus = prevBus;
    }
  });

  it('leaves skipped DOM nodes completely untouched in PageTranslationBridge without restorable tracking', async () => {
    const root = document.createElement('div');
    const p = document.createElement('p');
    const original = 'این یک متن فارسی است که نباید هیچ تغییری در صفحه ایجاد کند.';
    p.textContent = original;
    root.appendChild(p);
    document.body.appendChild(root);

    const bridge = new PageTranslationBridge();
    let resolveDrained;
    const drained = new Promise(resolve => { resolveDrained = resolve; });

    await bridge.initialize(
      {
        targetLanguage: 'fa',
        translationApi: 'google-v2',
        lazyLoading: false,
        autoTranslateOnDOMChanges: false,
        showOriginalOnHover: false,
      },
      async (text) => ({
        __pageTranslationSettlement: true,
        text,
        state: 'skipped',
        settle: () => false,
      }),
      { sessionId: 'bridge-skip-test' },
      { onInitialDiscoveryDrained: () => resolveDrained?.() },
    );

    bridge.translate(root);
    await Promise.race([drained, new Promise(resolve => setTimeout(resolve, 200))]);
    await new Promise(resolve => setTimeout(resolve, 30));

    expect(p.textContent).toBe(original);
    expect(bridge.hasRestorableTranslations).toBe(false);
    expect(bridge.restorableOriginalCount).toBe(0);

    bridge.cleanup();
    root.remove();
  });

  it('tracks skipped nodes per session without repeating detection across re-discovery, shadow moves, mutations, or stale/cancelled settlements', async () => {
    const root = document.createElement('div');
    const hostA = document.createElement('div');
    const hostB = document.createElement('div');
    const shadowA = hostA.attachShadow({ mode: 'open' });
    const shadowB = hostB.attachShadow({ mode: 'open' });
    const p = document.createElement('p');
    const originalFa = 'این یک متن کامل فارسی است که نباید دوباره کشف یا شمارش شود.';
    p.textContent = originalFa;
    p.setAttribute('title', originalFa);
    shadowA.appendChild(p);
    root.appendChild(hostA);
    root.appendChild(hostB);
    document.body.appendChild(root);

    const bridge = new PageTranslationBridge();
    const calls = [];
    let mode = 'skip';
    let resolveDrained;
    let drained = new Promise(resolve => { resolveDrained = resolve; });

    const translateCb = async (text, _ctx, _score, node) => {
      calls.push({ text, nodeType: node?.nodeType });
      if (mode === 'skip') {
        return {
          __pageTranslationSettlement: true,
          text,
          state: 'skipped',
          settle: () => false,
        };
      }
      let settledState = 'pending';
      return {
        __pageTranslationSettlement: true,
        text: `TR:${text}`,
        get state() { return settledState; },
        settle: (outcome) => {
          if (settledState !== 'pending') return false;
          settledState = outcome;
          return true;
        },
      };
    };

    await bridge.initialize(
      {
        targetLanguage: 'fa',
        translationApi: 'google-v2',
        lazyLoading: false,
        autoTranslateOnDOMChanges: true,
        showOriginalOnHover: false,
        attributesToTranslate: ['title'],
      },
      translateCb,
      { sessionId: 'skip-track-s1' },
      { onInitialDiscoveryDrained: () => resolveDrained?.() },
    );

    bridge.translate(root);
    await Promise.race([drained, new Promise(resolve => setTimeout(resolve, 250))]);
    await new Promise(resolve => setTimeout(resolve, 40));

    // Initial pass evaluates both the text node and title attribute once, leaving DOM untouched & non-restorable
    expect(calls).toHaveLength(2);
    expect(p.textContent).toBe(originalFa);
    expect(p.getAttribute('title')).toBe(originalFa);
    expect(p.hasAttribute('data-page-translated')).toBe(false);
    expect(bridge.hasRestorableTranslations).toBe(false);
    expect(bridge.restorableOriginalCount).toBe(0);

    // Move unchanged node between open Shadow Roots -> MUST NOT re-admit or repeat detection
    shadowB.appendChild(p);
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(calls).toHaveLength(2);

    // Explicit re-discovery of the unchanged subtree in the same session -> MUST NOT re-admit
    bridge.session.domTranslator.translate(p);
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(calls).toHaveLength(2);

    // Changing source text & attribute makes the node eligible again for translation
    mode = 'translate';
    p.firstChild.nodeValue = 'Updated English text that should be translated now.';
    p.setAttribute('title', 'Updated English title');
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(calls).toHaveLength(4);
    expect(p.textContent).toContain('TR:Updated English text that should be translated now.');
    expect(p.getAttribute('title')).toContain('TR:Updated English title');
    expect(bridge.hasRestorableTranslations).toBe(true);

    // New session evaluates unchanged skipped nodes again
    bridge.restore(root);
    p.firstChild.nodeValue = originalFa;
    p.setAttribute('title', originalFa);
    mode = 'skip';
    calls.length = 0;
    drained = new Promise(resolve => { resolveDrained = resolve; });
    await bridge.initialize(
      {
        targetLanguage: 'fa',
        translationApi: 'google-v2',
        lazyLoading: false,
        autoTranslateOnDOMChanges: true,
        showOriginalOnHover: false,
        attributesToTranslate: ['title'],
      },
      translateCb,
      { sessionId: 'skip-track-s2' },
      { onInitialDiscoveryDrained: () => resolveDrained?.() },
    );
    bridge.translate(root);
    await Promise.race([drained, new Promise(resolve => setTimeout(resolve, 250))]);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(calls).toHaveLength(2);
    expect(bridge.hasRestorableTranslations).toBe(false);

    // Stale skip result (node text mutates before async skip resolves) must NOT establish a skip marker
    bridge.cleanup();
    const staleP = document.createElement('p');
    staleP.textContent = originalFa;
    root.appendChild(staleP);
    let resolveStale;
    const staleDeferred = new Promise(resolve => { resolveStale = resolve; });
    const staleCalls = [];
    await bridge.initialize(
      {
        targetLanguage: 'fa',
        translationApi: 'google-v2',
        lazyLoading: false,
        autoTranslateOnDOMChanges: false,
        showOriginalOnHover: false,
      },
      async (text) => {
        staleCalls.push(text);
        if (staleCalls.length === 1) {
          await staleDeferred;
          return { __pageTranslationSettlement: true, text, state: 'skipped', settle: () => false };
        }
        return { __pageTranslationSettlement: true, text, state: 'skipped', settle: () => false };
      },
      { sessionId: 'skip-track-stale' },
    );
    bridge.session.root = staleP;
    bridge.session.domTranslator.translate(staleP);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(staleCalls).toHaveLength(1);
    // Mutate while skip is in flight, then revert back after resolution -> stale skip must NOT have cached originalFa
    staleP.firstChild.nodeValue = 'Temporarily changed while pending';
    resolveStale();
    await new Promise(resolve => setTimeout(resolve, 30));
    staleP.firstChild.nodeValue = originalFa;
    bridge.session.domTranslator.translate(staleP);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(staleCalls).toHaveLength(2);

    // Cancelled settlement result must NOT establish a skip marker
    bridge.cleanup();
    const cancelledCalls = [];
    await bridge.initialize(
      {
        targetLanguage: 'fa',
        translationApi: 'google-v2',
        lazyLoading: false,
        autoTranslateOnDOMChanges: false,
        showOriginalOnHover: false,
      },
      async (text) => {
        cancelledCalls.push(text);
        return { __pageTranslationSettlement: true, text, state: 'cancelled', settle: () => false };
      },
      { sessionId: 'skip-track-cancelled' },
    );
    bridge.session.root = staleP;
    bridge.session.domTranslator.translate(staleP);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(cancelledCalls).toHaveLength(1);
    bridge.session.domTranslator.translate(staleP);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(cancelledCalls).toHaveLength(2);

    bridge.cleanup();
    root.remove();
  });

  it.each([
    { label: 'viewport-first rediscovery (admitPrimitive)', viewportFirst: true, autoTranslate: false },
    { label: 'persistent mutation update (domTranslator.update)', viewportFirst: false, autoTranslate: true },
  ])('retires obsolete accepted-original tracking on accepted → mutation → same-language skip via $label', async ({ viewportFirst, autoTranslate }) => {
    const root = document.createElement('div');
    const mutatedP = document.createElement('p');
    const siblingP = document.createElement('p');
    const originalMutated = 'Initial English sentence that gets translated first.';
    const originalSibling = 'Second English sentence that stays translated.';
    const newPersianSource = 'این یک متن جدید کامل فارسی است که پس از تغییر باید بدون ترجمه باقی بماند.';
    mutatedP.textContent = originalMutated;
    siblingP.textContent = originalSibling;
    root.appendChild(mutatedP);
    root.appendChild(siblingP);
    document.body.appendChild(root);

    const bridge = new PageTranslationBridge();
    const calls = [];
    let skipPersian = false;
    let resolveDrained;
    const drained = new Promise(resolve => { resolveDrained = resolve; });

    await bridge.initialize(
      {
        targetLanguage: 'fa',
        translationApi: 'google-v2',
        lazyLoading: false,
        autoTranslateOnDOMChanges: autoTranslate,
        showOriginalOnHover: false,
      },
      async (text) => {
        calls.push(text);
        if (skipPersian && text === newPersianSource) {
          return {
            __pageTranslationSettlement: true,
            text,
            state: 'skipped',
            settle: () => false,
          };
        }
        let settledState = 'pending';
        return {
          __pageTranslationSettlement: true,
          text: `TR:${text}`,
          get state() { return settledState; },
          settle: (outcome) => {
            if (settledState !== 'pending') return false;
            settledState = outcome;
            return true;
          },
        };
      },
      { sessionId: `accepted-to-skipped-${viewportFirst ? 'vp' : 'mut'}` },
      { onInitialDiscoveryDrained: () => resolveDrained?.() },
    );
    if (viewportFirst) {
      bridge.session.viewportFirstDiscoveryEnabled = true;
      bridge.session.viewportAttributeNames = bridge.session.translatableAttributeNames;
      bridge.session.admissionDisposers = new Set();
    }

    // 1. Accepted translation of both nodes
    bridge.translate(root);
    await Promise.race([drained, new Promise(resolve => setTimeout(resolve, 250))]);
    await new Promise(resolve => setTimeout(resolve, 40));

    expect(calls).toHaveLength(2);
    expect(mutatedP.textContent).toContain(`TR:${originalMutated}`);
    expect(siblingP.textContent).toContain(`TR:${originalSibling}`);
    expect(bridge.restorableOriginalCount).toBe(2);
    expect(bridge.hasRestorableTranslations).toBe(true);

    // 2. Source mutation on mutatedP -> rediscovery/update -> same-language skip
    skipPersian = true;
    mutatedP.firstChild.nodeValue = newPersianSource;
    if (viewportFirst) {
      bridge.session.domTranslator.translate(mutatedP);
    }
    await new Promise(resolve => setTimeout(resolve, 80));

    expect(calls).toHaveLength(3);
    expect(mutatedP.textContent).toBe(newPersianSource);
    expect(bridge.restorableOriginalCount).toBe(1);
    expect(bridge.hasRestorableTranslations).toBe(true);
    expect(bridge.acceptedOriginals.has(mutatedP.firstChild)).toBe(false);
    expect(bridge.session.nodesTranslator.nodeStorage.has(mutatedP.firstChild)).toBe(false);

    // Unchanged rediscovery after skip must not re-admit or alter restorable count
    bridge.session.domTranslator.translate(mutatedP);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(calls).toHaveLength(3);
    expect(bridge.restorableOriginalCount).toBe(1);

    // 3. Restore must restore siblingP to its original text WITHOUT overwriting mutatedP's new source
    bridge.restore(root);
    expect(mutatedP.textContent).toBe(newPersianSource);
    expect(siblingP.textContent).toBe(originalSibling);
    expect(bridge.restorableOriginalCount).toBe(0);
    expect(bridge.hasRestorableTranslations).toBe(false);

    root.remove();
  });

  it('includes final skippedCount in stopAutoTranslation() response, event, and frame aggregation before throttled progress fires', async () => {
    const manager = new PageTranslationManager();
    const sessionId = 'stop-before-throttle-session';
    const ctx = { sessionId };

    // Prevent throttled progress from firing immediately
    manager.scheduler._lastReportTime = Date.now();
    manager.scheduler._reportInterval = 60_000;
    manager.scheduler.setSettings({
      targetLanguage: 'fa',
      sourceLanguage: 'auto',
      translationApi: 'google-v2',
      lazyLoading: false,
      autoTranslateOnDOMChanges: true,
    });
    manager.scheduler.setTranslationState(true, sessionId, ctx);
    manager.scheduler.totalTasks = 2;
    manager.scheduler.skippedCount = 2;
    manager.scheduler.translatedCount = 0;
    manager.scheduler.failedCount = 0;

    manager.isAutoTranslating = true;
    manager.isTranslating = true;
    manager.acceptedLifecycleSessionId = sessionId;
    manager.translationMessageId = sessionId;
    manager.currentUrl = window.location.href;

    const broadcasts = [];
    vi.spyOn(manager, '_broadcastEvent').mockImplementation((action, data, sid) => {
      broadcasts.push({ action, data, sessionId: sid });
    });
    vi.spyOn(manager, '_cleanupSession').mockImplementation(() => {});
    vi.spyOn(manager.bridge, 'stopPersistence').mockImplementation(() => {});
    vi.spyOn(manager.scrollTracker, 'stop').mockImplementation(() => {});

    const response = await manager.stopAutoTranslation();

    expect(response.success).toBe(true);
    expect(response.skippedCount).toBe(2);
    expect(response.translatedCount).toBe(0);
    expect(response.isTranslated).toBe(false);

    const stopEvent = broadcasts.find(b => b.action === MessageActions.PAGE_AUTO_RESTORE_COMPLETE);
    expect(stopEvent).toBeDefined();
    expect(stopEvent.data.skippedCount).toBe(2);
    expect(stopEvent.data.translatedCount).toBe(0);
    expect(stopEvent.data.isTranslated).toBe(false);

    // Verify downstream MainFrameCoordinator + MainFrameAggregator consumes the Stop event's final skippedCount
    const emitted = [];
    const emitSpy = vi.spyOn(pageEventBus, 'emit').mockImplementation((action, payload) => {
      emitted.push({ action, payload });
    });
    try {
      const aggregator = new MainFrameAggregator(MessageActions);
      const coordinator = new MainFrameCoordinator(aggregator, MessageActions);
      coordinator.handleTrustedPageLifecycle({
        frameId: 0,
        action: MessageActions.PAGE_TRANSLATE_START,
        data: { sessionId, isAutoTranslating: true },
      });
      // Stop arrives directly before any throttled PAGE_TRANSLATE_PROGRESS ran
      coordinator.handleTrustedPageLifecycle({
        frameId: 0,
        action: MessageActions.PAGE_AUTO_RESTORE_COMPLETE,
        data: stopEvent.data,
      });

      const aggStop = emitted.findLast(e => e.action === MessageActions.PAGE_AUTO_RESTORE_COMPLETE);
      expect(aggStop).toBeDefined();
      expect(aggStop.payload).toMatchObject({
        isAggregated: true,
        skippedCount: 2,
        translatedCount: 0,
        isTranslated: false,
        isAutoTranslating: false,
      });
      expect(aggregator.getGlobalPageTranslationStatus()).toMatchObject({
        skippedCount: 2,
        translatedCount: 0,
        isTranslated: false,
      });
    } finally {
      emitSpy.mockRestore();
    }
  });
});
