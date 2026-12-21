/**
 * Page Translation Same-Language Protection (Phase 2 — `item-p4c-split`).
 *
 * Language-agnostic, provider-agnostic item-level guard that skips translating
 * individual text items only when high-confidence native statistical detection
 * and midpoint half-split agreement both confirm the item is already strictly
 * in the target language.
 *
 * Safety invariants (validated across Chrome 159 CLD3 and Firefox 162 CLD2):
 *   - Script compatibility pre-gate (rejects multi-script and incompatible text;
 *     allows Japanese Han/Hiragana/Katakana as CJK and Korean Hangul + Han).
 *   - Length gate: alphabetic >= 20 letters & >= 3 words; dense scripts >= 8 letters.
 *   - Native detection only (no user-preference fallback): `isReliable === true`,
 *     supported canonical language, raw BCP-47 subtag specificity, purity >= 95%.
 *   - Midpoint half-split agreement for items >= 30 chars (prefers clause boundary
 *     within [0.2, 0.8], else nearest whitespace, else midpoint); both halves must
 *     be script-compatible and match the target language.
 *   - Fails open on uncertainty, errors, mixed language, or disagreement.
 *   - Short-fragment protection is intentionally deferred to Phase 3.
 *   - No block-context detection is performed.
 */

import {
  LanguageDetectionService,
  LANGUAGE_SCRIPT_FAMILIES,
  getWritingScriptFamilies,
} from '@/shared/services/LanguageDetectionService.js';
import {
  getCanonicalCode,
  LANGUAGE_CODE_TO_NAME_MAP,
} from '@/shared/config/languageConstants.js';

const DENSE_SCRIPTS = new Set(['han', 'hiragana', 'katakana', 'thai', 'lao', 'khmer', 'myanmar', 'cjk']);

export const SAME_LANGUAGE_GUARD_THRESHOLDS = Object.freeze({
  minLettersAlphabetic: 20,
  minWordsAlphabetic: 3,
  minLettersDense: 8,
  minPurityPct: 95,
  minSplitChars: 30,
});

// Guard-only additions not present in shared LANGUAGE_SCRIPT_FAMILIES so we
// avoid altering shared LanguageDetectionService behavior while preserving
// the validated Phase 2 `item-p4c-split` safety rules.
// Note: Korean (`ko`) is mapped to `'hangul'` in LANGUAGE_SCRIPT_FAMILIES, and
// `isScriptCompatibleWithTarget()` intentionally allows Hangul + Han for `ko`
// because Korean text naturally mixes both scripts.
const GUARD_SCRIPT_EXTRAS = Object.freeze({
  id: ['latin'], ms: ['latin'], nb: ['latin'], nn: ['latin'],
  ro: ['latin'], tl: ['latin'], fil: ['latin'],
  zh: ['han'], 'zh-hans': ['han'], 'zh-hant': ['han'],
  be: ['cyrillic'],
});

const toScriptFamilyList = (entry) => {
  if (!entry) return null;
  return Array.isArray(entry) ? entry : [entry];
};

const getExpectedScripts = (rawTarget, target, base) => (
  toScriptFamilyList(LANGUAGE_SCRIPT_FAMILIES[rawTarget])
  || toScriptFamilyList(LANGUAGE_SCRIPT_FAMILIES[target])
  || toScriptFamilyList(LANGUAGE_SCRIPT_FAMILIES[base])
  || GUARD_SCRIPT_EXTRAS[rawTarget]
  || GUARD_SCRIPT_EXTRAS[target]
  || GUARD_SCRIPT_EXTRAS[base]
  || null
);

const getBaseLanguage = (code) => {
  if (!code) return '';
  return String(code).toLowerCase().split('-')[0];
};

const normalizeRawTag = (code) => {
  if (!code || typeof code !== 'string') return '';
  return code.trim().toLowerCase().replace(/_/gu, '-');
};

/**
 * BCP-47 subtag-aware match:
 *   - Bare detector tag (e.g. `zh`) cannot prove a subtag-specific target (`zh-cn`, `zh-tw`).
 *   - Different explicit subtags (e.g. `zh-cn` vs `zh-tw`) do NOT match.
 *   - Generic target (e.g. `pt`) matches regional detected tag (`pt-br`) via base match.
 */
