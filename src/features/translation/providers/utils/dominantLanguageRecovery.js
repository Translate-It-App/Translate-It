import { getCanonicalCode } from '@/shared/config/languageConstants.js';
import { sanitizeDetectionSample } from '@/shared/services/LanguageDetectionService.js';

const LETTER = /\p{L}/u;
const SCRIPT_PATTERNS = [
  ['Latin', /\p{Script=Latin}/u], ['Cyrillic', /\p{Script=Cyrillic}/u],
  ['Arabic', /\p{Script=Arabic}/u], ['Hebrew', /\p{Script=Hebrew}/u],
  ['Devanagari', /\p{Script=Devanagari}/u], ['Han', /\p{Script=Han}/u],
  ['Hiragana', /\p{Script=Hiragana}/u], ['Katakana', /\p{Script=Katakana}/u],
  ['Hangul', /\p{Script=Hangul}/u], ['Greek', /\p{Script=Greek}/u],
  ['Thai', /\p{Script=Thai}/u], ['Bengali', /\p{Script=Bengali}/u],
  ['Ethiopic', /\p{Script=Ethiopic}/u], ['Armenian', /\p{Script=Armenian}/u],
  ['Georgian', /\p{Script=Georgian}/u], ['Khmer', /\p{Script=Khmer}/u],
  ['Kannada', /\p{Script=Kannada}/u], ['Lao', /\p{Script=Lao}/u],
  ['Malayalam', /\p{Script=Malayalam}/u], ['Myanmar', /\p{Script=Myanmar}/u],
  ['Oriya', /\p{Script=Oriya}/u], ['Gurmukhi', /\p{Script=Gurmukhi}/u],
  ['Sinhala', /\p{Script=Sinhala}/u], ['Tamil', /\p{Script=Tamil}/u],
  ['Telugu', /\p{Script=Telugu}/u],
];
const cjk = (script) => ['Han', 'Hiragana', 'Katakana', 'Hangul'].includes(script) ? 'CJK' : script;
const cacheKey = (value) => sanitizeDetectionSample(value);

function scriptOf(character) {
  return SCRIPT_PATTERNS.find(([, pattern]) => pattern.test(character))?.[0] ?? 'Other';
}

