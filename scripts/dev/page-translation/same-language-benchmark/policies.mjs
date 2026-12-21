/**
 * Language-agnostic, provider-agnostic same-language protection candidate
 * policies evaluated by the Page Translation same-language benchmark.
 *
 * Policies compared:
 *   1. `none`              — Baseline (main @ 293fef1e4): never skips by language.
 *   2. `item-trusted-only` — Item-only native reliable + script-compatible match.
 *   3. `item-p4c`          — Conservative item-only (minLetters/Words/dense + >=95% purity + BCP-47 subtag guard).
 *   4. `item-p4c-split`    — `item-p4c` + midpoint half-split agreement.
 *   5. `block-corroborated`— `item-p4c-split` + bounded block-context corroboration for short items.
 *
 * Zero language-specific or provider-specific heuristics are used.
 */

import { getWritingScriptFamilies } from '@/shared/services/LanguageDetectionService.js';
import { getCanonicalCode, LANGUAGE_CODE_TO_NAME_MAP } from '@/shared/config/languageConstants.js';
import { DOM_FILTERS } from '@/utils/dom/DomFilters.js';

import { POLICY_IDS } from './fixtures.mjs';

export { POLICY_IDS };

const DENSE_SCRIPTS = new Set(['han', 'hiragana', 'katakana', 'thai', 'lao', 'khmer', 'myanmar', 'cjk']);
const BLOCK_TAGS = new Set([
  'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DT', 'FIGCAPTION', 'FOOTER',
  'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'LI', 'MAIN', 'NAV',
  'P', 'SECTION', 'TD', 'TH',
]);
const EXCLUDED_BLOCK_SELECTOR = '[translate="no"], .notranslate, code, pre, script, style, noscript, svg, math';
const MAX_BLOCK_SNAPSHOT_CHARS = 1200;

const MIN_LETTERS_ALPHABETIC = 20;
const MIN_WORDS_ALPHABETIC = 3;
const MIN_LETTERS_DENSE = 8;
const MIN_PURITY_PCT = 95;
const MIN_SPLIT_CHARS = 30;

const EXPECTED_SCRIPTS = Object.freeze({
  ar: ['arabic'], fa: ['arabic'], ur: ['arabic'], ps: ['arabic'], ckb: ['arabic'],
  ug: ['arabic'], sd: ['arabic'],
  en: ['latin'], fr: ['latin'], es: ['latin'], de: ['latin'], it: ['latin'],
  pt: ['latin'], tr: ['latin'], nl: ['latin'], af: ['latin'], ca: ['latin'],
  cs: ['latin'], da: ['latin'], et: ['latin'], fi: ['latin'], hr: ['latin'],
  hu: ['latin'], id: ['latin'], ms: ['latin'], lt: ['latin'], lv: ['latin'],
  no: ['latin'], nb: ['latin'], nn: ['latin'], pl: ['latin'], ro: ['latin'],
  sk: ['latin'], sl: ['latin'], sq: ['latin'], sv: ['latin'], vi: ['latin'],
  tl: ['latin'], fil: ['latin'],
  zh: ['han'], 'zh-cn': ['han'], 'zh-tw': ['han'], 'zh-hant': ['han'], 'zh-hans': ['han'],
  yue: ['han'], lzh: ['han'],
  ja: ['cjk'], ko: ['hangul', 'han'],
  ru: ['cyrillic'], uk: ['cyrillic'], bg: ['cyrillic'], mk: ['cyrillic'], be: ['cyrillic'],
  sr: ['latin', 'cyrillic'],
  ku: ['arabic', 'latin', 'cyrillic'],
  hi: ['devanagari'], mr: ['devanagari'], ne: ['devanagari'],
  he: ['hebrew'], el: ['greek'], th: ['thai'],
  bn: ['bengali'], ta: ['tamil'], te: ['telugu'], kn: ['kannada'], ml: ['malayalam'],
});

export function normalizeTargetLanguage(target) {
  if (!target || typeof target !== 'string') return '';
  return getCanonicalCode(target.trim().toLowerCase());
}

function getBaseLanguage(code) {
  if (!code) return '';
  return String(code).toLowerCase().split('-')[0];
}

