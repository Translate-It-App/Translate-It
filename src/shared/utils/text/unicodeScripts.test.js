import { describe, expect, it } from 'vitest';
import { classifyUnicodeScript, UNICODE_SCRIPT_DEFINITIONS } from './unicodeScripts.js';

describe('unicodeScripts', () => {
  it('classifies all supported scripts and preserves the existing definition count', () => {
    expect(UNICODE_SCRIPT_DEFINITIONS).toHaveLength(25);
    for (const [character, script] of [
      ['ا', 'Arabic'], ['漢', 'Han'], ['あ', 'Hiragana'], ['ア', 'Katakana'],
      ['한', 'Hangul'], ['न', 'Devanagari'], ['a', 'Latin'], ['я', 'Cyrillic'],
      ['א', 'Hebrew'], ['α', 'Greek'], ['ব', 'Bengali'], ['ಕ', 'Kannada'],
      ['മ', 'Malayalam'], ['ਪ', 'Gurmukhi'], ['ස', 'Sinhala'], ['ଓ', 'Oriya'],
      ['ኢ', 'Ethiopic'], ['ខ', 'Khmer'], ['ລ', 'Lao'], ['မ', 'Myanmar'],
      ['ไ', 'Thai'], ['த', 'Tamil'], ['త', 'Telugu'], ['հ', 'Armenian'],
      ['ა', 'Georgian'],
    ]) {
      expect(classifyUnicodeScript(character)).toBe(script);
    }
  });

  it('leaves unsupported, Common, and Inherited characters unknown', () => {
    expect(classifyUnicodeScript('ꦧ')).toBe('Other');
    expect(classifyUnicodeScript('ー')).toBe('Other');
    expect(classifyUnicodeScript('\u0301')).toBe('Other');
  });
});
