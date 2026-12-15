import { sanitizeDetectionSample } from '@/shared/services/LanguageDetectionService.js';
import { getCanonicalCode } from '@/shared/config/languageConstants.js';

const LETTER = /\p{L}/u;
const SCRIPT_PATTERNS = [
  'Latin', 'Cyrillic', 'Arabic', 'Hebrew', 'Devanagari', 'Bengali', 'Ethiopic', 'Greek',
  'Han', 'Hiragana', 'Katakana', 'Hangul', 'Thai', 'Armenian', 'Georgian', 'Khmer',
  'Kannada', 'Lao', 'Malayalam', 'Myanmar', 'Oriya', 'Gurmukhi', 'Sinhala', 'Tamil', 'Telugu',
].map((script) => [script, new RegExp(`\\p{Script=${script}}`, 'u')]);
const scriptOf = (char) => SCRIPT_PATTERNS.find(([, pattern]) => pattern.test(char))?.[0] ?? 'Other';
const familyOf = (script) => ['Han', 'Hiragana', 'Katakana', 'Hangul'].includes(script) ? 'CJK' : script;
const canonicalLanguage = (language) => typeof language === 'string' && language.trim()
  ? getCanonicalCode(language)
  : null;

function targetScripts(target) {
  try {
    const script = new Intl.Locale(target).maximize().script;
    const scripts = {
      Latn: 'Latin', Cyrl: 'Cyrillic', Arab: 'Arabic', Hebr: 'Hebrew',
      Deva: 'Devanagari', Beng: 'Bengali', Ethi: 'Ethiopic', Grek: 'Greek',
      Hani: 'Han', Hans: 'Han', Hant: 'Han', Kore: 'Hangul', Thai: 'Thai',
      Armn: 'Armenian', Geor: 'Georgian', Khmr: 'Khmer', Knda: 'Kannada',
      Laoo: 'Lao', Mlym: 'Malayalam', Mymr: 'Myanmar', Orya: 'Oriya',
      Guru: 'Gurmukhi', Sinh: 'Sinhala', Taml: 'Tamil', Telu: 'Telugu',
    };
    return script === 'Jpan' ? ['Han', 'Hiragana', 'Katakana'] : scripts[script] ? [scripts[script]] : [];
  } catch { return []; }
}

const matches = (result, target) => {
  const resultLanguage = canonicalLanguage(result?.language);
  return resultLanguage !== null && resultLanguage === canonicalLanguage(target);
};
const reliable = (result) => result?.reliable === true;

function secondarySample(text) {
  const counts = new Map();
  for (const char of text) if (LETTER.test(char)) {
    const family = familyOf(scriptOf(char));
    counts.set(family, (counts.get(family) ?? 0) + 1);
  }
  const dominant = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!dominant) return text;
  let output = '', foreign = false;
  for (const char of text) {
    if (!LETTER.test(char)) { output += char; foreign = false; }
    else if (familyOf(scriptOf(char)) === dominant) { output += char; foreign = false; }
    else if (!foreign) { output += ' '; foreign = true; }
  }
  return output;
}

export async function canRecoverDominantLanguage({
  text, target, detection, nativeLanguages = [], detectDetailed, checkCancellation = () => {},
}) {
  const source = String(text ?? '');
  if (typeof target !== 'string' || !target || typeof detection?.language !== 'string'
      || !matches(detection, target)) return false;

  const native = Array.isArray(nativeLanguages) ? nativeLanguages : [];
  const letters = [...source].filter((char) => LETTER.test(char));
  const scripts = letters.map(scriptOf);
  const targetSet = new Set(targetScripts(target));
  const targetShare = letters.length
    ? scripts.filter((script) => targetSet.has(script)).length / letters.length : 0;
  const mixed = detection.mixedLanguage === true
    || new Set(native.map((row) => canonicalLanguage(row?.language)).filter(Boolean)).size > 1
    || new Set(scripts.map(familyOf).filter((family) => family !== 'Other')).size > 1;
  if (!mixed || letters.length < 4 || targetShare < 0.6 || targetSet.size === 0) return false;

  const positive = [];
  for (const row of native) {
    let percentage;
    try {
      percentage = Number(row?.percentage);
    } catch {
      continue;
    }
    if (Number.isFinite(percentage) && percentage > 0) {
      positive.push({ language: canonicalLanguage(row?.language), percentage });
    }
  }
  const total = positive.reduce((sum, row) => sum + row.percentage, 0);
  const targetLanguage = canonicalLanguage(target);
  const targetNativeShare = total
    ? positive.reduce((sum, row) => sum + (row.language === targetLanguage ? row.percentage : 0), 0) / total
    : null;
  if (targetNativeShare !== null && targetNativeShare < 0.5) return false;

  if (reliable(detection) && targetNativeShare !== null) return true;
  const filtered = secondarySample(source);
  if (filtered === source || typeof detectDetailed !== 'function') return false;

  let secondary;
  if (sanitizeDetectionSample(source) === sanitizeDetectionSample(filtered)) {
    secondary = detection;
  } else {
    checkCancellation();
    secondary = await detectDetailed(filtered);
    checkCancellation();
  }
  return reliable(secondary) && secondary?.mixedLanguage !== true && matches(secondary, target);
}
