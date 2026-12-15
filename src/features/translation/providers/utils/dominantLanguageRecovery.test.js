import { describe, expect, it, vi } from 'vitest';
import { sanitizeDetectionSample } from '@/shared/services/LanguageDetectionService.js';
import { canRecoverDominantLanguage } from './dominantLanguageRecovery.js';

vi.mock('@/shared/services/LanguageDetectionService.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, sanitizeDetectionSample: vi.fn(actual.sanitizeDetectionSample) };
});

const detection = (language = 'en', extras = {}) => ({ language, reliable: true, ...extras });
const base = (overrides = {}) => ({
  text: 'Hello there. 你好',
  target: 'en',
  detection: detection('EN'),
  nativeLanguages: [{ language: 'en', percentage: 60 }, { language: 'fr', percentage: 40 }],
  detectDetailed: vi.fn(async () => detection()),
  checkCancellation: vi.fn(),
  ...overrides,
});

describe('canRecoverDominantLanguage', () => {
  it('uses a changed dominant-script filtered sample when primary evidence is not sufficient', async () => {
    const args = base({ detection: detection('en', { reliable: false }) });
    expect(await canRecoverDominantLanguage(args)).toBe(true);
    expect(args.detectDetailed).toHaveBeenCalledWith('Hello there.  ');
  });

  it('requires four letters and at least 60% target-script share', async () => {
    expect(await canRecoverDominantLanguage(base({ text: 'abc你好' }))).toBe(true);
    expect(await canRecoverDominantLanguage(base({ text: 'ab你' }))).toBe(false);
    expect(await canRecoverDominantLanguage(base({ text: 'ab你你' }))).toBe(false);
    expect(await canRecoverDominantLanguage(base({ text: `${'a'.repeat(60)}${'你'.repeat(40)}` }))).toBe(true);
    expect(await canRecoverDominantLanguage(base({ text: `${'a'.repeat(59)}${'你'.repeat(41)}` }))).toBe(false);
  });

  it('does not count Han and Kana as mixed, but permits a genuinely mixed Japanese target', async () => {
    const cjk = base({
      text: '你好かな', target: 'ja', detection: detection('ja'),
      nativeLanguages: [{ language: 'ja', percentage: 100 }],
    });
    expect(await canRecoverDominantLanguage(cjk)).toBe(false);
    const japanese = base({
      text: `${'漢'.repeat(40)}${'か'.repeat(20)}${'a'.repeat(40)}`,
      target: 'ja', detection: detection('ja'),
      nativeLanguages: [{ language: 'ja', percentage: 100 }],
    });
    expect(await canRecoverDominantLanguage(japanese)).toBe(true);
  });

  it('uses raw case-insensitive codes without folding aliases', async () => {
    expect(await canRecoverDominantLanguage(base({
      detection: detection('en-US'),
    }))).toBe(false);
    expect(await canRecoverDominantLanguage(base({
      detection: detection('en', { reliable: false }),
      nativeLanguages: [{ language: 'en', percentage: 60 }, { language: 'en-US', percentage: 40 }],
    }))).toBe(true);
  });

  it('vetoes a positive non-target majority, counting unknown native weight', async () => {
    for (const nativeLanguages of [
      [{ language: 'en', percentage: 40 }, { language: 'fr', percentage: 60 }],
      [{ language: 'en', percentage: 40 }, { percentage: 60 }],
    ]) {
      const args = base({ nativeLanguages, detection: detection('en', { reliable: false }) });
      expect(await canRecoverDominantLanguage(args)).toBe(false);
      expect(args.detectDetailed).not.toHaveBeenCalled();
    }
  });

  it('does not require secondary detection for reliable primary plus usable nonconflicting distribution', async () => {
    const args = base();
    expect(await canRecoverDominantLanguage(args)).toBe(true);
    expect(args.detectDetailed).not.toHaveBeenCalled();
  });

  it('requires target secondary evidence when primary is reliable but native distribution is absent or unusable', async () => {
    for (const nativeLanguages of [[], [{ language: 'en', percentage: 0 }]]) {
      const args = base({ nativeLanguages });
      expect(await canRecoverDominantLanguage(args)).toBe(true);
      expect(args.detectDetailed).toHaveBeenCalledTimes(1);
    }
    for (const result of [detection('fr'), { language: null, reliable: true }]) {
      const args = base({
        nativeLanguages: [],
        detectDetailed: vi.fn(async () => result),
      });
      expect(await canRecoverDominantLanguage(args)).toBe(false);
    }
  });

  it('rejects null primary detection even when native rows point to target and unknown codes', async () => {
    const nativeLanguages = [{ language: 'en', percentage: 60 }, { language: null, percentage: 40 }];
    for (const detectionResult of [null, { language: null, reliable: true }]) {
      const args = base({ detection: detectionResult, nativeLanguages });
      expect(await canRecoverDominantLanguage(args)).toBe(false);
      expect(args.detectDetailed).not.toHaveBeenCalled();
    }
  });

  it('denies unchanged filtered samples and requires reliable, nonmixed target corroboration', async () => {
    const unchanged = base({
      text: 'Hello there.', nativeLanguages: [],
      detection: detection('en', { reliable: false, mixedLanguage: true }),
    });
    expect(await canRecoverDominantLanguage(unchanged)).toBe(false);
    const mixed = base({
      detection: detection('en', { reliable: false }), nativeLanguages: [],
      detectDetailed: vi.fn(async () => detection('en', { mixedLanguage: true })),
    });
    expect(await canRecoverDominantLanguage(mixed)).toBe(false);
    const wrong = base({
      detection: detection('en', { reliable: false }), nativeLanguages: [],
      detectDetailed: vi.fn(async () => detection('en-US')),
    });
    expect(await canRecoverDominantLanguage(wrong)).toBe(false);
  });

  it('reuses sanitized-equivalent primary evidence instead of invoking secondary detection', async () => {
    const original = sanitizeDetectionSample.getMockImplementation();
    sanitizeDetectionSample.mockReturnValue('same-sanitized-sample');
    try {
      const args = base({
        text: `${'ا'.repeat(40)} @@TI_SEG_sabc123_n1@@`,
        target: 'ar',
        detection: detection('ar'),
        nativeLanguages: [],
      });
      expect(await canRecoverDominantLanguage(args)).toBe(true);
      expect(args.detectDetailed).not.toHaveBeenCalled();
    } finally {
      sanitizeDetectionSample.mockImplementation(original);
    }
  });

  it('checks cancellation around awaited secondary detection', async () => {
    const calls = [];
    const args = base({
      detection: detection('en', { reliable: false }),
      checkCancellation: vi.fn(() => calls.push('check')),
      detectDetailed: vi.fn(async () => { calls.push('detect'); return detection(); }),
    });
    expect(await canRecoverDominantLanguage(args)).toBe(true);
    expect(calls).toEqual(['check', 'detect', 'check']);
  });
});
