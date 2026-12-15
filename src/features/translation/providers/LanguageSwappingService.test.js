// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBilingualTranslationEnabledAsync, getBilingualTranslationModesAsync, getLanguageDetectionPreferencesAsync, TranslationMode } from '@/shared/config/config.js';
import { LanguageDetectionService } from '@/shared/services/LanguageDetectionService.js';
import { LanguageSwappingService } from './LanguageSwappingService.js';

const { nativeDetect } = vi.hoisted(() => ({ nativeDetect: vi.fn() }));
vi.mock('webextension-polyfill', () => ({ default: { i18n: { detectLanguage: nativeDetect } } }));
vi.mock('@/shared/logging/logger.js', () => ({ getScopedLogger: () => ({ debug: vi.fn(), error: vi.fn() }) }));
vi.mock('@/shared/config/config.js', () => ({
  getBilingualTranslationEnabledAsync: vi.fn(),
  getBilingualTranslationModesAsync: vi.fn(),
  getLanguageDetectionPreferencesAsync: vi.fn(),
  TranslationMode: {
    Selection: 'selection',
    MouseHover: 'mouse_hover',
    Field: 'content',
    Popup_Translate: 'popup',
    Sidepanel_Translate: 'sidepanel',
    ScreenCapture: 'capture-manager',
    Dictionary_Translation: 'dictionary',
    Select_Element: 'select-element',
    Page: 'page-translation-batch',
    PDF: 'pdf-translation',
  },
}));

const { Selection, MouseHover, Field, Popup_Translate, Sidepanel_Translate, ScreenCapture,
  Dictionary_Translation, Select_Element, Page, PDF } = TranslationMode;
const native = (isReliable, ...results) => ({
  isReliable,
  languages: results.map(([language, percentage]) => ({ language, percentage })),
});
const swap = (text, source, target, original = source, options = {}) =>
  LanguageSwappingService.applyLanguageSwapping(text, source, target, original, { mode: Selection, ...options });