/**
 * BCP-47 subtag-aware match:
 *   - If target specifies a script/region subtag (e.g. `zh-cn`, `zh-tw`, `pt-br`),
 *     a bare detector tag like `zh` is NOT specific enough to prove a match.
 *   - Generic target (e.g. `pt`) matches regional detected tag (`pt-br`) via base match.
 */
export function languagesMatchTarget(detectedRaw, targetRaw) {
  if (!detectedRaw || !targetRaw) return false;
  const rawDetected = String(detectedRaw).trim().toLowerCase().replace(/_/gu, '-');
  const rawTarget = String(targetRaw).trim().toLowerCase().replace(/_/gu, '-');
  if (!rawDetected || !rawTarget) return false;
  if (rawDetected === rawTarget) return true;

  const detectedHasSubtag = rawDetected.includes('-');
  const targetHasSubtag = rawTarget.includes('-');
  // A bare detector tag (e.g. `zh`) cannot prove a subtag-specific target (`zh-cn`, `zh-tw`).
  if (targetHasSubtag && !detectedHasSubtag) return false;

  const dBase = getBaseLanguage(rawDetected);
  const tBase = getBaseLanguage(rawTarget);
  if (dBase !== tBase) return false;

  // Different explicit subtags (e.g. zh-cn vs zh-tw, zh-hans vs zh-hant) do NOT match.
  if (targetHasSubtag && detectedHasSubtag) {
    return normalizeTargetLanguage(rawDetected) === normalizeTargetLanguage(rawTarget)
      && rawDetected === rawTarget;
  }
  // Generic target (e.g. `pt`) matches regional detected tag (`pt-br`) via base match.
  return true;
}

function normalizeScriptFamilies(text, allowedForLang = null) {
  const raw = getWritingScriptFamilies(text);
  const normalized = new Set();
  for (const script of raw) {
    if (['han', 'hiragana', 'katakana'].includes(script)) normalized.add('cjk');
    else normalized.add(script);
  }
  if (allowedForLang && allowedForLang.includes('hangul') && allowedForLang.includes('han')) {
    if (raw.has('hangul') && raw.has('han') && normalized.size === 2) {
      return new Set(['hangul']);
    }
  }
  return normalized;
}

export function isScriptCompatibleWithTarget(text, targetLanguage) {
  const target = normalizeTargetLanguage(targetLanguage);
  const base = getBaseLanguage(target);
  const expected = EXPECTED_SCRIPTS[target] || EXPECTED_SCRIPTS[base];
  const rawScripts = getWritingScriptFamilies(text);
  if (rawScripts.size === 0) return { compatible: false, reason: 'no-letters' };

  if (!expected) {
    // Unknown target script mapping: still reject multi-script text.
    const collapsed = normalizeScriptFamilies(text);
    return collapsed.size === 1
      ? { compatible: true, reason: 'unmapped-single-script' }
      : { compatible: false, reason: 'multi-script' };
  }

  // Korean naturally mixes Hangul + Han.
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
    ? letters >= MIN_LETTERS_DENSE
    : (letters >= MIN_LETTERS_ALPHABETIC && words >= MIN_WORDS_ALPHABETIC);
  return { letters, words, isDense, meetsLengthGate };
}

function splitAtMidpoint(text) {
  const trimmed = String(text || '').trim();
  if (trimmed.length < MIN_SPLIT_CHARS) return null;

  const mid = Math.floor(trimmed.length / 2);
  // Prefer clause boundary near midpoint, otherwise nearest whitespace.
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
  if (best <= 0 || best >= trimmed.length) {
    best = mid;
  }
  const first = trimmed.slice(0, best).trim();
  const second = trimmed.slice(best).trim();
  if (!first || !second) return null;
  return [first, second];
}

