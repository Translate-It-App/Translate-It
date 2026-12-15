// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockDetectLanguage, browserMock, mockShouldApplyRtl } = vi.hoisted(() => {
  const mDetect = vi.fn();
  return {
    mockDetectLanguage: mDetect,
    mockShouldApplyRtl: vi.fn(),
    browserMock: {
      runtime: {
        getBrowserInfo: () => ({}),
        getManifest: () => ({ version: '1.0.0' }),
        sendMessage: vi.fn(),
        onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
      },
      storage: {
        local: { get: vi.fn(), set: vi.fn(), remove: vi.fn(), clear: vi.fn() },
        sync: { get: vi.fn(), set: vi.fn(), remove: vi.fn() },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      },
      i18n: {
        getMessage: (key) => key,
        getUILanguage: () => 'en-US',
        detectLanguage: mDetect,
      },
    },
  };
});

vi.mock('webextension-polyfill', () => ({
  __esModule: true,
  default: browserMock,
}));

vi.mock('@/shared/utils/text/textAnalysis.js', () => ({
  shouldApplyRtl: mockShouldApplyRtl,
  ARABIC_SCRIPT_LANGUAGES: ['fa', 'ar', 'ur', 'ps', 'sd', 'ku', 'ckb', 'ug'],
  CHINESE_SCRIPT_LANGUAGES: ['zh-cn', 'zh-tw', 'lzh', 'yue'],
  DEVANAGARI_SCRIPT_LANGUAGES: ['hi', 'mr', 'ne'],
  isSingleWordOrShortPhrase: vi.fn(),
  applyElementDirection: vi.fn(),
  correctTextDirection: vi.fn(),
}));

vi.mock('@/shared/config/config.js', () => ({
  getLanguageDetectionPreferencesAsync: vi.fn(async () => ({
    'latin-script': 'none',
    'arabic-script': 'fa',
    'chinese-script': 'zh-cn',
    'devanagari-script': 'hi',
    targetLanguage: 'en',
  })),
}));

import {
  DETECTION_CONFIDENCE,
  DETECTION_PROVENANCE,
  getWritingScriptFamilies,
  LanguageDetectionService,
  isTrustedSourceDetection,
  sanitizeDetectionSample,
  SOURCE_V3_SEGMENT_MARKER_REGEX,
} from './LanguageDetectionService.js';
import * as textAnalysis from '@/shared/utils/text/textAnalysis.js';
import * as config from '@/shared/config/config.js';

// Canonical marker fixtures matching BlockGroupReconstructor.injectMarkers() output
// Format: @@TI_SEG_<entropy>_<sessionId>_n<number>@@ or @@TI_SEG_<sessionId>_n<number>@@
// sessionId: s + Math.random().toString(36).substr(2, 6) → 0-6 base36 chars (DomTranslatorAdapter.js:110)
//   Empty suffix possible when Math.random() === 0 (probability ~2^-53, no retry/validation guard)
// entropy: Math.random().toString(36).substr(2, 4) → 1-4 base36 chars, optional (DomTranslatorAdapter.js:111)
//   Empty entropy is skipped by truthiness check in BlockGroupReconstructor.js:45
// segment id: n + positive integer (pre-incremented from 0, first ID is n1) (DomTranslatorUtils.js:454-455)
const SESSION_ID = 'sabc123';
const ENTROPY = 'xy12';
const M1 = `@@TI_SEG_${SESSION_ID}_n1@@`;
const M2 = `@@TI_SEG_${ENTROPY}_${SESSION_ID}_n2@@`;
const HIGH_MARKER = `@@TI_SEG_${SESSION_ID}_n999@@`;

describe('LanguageDetectionService - Direction Logic', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('isRTL', () => {
    it('should identify RTL language codes', () => {
      expect(LanguageDetectionService.isRTL('fa')).toBe(true);
      expect(LanguageDetectionService.isRTL('ar')).toBe(true);
      expect(LanguageDetectionService.isRTL('he')).toBe(true);
    });

    it('should identify RTL language names', () => {
      expect(LanguageDetectionService.isRTL('Persian')).toBe(true);
      expect(LanguageDetectionService.isRTL('Arabic')).toBe(true);
    });

    it('should identify LTR language codes', () => {
      expect(LanguageDetectionService.isRTL('en')).toBe(false);
      expect(LanguageDetectionService.isRTL('ja')).toBe(false);
    });
  });

  describe('getDirection', () => {
    it('should prioritize explicit langCode', () => {
      expect(LanguageDetectionService.getDirection('Hello', 'fa')).toBe('rtl');
    });

    it('should fall back to content analysis if langCode is missing or auto', () => {
      vi.mocked(textAnalysis.shouldApplyRtl).mockReturnValue(true);
      expect(LanguageDetectionService.getDirection('سلام', 'auto')).toBe('rtl');

      vi.mocked(textAnalysis.shouldApplyRtl).mockReturnValue(false);
      expect(LanguageDetectionService.getDirection('Hello', null)).toBe('ltr');
    });

    it('should default to ltr if no info available', () => {
      expect(LanguageDetectionService.getDirection(null, null)).toBe('ltr');
    });
  });
});

