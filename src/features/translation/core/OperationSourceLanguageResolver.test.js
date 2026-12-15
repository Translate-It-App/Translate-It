// @vitest-environment node
import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  canBypassSequentialGate,
  resolveOperationSourceLanguage,
  SOURCE_RESOLUTION_BYPASS_REASONS,
} from './OperationSourceLanguageResolver.js';

const { detectDetailed, applyLanguageSwapping, readBilingualEnabledForMode } = vi.hoisted(() => ({
  detectDetailed: vi.fn(),
  applyLanguageSwapping: vi.fn(),
  readBilingualEnabledForMode: vi.fn(),
}));

vi.mock('@/shared/services/LanguageDetectionService.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    LanguageDetectionService: { detectDetailed },
  };
});

vi.mock('@/features/translation/providers/LanguageSwappingService.js', () => ({
  LanguageSwappingService: {
    applyLanguageSwapping,
  },
  readBilingualEnabledForMode,
}));

vi.mock('@/shared/config/config.js', () => ({
  TranslationMode: {
    Selection: 'selection',
    Page: 'page-translation-batch',
    Select_Element: 'select-element',
    PDF: 'pdf-translation',
  },
}));

const detection = (language, confidence, provenance, reliable, percentage = null) => ({
  language,
  confidence,
  provenance,
  reliable,
  percentage,
  mixedLanguage: false,
});