export function languagesMatchTarget(detectedRaw, targetRaw) {
  const rawDetected = normalizeRawTag(detectedRaw);
  const rawTarget = normalizeRawTag(targetRaw);
  if (!rawDetected || !rawTarget) return false;
  if (rawDetected === rawTarget) return true;

  const detectedHasSubtag = rawDetected.includes('-');
  const targetHasSubtag = rawTarget.includes('-');
  if (targetHasSubtag && !detectedHasSubtag) return false;

  const dBase = getBaseLanguage(rawDetected);
  const tBase = getBaseLanguage(rawTarget);
  if (dBase !== tBase) return false;

  if (targetHasSubtag && detectedHasSubtag) {
    return getCanonicalCode(rawDetected) === getCanonicalCode(rawTarget)
      && rawDetected === rawTarget;
  }
  return true;
}

export function isScriptCompatibleWithTarget(text, targetLanguage) {
  const rawTarget = normalizeRawTag(targetLanguage);
  const target = getCanonicalCode(rawTarget);
  const base = getBaseLanguage(target);
  const expected = getExpectedScripts(rawTarget, target, base);
  const rawScripts = getWritingScriptFamilies(text);
  if (rawScripts.size === 0) return { compatible: false, reason: 'no-letters' };

  if (!expected) {
    const collapsed = new Set(
      [...rawScripts].map(s => (['han', 'hiragana', 'katakana'].includes(s) ? 'cjk' : s)),
    );
    return collapsed.size === 1
      ? { compatible: true, reason: 'unmapped-single-script' }
      : { compatible: false, reason: 'multi-script' };
  }

  if (base === 'ko' && [...rawScripts].every(s => s === 'hangul' || s === 'han')) {
    return { compatible: true, reason: 'ko-hangul-han' };
  }

  for (const script of rawScripts) {
    const allowed = expected.includes(script)
      || (expected.includes('cjk') && ['han', 'hiragana', 'katakana'].includes(script))
      || (expected.includes('han') && script === 'han');
    if (!allowed) {
      return { compatible: false, reason: `incompatible-script:${script}` };
    }
  }
  return { compatible: true, reason: 'ok' };
}

export function measureTextLength(text) {
  const trimmed = String(text || '').trim();
  const letters = (trimmed.match(/\p{L}/gu) || []).length;
  const words = trimmed ? trimmed.split(/\s+/u).filter(t => /\p{L}/u.test(t)).length : 0;
  const scripts = getWritingScriptFamilies(trimmed);
  const isDense = [...scripts].some(s => DENSE_SCRIPTS.has(s));
  const meetsLengthGate = isDense
    ? letters >= SAME_LANGUAGE_GUARD_THRESHOLDS.minLettersDense
    : (letters >= SAME_LANGUAGE_GUARD_THRESHOLDS.minLettersAlphabetic
      && words >= SAME_LANGUAGE_GUARD_THRESHOLDS.minWordsAlphabetic);
  return { letters, words, isDense, meetsLengthGate };
}

function splitAtMidpoint(text) {
  const trimmed = String(text || '').trim();
  if (trimmed.length < SAME_LANGUAGE_GUARD_THRESHOLDS.minSplitChars) return null;

  const mid = Math.floor(trimmed.length / 2);
  const clauseRegex = /[;,.!?;:،؛。\n]/gu;
  let best = -1;
  let match;
  while ((match = clauseRegex.exec(trimmed)) !== null) {
    const idx = match.index + 1;
    if (idx > trimmed.length * 0.2 && idx < trimmed.length * 0.8) {
      if (best === -1 || Math.abs(idx - mid) < Math.abs(best - mid)) best = idx;
    }
  }
  if (best === -1) {
    let left = mid;
    let right = mid;
    while (left > 0 && right < trimmed.length) {
      if (/\s/u.test(trimmed[left])) { best = left; break; }
      if (/\s/u.test(trimmed[right])) { best = right; break; }
      left--;
      right++;
    }
  }
  if (best <= 0 || best >= trimmed.length) best = mid;

  const first = trimmed.slice(0, best).trim();
  const second = trimmed.slice(best).trim();
  if (!first || !second) return null;
  return [first, second];
}

