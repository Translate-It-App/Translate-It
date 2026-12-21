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
});