function evaluateNativePurity(nativeResult, targetLanguage) {
  const langs = Array.isArray(nativeResult?.languages) ? nativeResult.languages : [];
  if (langs.length === 0) return { pass: false, reason: 'no-native-result' };
  const primary = langs[0];
  const primaryCode = typeof primary?.language === 'string' ? getCanonicalCode(primary.language) : '';
  const supported = Boolean(primaryCode && (LANGUAGE_CODE_TO_NAME_MAP[primaryCode] || LANGUAGE_CODE_TO_NAME_MAP[getBaseLanguage(primaryCode)]));
  if (!supported) return { pass: false, reason: 'unsupported-language' };
  if (nativeResult.isReliable !== true) return { pass: false, reason: 'unreliable' };
  if (!languagesMatchTarget(primary.language, targetLanguage)) {
    return { pass: false, reason: `target-mismatch:${primary.language}` };
  }
  const pct = Number.isFinite(primary.percentage) ? primary.percentage : 0;
  if (pct < MIN_PURITY_PCT) return { pass: false, reason: `low-purity:${pct}` };
  return { pass: true, reason: 'ok', percentage: pct, primary: primary.language };
}

/**
 * Find the nearest enclosing block element for a DOM node.
 */
export function findEnclosingBlock(node, root) {
  let current = node?.nodeType === 1 ? node : (node?.ownerElement || node?.parentElement || null);
  while (current && current !== root) {
    if (BLOCK_TAGS.has(current.tagName)) return current;
    current = current.parentElement;
  }
  return root || null;
}

/**
 * Extract a bounded read-only snapshot of eligible text inside `block`,
 * excluding `translate="no"`, `.notranslate`, code/pre/script/style, and
 * standalone @mentions, #hashtags, and URLs.
 */
export function extractBlockContextSnapshot(block, root) {
  if (!block || !block.ownerDocument) return '';
  const doc = block.ownerDocument;
  const parts = [];
  let length = 0;

  const walker = doc.createTreeWalker(block, 4 /* NodeFilter.SHOW_TEXT */);
  let node;
  while ((node = walker.nextNode()) !== null && length < MAX_BLOCK_SNAPSHOT_CHARS) {
    const parent = node.parentElement;
    if (!parent) continue;
    if (parent.closest?.(EXCLUDED_BLOCK_SELECTOR)) continue;
    if (root && !root.contains(node)) continue;

    const text = (node.nodeValue || '').trim();
    if (!text) continue;
    if (DOM_FILTERS.isTechnicalPattern(text) || DOM_FILTERS.isFormattingOnly(text)) continue;
    if (DOM_FILTERS.NUMERIC_REGEX.test(text) || DOM_FILTERS.TIME_REGEX.test(text)) continue;

    parts.push(text);
    length += text.length + 1;
  }

  return parts.join(' ').slice(0, MAX_BLOCK_SNAPSHOT_CHARS).trim();
}

/**
 * Create a suite of policy evaluators sharing a single injected `detectNative`
 * function (`async (text) => ({ isReliable, languages })`).
 */