describe('LanguageDetectionService - sanitizeDetectionSample', () => {
  it('A. should replace a single canonical V3 marker with a neutral space boundary', () => {
    const input = `Hello${M1}world`;
    expect(sanitizeDetectionSample(input)).toBe('Hello world');
  });

  it('B. should replace multiple canonical markers with single spaces', () => {
    const input = `A${M1}B${M2}C`;
    expect(sanitizeDetectionSample(input)).toBe('A B C');
  });

  it('C. should preserve existing whitespace when markers are present', () => {
    const input = `A  ${M1}   B`;
    // 2 original spaces + 1 marker-replaced space + 3 original spaces = 6 spaces
    expect(sanitizeDetectionSample(input)).toBe('A      B');
  });

  it('D. should leave paragraph structure unchanged when no markers', () => {
    const input = 'First paragraph.\n\nSecond paragraph.';
    expect(sanitizeDetectionSample(input)).toBe('First paragraph.\n\nSecond paragraph.');
  });

  it('E. should preserve tabs when no markers', () => {
    const input = 'A\t\tB';
    expect(sanitizeDetectionSample(input)).toBe('A\t\tB');
  });

  it('F. should preserve CRLF when no markers', () => {
    const input = 'A\r\n\r\nB';
    expect(sanitizeDetectionSample(input)).toBe('A\r\n\r\nB');
  });

  it('G. should preserve NBSP when no markers', () => {
    const input = 'A\u00A0B';
    expect(sanitizeDetectionSample(input)).toBe('A\u00A0B');
  });

  it('H. should replace marker with space but preserve surrounding newlines', () => {
    const input = `A\n${M1}\nB`;
    expect(sanitizeDetectionSample(input)).toBe('A\n \nB');
  });

  it('I. should leave ordinary user @@ text unchanged', () => {
    const input = 'email me at @@example@@ please';
    expect(sanitizeDetectionSample(input)).toBe('email me at @@example@@ please');
  });

  it('J. should leave malformed marker-like input unchanged', () => {
    const input = '@@TI_SEG_not-complete';
    expect(sanitizeDetectionSample(input)).toBe('@@TI_SEG_not-complete');
  });

  it('K. should return empty string for marker-only input', () => {
    expect(sanitizeDetectionSample(M1)).toBe('');
  });

  it('D-ext. should handle high counter numbers in canonical markers', () => {
    const input = `Hello${HIGH_MARKER}world`;
    expect(sanitizeDetectionSample(input)).toBe('Hello world');
  });

  it('E-ext. should preserve fake marker @@TI_SEG_xyz_123@@ (not canonical)', () => {
    const input = '@@TI_SEG_xyz_123@@';
    expect(sanitizeDetectionSample(input)).toBe('@@TI_SEG_xyz_123@@');
  });

  it('F-ext. should preserve fake marker @@TI_SEG_foo@@ (not canonical)', () => {
    const input = '@@TI_SEG_foo@@';
    expect(sanitizeDetectionSample(input)).toBe('@@TI_SEG_foo@@');
  });

  it('G-ext. should preserve empty fake marker @@TI_SEG_@@', () => {
    const input = '@@TI_SEG_@@';
    expect(sanitizeDetectionSample(input)).toBe('@@TI_SEG_@@');
  });

  it('H-ext. should preserve whitespace-corrupted markers on source side', () => {
    const input = `@@ TI_SEG _ ${SESSION_ID} _ n1 @@`;
    expect(sanitizeDetectionSample(input)).toBe(`@@ TI_SEG _ ${SESSION_ID} _ n1 @@`);
  });

  it('I-ext. should preserve wrong suffix markers (node1, not n1)', () => {
    const input = `@@TI_SEG_${SESSION_ID}_node1@@`;
    expect(sanitizeDetectionSample(input)).toBe(`@@TI_SEG_${SESSION_ID}_node1@@`);
  });

  it('J-ext. should preserve ordinary documentation text containing @@TI_SEG_@@', () => {
    const input = 'Docs: @@TI_SEG_xyz_123@@';
    expect(sanitizeDetectionSample(input)).toBe('Docs: @@TI_SEG_xyz_123@@');
  });

  it('K-ext. should return falsy input unchanged', () => {
    expect(sanitizeDetectionSample('')).toBe('');
    expect(sanitizeDetectionSample(null)).toBe(null);
    expect(sanitizeDetectionSample(undefined)).toBe(undefined);
  });

  it('L-ext. should not mutate the original input string', () => {
    const original = `Hello${M1}world`;
    const snapshot = original;
    sanitizeDetectionSample(original);
    expect(original).toBe(snapshot);
  });

  it('M-ext. should only strip valid V3 markers, not arbitrary @@ text', () => {
    const input = '@@not-a-segment-marker@@';
    expect(sanitizeDetectionSample(input)).toBe('@@not-a-segment-marker@@');
  });
});