function findNonTargetLanguage(nativeResult, targetLanguage) {
  const langs = Array.isArray(nativeResult?.languages) ? nativeResult.languages : [];
  for (const entry of langs) {
    const pct = Number.isFinite(entry?.percentage) ? entry.percentage : 0;
    if (pct <= 0) continue;
    if (!entry?.language || !languagesMatchTarget(entry.language, targetLanguage)) {
      return entry?.language || 'unknown';
    }
  }
  return null;
}

function evaluateNativePurity(nativeResult, targetLanguage) {
  const langs = Array.isArray(nativeResult?.languages) ? nativeResult.languages : [];
  if (langs.length === 0) return { pass: false, reason: 'no-native-result' };
  const primary = langs[0];
  const primaryCode = typeof primary?.language === 'string' ? getCanonicalCode(primary.language) : '';
  const supported = Boolean(
    primaryCode && (LANGUAGE_CODE_TO_NAME_MAP[primaryCode] || LANGUAGE_CODE_TO_NAME_MAP[getBaseLanguage(primaryCode)]),
  );
  if (!supported) return { pass: false, reason: 'unsupported-language' };
  if (nativeResult.isReliable !== true) return { pass: false, reason: 'unreliable' };
  if (!languagesMatchTarget(primary.language, targetLanguage)) {
    return { pass: false, reason: `target-mismatch:${primary.language}` };
  }
  const pct = Number.isFinite(primary.percentage) ? primary.percentage : 0;
  if (pct < SAME_LANGUAGE_GUARD_THRESHOLDS.minPurityPct) {
    return { pass: false, reason: `low-purity:${pct}` };
  }
  const nonTarget = findNonTargetLanguage(nativeResult, targetLanguage);
  if (nonTarget) {
    return { pass: false, reason: `mixed-language:${nonTarget}` };
  }
  return { pass: true, reason: 'ok', percentage: pct, primary: primary.language };
}

/**
 * Evaluate whether a single text item should be skipped because it is already
 * strictly in `targetLanguage` under the validated `item-p4c-split` policy.
 *
 * @param {string} text
 * @param {string} targetLanguage
 * @param {Object} [options]
 * @param {Function} [options.detectNative] - Optional override for tests/benchmark measurement
 * @returns {Promise<{ skip: boolean, reason: string, calls: number }>}
 */
export async function shouldSkipSameLanguageItem(
  text,
  targetLanguage,
  { detectNative = (sample) => LanguageDetectionService.detectNativeDetailed(sample) } = {},
) {
  let calls = 0;
  const trimmed = String(text || '').trim();
  if (!trimmed || !targetLanguage || targetLanguage === 'auto') {
    return { skip: false, reason: 'invalid-input', calls };
  }

  try {
    const scriptCheck = isScriptCompatibleWithTarget(trimmed, targetLanguage);
    if (!scriptCheck.compatible) {
      return { skip: false, reason: scriptCheck.reason, calls };
    }

    const lengthInfo = measureTextLength(trimmed);
    if (!lengthInfo.meetsLengthGate) {
      return { skip: false, reason: 'below-length-gate', calls };
    }

    calls += 1;
    const native = await detectNative(trimmed);
    const purity = evaluateNativePurity(native, targetLanguage);
    if (!purity.pass) {
      return { skip: false, reason: purity.reason, calls };
    }

    const halves = splitAtMidpoint(trimmed);
    if (!halves) {
      return { skip: true, reason: 'p4c-match-no-split', calls };
    }

    for (const half of halves) {
      const halfScript = isScriptCompatibleWithTarget(half, targetLanguage);
      if (!halfScript.compatible) {
        return { skip: false, reason: `split-script-mismatch:${halfScript.reason}`, calls };
      }
      calls += 1;
      const halfNative = await detectNative(half);
      const primary = halfNative?.languages?.[0];
      if (!primary?.language || !languagesMatchTarget(primary.language, targetLanguage)) {
        return { skip: false, reason: `split-disagree:${primary?.language || 'none'}`, calls };
      }
      const halfNonTarget = findNonTargetLanguage(halfNative, targetLanguage);
      if (halfNonTarget) {
        return { skip: false, reason: `split-mixed-language:${halfNonTarget}`, calls };
      }
    }

    return { skip: true, reason: 'p4c-split-match', calls };
  } catch {
    return { skip: false, reason: 'detection-error', calls };
  }
}
