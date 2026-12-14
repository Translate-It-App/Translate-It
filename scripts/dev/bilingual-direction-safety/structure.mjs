import { computeEvidence } from '../bilingual-direction-benchmark/candidates.mjs';

// Match the benchmark page's target script families, including Japanese Han.
export const scripts = {
  fa: 'Arabic', ar: 'Arabic', ur: 'Arabic', ru: 'Cyrillic', uk: 'Cyrillic', bg: 'Cyrillic',
  hi: 'Devanagari', 'zh-cn': 'Han', ja: ['Han', 'Hiragana', 'Katakana'], ko: 'Hangul',
  en: 'Latin', fr: 'Latin', de: 'Latin', es: 'Latin',
};

export function structure({ text, requestedTarget }) {
  const targetScript = scripts[requestedTarget];
  if (!targetScript) throw new Error(`Unknown target script: ${requestedTarget}`);
  const evidence = computeEvidence({ text, requestedTarget, targetScript });
  const share = evidence.targetScriptCharacterShare;
  const spans = evidence.targetScriptForeignSpanCount;
  const cjk = ['ja', 'ko', 'zh-cn'].includes(requestedTarget);
  return {
    share, spans,
    shareBand: share < 0.75 ? '<75%' : share < 0.85 ? '75–<85%' : share < 0.93 ? '85–<93%' : '93–100%',
    spanBand: spans >= 4 ? '4+' : String(spans),
    scriptRelation: !evidence.letterCount ? 'no letters' : !spans ? 'same-script'
      : share === 0 ? 'other script only' : 'mixed-script',
    lengthBand: text.length <= (cjk ? 55 : 75) ? 'short' : text.length <= (cjk ? 115 : 150) ? 'medium' : 'long',
  };
}

export const normalized = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function overlaps(rows, previous) {
  const keys = new Set(previous.map(row => normalized(row.text)));
  return rows.filter(row => keys.has(normalized(row.text)));
}