describe('LanguageSwappingService', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getBilingualTranslationEnabledAsync.mockResolvedValue(true);
    getBilingualTranslationModesAsync.mockResolvedValue(Object.fromEntries(
      Object.values(TranslationMode).map((mode) => [mode, true]),
    ));
    getLanguageDetectionPreferencesAsync.mockResolvedValue({});
  });

  it.each([
    ['امروز بعد از پایان کلاس، بچه‌ها از راه پارک به خانه برگشتند.', 'auto', 'fa', 'auto', 'en', 100],
    ['The children walked home through the park after their lessons.', 'auto', 'en', 'fa', 'fa', 98],
    ['امروز بعد از پایان کلاس، بچه‌ها از راه پارک به خانه برگشتند.', 'de', 'fa', 'de', 'de', 99],
    ['The children walked home through the park after their lessons.', 'fa', 'en', 'auto', 'fa', 100],
  ])('reverses a trusted match for %s, source %s', async (text, source, target, original, reverse, percentage) => {
    nativeDetect.mockResolvedValue(native(true, [target, percentage]));
    await expect(swap(text, source, target, original)).resolves.toEqual([target, reverse]);
    expect(nativeDetect).toHaveBeenCalledTimes(1);
  });

  // Actual native results recorded in Chrome 158 and Firefox 161 during the audit.
  it.each([
    ['Chrome', 'کتاب', native(false, ['fa', 100]), 'arabic-script', 'fa', 'en'],
    ['Firefox', 'صبح بخیر', native(false), 'arabic-script', 'fa', 'en'],
    ['Chrome', 'hello', native(false, ['sr', 100]), 'latin-script', 'en', 'fa'],
    ['Firefox', 'hello', native(false), 'latin-script', 'en', 'fa'],
  ])('%s: a compatible preference can reverse %s', async (_browser, text, detection, script, target, reverse) => {
    nativeDetect.mockResolvedValue(detection);
    getLanguageDetectionPreferencesAsync.mockResolvedValue({ [script]: target });
    await expect(swap(text, 'auto', target, reverse)).resolves.toEqual([target, reverse]);
    await expect(swap(text, reverse, target)).resolves.toEqual([target, reverse]);
  });

  it.each([Selection, MouseHover, Field, Popup_Translate, Sidepanel_Translate, ScreenCapture])(
    'uses a compatible preference in %s', async (mode) => {
      nativeDetect.mockResolvedValue(native(false));
      getLanguageDetectionPreferencesAsync.mockResolvedValue({ 'arabic-script': 'fa' });
      await expect(swap('کتاب', 'auto', 'fa', 'auto', { mode })).resolves.toEqual(['fa', 'en']);
    },
  );

  it('does not probe repeated segments when dominant-language recovery lacks a script candidate', async () => {
    const text = 'Ceci. This segment. This segment. This segment.';
    nativeDetect.mockImplementation(async (sample) => native(true, [sample === 'Ceci.' ? 'fr' : 'en', 100]));

    await expect(swap(text, 'auto', 'en', 'fa', {
      detection: { language: 'en', reliable: false, mixedLanguage: true },
      recovery: {
        text,
        nativeLanguages: native(false, ['en', 60], ['fr', 40]).languages,
        checkCancellation: vi.fn(),
      },
    })).resolves.toEqual(['auto', 'en']);
    expect(nativeDetect).not.toHaveBeenCalled();
  });

  it.each([
    ['weak matching native result', 'thank you', native(false, ['en', 100]), {}, 'en'],
    ['wrong matching native result', 'مرحبا', native(false, ['fa', 100]), {}, 'fa'],
    ['unknown', '12345 !!!', native(false), { 'arabic-script': 'fa' }, 'fa'],
    ['incompatible preference', 'hello', native(false), { 'latin-script': 'fa' }, 'fa'],
    ['mixed scripts', 'English text فارسی', native(true, ['fa', 100]), { 'arabic-script': 'fa' }, 'fa'],
    ['mixed native result', 'English and French text', native(true, ['fr', 57], ['en', 42]), {}, 'fr'],
    ['trusted language differs', 'English text', native(true, ['en', 98]), { 'latin-script': 'fr' }, 'fr'],
  ])('does not reverse on %s', async (_reason, text, result, preferences, target) => {
    nativeDetect.mockResolvedValue(result);
    getLanguageDetectionPreferencesAsync.mockResolvedValue(preferences);
    await expect(swap(text, 'auto', target)).resolves.toEqual(['auto', target]);
  });

  it('does not reverse reliable Malayalam evidence for mixed Malayalam and Kannada input', async () => {
    nativeDetect.mockResolvedValue(native(true, ['ml', 100]));

    await expect(swap('മലയാളം ಕನ್ನಡ', 'auto', 'ml', 'auto')).resolves.toEqual(['auto', 'ml']);
  });

  it('preserves reversal for pure Malayalam and leaves dominant-language recovery authoritative', async () => {
    nativeDetect.mockResolvedValue(native(true, ['ml', 100]));

    await expect(swap('മലയാളം', 'auto', 'ml', 'auto')).resolves.toEqual(['ml', 'en']);
    await expect(swap('മലയാളം മലയാളം ಕನ್ನಡ', 'auto', 'ml', 'auto', {
      recovery: {
        text: 'മലയാളം മലയാളം ಕನ್ನಡ',
        nativeLanguages: native(true, ['ml', 100]).languages,
        checkCancellation: vi.fn(),
      },
    })).resolves.toEqual(['ml', 'en']);
  });

  it('allows only explicitly authorized Select Element dominant recovery while preserving strict structured policy', async () => {
    const text = 'മലയാളം മലയാളം ಕನ್ನಡ';
    const detection = { language: 'ml', reliable: true, mixedLanguage: true };
    nativeDetect.mockResolvedValue(native(true, ['ml', 100]));
    const recovery = {
      text,
      nativeLanguages: native(true, ['ml', 100]).languages,
      checkCancellation: vi.fn(),
    };
    await expect(swap(text, 'auto', 'ml', 'en', {
      mode: Select_Element,
      detection,
      recovery,
      bilingualEnabled: true,
    })).resolves.toEqual(['auto', 'ml']);
    await expect(swap(text, 'auto', 'ml', 'en', {
      mode: Select_Element,
      detection,
      recovery,
      bilingualEnabled: true,
      allowSelectElementRecovery: true,
      requireDominantRecovery: true,
    })).resolves.toEqual(['ml', 'en']);
  });

  it('keeps a Select Element explicit source even when recovery is allowed and trusted evidence matches the target', async () => {
    const text = 'متن فارسی';
    nativeDetect.mockResolvedValue(native(true, ['fa', 100]));
    await expect(swap(text, 'de', 'fa', 'de', {
      mode: Select_Element,
      allowSelectElementRecovery: true,
      requireDominantRecovery: false,
      bilingualEnabled: true,
      detection: {
        language: 'fa',
        provenance: 'statistical',
        confidence: 'high',
        reliable: true,
        mixedLanguage: false,
      },
      recovery: { text, checkCancellation: vi.fn() },
    })).resolves.toEqual(['de', 'fa']);
    expect(nativeDetect).not.toHaveBeenCalled();
  });

  it.each([Select_Element, PDF])('keeps %s strict', async (mode) => {
    nativeDetect.mockResolvedValue(native(false, ['fa', 100]));
    getLanguageDetectionPreferencesAsync.mockResolvedValue({ 'arabic-script': 'fa' });
    await expect(swap('کتاب', 'auto', 'fa', 'en', { mode })).resolves.toEqual(['auto', 'fa']);
    nativeDetect.mockResolvedValue(native(true, ['fa', 99]));
    await expect(swap('متن فارسی', 'auto', 'fa', 'de', { mode })).resolves.toEqual(['fa', 'de']);
    nativeDetect.mockClear();
    await expect(swap('متن فارسی', 'de', 'fa', 'de', { mode })).resolves.toEqual(['de', 'fa']);
    expect(nativeDetect).not.toHaveBeenCalled();
  });

  it('allows only explicit single-node Select Element preference reversal', async () => {
    nativeDetect.mockResolvedValue(native(false, ['fa', 100]));
    getLanguageDetectionPreferencesAsync.mockResolvedValue({ 'arabic-script': 'fa' });
    const options = {
      mode: Select_Element,
      allowStructuredPreference: true,
      detection: {
        language: 'fa',
        confidence: 'low',
        provenance: 'user-language',
        reliable: false,
        percentage: 100,
        mixedLanguage: false,
      },
    };
    await expect(LanguageSwappingService.applyLanguageSwapping(
      'عالیه، همینو نگه دار.', 'auto', 'fa', 'auto', options,
    )).resolves.toEqual(['fa', 'en']);
    expect(nativeDetect).not.toHaveBeenCalled();

    getBilingualTranslationEnabledAsync.mockResolvedValue(false);
    await expect(LanguageSwappingService.applyLanguageSwapping(
      'عالیه، همینو نگه دار.', 'auto', 'fa', 'auto', options,
    )).resolves.toEqual(['auto', 'fa']);
    getBilingualTranslationEnabledAsync.mockResolvedValue(true);
    getBilingualTranslationModesAsync.mockResolvedValue({ [Select_Element]: false });
    await expect(LanguageSwappingService.applyLanguageSwapping(
      'عالیه، همینو نگه دار.', 'auto', 'fa', 'auto', options,
    )).resolves.toEqual(['auto', 'fa']);
  });

  it('allows the compatible one-character Select Element preference only when Bilingual is enabled', async () => {
    nativeDetect.mockResolvedValue(native(false));
    getLanguageDetectionPreferencesAsync.mockResolvedValue({ 'chinese-script': 'zh' });
    const detection = await LanguageDetectionService.detectDetailed('好');
    expect(detection).toMatchObject({
      language: 'zh-cn',
      provenance: 'user-language',
      confidence: 'low',
      reliable: false,
    });
    const options = {
      mode: Select_Element,
      allowStructuredPreference: true,
      detection,
    };

    await expect(LanguageSwappingService.applyLanguageSwapping('好', 'auto', 'zh', 'auto', options))
      .resolves.toEqual(['zh', 'en']);
    getBilingualTranslationEnabledAsync.mockResolvedValue(false);
    await expect(LanguageSwappingService.applyLanguageSwapping('好', 'auto', 'zh', 'auto', options))
      .resolves.toEqual(['auto', 'zh']);
    getBilingualTranslationEnabledAsync.mockResolvedValue(true);
    getBilingualTranslationModesAsync.mockResolvedValue({ [Select_Element]: false });
    await expect(LanguageSwappingService.applyLanguageSwapping('好', 'auto', 'zh', 'auto', options))
      .resolves.toEqual(['auto', 'zh']);
    expect(nativeDetect).toHaveBeenCalledTimes(1);
  });

  it('never reverses Page translation even with trusted AUTO detection', async () => {
    nativeDetect.mockResolvedValue(native(true, ['fa', 99]));
    getBilingualTranslationEnabledAsync.mockResolvedValue(true);
    getBilingualTranslationModesAsync.mockResolvedValue({ [Page]: true });
    await expect(swap('متن فارسی', 'auto', 'fa', 'de', { mode: Page })).resolves.toEqual(['auto', 'fa']);
  });

  it('reuses supplied detailed detection without another native call', async () => {
    nativeDetect.mockResolvedValue(native(true, ['ja', 100]));
    const detection = await LanguageDetectionService.detectDetailed('コーヒーｰ漢字');
    await expect(swap('コーヒーｰ漢字', 'auto', 'ja', 'auto', { detection })).resolves.toEqual(['ja', 'en']);
    expect(nativeDetect).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('does not detect for ordinary explicit-source requests when a switch is off (global=%s)', async (global) => {
    getBilingualTranslationEnabledAsync.mockResolvedValue(global);
    getBilingualTranslationModesAsync.mockResolvedValue({ [Selection]: !global });
    await expect(swap('سلام', 'en', 'fa')).resolves.toEqual(['en', 'fa']);
    expect(nativeDetect).not.toHaveBeenCalled();
  });

  it.each([true, false])('reverses Persian for the requested English-to-Persian pair only when Bilingual is enabled (enabled=%s)', async (enabled) => {
    getBilingualTranslationEnabledAsync.mockResolvedValue(enabled);
    getBilingualTranslationModesAsync.mockResolvedValue({ [Selection]: enabled });
    nativeDetect.mockResolvedValue(native(true, ['fa', 100]));

    await expect(swap('فارسی', 'en', 'fa')).resolves.toEqual(
      enabled ? ['fa', 'en'] : ['en', 'fa'],
    );
    expect(nativeDetect).toHaveBeenCalledTimes(enabled ? 1 : 0);
  });

  it('honors the legacy field switch', async () => {
    getBilingualTranslationModesAsync.mockResolvedValue({ field: true });
    nativeDetect.mockResolvedValue(native(true, ['fa', 98]));
    await expect(swap('سلام', 'auto', 'fa', 'en', { mode: Field })).resolves.toEqual(['fa', 'en']);
  });

  it('preserves the Dictionary exception for trusted AUTO input only', async () => {
    getBilingualTranslationEnabledAsync.mockResolvedValue(false);
    nativeDetect.mockResolvedValue(native(true, ['fa', 99]));
    const options = { mode: Dictionary_Translation };
    await expect(swap('کتاب', 'auto', 'fa', 'en', options)).resolves.toEqual(['fa', 'en']);
    await expect(swap('کتاب', 'en', 'fa', 'en', options)).resolves.toEqual(['en', 'fa']);
    nativeDetect.mockResolvedValue(native(false));
    getLanguageDetectionPreferencesAsync.mockResolvedValue({ 'arabic-script': 'fa' });
    await expect(swap('کتاب', 'auto', 'fa', 'en', options)).resolves.toEqual(['auto', 'fa']);
  });

  it('uses the original interaction switch for ordinary preference-based reversal in Dictionary', async () => {
    getBilingualTranslationModesAsync.mockResolvedValue({ [MouseHover]: false, [Dictionary_Translation]: true });
    nativeDetect.mockResolvedValue(native(false));
    getLanguageDetectionPreferencesAsync.mockResolvedValue({ 'arabic-script': 'fa' });
    const options = { mode: Dictionary_Translation, originalMode: MouseHover };
    await expect(swap('کتاب', 'auto', 'fa', 'en', options)).resolves.toEqual(['auto', 'fa']);
    getBilingualTranslationModesAsync.mockResolvedValue({ [MouseHover]: true, [Dictionary_Translation]: false });
    await expect(swap('کتاب', 'auto', 'fa', 'en', options)).resolves.toEqual(['fa', 'en']);
  });

  it.each([Selection, Dictionary_Translation])('does not report an English-to-English reversal in %s', async (mode) => {
    nativeDetect.mockResolvedValue(native(true, ['en', 98]));
    await expect(swap('English text', 'auto', 'English', 'en', { mode })).resolves.toEqual(['auto', 'English']);
  });

  it('keeps the requested pair if the decision fails', async () => {
    getBilingualTranslationModesAsync.mockRejectedValue(new Error('Settings unavailable'));
    await expect(swap('کتاب', 'auto', 'fa')).resolves.toEqual(['auto', 'fa']);
  });

  it.each([['Auto-Detect', 'auto'], ['detect', 'auto'], ['English', 'en'], ['Farsi', 'fa']])(
    'normalizes %s to %s', (input, expected) => {
      expect(LanguageSwappingService._normalizeLangValue(input)).toBe(expected);
    },
  );
});
