import { describe, expect, it, vi } from 'vitest';
import { canRecoverDominantLanguage } from './dominantLanguageRecovery.js';

const reliable = (language, extras = {}) => ({ language, reliable: true, ...extras });
const base = (overrides = {}) => ({
  text: 'Hello there. 你好',
  target: 'en',
  detection: reliable('EN'),
  nativeLanguages: [{ language: 'en', percentage: 0 }, { language: 'fr', percentage: 0 }],
  primarySample: 'Hello there. 你好',
  detectDetailed: vi.fn(async () => reliable('en')),
  getPreferences: vi.fn(async () => ({})),
  checkCancellation: vi.fn(),
  ...overrides,
});

describe('canRecoverDominantLanguage', () => {
  it('uses a changed dominant-script secondary sample as corroboration', async () => {
    const args = base();
    expect(await canRecoverDominantLanguage(args)).toBe(true);
    expect(args.detectDetailed).toHaveBeenCalledWith('Hello there.  ');
  });

  it('does not fabricate a secondary result when filtering leaves input unchanged', async () => {
    const args = base({ text: 'Hello there.', detection: { language: 'en', reliable: false }, primarySample: 'Hello there.' });
    expect(await canRecoverDominantLanguage(args)).toBe(false);
    expect(args.detectDetailed).not.toHaveBeenCalled();
  });

  it('requires a lowercased raw target match, not a regional alias', async () => {
    const args = base({ detection: reliable('en-US') });
    expect(await canRecoverDominantLanguage(args)).toBe(false);
    expect(args.detectDetailed).not.toHaveBeenCalled();
  });

  it('rejects reliable mismatching secondary detection even when mixed, including no language', async () => {
    for (const result of [reliable('fr', { mixedLanguage: true }), reliable(null)]) {
      const args = base({ detectDetailed: vi.fn(async () => result) });
      expect(await canRecoverDominantLanguage(args)).toBe(false);
    }
  });

  it('checks structural share at the exact 75% boundary', async () => {
    expect(await canRecoverDominantLanguage(base({
      text: 'abc.你', primarySample: 'abc.你', detection: reliable('en'),
    }))).toBe(true);
    const below = base({
      text: 'ab.你好', primarySample: 'ab.你好', detection: reliable('en'),
    });
    expect(await canRecoverDominantLanguage(below)).toBe(false);
    expect(below.detectDetailed).not.toHaveBeenCalled();
  });

  it('uses only truthy segment languages, counts unreliable languages, and honors 50%/75% boundaries', async () => {
    const segment = (values) => base({
      text: 'Hello one. Hello two. Hello three. Hello four.',
      detection: reliable('en', { mixedLanguage: true }),
      detectDetailed: vi.fn(async (sample) => {
        const index = ['Hello one.', 'Hello two.', 'Hello three.', 'Hello four.'].indexOf(sample);
        return values[index];
      }),
    });
    const at75 = segment([
      { language: 'en', reliable: false }, { language: 'en', reliable: false },
      { language: 'en', reliable: false }, { language: 'fr', reliable: true },
    ]);
    expect(await canRecoverDominantLanguage(at75)).toBe(true);
    const at50 = segment([
      { language: 'en', reliable: false }, { language: 'fr', reliable: false },
      { language: null, reliable: false }, {},
    ]);
    expect(await canRecoverDominantLanguage(at50)).toBe(false);
    const missingExcluded = segment([
      { language: 'en', reliable: false }, { language: 'en', reliable: false }, {}, { language: null },
    ]);
    expect(await canRecoverDominantLanguage(missingExcluded)).toBe(true);
    const below50 = segment([
      { language: 'en', reliable: false }, { language: 'fr', reliable: false },
      { language: 'fr', reliable: false }, {},
    ]);
    expect(await canRecoverDominantLanguage(below50)).toBe(false);
  });

  it('stops long distinct segment lists when either decision is already bounded', async () => {
    const text = Array.from({ length: 400 }, (_, index) => `Hello word${index}.`).join(' ');
    const target = base({
      text,
      primarySample: text,
      detection: reliable('en', { mixedLanguage: true }),
    });
    expect(await canRecoverDominantLanguage(target)).toBe(true);
    expect(target.detectDetailed).toHaveBeenCalledTimes(300);

    const contradiction = base({
      text,
      primarySample: text,
      detection: reliable('en', { mixedLanguage: true }),
      detectDetailed: vi.fn(async () => reliable('fr')),
      getPreferences: vi.fn(async () => ({ 'latin-script': 'en' })),
    });
    expect(await canRecoverDominantLanguage(contradiction)).toBe(false);
    expect(contradiction.detectDetailed).toHaveBeenCalledTimes(201);
    expect(contradiction.getPreferences).toHaveBeenCalledTimes(1);

    const withoutPreference = base({
      text,
      primarySample: text,
      detection: reliable('en', { mixedLanguage: true }),
      detectDetailed: vi.fn(async () => reliable('fr')),
    });
    expect(await canRecoverDominantLanguage(withoutPreference)).toBe(false);
    expect(withoutPreference.detectDetailed).toHaveBeenCalledTimes(101);
  });

  it('checks every segment when the vote bounds remain undecided', async () => {
    const text = 'Hello one. Hello two. Hello three.';
    const args = base({
      text,
      primarySample: text,
      detection: reliable('en', { mixedLanguage: true }),
      detectDetailed: vi.fn(async () => ({})),
      getPreferences: vi.fn(async () => ({ 'latin-script': 'en' })),
    });
    expect(await canRecoverDominantLanguage(args)).toBe(true);
    expect(args.detectDetailed).toHaveBeenCalledTimes(3);
  });

  it('does not count unknown segment legs toward the two-vote support minimum', async () => {
    const args = base({
      text: 'Hello one. Hello two. Hello three.',
      detection: { language: 'en', reliable: false, mixedLanguage: true },
      detectDetailed: vi.fn(async (sample) =>
        sample === 'Hello one.' ? { language: 'en', reliable: false } : {}),
    });
    expect(await canRecoverDominantLanguage(args)).toBe(false);
  });

  it('uses raw case-insensitive target shares and distinguishes native case variants for mixed evidence', async () => {
    const conflict = base({
      nativeLanguages: [{ language: 'EN', percentage: '1' }, { language: 'fr', percentage: 2 }],
    });
    expect(await canRecoverDominantLanguage(conflict)).toBe(false);
    const zeroRows = base({ nativeLanguages: [{ language: 'en', percentage: 0 }, { language: 'fr', percentage: 0 }] });
    expect(await canRecoverDominantLanguage(zeroRows)).toBe(true);
    const unknownWeight = base({
      detection: { language: 'en', reliable: true, mixedLanguage: true },
      nativeLanguages: [{ language: 'en', percentage: 1 }, { percentage: 2 }],
    });
    expect(await canRecoverDominantLanguage(unknownWeight)).toBe(false);
    const caseDistinct = base({
      text: 'Hello there.', primarySample: 'Hello there.',
      nativeLanguages: [{ language: 'en', percentage: 0 }, { language: 'EN', percentage: 0 }],
      detection: { language: 'en', reliable: false },
      getPreferences: vi.fn(async () => ({ 'latin-script': 'en' })),
    });
    expect(await canRecoverDominantLanguage(caseDistinct)).toBe(true);
  });

  it('preserves quotation and punctuation in the secondary sample', async () => {
    const args = base({ text: '“Hello there, 你好!”' });
    await canRecoverDominantLanguage(args);
    expect(args.detectDetailed).toHaveBeenCalledWith('“Hello there,  !”');
  });

  it('compares raw cache keys case-sensitively and reuses sanitized byte-identical samples', async () => {
    const args = base({
      text: 'Hello there.',
      primarySample: 'hello there.',
      detection: { language: 'en', reliable: false },
      detectDetailed: vi.fn(async () => ({ language: 'en', reliable: false })),
      getPreferences: vi.fn(async () => ({ 'latin-script': 'en' })),
    });
    expect(await canRecoverDominantLanguage(args)).toBe(true);
    expect(args.detectDetailed).toHaveBeenCalledWith('Hello there.');
    const equivalent = base({
      text: 'Hello there.',
      primarySample: 'Hello there.',
      detection: { language: 'en', reliable: false },
      getPreferences: vi.fn(async () => ({ 'latin-script': 'en' })),
    });
    expect(await canRecoverDominantLanguage(equivalent)).toBe(true);
    expect(equivalent.detectDetailed).not.toHaveBeenCalled();
  });

  it('checks cancellation before and after awaited detections and after preferences', async () => {
    const calls = [];
    const args = base({
      checkCancellation: vi.fn(() => calls.push('check')),
      detectDetailed: vi.fn(async () => { calls.push('detect'); return reliable('en'); }),
      getPreferences: vi.fn(async () => { calls.push('preferences'); return {}; }),
    });
    await canRecoverDominantLanguage(args);
    expect(calls).toEqual(['check', 'detect', 'check', 'check']);
  });

  it('checks cancellation after awaiting preferences', async () => {
    const calls = [];
    const args = base({
      text: 'Hello there.',
      detection: { language: 'en', reliable: false, mixedLanguage: true },
      getPreferences: vi.fn(async () => { calls.push('preferences'); return { 'latin-script': 'en' }; }),
      checkCancellation: vi.fn(() => calls.push('check')),
    });
    expect(await canRecoverDominantLanguage(args)).toBe(true);
    expect(calls).toEqual(['check', 'preferences', 'check', 'check', 'check']);
  });

  it('rethrows preference failures only when the final decision needs them', async () => {
    const failure = 0;
    const needed = base({
      text: 'Hello there. Bye now.',
      primarySample: 'Hello there Bye now',
      detection: { language: 'en', reliable: false, mixedLanguage: true },
      detectDetailed: vi.fn(async () => ({})),
      getPreferences: vi.fn(async () => { throw failure; }),
    });
    await expect(canRecoverDominantLanguage(needed)).rejects.toBe(failure);

    const laterSupport = base({
      text: 'Hello one. Hello two. Hello three.',
      primarySample: 'Hello one. Hello two. Hello three',
      detection: { language: 'en', reliable: false, mixedLanguage: true },
      detectDetailed: vi.fn(async () => ({ language: 'en', reliable: false })),
      getPreferences: vi.fn(async () => { throw new Error('unused preference failure'); }),
    });
    expect(await canRecoverDominantLanguage(laterSupport)).toBe(true);
  });

  it('propagates cancellation raised while a segment detection is pending', async () => {
    let cancelled = false;
    const args = base({
      text: 'Hello there. Bye now.',
      primarySample: 'Hello there Bye now',
      detection: { language: 'en', reliable: false, mixedLanguage: true },
      checkCancellation: vi.fn(() => {
        if (cancelled) throw new Error('cancelled');
      }),
      detectDetailed: vi.fn(async () => {
        cancelled = true;
        return reliable('en');
      }),
    });
    await expect(canRecoverDominantLanguage(args)).rejects.toThrow('cancelled');
  });

  it('rejects structural and native conflicts before invoking secondary or segment detectors', async () => {
    const args = base({
      text: 'ab.你好',
      nativeLanguages: [{ language: 'en', percentage: 0 }, { language: 'fr', percentage: 100 }],
    });
    expect(await canRecoverDominantLanguage(args)).toBe(false);
    expect(args.detectDetailed).not.toHaveBeenCalled();
  });

  it('does not apply Han preference to Japanese multi-script targets', async () => {
    const args = base({
      text: 'こんにちは',
      target: 'ja',
      detection: { language: 'ja', reliable: false, mixedLanguage: true },
      nativeLanguages: [],
      primarySample: 'こんにちは',
      getPreferences: vi.fn(async () => ({ 'chinese-script': 'ja' })),
    });
    expect(await canRecoverDominantLanguage(args)).toBe(false);
    expect(args.getPreferences).not.toHaveBeenCalled();
  });

  it('skips preference lookup when detector support already succeeds', async () => {
    const args = base({
      getPreferences: vi.fn(async () => ({})),
    });
    expect(await canRecoverDominantLanguage(args)).toBe(true);
    expect(args.getPreferences).not.toHaveBeenCalled();
  });
});
