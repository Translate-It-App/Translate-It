/**
 * Benchmark policy evaluators for Page Translation Same-Language Protection.
 *
 * `item-p4c-split` delegates directly to the production implementation in
 * `@/features/page-translation/utils/PageTranslationSameLanguageGuard.js`
 * so the benchmark evaluates the exact code shipped in production.
 *
 * Comparison-only baseline/alternative policies (`none`, `item-trusted-only`,
 * `item-p4c`, `block-corroborated`) remain benchmark-only and are NOT used in
 * production.
 */

import { getCanonicalCode, LANGUAGE_CODE_TO_NAME_MAP } from '@/shared/config/languageConstants.js';
import { DOM_FILTERS } from '@/utils/dom/DomFilters.js';
import {
  SAME_LANGUAGE_GUARD_THRESHOLDS,
  isScriptCompatibleWithTarget,
  languagesMatchTarget,
  measureTextLength,
  shouldSkipSameLanguageItem,
} from '@/features/page-translation/utils/PageTranslationSameLanguageGuard.js';

import { POLICY_IDS } from './fixtures.mjs';

export {
  POLICY_IDS,
  isScriptCompatibleWithTarget,
  languagesMatchTarget,
  measureTextLength,
};

const BLOCK_TAGS = new Set([
  'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DT', 'FIGCAPTION', 'FOOTER',
  'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'LI', 'MAIN', 'NAV',
  'P', 'SECTION', 'TD', 'TH',
]);
const EXCLUDED_BLOCK_SELECTOR = '[translate="no"], .notranslate, code, pre, script, style, noscript, svg, math';
const MAX_BLOCK_SNAPSHOT_CHARS = 1200;

function getBaseLanguage(code) {
  if (!code) return '';
  return String(code).toLowerCase().split('-')[0];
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
  if (pct < SAME_LANGUAGE_GUARD_THRESHOLDS.minPurityPct) {
    return { pass: false, reason: `low-purity:${pct}` };
  }
  return { pass: true, reason: 'ok', percentage: pct, primary: primary.language };
}

/**
 * Resolve the owning DOM root (Document or ShadowRoot) for a Text or Attr node.
 * For Attribute nodes, `attr.getRootNode()` returns the Attr itself, so resolve
 * through `ownerElement` to preserve document and Shadow DOM containment checks.
 */
export function resolveContextRoot(node, fallbackRoot = null) {
  const target = node?.nodeType === 2 /* Node.ATTRIBUTE_NODE */ ? node.ownerElement : node;
  return target?.getRootNode?.() || fallbackRoot || null;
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

  /**
   * Evaluate one discovered node under all 5 policies.
   * `blockCache` caches block-context detections per `(blockElement, targetLanguage)`.
   */
  async function evaluateNode({ text, targetLanguage, blockElement, root, blockCache }) {
    const results = {};

    // 1. Baseline: never skip by language.
    {
      const t0 = performance.now();
      results['none'] = {
        skip: false,
        reason: 'baseline',
        calls: 0,
        evalMs: Number((performance.now() - t0).toFixed(3)),
      };
    }

    // 2. Item-only trusted (comparison only).
    {
      const t0 = performance.now();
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
      results['item-trusted-only'] = {
        ...decision,
        calls: stats.calls,
        evalMs: Number((performance.now() - t0).toFixed(3)),
      };
    }

    // 3. Item-only P4c (comparison only).
    {
      const t0 = performance.now();
      const stats = { calls: 0 };
      const decision = await evalP4c(text, targetLanguage, stats);
      results['item-p4c'] = {
        skip: decision.skip,
        reason: decision.reason,
        calls: stats.calls,
        evalMs: Number((performance.now() - t0).toFixed(3)),
      };
    }

    // 4. Production `item-p4c-split` guard (direct call, zero duplication).
    {
      const t0 = performance.now();
      const decision = await shouldSkipSameLanguageItem(text, targetLanguage, { detectNative });
      results['item-p4c-split'] = {
        ...decision,
        evalMs: Number((performance.now() - t0).toFixed(3)),
      };
    }

    // 5. Block-context corroboration (benchmark comparison only — rejected for Phase 2).
    {
      const t0 = performance.now();
      const stats = { calls: 0 };
      const lengthInfo = measureTextLength(text);
      if (lengthInfo.meetsLengthGate) {
        const decision = await shouldSkipSameLanguageItem(text, targetLanguage, { detectNative });
        results['block-corroborated'] = {
          skip: decision.skip,
          reason: `item:${decision.reason}`,
          calls: decision.calls,
          evalMs: Number((performance.now() - t0).toFixed(3)),
        };
      } else {
        const scriptCheck = isScriptCompatibleWithTarget(text, targetLanguage);
        if (!scriptCheck.compatible) {
          results['block-corroborated'] = {
            skip: false,
            reason: `short-item:${scriptCheck.reason}`,
            calls: stats.calls,
            evalMs: Number((performance.now() - t0).toFixed(3)),
          };
        } else {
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
              evalMs: Number((performance.now() - t0).toFixed(3)),
            };
          } else if (!blockElement) {
            results['block-corroborated'] = {
              skip: false,
              reason: 'no-block-element',
              calls: stats.calls,
              evalMs: Number((performance.now() - t0).toFixed(3)),
            };
          } else {
            const cacheKey = `${targetLanguage}`;
            let perLang = blockCache.get(blockElement);
            if (!perLang) {
              perLang = new Map();
              blockCache.set(blockElement, perLang);
            }
            if (!perLang.has(cacheKey)) {
              const snapshot = extractBlockContextSnapshot(blockElement, root);
              const blockDecision = snapshot
                ? await shouldSkipSameLanguageItem(snapshot, targetLanguage, { detectNative })
                : { skip: false, reason: 'empty-block-snapshot', calls: 0 };
              stats.calls += blockDecision.calls;
              perLang.set(cacheKey, { skip: blockDecision.skip, reason: blockDecision.reason, snapshotLength: snapshot.length });
            }
            const cached = perLang.get(cacheKey);
            results['block-corroborated'] = cached.skip
              ? {
                  skip: true,
                  reason: `block-corroborated:${cached.reason}`,
                  calls: stats.calls,
                  evalMs: Number((performance.now() - t0).toFixed(3)),
                }
              : {
                  skip: false,
                  reason: `block-reject:${cached.reason}`,
                  calls: stats.calls,
                  evalMs: Number((performance.now() - t0).toFixed(3)),
                };
          }
        }
      }
    }

    return results;
  }

  return { evaluateNode };
}