describe('LanguageDetectionService - detect() V3 Sanitization Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should pass sanitized text (markers replaced with spaces) to browser.i18n.detectLanguage', async () => {
    const input = `Hello @ world this is a test of marker sanitization${M1}with markers${M2}in it`;
    const expectedSanitized = 'Hello @ world this is a test of marker sanitization with markers in it';

    mockDetectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'en', percentage: 100 }],
    });

    const result = await LanguageDetectionService.detect(input, { __auditCaller: 'test' });

    expect(mockDetectLanguage).toHaveBeenCalledTimes(1);
    expect(mockDetectLanguage).toHaveBeenCalledWith(expectedSanitized);
    expect(result).toBe('en');
  });

  it('should replace multiple markers and preserve surrounding whitespace in detect() path', async () => {
    const input = `Sentence A\n${M1}\nSentence B\n${M2}\nSentence C end padding text`;
    const expectedSanitized = 'Sentence A\n \nSentence B\n \nSentence C end padding text';

    mockDetectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'en', percentage: 95 }],
    });

    await LanguageDetectionService.detect(input, { __auditCaller: 'test' });

    expect(mockDetectLanguage).toHaveBeenCalledWith(expectedSanitized);
  });

  it('should pass text unchanged to browser.i18n.detectLanguage when no V3 markers', async () => {
    const input = 'This is a long enough English sentence without markers for testing detection path';

    mockDetectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'en', percentage: 100 }],
    });

    await LanguageDetectionService.detect(input, { __auditCaller: 'test' });

    expect(mockDetectLanguage).toHaveBeenCalledWith(input);
  });

  it('should not mutate the original text passed to detect()', async () => {
    const input = `Hello${M1}world this is long enough to trigger statistical detection path`;

    mockDetectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'en', percentage: 100 }],
    });

    const original = input;
    await LanguageDetectionService.detect(input, { __auditCaller: 'test' });
    expect(input).toBe(original);
  });

  it('should preserve ordinary @@ user text in detect() path (not stripped)', async () => {
    const input = `Note: @@important@@ in this${M1}long enough text for detection path testing`;

    mockDetectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'en', percentage: 100 }],
    });

    await LanguageDetectionService.detect(input, { __auditCaller: 'test' });

    const calledArg = mockDetectLanguage.mock.calls[0][0];
    expect(calledArg).toContain('@@important@@');
    expect(calledArg).not.toContain('@@TI_SEG_');
  });
});

