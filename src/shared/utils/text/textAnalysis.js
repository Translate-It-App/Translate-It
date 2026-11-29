/**
 * Shared Text Analysis Utilities
 * Common text processing functions used across multiple features
 */

/**
 * Check if text is a single word or short phrase
 * @param {string} text - Text to check
 * @returns {boolean} True if text is single word or short phrase
 */
export function isSingleWordOrShortPhrase(text) {
  if (!text || typeof text !== 'string') {
    return false;
  }
  const trimmedText = text.trim();
  if (trimmedText.length === 0) {
    return false;
  }

  // Define thresholds
  const MAX_WORDS = 3;
  const MAX_CHARS = 30;

  const words = trimmedText.split(/\s+/); // Split by one or more whitespace characters

  return words.length <= MAX_WORDS && trimmedText.length <= MAX_CHARS;
}

export const ARABIC_SCRIPT_LANGUAGES = ['fa', 'ar', 'ur', 'ps', 'sd', 'ku', 'ckb', 'ug'];
export const CHINESE_SCRIPT_LANGUAGES = ['zh-cn', 'zh-tw', 'lzh', 'yue'];
export const DEVANAGARI_SCRIPT_LANGUAGES = ['hi', 'mr', 'ne'];

/**
 * Checks if a character code belongs to an RTL strong directional category.
 * Includes: Hebrew, Arabic, Syriac, Thaana, NKo, etc.
 * @param {number} code - Unicode character code
 * @returns {boolean}
 */
export function isRTLStrongCharacter(code) {
  return (
    (code >= 0x0590 && code <= 0x05FF) ||  // Hebrew
    (code >= 0x0600 && code <= 0x06FF) ||  // Arabic
    (code >= 0x0700 && code <= 0x074F) ||  // Syriac
    (code >= 0x0750 && code <= 0x077F) ||  // Arabic Supplement
    (code >= 0x0780 && code <= 0x07BF) ||  // Thaana
    (code >= 0x07C0 && code <= 0x07FF) ||  // NKo
    (code >= 0x08A0 && code <= 0x08FF) ||  // Arabic Extended
    (code >= 0xFB1D && code <= 0xFB4F) ||  // Hebrew Presentation Forms
    (code >= 0xFB50 && code <= 0xFDFF) ||  // Arabic Presentation Forms
    (code >= 0xFE70 && code <= 0xFEFF) ||  // Arabic Presentation Forms-B
    (code === 0x200F)                      // Right-to-Left Mark
  );
}

/**
 * Checks if a character code belongs to an LTR strong directional category.
 * Includes: Latin, Greek, Cyrillic, etc.
 * @param {number} code - Unicode character code
 * @param {boolean} includeUnicodeLetters - Also recognize Han, Hiragana, Katakana, and Devanagari letters
 * @returns {boolean}
 */
export function isLTRStrongCharacter(code, includeUnicodeLetters = false) {
  if (isRTLStrongCharacter(code)) return false;

  const isKnownLTR = (
    (code >= 0x0041 && code <= 0x005A) ||  // Basic Latin uppercase
    (code >= 0x0061 && code <= 0x007A) ||  // Basic Latin lowercase
    (code >= 0x00C0 && code <= 0x00D6) ||  // Latin-1 Supplement letters
    (code >= 0x00D8 && code <= 0x00F6) ||  // Latin-1 Supplement letters
    (code >= 0x00F8 && code <= 0x00FF) ||  // Latin-1 Supplement letters
    (code >= 0x0100 && code <= 0x017F) ||  // Latin Extended-A
    (code >= 0x0180 && code <= 0x024F) ||  // Latin Extended-B
    (code >= 0x0250 && code <= 0x02AF) ||  // IPA Extensions
    (code >= 0x0370 && code <= 0x03FF) ||  // Greek and Coptic
    (code >= 0x0400 && code <= 0x04FF) ||  // Cyrillic
    (code >= 0x0500 && code <= 0x052F) ||  // Cyrillic Supplement
    (code >= 0x1E00 && code <= 0x1EFF) ||  // Latin Extended Additional
    (code === 0x200E)                      // Left-to-Right Mark
  );

  if (isKnownLTR || !includeUnicodeLetters) return isKnownLTR;

  const character = String.fromCodePoint(code);
  return /\p{L}/u.test(character) && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Devanagari}]/u.test(character);
}

/**
 * Check if RTL (Right-to-Left) should be applied to text based on content.
 * Uses a majority-voting algorithm with strong directional character detection.
 * @param {string} text - Text to check
 * @param {number} rtlThreshold - RTL ratio must be strictly greater than this value
 * @param {boolean} includeUnicodeLetters - Count Han, Hiragana, Katakana, and Devanagari letters as LTR strong
 * @returns {boolean} True if RTL should be applied
 */
export const shouldApplyRtl = (text, rtlThreshold = 0.4, includeUnicodeLetters = false) => {
  if (!text || typeof text !== 'string') return false;
  const trimmedText = text.trim();
  if (trimmedText.length === 0) return false;

  let rtlStrongCount = 0;
  let ltrStrongCount = 0;

  for (let i = 0; i < trimmedText.length; i++) {
    const code = trimmedText.codePointAt(i);
    if (code > 0xFFFF) i++; // Handle surrogate pairs

    if (isRTLStrongCharacter(code)) rtlStrongCount++;
    else if (isLTRStrongCharacter(code, includeUnicodeLetters)) ltrStrongCount++;
  }

  // If no strong characters found, default to LTR
  if (rtlStrongCount === 0 && ltrStrongCount === 0) return false;

  // The default threshold preserves the existing RTL bias for mixed strings.
  return (rtlStrongCount / (rtlStrongCount + ltrStrongCount)) > rtlThreshold;
};

/**
 * Apply text direction to an element
 * @param {HTMLElement} element - Target element
 * @param {boolean} rtl_direction - Whether to apply RTL direction
 */
export const applyElementDirection = (element, rtl_direction = false) => {
  if (!element || !element.style) return;

  element.style.direction = rtl_direction ? "rtl" : "ltr";
  element.style.textAlign = rtl_direction ? "right" : "left";
};

/**
 * Correct text direction of an element based on content
 * @param {HTMLElement} element - Target element
 * @param {string} text - Text content to check
 */
export const correctTextDirection = (element, text) => {
  if (!element) return;

  const isRtl = shouldApplyRtl(text);
  applyElementDirection(element, isRtl);
};