export function createPolicyEvaluator({ detectNative }) {
  async function evalP4c(text, targetLanguage, stats) {
    const scriptCheck = isScriptCompatibleWithTarget(text, targetLanguage);
    if (!scriptCheck.compatible) return { skip: false, reason: scriptCheck.reason };

    const lengthInfo = measureTextLength(text);
    if (!lengthInfo.meetsLengthGate) return { skip: false, reason: 'below-length-gate' };

    stats.calls += 1;
    const native = await detectNative(text);
    const purity = evaluateNativePurity(native, targetLanguage);
    if (!purity.pass) return { skip: false, reason: purity.reason };
    return { skip: true, reason: 'p4c-match', native };
  }

  async function evalP4cSplit(text, targetLanguage, stats) {
    const base = await evalP4c(text, targetLanguage, stats);
    if (!base.skip) return base;

    const halves = splitAtMidpoint(text);
    if (!halves) return { skip: true, reason: 'p4c-match-no-split' };

    for (const half of halves) {
      const halfScript = isScriptCompatibleWithTarget(half, targetLanguage);
      if (!halfScript.compatible) {
        return { skip: false, reason: `split-script-mismatch:${halfScript.reason}` };
      }
      stats.calls += 1;
      const halfNative = await detectNative(half);
      const primary = halfNative?.languages?.[0];
      if (!primary?.language || !languagesMatchTarget(primary.language, targetLanguage)) {
        return { skip: false, reason: `split-disagree:${primary?.language || 'none'}` };
      }
    }
    return { skip: true, reason: 'p4c-split-match' };
  }

  /**
   * Evaluate one discovered node under all 5 policies.
   * `blockCache` caches block-context detections per `(blockElement, targetLanguage)`.
   */
  async function evaluateNode({ text, targetLanguage, blockElement, root, blockCache }) {
    const results = {};

    // 1. Baseline: never skip by language.
    results['none'] = { skip: false, reason: 'baseline', calls: 0 };

    // 2. Item-only trusted (reliable + script compatible + language matches target).
    {
      const stats = { calls: 0 };
      const scriptCheck = isScriptCompatibleWithTarget(text, targetLanguage);
      let decision;
      if (!scriptCheck.compatible) {
        decision = { skip: false, reason: scriptCheck.reason };
      } else {
        stats.calls += 1;
        const native = await detectNative(text);
        const primary = native?.languages?.[0];
        if (native?.isReliable === true && primary?.language && languagesMatchTarget(primary.language, targetLanguage)) {
          decision = { skip: true, reason: 'trusted-match' };
        } else {
          decision = { skip: false, reason: native?.isReliable ? `mismatch:${primary?.language || 'none'}` : 'unreliable' };
        }
      }
      results['item-trusted-only'] = { ...decision, calls: stats.calls };
    }

    // 3. Item-only P4c.
    {
      const stats = { calls: 0 };
      const decision = await evalP4c(text, targetLanguage, stats);
      results['item-p4c'] = { skip: decision.skip, reason: decision.reason, calls: stats.calls };
    }

    // 4. Item-only P4c + Split-Agree.
    {
      const stats = { calls: 0 };
      const decision = await evalP4cSplit(text, targetLanguage, stats);
      results['item-p4c-split'] = { skip: decision.skip, reason: decision.reason, calls: stats.calls };
    }

    // 5. Block-context corroboration (strictly secondary evidence for short items).
    {
      const stats = { calls: 0 };
      const lengthInfo = measureTextLength(text);
      if (lengthInfo.meetsLengthGate) {
        // Long items are decided strictly by item-level P4c + Split-Agree.
        const decision = await evalP4cSplit(text, targetLanguage, stats);
        results['block-corroborated'] = { skip: decision.skip, reason: `item:${decision.reason}`, calls: stats.calls };
      } else {
        const scriptCheck = isScriptCompatibleWithTarget(text, targetLanguage);
        if (!scriptCheck.compatible) {
          results['block-corroborated'] = { skip: false, reason: `short-item:${scriptCheck.reason}`, calls: stats.calls };
        } else {
          // Guard: if the short item itself yields a reliable foreign detection, fail open.
          stats.calls += 1;
          const itemNative = await detectNative(text);
          const itemPrimary = itemNative?.languages?.[0];
          const itemReliableConflict = itemNative?.isReliable === true
            && itemPrimary?.language
            && !languagesMatchTarget(itemPrimary.language, targetLanguage);

          if (itemReliableConflict) {
            results['block-corroborated'] = {
              skip: false,
              reason: `short-item-conflict:${itemPrimary.language}`,
              calls: stats.calls,
            };
          } else if (!blockElement) {
            results['block-corroborated'] = { skip: false, reason: 'no-block-element', calls: stats.calls };
          } else {
            const cacheKey = `${targetLanguage}`;
            let perLang = blockCache.get(blockElement);
            if (!perLang) {
              perLang = new Map();
              blockCache.set(blockElement, perLang);
            }
            if (!perLang.has(cacheKey)) {
              const snapshot = extractBlockContextSnapshot(blockElement, root);
              const blockStats = { calls: 0 };
              const blockDecision = snapshot
                ? await evalP4cSplit(snapshot, targetLanguage, blockStats)
                : { skip: false, reason: 'empty-block-snapshot' };
              stats.calls += blockStats.calls;
              perLang.set(cacheKey, { ...blockDecision, snapshotLength: snapshot.length });
            }
            const cached = perLang.get(cacheKey);
            results['block-corroborated'] = cached.skip
              ? { skip: true, reason: `block-corroborated:${cached.reason}`, calls: stats.calls }
              : { skip: false, reason: `block-reject:${cached.reason}`, calls: stats.calls };
          }
        }
      }
    }

    return results;
  }

  return { evaluateNode };
}