describe('LanguageDetectionService - SOURCE_V3_SEGMENT_MARKER_REGEX', () => {
  // --- Positive cases (canonical producer output) ---

  it('should match canonical marker (sessionId only, no entropy)', () => {
    // Producer: @@TI_SEG_<sessionId>_<n\d>@@ (BlockGroupReconstructor.js:48)
    // sessionId = s[a-z0-9]{1,6} (DomTranslatorAdapter.js:110)
    expect(`@@TI_SEG_sabc123_n1@@`.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).not.toBeNull();
  });

  it('should match canonical marker (with entropy prefix)', () => {
    // Producer: @@TI_SEG_<entropy>_<sessionId>_<n\d>@@ (BlockGroupReconstructor.js:46)
    // entropy = [a-z0-9]{1,4} (DomTranslatorAdapter.js:111)
    expect(`@@TI_SEG_xy12_sabc123_n2@@`.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).not.toBeNull();
  });

  it('should match canonical marker with high node number (n999)', () => {
    expect(`@@TI_SEG_sabc123_n999@@`.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).not.toBeNull();
  });

  it('should match canonical marker with lowest node number (n1)', () => {
    // Counter is pre-incremented from 0: nodeCounter++; uid = `n${nodeCounter}`
    // (DomTranslatorUtils.js:454-455), so first ID is always n1, never n0
    expect(`@@TI_SEG_sabc123_n1@@`.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).not.toBeNull();
  });

  it('should match canonical marker with shortest valid sessionId (s + empty suffix edge case)', () => {
    // sessionId: `s${Math.random().toString(36).substr(2, 6)}` — suffix can be
    // 0-6 chars. When Math.random() === 0, suffix is empty: sessionId = 's'
    // (DomTranslatorAdapter.js:110, no retry/validation guard)
    expect(`@@TI_SEG_s_n1@@`.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).not.toBeNull();
  });

  // --- Negative cases (NOT generated by the producer) ---

  it('should NOT match literal ENTROPY in marker body', () => {
    // Uppercase E is impossible: Math.random().toString(36) only produces [a-z0-9]
    // (DomTranslatorAdapter.js:110-111)
    expect('@@TI_SEG_ENTROPY_sabc123_n2@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
  });

  it('should NOT match fake marker @@TI_SEG_xyz_123@@', () => {
    // No session ID prefix s, no n\d segment suffix
    expect('@@TI_SEG_xyz_123@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
  });

  it('should NOT match fake marker @@TI_SEG_foo@@', () => {
    // No session ID prefix s, no n\d segment suffix
    expect('@@TI_SEG_foo@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
  });

  it('should NOT match empty @@TI_SEG_@@', () => {
    // Empty body between SEG_ and @@ — no session ID or segment ID
    expect('@@TI_SEG_@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
  });

  it('should NOT match @@TI_SEG_____n1@@ (empty segment components)', () => {
    // Multiple underscores with no valid sessionId or segment ID
    expect('@@TI_SEG_____n1@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
  });

  it('should NOT match @@TI_SEG_hello_world_n1@@', () => {
    // hello is not a valid sessionId (must start with s)
    // world is not a valid entropy (no s-prefixed sessionId follows)
    expect('@@TI_SEG_hello_world_n1@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
  });

  it('should NOT match uppercase @@TI_SEG_sABC123_n1@@', () => {
    // Uppercase impossible: Math.random().toString(36) only produces [a-z0-9]
    expect('@@TI_SEG_sABC123_n1@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
  });

  it('should NOT match whitespace-corrupted @@ TI_SEG _ sabc123 _ n1 @@', () => {
    // Source markers never contain internal whitespace; produced via pure
    // string concatenation with no spaces (BlockGroupReconstructor.js:55)
    expect('@@ TI_SEG _ sabc123 _ n1 @@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
  });

  it('should NOT match wrong suffix @@TI_SEG_sabc123_node1@@', () => {
    // Producer always generates n\d+ for segment IDs, not arbitrary strings
    expect('@@TI_SEG_sabc123_node1@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
  });

  it('should NOT match ordinary @@example@@', () => {
    expect('@@example@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
  });

  it('should NOT match ordinary @@important@@', () => {
    expect('@@important@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
  });

  describe('Producer boundary cases', () => {
    // PRODUCIBLE (empty suffix from Math.random() === 0, probability ~2^-53)
    it('PRODUCIBLE: @@TI_SEG_s_n1@@ (Math.random() === 0 → empty sessionId suffix)', () => {
      // Producer: `s${Math.random().toString(36).substr(2, 6)}`
      // When Math.random() === 0: (0).toString(36) = '0', '0'.substr(2,6) = ''
      // So sessionId = 's', which IS a valid producer output (no retry/validation)
      expect('@@TI_SEG_s_n1@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).not.toBeNull();
    });

    it('PRODUCIBLE: @@TI_SEG_xy12_s_n1@@ (empty sessionId suffix with entropy)', () => {
      // Same empty-suffix edge case, but with entropy branch:
      // @@TI_SEG_<entropy>_<sessionId>_n<id>@@ with sessionId = 's'
      expect('@@TI_SEG_xy12_s_n1@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).not.toBeNull();
    });

    it('PRODUCIBLE: @@TI_SEG_sabc123_n1@@ (canonical common case)', () => {
      expect('@@TI_SEG_sabc123_n1@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).not.toBeNull();
    });

    it('PRODUCIBLE: @@TI_SEG_xy12_sabc123_n1@@ (canonical common case with entropy)', () => {
      expect('@@TI_SEG_xy12_sabc123_n1@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).not.toBeNull();
    });

    // IMPOSSIBLE (counter is pre-incremented from 0, first ID is n1)
    it('IMPOSSIBLE: @@TI_SEG_s_n0@@ (n0 impossible — counter pre-incremented)', () => {
      // nodeCounter starts at 0, then: nodeCounter++; uid = `n${nodeCounter}`
      // So first id is always n1 (DomTranslatorUtils.js:454-455)
      expect('@@TI_SEG_s_n0@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
    });

    it('IMPOSSIBLE: @@TI_SEG_xy12_s_n0@@ (same counter logic applies with entropy)', () => {
      expect('@@TI_SEG_xy12_s_n0@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
    });

    // IMPOSSIBLE (empty entropy is skipped, not rendered as empty component)
    it('IMPOSSIBLE: @@TI_SEG__s_n1@@ (double underscore — empty entropy skipped by truthiness check)', () => {
      // BlockGroupReconstructor.js:45: if (entropy && sessionId) picks entropy branch
      // If entropy === '', the else-if (sessionId only) branch runs instead.
      // So @@TI_SEG__s_n1@@ is never produced.
      expect('@@TI_SEG__s_n1@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
    });

    it('IMPOSSIBLE: @@TI_SEG__n1@@ (no sessionId, empty entropy — impossible)', () => {
      // Requires both entropy and sessionId to be empty; no path produces this form
      expect('@@TI_SEG__n1@@'.match(SOURCE_V3_SEGMENT_MARKER_REGEX)).toBeNull();
    });
  });
});

describe('LanguageDetectionService - detailed detection contract', () => {
  const longEnglishText = 'This is a sufficiently long English sample used to exercise statistical language detection safely.';

  beforeEach(() => {
    mockDetectLanguage.mockReset();
    mockShouldApplyRtl.mockReset();
    vi.mocked(config.getLanguageDetectionPreferencesAsync).mockClear();
    vi.mocked(config.getLanguageDetectionPreferencesAsync).mockResolvedValue({
      'latin-script': 'none',
      'arabic-script': 'fa',
      'chinese-script': 'zh-cn',
      'devanagari-script': 'hi',
      targetLanguage: 'en',
    });
  });

  it('returns reliable native metadata and preserves native percentage', async () => {
    mockDetectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'en', percentage: 92 }],
    });

    const result = await LanguageDetectionService.detectDetailed(longEnglishText);

    expect(result).toEqual({
      language: 'en',
      confidence: DETECTION_CONFIDENCE.HIGH,
      provenance: DETECTION_PROVENANCE.STATISTICAL,
      reliable: true,
      percentage: 92,
      mixedLanguage: false,
    });
  });

  it('keeps unreliable native candidates as low-confidence even at 100 percent', async () => {
    mockDetectLanguage.mockResolvedValue({
      isReliable: false,
      languages: [{ language: 'en', percentage: 60 }],
    });

    const result = await LanguageDetectionService.detectDetailed(longEnglishText);

    expect(result).toMatchObject({
      language: 'en',
      confidence: DETECTION_CONFIDENCE.LOW,
      provenance: DETECTION_PROVENANCE.STATISTICAL,
      reliable: false,
      percentage: 60,
    });
  });

  it('uses a compatible preference for unreliable Arabic-script detection as advisory metadata', async () => {
    mockDetectLanguage.mockResolvedValue({ isReliable: false, languages: [{ language: 'ar', percentage: 90 }] });
    await expect(LanguageDetectionService.detectDetailed('سلام')).resolves.toMatchObject({
      language: 'fa', confidence: 'low', provenance: 'user-language', reliable: false,
    });
  });

  it('does not promote a supported secondary candidate when primary is unsupported', async () => {
    mockDetectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'xx', percentage: 60 }, { language: 'en', percentage: 40 }],
    });
    await expect(LanguageDetectionService.detectDetailed(longEnglishText)).resolves.toMatchObject({ language: null });
  });

  it('records same-script native language distribution as mixed-content evidence, not confidence', async () => {
    mockDetectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'en', percentage: 60 }, { language: 'fr', percentage: 40 }],
    });
    await expect(LanguageDetectionService.detectDetailed(longEnglishText)).resolves.toMatchObject({
      language: 'en', confidence: 'high', mixedLanguage: true,
    });
  });

  it.each([
    'Latin text кириллица',
    'Latin text ኢትዮጵያ',
  ])('marks mixed-script native detections untrusted: %s', async (sample) => {
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'en', percentage: 100 }] });
    const result = await LanguageDetectionService.detectDetailed(sample);
    expect(result).toMatchObject({ language: 'en', mixedLanguage: true, reliable: true });
    expect(isTrustedSourceDetection(result)).toBe(false);
  });

  it('treats Han and Kana as one CJK family for mixed-content trust', async () => {
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'ja', percentage: 100 }] });
    const result = await LanguageDetectionService.detectDetailed('漢字ひらがなカタカナ');
    expect(result).toMatchObject({ language: 'ja', mixedLanguage: false, reliable: true });
    expect(isTrustedSourceDetection(result)).toBe(true);
  });

  it.each([
    ['Kannada', 'ನಮಸ್ಕಾರ', 'kannada'],
    ['Malayalam', 'മലയാളം', 'malayalam'],
    ['Gurmukhi', 'ਪੰਜਾਬੀ', 'gurmukhi'],
    ['Sinhala', 'සිංහල', 'sinhala'],
    ['Oriya', 'ଓଡ଼ିଆ', 'oriya'],
    ['Ethiopic', 'ኢትዮጵያ', 'ethiopic'],
    ['Khmer', 'ភាសាខ្មែរ', 'khmer'],
    ['Lao', 'ພາສາລາວ', 'lao'],
    ['Myanmar', 'မြန်မာ', 'myanmar'],
  ])('recognizes %s as its own writing-script family', (_name, sample, family) => {
    expect(getWritingScriptFamilies(sample)).toEqual(new Set([family]));
  });

  it.each([
    ['മലയാളം ಕನ್ನಡ', ['malayalam', 'kannada']],
    ['ਪੰਜਾਬੀ සිංහල', ['gurmukhi', 'sinhala']],
    ['ភាសាខ្មែរ ພາສາລາວ', ['khmer', 'lao']],
    ['မြန်မာ English', ['myanmar', 'latin']],
  ])('keeps distinct scripts separate in %s', (sample, families) => {
    expect(getWritingScriptFamilies(sample)).toEqual(new Set(families));
  });

  it('keeps genuinely unsupported scripts in the other family', () => {
    expect(getWritingScriptFamilies('ꦧꦱꦗꦮ')).toEqual(new Set(['other']));
  });

  it.each([
    ['af', 'Latin text'],
    ['ca', 'Latin text'],
    ['cs', 'Latin text'],
    ['da', 'Latin text'],
    ['et', 'Latin text'],
    ['fi', 'Latin text'],
    ['hr', 'Latin text'],
    ['hu', 'Latin text'],
    ['lt', 'Latin text'],
    ['lv', 'Latin text'],
    ['no', 'Latin text'],
    ['pl', 'Latin text'],
    ['sk', 'Latin text'],
    ['sl', 'Latin text'],
    ['sq', 'Latin text'],
    ['sv', 'Latin text'],
    ['vi', 'Latin text'],
    ['bn', 'বাংলা ভাষা'],
    ['kn', 'ಕನ್ನಡ ಭಾಷೆ'],
    ['ml', 'മലയാളം ഭാഷ'],
    ['or', 'ଓଡ଼ିଆ ଭାଷା'],
    ['si', 'සිංහල භාෂාව'],
    ['ta', 'தமிழ் மொழி'],
    ['te', 'తెలుగు భాష'],
    ['th', 'ภาษาไทย'],
  ])('accepts reliable native %s for compatible script text', async (language, sample) => {
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language, percentage: 100 }] });

    const result = await LanguageDetectionService.detectDetailed(sample);

    expect(result).toMatchObject({
      language,
      confidence: DETECTION_CONFIDENCE.HIGH,
      provenance: DETECTION_PROVENANCE.STATISTICAL,
      reliable: true,
      mixedLanguage: false,
    });
    expect(isTrustedSourceDetection(result)).toBe(true);
  });

  it.each([
    ['bn', 'مرحبا'],
    ['kn', 'مرحبا'],
    ['ml', 'مرحبا'],
    ['or', 'مرحبا'],
    ['si', 'مرحبا'],
    ['ta', 'مرحبا'],
    ['te', 'مرحبا'],
    ['th', 'مرحبا'],
  ])('rejects native %s for incompatible %s text and keeps only advisory fallback', async (language, sample) => {
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language, percentage: 100 }] });

    const result = await LanguageDetectionService.detectDetailed(sample);

    expect(result).toMatchObject({
      language: 'fa',
      confidence: DETECTION_CONFIDENCE.LOW,
      provenance: DETECTION_PROVENANCE.USER_LANGUAGE,
      reliable: false,
    });
    expect(isTrustedSourceDetection(result)).toBe(false);
  });

  it.each(['af', 'ca', 'cs', 'da', 'et', 'fi', 'hr', 'hu', 'lt', 'lv', 'no', 'pl', 'sk', 'sl', 'sq', 'sv', 'vi'])(
    'rejects reliable %s detection on Hebrew text without inventing a preference fallback',
    async (language) => {
      mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language, percentage: 100 }] });

      const result = await LanguageDetectionService.detectDetailed('עברית');

      expect(result).toMatchObject({
        language: null,
        confidence: DETECTION_CONFIDENCE.UNKNOWN,
        provenance: DETECTION_PROVENANCE.UNKNOWN,
      });
      expect(isTrustedSourceDetection(result)).toBe(false);
    },
  );

  it('uses only the existing advisory preference after rejecting an incompatible new mapping', async () => {
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'sv', percentage: 100 }] });

    const result = await LanguageDetectionService.detectDetailed('مرحبا');

    expect(result).toMatchObject({
      language: 'fa',
      confidence: DETECTION_CONFIDENCE.LOW,
      provenance: DETECTION_PROVENANCE.USER_LANGUAGE,
      reliable: false,
      mixedLanguage: false,
    });
    expect(isTrustedSourceDetection(result)).toBe(false);
  });

  it('does not make a newly mapped Latin language eligible as a preference', async () => {
    mockDetectLanguage.mockResolvedValue({ isReliable: false, languages: [] });
    vi.mocked(config.getLanguageDetectionPreferencesAsync).mockResolvedValue({ 'latin-script': 'sv' });

    await expect(LanguageDetectionService.detectDetailed('Latin text')).resolves.toMatchObject({
      language: null,
      confidence: DETECTION_CONFIDENCE.UNKNOWN,
      provenance: DETECTION_PROVENANCE.UNKNOWN,
    });
  });

  it.each(['az', 'be', 'fil', 'id', 'kk', 'ms', 'pa', 'ro', 'sw', 'tl', 'uz'])(
    'preserves unmapped cross-script native behavior for deferred language %s',
    async (language) => {
      mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language, percentage: 100 }] });

      await expect(LanguageDetectionService.detectDetailed('Latin text')).resolves.toMatchObject({
        language,
        confidence: DETECTION_CONFIDENCE.HIGH,
        reliable: true,
      });
    },
  );

  it('does not apply Latin preferences to other-only script text when a new Latin mapping is rejected', async () => {
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'sv', percentage: 100 }] });
    vi.mocked(config.getLanguageDetectionPreferencesAsync).mockResolvedValue({ 'latin-script': 'en' });

    const result = await LanguageDetectionService.detectDetailed('ꦧꦱꦗꦮ');

    expect(result).toMatchObject({
      language: null,
      confidence: DETECTION_CONFIDENCE.UNKNOWN,
      mixedLanguage: false,
    });
    expect(isTrustedSourceDetection(result)).toBe(false);
  });

  it('keeps native evidence mixed and untrusted when an other script is combined with mapped Latin text', async () => {
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'sv', percentage: 100 }] });

    const result = await LanguageDetectionService.detectDetailed('Latin ꦧꦱꦗꦮ');

    expect(result).toMatchObject({ language: 'sv', confidence: DETECTION_CONFIDENCE.HIGH, mixedLanguage: true });
    expect(isTrustedSourceDetection(result)).toBe(false);
  });

  it('continues to ignore Common and Inherited characters', () => {
    expect(getWritingScriptFamilies('— \u0301')).toEqual(new Set());
  });

  it('preserves unique and ambiguous Script_Extensions fallback', () => {
    expect(getWritingScriptFamilies('ˇ')).toEqual(new Set(['latin']));
    expect(getWritingScriptFamilies('ʼ')).toEqual(new Set());
  });

  it('does not trust reliable singleton Malayalam evidence for mixed Malayalam and Kannada text', async () => {
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'ml', percentage: 100 }] });

    const result = await LanguageDetectionService.detectDetailed('മലയാളം ಕನ್ನಡ');

    expect(result).toMatchObject({ language: 'ml', mixedLanguage: true, reliable: true });
    expect(isTrustedSourceDetection(result)).toBe(false);
    await expect(LanguageDetectionService.detect('മലയാളം ಕನ್ನಡ')).resolves.toBe('ml');
  });

  it('does not apply existing script preferences to newly recognized mixed-script text', async () => {
    mockDetectLanguage.mockResolvedValue({ isReliable: false, languages: [] });
    vi.mocked(config.getLanguageDetectionPreferencesAsync).mockResolvedValue({ 'latin-script': 'en' });

    await expect(LanguageDetectionService.detectDetailed('മലയാളം ಕನ್ನಡ')).resolves.toMatchObject({
      language: null,
      confidence: 'unknown',
      mixedLanguage: true,
    });
  });

  it('preserves reliable Malayalam detection for pure Malayalam text', async () => {
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'ml', percentage: 100 }] });

    const result = await LanguageDetectionService.detectDetailed('മലയാളം');

    expect(result).toMatchObject({ language: 'ml', mixedLanguage: false, reliable: true });
    expect(isTrustedSourceDetection(result)).toBe(true);
  });

  it('treats Hangul and Han as compatible Korean writing systems', async () => {
    const sample = '한글 漢字';
    expect(getWritingScriptFamilies(sample)).toEqual(new Set(['hangul', 'han']));
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'ko', percentage: 100 }] });

    const result = await LanguageDetectionService.detectDetailed(sample);

    expect(result).toMatchObject({ language: 'ko', mixedLanguage: false, reliable: true });
    expect(isTrustedSourceDetection(result)).toBe(true);
  });

  it('preserves mixed-script evidence for an unreliable Korean candidate', async () => {
    mockDetectLanguage.mockResolvedValue({ isReliable: false, languages: [{ language: 'ko', percentage: 60 }] });

    const result = await LanguageDetectionService.detectDetailed('한글 漢字');

    expect(result).toMatchObject({ language: 'ko', mixedLanguage: true, reliable: false });
    expect(isTrustedSourceDetection(result)).toBe(false);
  });

  it('keeps native Korean language distribution authoritative over compatible scripts', async () => {
    mockDetectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'ko', percentage: 60 }, { language: 'ja', percentage: 40 }],
    });

    const result = await LanguageDetectionService.detectDetailed('한글 漢字');

    expect(result).toMatchObject({ language: 'ko', mixedLanguage: true, reliable: true });
    expect(isTrustedSourceDetection(result)).toBe(false);
  });

  it.each(['한글 Latin', '한글 العربية'])(
    'keeps Korean mixed with an incompatible script as untrusted: %s',
    async (sample) => {
      mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'ko', percentage: 100 }] });
      const result = await LanguageDetectionService.detectDetailed(sample);
      expect(result).toMatchObject({ language: 'ko', mixedLanguage: true, reliable: true });
      expect(isTrustedSourceDetection(result)).toBe(false);
    },
  );

  it('classifies Japanese prolonged sound marks as CJK and keeps reliable Japanese un-mixed', async () => {
    const sample = 'コーヒーｰ漢字';
    expect(getWritingScriptFamilies(sample)).toEqual(new Set(['katakana', 'han']));

    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'ja', percentage: 100 }] });
    const result = await LanguageDetectionService.detectDetailed(sample);
    expect(result).toMatchObject({ language: 'ja', mixedLanguage: false, reliable: true });
    expect(isTrustedSourceDetection(result)).toBe(true);
  });

  it('keeps the Ukrainian apostrophe neutral without changing Cyrillic identity', async () => {
    const sample = 'пʼять';
    expect(getWritingScriptFamilies(sample)).toEqual(new Set(['cyrillic']));

    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'uk', percentage: 100 }] });
    const result = await LanguageDetectionService.detectDetailed(sample);
    expect(result).toMatchObject({ language: 'uk', mixedLanguage: false, reliable: true });
    expect(isTrustedSourceDetection(result)).toBe(true);
  });

  it('continues to mark Japanese mixed with Latin as untrusted', async () => {
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'ja', percentage: 100 }] });
    const result = await LanguageDetectionService.detectDetailed('日本語 and English');
    expect(result).toMatchObject({ language: 'ja', mixedLanguage: true, reliable: true });
    expect(isTrustedSourceDetection(result)).toBe(false);
  });

  it.each([
    ['Latin text against Arabic native result', 'Hello Latin text', 'ar'],
    ['Cyrillic text against English native result', 'Текст кириллицей', 'en'],
  ])('rejects incompatible script results: %s', async (_label, text, language) => {
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language, percentage: 100 }] });
    await expect(LanguageDetectionService.detectDetailed(text)).resolves.toMatchObject({ language: null });
  });

  it.each([
    ['sr', 'Latin Serbian text'],
    ['sr', 'Српски текст'],
    ['ku', 'Kurdî'],
    ['ku', 'کوردی'],
    ['ku', 'Kurdî کوردی'],
  ])('accepts legitimate writing scripts for %s: %s', async (language, sample) => {
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language, percentage: 100 }] });
    await expect(LanguageDetectionService.detectDetailed(sample)).resolves.toMatchObject({
      language,
      confidence: 'high',
      reliable: true,
    });
  });

  it('rejects only the incompatible native script while preserving valid advisory fallback', async () => {
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'sr', percentage: 100 }] });
    await expect(LanguageDetectionService.detectDetailed('العربية')).resolves.toMatchObject({
      language: 'fa',
      confidence: 'low',
      provenance: 'user-language',
    });
  });

  it('represents unsupported results as explicit unknown detection', async () => {
    mockDetectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'xx', percentage: 100 }],
    });

    const result = await LanguageDetectionService.detectDetailed(longEnglishText);

    expect(result).toEqual({
      language: null,
      confidence: DETECTION_CONFIDENCE.UNKNOWN,
      provenance: DETECTION_PROVENANCE.UNKNOWN,
      reliable: false,
      percentage: null,
      mixedLanguage: false,
    });
  });

  it('keeps detect() equal to the detailed language projection', async () => {
    const statisticalResult = {
      isReliable: true,
      languages: [{ language: 'en', percentage: 100 }],
    };
    mockDetectLanguage.mockResolvedValue(statisticalResult);

    const detailed = await LanguageDetectionService.detectDetailed(longEnglishText);
    const legacy = await LanguageDetectionService.detect(longEnglishText);

    expect(legacy).toBe(detailed.language);
  });

  it('performs one browser detection pass for the legacy method', async () => {
    mockDetectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language: 'en', percentage: 100 }],
    });

    await LanguageDetectionService.detect(longEnglishText);

    expect(mockDetectLanguage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['سلام', 'fa'],
    ['مرحبا', 'ar'],
    ['Bugün', 'tr'],
    ['کوردی', 'ku'],
  ])('uses native candidate for %s regardless of sample length', async (sample, language) => {
    mockDetectLanguage.mockResolvedValue({
      isReliable: true,
      languages: [{ language, percentage: 100 }],
    });
    await expect(LanguageDetectionService.detectDetailed(sample)).resolves.toMatchObject({
      language,
      confidence: DETECTION_CONFIDENCE.HIGH,
    });
  });

  it('skips invalid native codes and uses a compatible configured fallback only after native candidates', async () => {
    mockDetectLanguage.mockResolvedValue({ isReliable: false, languages: [{ language: 'xx', percentage: 100 }] });
    await expect(LanguageDetectionService.detectDetailed('سلام')).resolves.toMatchObject({
      language: 'fa',
      confidence: DETECTION_CONFIDENCE.LOW,
      provenance: DETECTION_PROVENANCE.USER_LANGUAGE,
    });
  });

  it('returns unknown when native detection fails or has no candidate and no compatible preference', async () => {
    mockDetectLanguage.mockRejectedValue(new Error('unavailable'));
    vi.mocked(config.getLanguageDetectionPreferencesAsync).mockResolvedValue({
      'latin-script': 'none', 'arabic-script': 'en', 'chinese-script': 'zh-cn', 'devanagari-script': 'hi',
    });
    await expect(LanguageDetectionService.detectDetailed('سلام')).resolves.toMatchObject({ language: null });
    mockDetectLanguage.mockResolvedValue({ isReliable: false, languages: [] });
    await expect(LanguageDetectionService.detectDetailed('')).resolves.toMatchObject({ language: null });
  });

  it.each([
    ['English and فارسی', { 'latin-script': 'en', 'arabic-script': 'fa' }],
    ['漢字 and Latin', { 'latin-script': 'en', 'chinese-script': 'zh-tw' }],
    ['हिन्दी and English', { 'latin-script': 'en', 'devanagari-script': 'hi' }],
    ['Latin text кириллица', { 'latin-script': 'en' }],
    ['Latin text ኢትዮጵያ', { 'latin-script': 'en' }],
  ])('does not apply a preference to mixed scripts: %s', async (sample, prefs) => {
    vi.mocked(config.getLanguageDetectionPreferencesAsync).mockResolvedValue(prefs);
    mockDetectLanguage.mockResolvedValue({ isReliable: false, languages: [] });
    await expect(LanguageDetectionService.detectDetailed(sample)).resolves.toMatchObject({
      language: null,
      confidence: DETECTION_CONFIDENCE.UNKNOWN,
      provenance: DETECTION_PROVENANCE.UNKNOWN,
    });
  });

  it.each([
    ['سلام', { 'arabic-script': 'en', 'latin-script': 'none' }],
    ['Hello there', { 'arabic-script': 'fa', 'latin-script': 'fa' }],
  ])('rejects a configured preference outside its script language list: %s', async (sample, prefs) => {
    vi.mocked(config.getLanguageDetectionPreferencesAsync).mockResolvedValue(prefs);
    mockDetectLanguage.mockResolvedValue({ isReliable: false, languages: [] });
    await expect(LanguageDetectionService.detectDetailed(sample)).resolves.toMatchObject({
      language: null,
      confidence: DETECTION_CONFIDENCE.UNKNOWN,
    });
  });

  it.each(['en', 'fr', 'es', 'de', 'it', 'pt', 'tr', 'nl'])(
    'preserves supported Latin preference %s as a low-confidence fallback',
    async (language) => {
      vi.mocked(config.getLanguageDetectionPreferencesAsync).mockResolvedValue({ 'latin-script': language });
      mockDetectLanguage.mockResolvedValue({ isReliable: false, languages: [] });
      await expect(LanguageDetectionService.detectDetailed('Latin text')).resolves.toMatchObject({
        language,
        confidence: DETECTION_CONFIDENCE.LOW,
        provenance: DETECTION_PROVENANCE.USER_LANGUAGE,
      });
    },
  );

  it('allows a configured Chinese preference for pure Han text, not mixed Han and Latin', async () => {
    vi.mocked(config.getLanguageDetectionPreferencesAsync).mockResolvedValue({ 'chinese-script': 'zh-tw' });
    mockDetectLanguage.mockResolvedValue({ isReliable: false, languages: [] });
    await expect(LanguageDetectionService.detectDetailed('漢字')).resolves.toMatchObject({
      language: 'zh-tw',
      confidence: DETECTION_CONFIDENCE.LOW,
    });
    await expect(LanguageDetectionService.detectDetailed('漢字 Latin')).resolves.toMatchObject({
      language: null,
      confidence: DETECTION_CONFIDENCE.UNKNOWN,
    });
  });

  it('tries native detection before loading preferences', async () => {
    mockDetectLanguage.mockResolvedValue({ isReliable: true, languages: [{ language: 'en', percentage: 20 }] });
    await expect(LanguageDetectionService.detectDetailed('Native result')).resolves.toMatchObject({ language: 'en' });
    expect(config.getLanguageDetectionPreferencesAsync).not.toHaveBeenCalled();
  });
});