describe('OperationSourceLanguageResolver', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    applyLanguageSwapping.mockResolvedValue(['auto', 'fa']);
    readBilingualEnabledForMode.mockResolvedValue(false);
  });

  it('allows high-confidence statistical resolution for stateless AUTO work', async () => {
    detectDetailed.mockResolvedValue(detection('en', 'high', 'statistical', true, 96));

    const result = await resolveOperationSourceLanguage({
      items: ['This is representative English operation text.'],
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
    });

    expect(result.effectiveSourceLanguage).toBe('en');
    expect(result.effectiveTargetLanguage).toBe('fa');
    expect(result.canBypassSequentialGate).toBe(true);
    expect(result.bypassReason).toBe(SOURCE_RESOLUTION_BYPASS_REASONS.HIGH_CONFIDENCE_STATISTICAL);
    expect(canBypassSequentialGate(result)).toBe(true);
  });

  it('denies medium statistical resolution', async () => {
    detectDetailed.mockResolvedValue(detection('en', 'medium', 'statistical', false, 60));

    const result = await resolveOperationSourceLanguage({ text: 'English text', targetLanguage: 'fa' });

    expect(result.canBypassSequentialGate).toBe(false);
    expect(result.bypassReason).toBe(SOURCE_RESOLUTION_BYPASS_REASONS.SWAP_UNRESOLVED);
  });

  it('does not promote deterministic or unreliable native guesses to an effective source', async () => {
    detectDetailed.mockResolvedValue(detection('fa', 'high', 'deterministic-script', true));
    const allowed = await resolveOperationSourceLanguage({ text: 'فارسی', targetLanguage: 'en' });
    expect(allowed.effectiveSourceLanguage).toBe('auto');
    expect(allowed.canBypassSequentialGate).toBe(false);

    detectDetailed.mockResolvedValue(detection('fa', 'low', 'statistical', false, 100));
    const denied = await resolveOperationSourceLanguage({ text: 'текст', targetLanguage: 'en' });
    expect(denied.effectiveSourceLanguage).toBe('auto');
    expect(denied.detectedSourceLanguage).toBe('fa');
    expect(denied.canBypassSequentialGate).toBe(false);
  });

  it.each(['select-element', 'page-translation-batch', 'pdf-translation'])(
    'does not use a matching preference for swapping or bypass in %s', async (mode) => {
      detectDetailed.mockResolvedValue(detection('fa', 'low', 'user-language', false));
      const result = await resolveOperationSourceLanguage({ text: 'کتاب', targetLanguage: 'fa', mode });
      expect(applyLanguageSwapping).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        effectiveSourceLanguage: 'auto', effectiveTargetLanguage: 'fa',
        swapApplied: false, canBypassSequentialGate: false,
      });
    },
  );

  it('keeps a rejected-candidate advisory fallback out of structured AUTO resolution and gate bypass', async () => {
    detectDetailed.mockResolvedValue(detection('fa', 'low', 'user-language', false));

    const result = await resolveOperationSourceLanguage({
      text: 'مرحبا',
      sourceLanguage: 'auto',
      targetLanguage: 'en',
      mode: 'pdf-translation',
    });

    expect(result).toMatchObject({
      detectedSourceLanguage: 'fa',
      effectiveSourceLanguage: 'auto',
      canBypassSequentialGate: false,
      detection: { provenance: 'user-language', reliable: false },
    });
    expect(applyLanguageSwapping).not.toHaveBeenCalled();
  });

  it('allows an explicitly eligible single-node Select Element preference to choose direction without bypassing the gate', async () => {
    detectDetailed.mockResolvedValue(detection('fa', 'low', 'user-language', false, 100));
    applyLanguageSwapping.mockResolvedValue(['fa', 'en']);

    const result = await resolveOperationSourceLanguage({
      text: 'عالیه، همینو نگه دار.',
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
      mode: 'select-element',
      selectionPreferenceEligible: true,
      supportsBilingual: true,
    });

    expect(result).toMatchObject({
      detectedSourceLanguage: 'fa',
      effectiveSourceLanguage: 'fa',
      effectiveTargetLanguage: 'en',
      swapApplied: true,
      preferenceBasedSwap: true,
      canBypassSequentialGate: false,
    });
    expect(result.detection).toMatchObject({ provenance: 'user-language', reliable: false, percentage: 100 });
    expect(applyLanguageSwapping).toHaveBeenCalledWith(
      'عالیه، همینو نگه دار.',
      'auto',
      'fa',
      'auto',
      expect.objectContaining({ allowStructuredPreference: true, requireTrustedDetection: false }),
    );
  });

  it('allows the eligible Select Element preference exception for a single Han character', async () => {
    detectDetailed.mockResolvedValue(detection('zh', 'low', 'user-language', false, 100));
    applyLanguageSwapping.mockResolvedValue(['zh', 'en']);

    const result = await resolveOperationSourceLanguage({
      text: '好',
      sourceLanguage: 'auto',
      targetLanguage: 'zh',
      mode: 'select-element',
      selectionPreferenceEligible: true,
    });

    expect(detectDetailed).toHaveBeenCalledTimes(1);
    expect(detectDetailed).toHaveBeenCalledWith('好', { url: undefined, tabId: undefined });
    expect(result).toMatchObject({
      effectiveSourceLanguage: 'zh',
      effectiveTargetLanguage: 'en',
      preferenceBasedSwap: true,
      canBypassSequentialGate: false,
    });
    expect(result.detection).toMatchObject({ provenance: 'user-language', reliable: false });
  });

  it.each([
    ['missing Select Element eligibility', { mode: 'select-element' }],
    ['another mode', { mode: 'selection', selectionPreferenceEligible: true }],
    ['non-Bilingual provider', { mode: 'select-element', selectionPreferenceEligible: true, supportsBilingual: false }],
  ])('keeps a single character insufficient for %s', async (_reason, options) => {
    detectDetailed.mockResolvedValue(detection('zh', 'low', 'user-language', false));

    const result = await resolveOperationSourceLanguage({
      text: '好',
      targetLanguage: 'zh',
      ...options,
    });

    expect(detectDetailed).toHaveBeenCalledTimes(1);
    expect(applyLanguageSwapping).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      effectiveSourceLanguage: 'auto',
      effectiveTargetLanguage: 'zh',
      canBypassSequentialGate: false,
      bypassReason: SOURCE_RESOLUTION_BYPASS_REASONS.INSUFFICIENT_SAMPLE,
    });
  });

  it('keeps mixed-language single-character detection unresolved', async () => {
    detectDetailed.mockResolvedValue({
      ...detection('zh', 'low', 'user-language', false),
      mixedLanguage: true,
    });

    const result = await resolveOperationSourceLanguage({
      text: '好',
      targetLanguage: 'zh',
      mode: 'select-element',
      selectionPreferenceEligible: true,
    });

    expect(applyLanguageSwapping).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      effectiveSourceLanguage: 'auto',
      effectiveTargetLanguage: 'zh',
      mixedLanguageRisk: true,
      canBypassSequentialGate: false,
      bypassReason: SOURCE_RESOLUTION_BYPASS_REASONS.MIXED_LANGUAGE_RISK,
    });
  });

  it('fails closed when Select Element preference eligibility is absent', async () => {
    detectDetailed.mockResolvedValue(detection('fa', 'low', 'user-language', false));
    const result = await resolveOperationSourceLanguage({
      text: 'عالیه، همینو نگه دار.',
      targetLanguage: 'fa',
      mode: 'select-element',
    });
    expect(applyLanguageSwapping).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      effectiveSourceLanguage: 'auto',
      effectiveTargetLanguage: 'fa',
      preferenceBasedSwap: false,
      canBypassSequentialGate: false,
    });
  });

  it.each([
    ['provider restriction', { supportsBilingual: false }],
    ['mixed-language evidence', { detection: { language: 'fa', confidence: 'low', provenance: 'user-language', reliable: false, mixedLanguage: true } }],
  ])('denies the eligible preference exception for %s', async (_reason, overrides) => {
    detectDetailed.mockResolvedValue(overrides.detection || detection('fa', 'low', 'user-language', false));
    const result = await resolveOperationSourceLanguage({
      text: 'عالیه، همینو نگه دار.',
      targetLanguage: 'fa',
      mode: 'select-element',
      selectionPreferenceEligible: true,
      supportsBilingual: overrides.supportsBilingual ?? true,
    });
    expect(applyLanguageSwapping).not.toHaveBeenCalled();
    expect(result.effectiveTargetLanguage).toBe('fa');
    expect(result.preferenceBasedSwap).toBe(false);
  });

  it('keeps AUTO when detection is unknown', async () => {
    detectDetailed.mockResolvedValue(detection(null, 'unknown', 'unknown', false));

    const result = await resolveOperationSourceLanguage({ text: '??', targetLanguage: 'fa' });

    expect(result.effectiveSourceLanguage).toBe('auto');
    expect(result.canBypassSequentialGate).toBe(false);
    expect(result.bypassReason).toBe(SOURCE_RESOLUTION_BYPASS_REASONS.UNKNOWN_LANGUAGE);
  });

  it('preserves same-language target swap semantics', async () => {
    detectDetailed.mockResolvedValue(detection('fa', 'high', 'statistical', true, 98));
    applyLanguageSwapping.mockResolvedValue(['fa', 'en']);

    const result = await resolveOperationSourceLanguage({
      text: 'فارسی',
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
      mode: 'selection',
    });

    expect(applyLanguageSwapping).toHaveBeenCalledWith(
      'فارسی',
      'auto',
      'fa',
      'auto',
      expect.objectContaining({ detection: expect.objectContaining({ language: 'fa' }), requireTrustedDetection: true }),
    );
    expect(result.effectiveSourceLanguage).toBe('fa');
    expect(result.effectiveTargetLanguage).toBe('en');
    expect(result.swapApplied).toBe(true);
    expect(result.canBypassSequentialGate).toBe(true);
  });

  it('denies bypass when representative operation scripts conflict', async () => {
    detectDetailed.mockResolvedValue(detection('en', 'high', 'statistical', true, 98));

    const result = await resolveOperationSourceLanguage({
      items: ['English parent', 'فارسی parent'],
      targetLanguage: 'fa',
    });

    expect(result.mixedLanguageRisk).toBe(true);
    expect(result.canBypassSequentialGate).toBe(false);
    expect(result.bypassReason).toBe(SOURCE_RESOLUTION_BYPASS_REASONS.MIXED_LANGUAGE_RISK);
  });

  it('keeps AUTO and denies first-batch bypass for representative Malayalam and Kannada items', async () => {
    detectDetailed.mockResolvedValue(detection('ml', 'high', 'statistical', true, 100));

    const result = await resolveOperationSourceLanguage({
      items: ['മലയാളം', 'ಕನ್ನಡ'],
      targetLanguage: 'ml',
    });

    expect(result).toMatchObject({
      detectedSourceLanguage: 'ml',
      effectiveSourceLanguage: 'auto',
      mixedLanguageRisk: true,
      canBypassSequentialGate: false,
      bypassReason: SOURCE_RESOLUTION_BYPASS_REASONS.MIXED_LANGUAGE_RISK,
    });
    expect(applyLanguageSwapping).not.toHaveBeenCalled();
  });

  it('denies bypass when one representative item mixes writing systems', async () => {
    detectDetailed.mockResolvedValue(detection('en', 'high', 'statistical', true, 98));
    const result = await resolveOperationSourceLanguage({
      text: 'English text mixed with فارسی',
      targetLanguage: 'fa',
    });

    expect(result.mixedLanguageRisk).toBe(true);
    expect(result.canBypassSequentialGate).toBe(false);
    expect(result.bypassReason).toBe(SOURCE_RESOLUTION_BYPASS_REASONS.MIXED_LANGUAGE_RISK);
  });

  it('keeps Japanese prolonged sound marks within CJK for trusted operation resolution', async () => {
    detectDetailed.mockResolvedValue(detection('ja', 'high', 'statistical', true, 98));
    applyLanguageSwapping.mockResolvedValue(['ja', 'en']);

    const result = await resolveOperationSourceLanguage({
      text: 'コーヒーｰ漢字',
      targetLanguage: 'ja',
    });

    expect(result.mixedLanguageRisk).toBe(false);
    expect(applyLanguageSwapping).toHaveBeenCalledWith(
      'コーヒーｰ漢字',
      'auto',
      'ja',
      'auto',
      expect.objectContaining({ detection: expect.objectContaining({ language: 'ja' }), requireTrustedDetection: true }),
    );
    expect(result.effectiveSourceLanguage).toBe('ja');
    expect(result.effectiveTargetLanguage).toBe('en');
    expect(result.canBypassSequentialGate).toBe(true);
  });

  it('does not override trusted Korean Hangul and Han resolution as mixed', async () => {
    detectDetailed.mockResolvedValue(detection('ko', 'high', 'statistical', true, 98));
    applyLanguageSwapping.mockResolvedValue(['ko', 'en']);

    const result = await resolveOperationSourceLanguage({
      text: '한글 漢字',
      targetLanguage: 'ko',
    });

    expect(result.mixedLanguageRisk).toBe(false);
    expect(result.effectiveSourceLanguage).toBe('ko');
    expect(result.canBypassSequentialGate).toBe(true);
  });

  it('keeps unreliable Korean Hangul and Han mixed and unresolved', async () => {
    detectDetailed.mockResolvedValue(detection('ko', 'low', 'statistical', false, 60));

    const result = await resolveOperationSourceLanguage({
      text: '한글 漢字',
      targetLanguage: 'ko',
    });

    expect(result.mixedLanguageRisk).toBe(true);
    expect(result.effectiveSourceLanguage).toBe('auto');
    expect(result.canBypassSequentialGate).toBe(false);
    expect(applyLanguageSwapping).not.toHaveBeenCalled();
  });

  it('keeps AUTO and denies swapping and gate bypass for same-script native mixed-language evidence', async () => {
    detectDetailed.mockResolvedValue({ ...detection('en', 'high', 'statistical', true, 60), mixedLanguage: true });
    const result = await resolveOperationSourceLanguage({ text: 'English text', targetLanguage: 'fa' });
    expect(result.effectiveSourceLanguage).toBe('auto');
    expect(result.mixedLanguageRisk).toBe(true);
    expect(result.canBypassSequentialGate).toBe(false);
    expect(applyLanguageSwapping).not.toHaveBeenCalled();
  });

  it('does not require AUTO detection for explicit source language', async () => {
    const result = await resolveOperationSourceLanguage({
      text: 'Any text',
      sourceLanguage: 'de',
      targetLanguage: 'fa',
    });

    expect(detectDetailed).not.toHaveBeenCalled();
    expect(applyLanguageSwapping).not.toHaveBeenCalled();
    expect(result.effectiveSourceLanguage).toBe('de');
    expect(result.canBypassSequentialGate).toBe(true);
    expect(result.bypassReason).toBe(SOURCE_RESOLUTION_BYPASS_REASONS.EXPLICIT_SOURCE);
  });

  it('can preserve provider capability boundaries without adding provider policy', async () => {
    detectDetailed.mockResolvedValue(detection('en', 'high', 'statistical', true, 98));

    const result = await resolveOperationSourceLanguage({
      text: 'English text',
      targetLanguage: 'fa',
      supportsBilingual: false,
    });

    expect(applyLanguageSwapping).not.toHaveBeenCalled();
    expect(result.effectiveSourceLanguage).toBe('en');
    expect(result.canBypassSequentialGate).toBe(true);
  });

  it('keeps history-enabled operations in the ordered lane', async () => {
    detectDetailed.mockResolvedValue(detection('en', 'high', 'statistical', true, 98));

    const result = await resolveOperationSourceLanguage({
      text: 'English text',
      targetLanguage: 'fa',
      historyEnabled: true,
    });

    expect(result.effectiveSourceLanguage).toBe('en');
    expect(result.canBypassSequentialGate).toBe(false);
    expect(result.bypassReason).toBe(SOURCE_RESOLUTION_BYPASS_REASONS.HISTORY_ORDERING_REQUIRED);
  });

  it('builds bounded representative samples and strips V3 markers before detection', async () => {
    detectDetailed.mockResolvedValue(detection('en', 'medium', 'statistical', false, 60));
    const items = Array.from({ length: 20 }, (_, index) => `item-${index} @@TI_SEG_sabc_n${index + 1}@@`);

    const result = await resolveOperationSourceLanguage({ items, targetLanguage: 'fa' });

    expect(result.sample.length).toBeLessThanOrEqual(2000);
    expect(result.sample).not.toContain('@@TI_SEG_');
    expect(detectDetailed).toHaveBeenCalledWith(result.sample, { url: undefined, tabId: undefined });
  });

  it.each([
    ['one extracted unit', [{ t: 'این یک آزمایش برای جابه‌جایی Language می‌باشد.' }]],
    ['inline formatting split', [{ t: 'این یک آزمایش برای جابه‌جایی ' }, { t: 'Language' }, { t: ' می‌باشد.' }]],
  ])('uses complete eligible Select Element input for %s independent of unit count', async (_label, items) => {
    const fullInput = 'این یک آزمایش برای جابه‌جایی Language می‌باشد.';
    readBilingualEnabledForMode.mockResolvedValue(true);
    detectDetailed.mockImplementation(async (_sample, options) => {
      options.onNativeLanguages([{ language: 'fa', percentage: 70 }, { language: 'en', percentage: 30 }]);
      return { ...detection('fa', 'high', 'statistical', true, 70), mixedLanguage: true };
    });
    applyLanguageSwapping.mockResolvedValue(['fa', 'en']);

    const result = await resolveOperationSourceLanguage({
      items,
      operationDetectionInput: fullInput,
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
      originalSourceLanguage: 'en',
      mode: 'select-element',
      supportsBilingual: true,
    });

    expect(detectDetailed).toHaveBeenCalledTimes(1);
    expect(detectDetailed.mock.calls[0][0]).toBe(fullInput);
    expect(applyLanguageSwapping).toHaveBeenCalledWith(
      fullInput,
      'auto',
      'fa',
      'en',
      expect.objectContaining({
        allowSelectElementRecovery: true,
        requireDominantRecovery: true,
        recovery: expect.objectContaining({ text: fullInput }),
      }),
    );
    expect(result).toMatchObject({
      effectiveSourceLanguage: 'fa',
      effectiveTargetLanguage: 'en',
      directionRecoveryApplied: true,
      recoveredPair: { sourceLanguage: 'fa', targetLanguage: 'en' },
      mixedLanguageRisk: true,
      canBypassSequentialGate: false,
    });
  });

  it.each([499, 500, 501, 49999, 50000])('uses complete input at %i UTF-16 code units', async (length) => {
    const fullInput = 'x'.repeat(length);
    readBilingualEnabledForMode.mockResolvedValue(true);
    detectDetailed.mockResolvedValue(detection('en', 'medium', 'statistical', false));
    await resolveOperationSourceLanguage({
      operationDetectionInput: fullInput,
      items: [{ t: fullInput }],
      targetLanguage: 'fa',
      originalSourceLanguage: 'en',
      mode: 'select-element',
      supportsBilingual: true,
    });
    expect(detectDetailed.mock.calls[0][0]).toBe(fullInput);
  });

  it('retains representative detection above the complete-input budget', async () => {
    readBilingualEnabledForMode.mockResolvedValue(true);
    detectDetailed.mockResolvedValue(detection('en', 'medium', 'statistical', false));
    await resolveOperationSourceLanguage({
      operationDetectionInput: 'x'.repeat(50001),
      items: ['representative input'],
      targetLanguage: 'fa',
      originalSourceLanguage: 'en',
      mode: 'select-element',
      supportsBilingual: true,
    });
    expect(detectDetailed).toHaveBeenCalledWith('representative input', { url: undefined, tabId: undefined });
  });

  it('lets dominant language in later eligible content control the one operation direction', async () => {
    const fullInput = `English opening. ${'این متن فارسی است. '.repeat(20)}`;
    readBilingualEnabledForMode.mockResolvedValue(true);
    detectDetailed.mockImplementation(async (sample, options) => {
      expect(sample).toBe(fullInput.trim());
      options.onNativeLanguages([{ language: 'fa', percentage: 80 }, { language: 'en', percentage: 20 }]);
      return { ...detection('fa', 'high', 'statistical', true, 80), mixedLanguage: true };
    });
    applyLanguageSwapping.mockResolvedValue(['fa', 'en']);

    const result = await resolveOperationSourceLanguage({
      operationDetectionInput: fullInput,
      items: [{ t: 'English opening.' }, { t: 'later content omitted by a representative sample' }],
      targetLanguage: 'fa',
      originalSourceLanguage: 'en',
      mode: 'select-element',
    });

    expect(result.recoveredPair).toEqual({ sourceLanguage: 'fa', targetLanguage: 'en' });
    expect(detectDetailed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['global/mode Bilingual disabled', { enabled: false, supportsBilingual: true, targetLanguage: 'fa' }],
    ['unsupported provider', { enabled: true, supportsBilingual: false, targetLanguage: 'fa' }],
    ['no distinct reverse destination', { enabled: true, supportsBilingual: true, targetLanguage: 'en', originalSourceLanguage: 'en' }],
  ])('does not use full-input recovery for %s', async (_reason, options) => {
    readBilingualEnabledForMode.mockResolvedValue(options.enabled);
    detectDetailed.mockResolvedValue(detection('en', 'medium', 'statistical', false));
    const fullInput = 'complete input with 501 code units '.padEnd(501, 'x');
    await resolveOperationSourceLanguage({
      operationDetectionInput: fullInput,
      items: [{ t: 'representative input' }],
      mode: 'select-element',
      sourceLanguage: 'auto',
      supportsBilingual: options.supportsBilingual,
      originalSourceLanguage: options.originalSourceLanguage,
      targetLanguage: options.targetLanguage,
    });
    expect(detectDetailed.mock.calls[0][0]).toBe('representative input');
  });
});
