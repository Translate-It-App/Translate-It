import { describe, expect, it, vi } from 'vitest';
import { sanitizeDetectionSample } from '@/shared/services/LanguageDetectionService.js';
import { canRecoverDominantLanguage } from './dominantLanguageRecovery.js';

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

  it('keeps Japanese prolonged sound marks outside the recovery target scripts', async () => {
    const args = base({
      text: '漢漢漢ーa',
      target: 'ja',
      detection: detection('ja', { reliable: false }),
      nativeLanguages: [],
      detectDetailed: vi.fn(async () => detection('ja')),
    });
    expect(await canRecoverDominantLanguage(args)).toBe(true);
    expect(args.detectDetailed).toHaveBeenCalledWith('漢漢漢 ');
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

  it('matches canonical language aliases in primary detection and distributions', async () => {
    for (const [target, detected, nativeLanguage, text] of [
      ['zh-cn', 'zh', 'zh', '这是一个中文混合测试输入。 Hi.'],
      ['zh-cn', 'zh-Hans', 'zh-cn', '这是一个中文混合测试输入。 Hi.'],
      ['zh-tw', 'zh-Hant', 'zh-tw', '这是一个中文混合测试输入。 Hi.'],
      ['he', 'iw', 'iw', 'שלוםשלום abc'],
      ['no', 'nb', 'nb', 'norskland norsk русский'],
    ]) {
      expect(await canRecoverDominantLanguage(base({
        text,
        target,
        detection: detection(detected),
        nativeLanguages: [{ language: nativeLanguage, percentage: 100 }],
      })), `${target} / ${detected} / ${nativeLanguage}`).toBe(true);
    }
  });

  it.each(['zh-cn', 'zh-Hans'])(
    'matches canonical primary/distribution with aliased target and %s secondary detection',
    async (secondaryLanguage) => {
      const args = base({
        text: '这是一个中文混合测试输入。 Hi.',
        target: 'zh-Hans',
        detection: detection('zh-cn', { reliable: false }),
        nativeLanguages: [
          { language: 'zh-cn', percentage: 30 },
          { language: 'zh', percentage: 30 },
          { language: 'es', percentage: 40 },
        ],
        detectDetailed: vi.fn(async () => detection(secondaryLanguage)),
      });
      expect(await canRecoverDominantLanguage(args)).toBe(true);
      expect(args.detectDetailed).toHaveBeenCalledTimes(1);
    },
  );

  it('does not treat aliases of the target as mixed distribution evidence', async () => {
    const args = base({
      text: '这是一个中文混合测试输入。',
      target: 'zh-cn',
      detection: detection('zh'),
      nativeLanguages: [{ language: 'zh-cn', percentage: 60 }, { language: 'zh-Hans', percentage: 40 }],
    });
    expect(await canRecoverDominantLanguage(args)).toBe(false);
  });

  it('keeps unknown positive weight in the denominator and permits exactly 50% target weight', async () => {
    const rejected = base({
      text: '这是一个中文混合测试输入。 Hi.',
      target: 'zh-cn',
      detection: detection('zh'),
      nativeLanguages: [
        { language: 'zh-cn', percentage: 40 },
        { language: 'es', percentage: 10 },
        { language: null, percentage: 50 },
      ],
    });
    expect(await canRecoverDominantLanguage(rejected)).toBe(false);
    expect(rejected.detectDetailed).not.toHaveBeenCalled();

    const boundary = base({
      text: '这是一个中文混合测试输入。 Hi.',
      target: 'zh-cn',
      detection: detection('zh'),
      nativeLanguages: [{ language: 'zh', percentage: 50 }, { language: 'es', percentage: 50 }],
    });
    expect(await canRecoverDominantLanguage(boundary)).toBe(true);

    const justBelow = base({
      text: '这是一个中文混合测试输入。 Hi.',
      target: 'zh-cn',
      detection: detection('zh'),
      nativeLanguages: [{ language: 'zh', percentage: 49 }, { language: 'es', percentage: 51 }],
    });
    expect(await canRecoverDominantLanguage(justBelow)).toBe(false);
    expect(justBelow.detectDetailed).not.toHaveBeenCalled();
  });

  it('keeps unrelated language identities distinct and safely ignores malformed rows', async () => {
    for (const [target, matching, distinct, text] of [
      ['tl', 'tl', 'fil', 'Hello there, friend. 中文'],
      ['zh-Hans', 'zh-Hans', 'zh-Hant', '这是一个中文混合测试输入。 Hi.'],
    ]) {
      const common = {
        text,
        target,
        nativeLanguages: [{ language: matching, percentage: 100 }],
      };
      expect(await canRecoverDominantLanguage(base({
        ...common,
        detection: detection(matching),
      }))).toBe(true);
      expect(await canRecoverDominantLanguage(base({
        ...common,
        detection: detection(distinct),
      }))).toBe(false);
    }
    const malformed = base({
      text: 'Hello there. 你好',
      detection: detection('en', { reliable: false }),
      nativeLanguages: [
        { language: 'en', percentage: 60 },
        { language: undefined, percentage: 20 },
        { language: 'fr', percentage: 'invalid' },
        null,
      ],
    });
    expect(await canRecoverDominantLanguage(malformed)).toBe(true);
  });

  it('does not fold English regional identities', async () => {
    expect(await canRecoverDominantLanguage(base({
      detection: detection('en-US'),
    }))).toBe(false);
    expect(await canRecoverDominantLanguage(base({
      detection: detection('en'),
      nativeLanguages: [{ language: 'en', percentage: 49 }, { language: 'en-US', percentage: 51 }],
    }))).toBe(false);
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

  it('detects distinct sanitized samples for Arabic text plus a V3 marker', async () => {
    // With the current filter, a changed sample cannot sanitize back to its primary:
    // foreign marker letters break the canonical marker, while outside deletions remain.
    const text = `${'ا'.repeat(40)} @@TI_SEG_sabc123_n1@@`;
    const primarySample = sanitizeDetectionSample(text);
    let secondarySample;
    const detectDetailed = vi.fn(async (sample) => {
      secondarySample = sample;
      return detection('ar');
    });
    const args = base({
      text,
      target: 'ar',
      detection: detection('ar'),
      nativeLanguages: [],
      detectDetailed,
    });

    expect(await canRecoverDominantLanguage(args)).toBe(true);
    expect(primarySample).toBe('ا'.repeat(40));
    expect(secondarySample).not.toBe(text);
    expect(sanitizeDetectionSample(secondarySample)).toBe(`${'ا'.repeat(40)} @@ _ _ 123_ 1@@`);
    expect(sanitizeDetectionSample(secondarySample)).not.toBe(primarySample);
    expect(detectDetailed).toHaveBeenCalledWith(secondarySample);
    expect(args.detectDetailed).toHaveBeenCalledTimes(1);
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
