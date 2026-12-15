export const UNICODE_SCRIPT_DEFINITIONS = [
  ['Arabic', 'arabic'],
  ['Han', 'han'],
  ['Hiragana', 'hiragana'],
  ['Katakana', 'katakana'],
  ['Hangul', 'hangul'],
  ['Devanagari', 'devanagari'],
  ['Latin', 'latin'],
  ['Cyrillic', 'cyrillic'],
  ['Hebrew', 'hebrew'],
  ['Greek', 'greek'],
  ['Bengali', 'bengali'],
  ['Kannada', 'kannada'],
  ['Malayalam', 'malayalam'],
  ['Gurmukhi', 'gurmukhi'],
  ['Sinhala', 'sinhala'],
  ['Oriya', 'oriya'],
  ['Ethiopic', 'ethiopic'],
  ['Khmer', 'khmer'],
  ['Lao', 'lao'],
  ['Myanmar', 'myanmar'],
  ['Thai', 'thai'],
  ['Tamil', 'tamil'],
  ['Telugu', 'telugu'],
  ['Armenian', 'armenian'],
  ['Georgian', 'georgian'],
].map(([script, family]) => ({
  script,
  family,
  pattern: new RegExp(`\\p{Script=${script}}`, 'u'),
}));

export const classifyUnicodeScript = (character) => UNICODE_SCRIPT_DEFINITIONS
  .find(({ pattern }) => pattern.test(character))?.script ?? 'Other';