function targetScripts(language) {
  try {
    const script = new Intl.Locale(language).maximize().script;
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

function reliability(detection = {}) {
  if (detection.reliable === false) return false;
  if (detection.reliable === true) return true;
  const confidence = detection.confidence;
  const levels = { 'very high': .95, high: .85, reliable: .85, medium: .65, low: .35, 'very low': .15 };
  const score = typeof confidence === 'number' && Number.isFinite(confidence)
    ? confidence
    : typeof confidence === 'string' ? levels[confidence.trim().toLowerCase()] ?? Number(confidence) : null;
  return score !== null && score >= .7;
}

function secondarySample(text) {
  const counts = new Map();
  for (const char of text) if (LETTER.test(char)) {
    const family = cjk(scriptOf(char));
    counts.set(family, (counts.get(family) ?? 0) + 1);
  }
  const dominant = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!dominant) return text;
  let output = '', foreign = false;
  for (const char of text) {
    if (!LETTER.test(char)) { output += char; foreign = false; continue; }
    if (cjk(scriptOf(char)) === dominant) { output += char; foreign = false; }
    else if (!foreign) { output += ' '; foreign = true; }
  }
  return output;
}

function segmentSamples(text) {
  return text.split(/(?<=[.!?。！？,，、;；:：])\s*|\n+/u).map((part) => part.trim()).filter(Boolean);
}

export async function canRecoverDominantLanguage({
  text, target, detection, nativeLanguages = [], primarySample = text,
  detectDetailed, checkCancellation = () => {}, getPreferences = async () => ({}),
}) {
  const source = String(text ?? '');
  const targetCode = typeof target === 'string' ? target.toLowerCase() : target;
  const allScripts = [];
  for (const character of source) {
    if (!LETTER.test(character)) continue;
    allScripts.push(scriptOf(character));
  }
  const targetScriptList = targetScripts(target);
  const targetSet = new Set(targetScriptList);
  const targetShare = allScripts.length
    ? allScripts.filter((script) => targetSet.has(script)).length / allScripts.length : 0;
  const scripts = new Set(allScripts.map(cjk).filter((script) => script !== 'Other'));
  const rawNative = nativeLanguages.filter((row) => typeof row?.language === 'string' && row.language);
  const nativeMixed = new Set(rawNative.map(({ language }) => language)).size > 1
    || new Set(rawNative.map(({ language }) => getCanonicalCode(language)).filter(Boolean)).size > 1;
  const mixed = detection?.mixedLanguage === true || nativeMixed || scripts.size > 1;
  if (!mixed || allScripts.length < 4
      || typeof detection?.language !== 'string'
      || detection.language.toLowerCase() !== targetCode) return false;

  const positiveNative = nativeLanguages.map(({ language, percentage }) => ({
    language,
    percentage: Number(percentage),
  })).filter(({ percentage }) => Number.isFinite(percentage) && percentage > 0);
  const nativeTotal = positiveNative.reduce((sum, row) => sum + row.percentage, 0);
  const targetNativeShare = nativeTotal > 0
    ? positiveNative.reduce((sum, row) => sum + (typeof row.language === 'string'
      && row.language.toLowerCase() === targetCode
      ? row.percentage / nativeTotal : 0), 0) : null;
  const nativeConflict = targetNativeShare !== null && 1 - targetNativeShare > targetNativeShare;
  const structure = targetShare >= .75;
  if (!structure || nativeConflict) return false;
  const cache = new Map([[cacheKey(primarySample), detection]]);
  const detect = async (sample) => {
    checkCancellation();
    const key = cacheKey(sample);
    if (cache.has(key)) return cache.get(key);
    const result = await detectDetailed(sample);
    checkCancellation();
    cache.set(key, result);
    return result;
  };
  const secondaryText = secondarySample(source);
  const secondaryChanged = secondaryText !== source;
  const secondary = secondaryChanged
    ? await detect(secondaryText)
    : null;
  const secondReliable = secondary !== null && reliability(secondary);
  const secondaryContradiction = secondReliable
    && (typeof secondary?.language !== 'string' || secondary.language.toLowerCase() !== targetCode);
  if (secondaryContradiction) return false;
  const secondarySupport = secondReliable && !secondary.mixedLanguage
    && typeof secondary.language === 'string' && secondary.language.toLowerCase() === targetCode;
  const segments = segmentSamples(source).filter((sample) => [...sample].some((char) => LETTER.test(char)));
  const preferenceKey = {
    Arabic: 'arabic-script', Han: 'chinese-script',
    Devanagari: 'devanagari-script', Latin: 'latin-script',
  }[targetScriptList.length === 1 ? targetScriptList[0] : null];
  let preferenceAttempted = false;
  let preference = preferenceKey ? undefined : false;
  let preferenceError;
  const outcome = (targetCount, otherCount) => {
    if (targetCount < otherCount) return false;
    if (secondarySupport || (targetCount >= 2 && targetCount >= 3 * otherCount)) return true;
    return preference;
  };
  let index = 0, targetVotes = 0, otherVotes = 0;
  while (true) {
    const remaining = segments.length - index;
    // Assign every unseen segment to the target for the best case, or elsewhere for the worst.
    const best = outcome(targetVotes + remaining, otherVotes);
    const worst = outcome(targetVotes, otherVotes + remaining);
    if (best === worst && best !== undefined) return best;
    if (best === undefined || worst === undefined) {
      if (!preferenceAttempted) {
        preferenceAttempted = true;
        checkCancellation();
        try {
          const configured = (await getPreferences())?.[preferenceKey];
          preference = Boolean(configured && configured !== 'none' && getCanonicalCode(configured) === getCanonicalCode(target));
        } catch (error) {
          preferenceError = error;
        }
        checkCancellation();
        continue;
      }
      // A failed preference read matters only if neither endpoint can decide without it.
      if (best === worst) throw preferenceError;
    }
    const result = await detect(segments[index++]);
    const language = result?.language;
    if (typeof language === 'string' && language) {
      if (language.toLowerCase() === targetCode) targetVotes++;
      else otherVotes++;
    }
  }
}
