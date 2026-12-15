import { beforeEach, describe, expect, it, vi } from 'vitest';

const { browser, settings } = vi.hoisted(() => ({ browser: {
  i18n: { detectLanguage: vi.fn() },
  storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) } },
}, settings: {
  enabled: vi.fn(async () => true),
  modes: vi.fn(async () => ({})),
  preferences: vi.fn(async () => ({ 'arabic-script': 'fa' })),
} }));

vi.mock('webextension-polyfill', () => ({ default: browser }));
vi.mock('@/shared/config/config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getBilingualTranslationEnabledAsync: settings.enabled,
    getBilingualTranslationModesAsync: settings.modes,
    getLanguageDetectionPreferencesAsync: settings.preferences,
  };
});

import { providerCoordinator } from './ProviderCoordinator.js';
import { GoogleTranslateProvider } from '@/features/translation/providers/GoogleTranslate.js';
import { OpenAIProvider } from '@/features/translation/providers/OpenAI.js';
import { streamingManager } from './StreamingManager.js';
import { TranslationMode } from '@/shared/config/config.js';
import { AUTO_DETECT_VALUE } from '@/shared/constants/core.js';

const sample = 'این یک آزمایش برای جابه‌جایی Language می‌باشد.';
const native = [
  { language: 'fa', percentage: 0 },
  { language: 'en', percentage: 0 },
];

