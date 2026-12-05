// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { detectLanguage } = vi.hoisted(() => ({ detectLanguage: vi.fn() }));

vi.mock('webextension-polyfill', () => ({
  __esModule: true,
  default: { i18n: { detectLanguage, getUILanguage: () => 'en-US' } },
}));

vi.mock('@/shared/config/config.js', () => ({
  getLanguageDetectionPreferencesAsync: vi.fn(async () => ({
    'latin-script': 'none', 'arabic-script': 'fa', 'chinese-script': 'zh-cn', 'devanagari-script': 'hi', targetLanguage: 'en',
  })),
}));

import { DETECTION_PROVENANCE, DETECTION_CONFIDENCE, LanguageDetectionService } from './LanguageDetectionService.js';

describe('LanguageDetectionService native code normalization', () => {
  beforeEach(() => detectLanguage.mockReset());

  it.each([
    ['zh', 'zh-cn', '漢字'], ['zh-CN', 'zh-cn', '漢字'], ['zh-TW', 'zh-tw', '漢字'], ['zh-Hans-CN', 'zh-cn', '漢字'],
    ['zh-Hant-TW', 'zh-tw', '漢字'], ['iw', 'he', 'עברית'], ['nb', 'no', 'norsk'],
  ])('normalizes supported native code %s', async (nativeCode, canonical, sample) => {
    detectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: nativeCode, percentage: 100 }] });
    await expect(LanguageDetectionService.detectDetailed(sample)).resolves.toMatchObject({
      language: canonical, confidence: DETECTION_CONFIDENCE.HIGH, provenance: DETECTION_PROVENANCE.STATISTICAL,
    });
  });

  it('rejects a native result with a clearly incompatible text script', async () => {
    detectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'zh-TW', percentage: 96 }] });
    await expect(LanguageDetectionService.detectDetailed('This text is Latin only.')).resolves.toMatchObject({ language: null });
  });

  it('retains an unreliable native candidate as low confidence regardless of percentage', async () => {
    detectLanguage.mockResolvedValue({ isReliable: false, languages: [{ language: 'zh-TW', percentage: 100 }] });
    await expect(LanguageDetectionService.detectDetailed('中日和平')).resolves.toMatchObject({
      language: 'zh-cn', confidence: DETECTION_CONFIDENCE.LOW, provenance: DETECTION_PROVENANCE.USER_LANGUAGE, reliable: false,
    });
  });
});
