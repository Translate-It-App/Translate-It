const LETTER = /\p{L}/u;
const scripts = {
  fa: ['Arabic'], ar: ['Arabic'], ur: ['Arabic'], ru: ['Cyrillic'], uk: ['Cyrillic'], bg: ['Cyrillic'],
  hi: ['Devanagari'], 'zh-cn': ['Han'], ja: ['Han', 'Hiragana', 'Katakana'], ko: ['Hangul'],
  en: ['Latin'], fr: ['Latin'], de: ['Latin'], es: ['Latin'],
};
export function safetyStructure({ text, requestedTarget }) {
  const targetScripts = scripts[requestedTarget];
  if (!targetScripts) throw new Error(`Unknown target script: ${requestedTarget}`);
  const targetPatterns = targetScripts.map(script => new RegExp(`\\p{Script=${script}}`, 'u'));
  let letters = 0, targetLetters = 0, spans = 0, inForeignSpan = false;
  for (const character of text) {
    const letter = LETTER.test(character);
    const foreign = letter && !targetPatterns.some(pattern => pattern.test(character));
    if (letter) {
      letters++;
      if (!foreign) targetLetters++;
    }
    if (foreign && !inForeignSpan) spans++;
    inForeignSpan = foreign;
  }
  const share = letters ? targetLetters / letters : 0;
  const scriptRelation = !letters ? 'no letters' : !spans ? 'same-script'
    : share === 0 ? 'other-script-only' : 'mixed-script';
  const cjk = ['ja','ko','zh-cn'].includes(requestedTarget);
  const length = text.length;
  return {
    scriptRelation,
    lengthBand: length <= (cjk ? 55 : 75) ? 'short'
      : length <= (cjk ? 115 : 150) ? 'medium' : 'long',
  };
}