describe('ProviderCoordinator dominant-language recovery integration', () => {
  let provider;

  beforeEach(() => {
    vi.clearAllMocks();
    settings.enabled.mockResolvedValue(true);
    settings.modes.mockResolvedValue(Object.fromEntries(
      Object.values(TranslationMode).map((mode) => [mode, true]),
    ));
    settings.preferences.mockResolvedValue({ 'arabic-script': 'fa' });
    browser.i18n.detectLanguage.mockImplementation(async (text) => ({
      isReliable: true,
      languages: [{ language: /[\u0600-\u06ff]/u.test(text) ? 'fa' : 'en', percentage: 100 }],
    }));
    provider = new GoogleTranslateProvider();
    vi.spyOn(provider, '_batchTranslate').mockImplementation(async (_texts, source, target) => `${source}->${target}`);
  });

  it('recovers mixed Persian/Latin text using native and corroborating detection, retaining requested AUTO', async () => {
    browser.i18n.detectLanguage
      .mockResolvedValueOnce({
        isReliable: false,
        languages: [{ language: 'fa', percentage: 87 }, { language: 'jv', percentage: 12 }],
      })
      .mockResolvedValue({
        isReliable: true, languages: [{ language: 'fa', percentage: 100 }],
      });

    const result = await providerCoordinator.execute(
      provider, sample, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Popup_Translate },
    );

    expect(provider._batchTranslate.mock.calls[0].slice(0, 3)).toEqual([[sample], 'fa', 'en']);
    expect(provider._batchTranslate).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ sourceLanguage: 'fa', targetLanguage: 'en', detectedLanguage: 'fa' });
    expect(browser.i18n.detectLanguage.mock.calls[0][0]).toBe(sample);
  });

  it.each([
    ['Chrome', [{ language: 'zh', percentage: 89 }, { language: 'es', percentage: 10 }]],
    ['Firefox', [{ language: 'zh', percentage: 87 }]],
  ])('recovers supplied Chinese input with the historical %s distribution unchanged', async (_browser, languages) => {
    const text = '今天我早早到了办公室，把会议文件整理进“Teams”。';
    browser.i18n.detectLanguage.mockResolvedValue({ isReliable: true, languages });

    const result = await providerCoordinator.execute(
      provider, text, AUTO_DETECT_VALUE, 'zh-cn', { mode: TranslationMode.Popup_Translate },
    );

    expect(provider._batchTranslate.mock.calls[0].slice(0, 3)).toEqual([[text], 'zh-cn', 'en']);
    expect(browser.i18n.detectLanguage.mock.calls[0][0]).toBe(text);
    expect(result).toMatchObject({ sourceLanguage: 'zh-cn', targetLanguage: 'en' });
  });

  it.each([499, 500, 501, 50000])(
    'uses the complete eligible native sample at length %i',
    async (length) => {
      const text = 'a'.repeat(length);
      browser.i18n.detectLanguage.mockResolvedValue({
        isReliable: true, languages: [{ language: 'en', percentage: 100 }],
      });

      await providerCoordinator.execute(
        provider, text, AUTO_DETECT_VALUE, 'fa', {
          mode: length === 50000 ? TranslationMode.ScreenCapture : TranslationMode.Popup_Translate,
        },
      );

      expect(browser.i18n.detectLanguage.mock.calls[0][0]).toBe(text);
      expect(browser.i18n.detectLanguage.mock.calls[0][0]).toHaveLength(length);
    },
  );

  it.each([
    [
      'Latin opening, Persian body',
      `${'a'.repeat(500)}${' فارسی'.repeat(150)}`,
      'en',
      [{ language: 'fa', percentage: 82 }, { language: 'en', percentage: 9 }],
      'fa',
      'en',
    ],
    [
      'Persian opening, English body',
      `${'فارسی '.repeat(100)}${' English'.repeat(150)}`,
      'fa',
      [{ language: 'en', percentage: 82 }, { language: 'fa', percentage: 9 }],
      AUTO_DETECT_VALUE,
      'fa',
    ],
  ])('uses full long text to avoid a misleading %s', async (_label, text, prefixLanguage, fullEvidence, expectedSource, expectedTarget) => {
    browser.i18n.detectLanguage.mockImplementation((nativeSample) => Promise.resolve({
      isReliable: true,
      languages: nativeSample.length === 500
        ? [{ language: prefixLanguage, percentage: 100 }]
        : fullEvidence,
    }));

    const result = await providerCoordinator.execute(
      provider, text, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Popup_Translate },
    );

    expect(browser.i18n.detectLanguage.mock.calls).toEqual([[text]]);
    expect(provider._batchTranslate).toHaveBeenCalledTimes(1);
    expect(provider._batchTranslate.mock.calls[0].slice(0, 3))
      .toEqual([[text], expectedSource, expectedTarget]);
    expect(result).toMatchObject({ sourceLanguage: expectedSource, targetLanguage: expectedTarget });
  });

  it.each(['CPU', 'API'])('recovers the recorded Persian sample with %s using controlled native evidence', async (term) => {
    const cpuSample = `مصرف ${term} هنگام اجرای برنامه افزایش پیدا می‌کند.`;
    browser.i18n.detectLanguage
      .mockResolvedValueOnce({
        isReliable: false,
        languages: [{ language: 'fa', percentage: 82 }, { language: 'ja', percentage: 11 }, { language: 'su', percentage: 5 }],
      })
      .mockResolvedValue({
        isReliable: true, languages: [{ language: 'fa', percentage: 100 }],
      });
    const result = await providerCoordinator.execute(
      provider, cpuSample, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Popup_Translate },
    );
    expect(result).toMatchObject({ sourceLanguage: 'fa', targetLanguage: 'en' });
    expect(provider._batchTranslate.mock.calls[0].slice(0, 3)).toEqual([[cpuSample], 'fa', 'en']);
  });

  it('recovers the T3.codes Persian request from a reliable mixed native primary without segment probes', async () => {
    const t3Sample = 'T3.codes\nرو سیستم های مختلف بریز و از هم دیگه کنترلشون کن (با tailscale)';
    browser.i18n.detectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'fa', percentage: 81 }, { language: 'fr', percentage: 9 }],
    });

    const result = await providerCoordinator.execute(
      provider, t3Sample, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Popup_Translate },
    );

    expect(result).toMatchObject({ sourceLanguage: 'fa', targetLanguage: 'en' });
    expect(provider._batchTranslate).toHaveBeenCalledTimes(1);
    expect(provider._batchTranslate.mock.calls[0].slice(0, 3))
      .toEqual([[t3Sample], 'fa', 'en']);
    expect(browser.i18n.detectLanguage.mock.calls).toEqual([[t3Sample]]);
  });

  it('recovers the T3.codes Persian request with a corroborating secondary sample and no segment probes', async () => {
    const t3Sample = 'T3.codes\nرو سیستم های مختلف بریز و از هم دیگه کنترلشون کن (با tailscale)';
    const secondary = '3. \nرو سیستم های مختلف بریز و از هم دیگه کنترلشون کن (با  )';
    browser.i18n.detectLanguage
      .mockResolvedValueOnce({
        isReliable: false,
        languages: [{ language: 'fa', percentage: 82 }, { language: 'en', percentage: 9 }, { language: 'de', percentage: 7 }],
      })
      .mockResolvedValueOnce({
        isReliable: true, languages: [{ language: 'fa', percentage: 100 }],
      });

    const result = await providerCoordinator.execute(
      provider, t3Sample, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Popup_Translate },
    );

    expect(result).toMatchObject({ sourceLanguage: 'fa', targetLanguage: 'en' });
    expect(provider._batchTranslate).toHaveBeenCalledTimes(1);
    expect(provider._batchTranslate.mock.calls[0].slice(0, 3))
      .toEqual([[t3Sample], 'fa', 'en']);
    expect(browser.i18n.detectLanguage.mock.calls).toEqual([[t3Sample], [secondary]]);
  });

  it.each([
    ['unsupported mode', TranslationMode.Page],
    ['structured selection', TranslationMode.Select_Element],
    ['structured PDF', TranslationMode.PDF],
    ['subtitle', TranslationMode.Subtitle],
  ])('does not recover in %s', async (_label, mode) => {
    const result = await providerCoordinator.execute(provider, sample, AUTO_DETECT_VALUE, 'fa', { mode });
    expect(result).toMatchObject({ sourceLanguage: AUTO_DETECT_VALUE, targetLanguage: 'fa' });
    expect(provider._batchTranslate.mock.calls[0].slice(0, 3)).toEqual([[sample], AUTO_DETECT_VALUE, 'fa']);
  });

  it('uses the legacy 500-character native sample without reading recovery settings for an ineligible mode', async () => {
    const text = 'ا'.repeat(501);
    browser.i18n.detectLanguage.mockResolvedValue({ isReliable: false, languages: [] });
    await providerCoordinator.execute(
      provider, text, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Page },
    );

    expect(browser.i18n.detectLanguage.mock.calls[0][0]).toBe('ا'.repeat(500));
    expect(settings.enabled).not.toHaveBeenCalled();
    expect(settings.modes).not.toHaveBeenCalled();
    expect(settings.preferences).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['globally disabled', async () => settings.enabled.mockResolvedValue(false)],
    ['mode disabled', async () => settings.modes.mockResolvedValue({ [TranslationMode.Popup_Translate]: false })],
    ['unsupported provider', async () => { provider.providerName = 'Vajehyab'; }],
  ])('keeps the 500-character sample for a long %s request', async (_label, configure) => {
    const text = `${'فارسی '.repeat(100)}${'English '.repeat(100)}`;
    await configure();
    await providerCoordinator.execute(
      provider, text, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Popup_Translate },
    );

    expect(browser.i18n.detectLanguage.mock.calls[0][0]).toBe(text.substring(0, 500));
    expect(browser.i18n.detectLanguage.mock.calls[0][0]).toHaveLength(500);
  });

  it.each([
    ['missing', undefined, false],
    ['disabled', false, false],
    ['enabled', true, true],
  ])('applies Mobile recovery with global Bilingual enabled when its mode setting is %s', async (_label, enabled, expected) => {
    settings.enabled.mockResolvedValue(true);
    settings.modes.mockResolvedValue(enabled === undefined ? {} : { [TranslationMode.Mobile_Translate]: enabled });
    const result = await providerCoordinator.execute(
      provider, sample, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Mobile_Translate },
    );
    expect(result.sourceLanguage).toBe(expected ? 'fa' : AUTO_DETECT_VALUE);
    expect(result.targetLanguage).toBe(expected ? 'en' : 'fa');
  });

  it('does not swap Mobile AUTO direction when global Bilingual is disabled', async () => {
    settings.enabled.mockResolvedValue(false);
    settings.modes.mockResolvedValue({ [TranslationMode.Mobile_Translate]: true });

    const result = await providerCoordinator.execute(
      provider, sample, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Mobile_Translate },
    );

    expect(result).toMatchObject({ sourceLanguage: AUTO_DETECT_VALUE, targetLanguage: 'fa' });
  });

  it('keeps an explicit Mobile source pair unchanged', async () => {
    settings.modes.mockResolvedValue({ [TranslationMode.Mobile_Translate]: true });

    const result = await providerCoordinator.execute(
      provider, sample, 'de', 'fa', { mode: TranslationMode.Mobile_Translate },
    );

    expect(provider._batchTranslate.mock.calls[0].slice(0, 3)).toEqual([[sample], 'de', 'fa']);
    expect(result).toMatchObject({ sourceLanguage: 'de', targetLanguage: 'fa' });
  });

  it('dispatches Screen Capture through the traditional provider with the recovered pair', async () => {
    const result = await providerCoordinator.execute(
      provider, sample, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.ScreenCapture },
    );
    expect(provider._batchTranslate.mock.calls[0].slice(0, 3))
      .toEqual([[sample], 'fa', 'en']);
    expect(result).toMatchObject({ sourceLanguage: 'fa', targetLanguage: 'en' });
  });

  it.each([
    ['Dictionary mode', TranslationMode.Dictionary_Translation, TranslationMode.Popup_Translate],
    ['structured mode', TranslationMode.Select_Element, TranslationMode.Select_Element],
  ])('does not recover for %s even when its original mode is eligible', async (_label, mode, originalMode) => {
    const result = await providerCoordinator.execute(
      provider, sample, AUTO_DETECT_VALUE, 'fa', { mode, originalMode },
    );
    expect(result.sourceLanguage).toBe(AUTO_DETECT_VALUE);
    expect(result.targetLanguage).toBe('fa');
  });

  it('does not use dominant recovery for an absent mode, explicit pair, or unsupported provider', async () => {
    const absentMode = await providerCoordinator.execute(provider, sample, AUTO_DETECT_VALUE, 'fa');
    expect(absentMode.sourceLanguage).toBe(AUTO_DETECT_VALUE);

    const explicit = await providerCoordinator.execute(
      provider, sample, 'de', 'fa', { mode: TranslationMode.Popup_Translate },
    );
    expect(explicit).toMatchObject({ sourceLanguage: 'de', targetLanguage: 'fa' });

    provider.providerName = 'Vajehyab';
    const unsupported = await providerCoordinator.execute(
      provider, sample, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Popup_Translate },
    );
    expect(unsupported.sourceLanguage).toBe(AUTO_DETECT_VALUE);
  });

  it('keeps a successful trusted native reversal without running recovery samples', async () => {
    browser.i18n.detectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'fa', percentage: 100 }],
    });
    const result = await providerCoordinator.execute(
      provider, 'فارسی خالص و معتبر', AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Popup_Translate },
    );
    expect(result).toMatchObject({ sourceLanguage: 'fa', targetLanguage: 'en' });
    expect(browser.i18n.detectLanguage).toHaveBeenCalledTimes(1);
  });

  it('keeps requested pair when reverse source is unavailable', async () => {
    const latinMixed = 'Hello this is a mostly Latin sentence with Persian سلام.';
    browser.i18n.detectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'en', percentage: 100 }],
    });
    const result = await providerCoordinator.execute(
      provider, latinMixed, AUTO_DETECT_VALUE, 'en',
      { mode: TranslationMode.Popup_Translate, originalSourceLang: AUTO_DETECT_VALUE },
    );
    expect(result).toMatchObject({ sourceLanguage: AUTO_DETECT_VALUE, targetLanguage: 'en' });
    expect(browser.i18n.detectLanguage).toHaveBeenCalledTimes(1);
  });

  it('returns the recovered effective pair for an AI streaming result', async () => {
    const ai = new OpenAIProvider();
    vi.spyOn(ai, '_batchTranslate').mockResolvedValue('ترجمه');
    ai.constructor.supportsStreaming = true;
    browser.i18n.detectLanguage
      .mockResolvedValueOnce({
        isReliable: false,
        languages: [{ language: 'fa', percentage: 87 }, { language: 'jv', percentage: 12 }],
      })
      .mockResolvedValue({
        isReliable: true, languages: [{ language: 'fa', percentage: 100 }],
      });
    const engine = { registerStreamingSender: vi.fn(), getAbortController: vi.fn(() => null) };
    const initialize = vi.spyOn(streamingManager, 'initializeStream').mockImplementation(() => {});
    try {
      const result = await providerCoordinator.execute(
        ai, `${sample} ${'متن '.repeat(160)}`, AUTO_DETECT_VALUE, 'fa',
        { mode: TranslationMode.Popup_Translate, messageId: 'ai-recovery', engine, sender: {} },
      );
      expect(result).toMatchObject({ streaming: true, sourceLanguage: 'fa', targetLanguage: 'en' });
      expect(ai._batchTranslate.mock.calls[0].slice(0, 3))
        .toEqual([[expect.any(String)], 'fa', 'en']);
      expect(browser.i18n.detectLanguage.mock.calls[0][0]).toHaveLength(686);
      expect(browser.i18n.detectLanguage.mock.calls.some(([nativeSample]) => nativeSample.length > 500)).toBe(true);
    } finally {
      initialize.mockRestore();
    }
  });

  it('retains AUTO when secondary native detection fails without a compatible preference', async () => {
    settings.preferences.mockResolvedValue({ 'arabic-script': 'none' });
    browser.i18n.detectLanguage
      .mockResolvedValueOnce({
        isReliable: false,
        languages: [{ language: 'fa', percentage: 87 }, { language: 'jv', percentage: 12 }],
      })
      .mockRejectedValueOnce(new Error('native detector unavailable'));
    const result = await providerCoordinator.execute(
      provider, sample, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Popup_Translate },
    );
    expect(result).toMatchObject({ sourceLanguage: AUTO_DETECT_VALUE, targetLanguage: 'fa' });
    expect(browser.i18n.detectLanguage).toHaveBeenCalledTimes(2);
  });

  it('does not repeat full or segment native detection, or preference reads, during recovery', async () => {
    const text = sample;
    browser.i18n.detectLanguage
      .mockResolvedValueOnce({
        isReliable: false,
        languages: [{ language: 'fa', percentage: 87 }, { language: 'jv', percentage: 12 }],
      })
      .mockResolvedValue({ isReliable: true, languages: [{ language: 'fa', percentage: 100 }] });

    await providerCoordinator.execute(
      provider, text, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Popup_Translate },
    );

    expect(browser.i18n.detectLanguage.mock.calls.map(([input]) => input))
      .toEqual([text, expect.any(String)]);
    expect(settings.enabled).toHaveBeenCalledTimes(1);
    expect(settings.modes).toHaveBeenCalledTimes(1);
    expect(settings.preferences).not.toHaveBeenCalled();
    expect(settings.enabled.mock.invocationCallOrder[0]).toBeLessThan(
      browser.i18n.detectLanguage.mock.invocationCallOrder[0],
    );
    expect(settings.modes.mock.invocationCallOrder[0]).toBeLessThan(
      browser.i18n.detectLanguage.mock.invocationCallOrder[0],
    );
  });

  it('keeps ordinary detector preference reads when no dominant recovery is eligible', async () => {
    browser.i18n.detectLanguage.mockResolvedValue({ isReliable: false, languages: [] });

    await providerCoordinator.execute(
      provider, 'سلام', AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Page },
    );

    expect(settings.enabled).not.toHaveBeenCalled();
    expect(settings.modes).not.toHaveBeenCalled();
    expect(settings.preferences).toHaveBeenCalledTimes(1);
  });

  it('supports the legacy Field allowlist key', async () => {
    settings.modes.mockResolvedValue({ field: true });
    const result = await providerCoordinator.execute(
      provider, sample, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Field },
    );
    expect(result).toMatchObject({ sourceLanguage: 'fa', targetLanguage: 'en' });
  });

  it('does not recover when bilingual translation is disabled', async () => {
    settings.enabled.mockResolvedValue(false);
    const result = await providerCoordinator.execute(
      provider, sample, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.Popup_Translate },
    );
    expect(result.sourceLanguage).toBe(AUTO_DETECT_VALUE);
  });

  it('does not dispatch after the execution context reports a terminal cancellation', async () => {
    await expect(providerCoordinator.execute(
      provider,
      sample,
      AUTO_DETECT_VALUE,
      'fa',
      {
        mode: TranslationMode.Popup_Translate,
        messageId: 'terminal-recovery',
        executionContext: { getCancellationReason: () => 'service-terminal' },
      },
    )).rejects.toMatchObject({ operationAborted: true, cancellationReason: 'service-terminal' });

    expect(provider._batchTranslate).not.toHaveBeenCalled();
  });

  it('checks terminal execution-context cancellation after an awaited detector and before dispatch', async () => {
    let finishDetection;
    let terminalReason;
    browser.i18n.detectLanguage.mockImplementationOnce(() => new Promise((resolve) => { finishDetection = resolve; }));
    const pending = providerCoordinator.execute(
      provider, sample, AUTO_DETECT_VALUE, 'fa',
      {
        mode: TranslationMode.MouseHover,
        executionContext: { getCancellationReason: () => terminalReason },
      },
    );
    await vi.waitFor(() => expect(finishDetection).toBeTypeOf('function'));
    terminalReason = 'service-terminal';
    finishDetection({
      isReliable: true,
      languages: [{ language: 'fa', percentage: 100 }, ...native],
    });
    await expect(pending).rejects.toMatchObject({
      operationAborted: true, cancellationReason: 'service-terminal',
    });
    expect(provider._batchTranslate).not.toHaveBeenCalled();
  });

  it('cancels after a pending secondary native detection and before provider dispatch', async () => {
    let finishSecondary;
    let secondaryStarted;
    const secondaryStartedPromise = new Promise((resolve) => { secondaryStarted = resolve; });
    let calls = 0;
    browser.i18n.detectLanguage.mockImplementation(() => {
      calls += 1;
      if (calls === 1) {
        return Promise.resolve({
          isReliable: false, languages: [{ language: 'fa', percentage: 87 }, { language: 'jv', percentage: 12 }],
        });
      }
      return new Promise((resolve) => {
        finishSecondary = resolve;
        secondaryStarted();
      });
    });
    const abortController = new AbortController();
    const pending = providerCoordinator.execute(
      provider, sample, AUTO_DETECT_VALUE, 'fa',
      { mode: TranslationMode.Popup_Translate, abortController },
    );

    await secondaryStartedPromise;
    abortController.abort('user-cancelled');
    finishSecondary({ isReliable: true, languages: [{ language: 'fa', percentage: 100 }] });

    await expect(pending).rejects.toMatchObject({ name: 'AbortError', type: 'USER_CANCELLED' });
    expect(provider._batchTranslate).not.toHaveBeenCalled();
  });

  it('does not let a superseded hover request dispatch after detection completes', async () => {
    let finishAdditionalDetection;
    let additionalStarted;
    const additionalStartedPromise = new Promise((resolve) => { additionalStarted = resolve; });
    let detectionCalls = 0;
    browser.i18n.detectLanguage.mockImplementation(() => {
      detectionCalls += 1;
      if (detectionCalls === 2) {
        return new Promise((resolve) => {
          finishAdditionalDetection = resolve;
          additionalStarted();
        });
      }
      return Promise.resolve({
        isReliable: false,
        languages: [{ language: 'fa', percentage: 87 }, { language: 'jv', percentage: 12 }],
      });
    });
    const oldController = new AbortController();
    const engine = { getAbortController: vi.fn(() => oldController) };
    const oldRequest = providerCoordinator.execute(
      provider, sample, AUTO_DETECT_VALUE, 'fa',
      { mode: TranslationMode.MouseHover, messageId: 'hover', engine },
    );
    await additionalStartedPromise;
    oldController.abort('superseded');
    const successor = providerCoordinator.execute(
      provider, sample, AUTO_DETECT_VALUE, 'fa', { mode: TranslationMode.MouseHover },
    );
    finishAdditionalDetection({ isReliable: true, languages: [{ language: 'fa', percentage: 100 }] });
    await expect(oldRequest).rejects.toMatchObject({ operationAborted: true });
    const result = await successor;
    expect(result).toMatchObject({ sourceLanguage: AUTO_DETECT_VALUE, targetLanguage: 'fa' });
    expect(provider._batchTranslate).toHaveBeenCalledTimes(1);
  });
});
