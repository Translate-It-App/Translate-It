import { dataset as detectorDataset, regressionSamples } from '../language-detection-benchmark/dataset.mjs';
import { authoredScenarioPairs, authoredAmbiguousScenarios } from './authored-scenarios.mjs';

export const datasetVersion = '4.1.0';

// REVERSE means clear target-language main text plus incidental foreign material.
// FORWARD means meaningful non-target content makes reversal unsafe (even if the
// target-language scaffold may dominate detection). AMBIGUOUS is reserved for
// genuinely mixed or insufficient evidence. Labels are set on authored
// complete-text pairs, never inferred from detector or candidate output.
export const datasetMetadata = Object.freeze({
  datasetVersion,
  reviewStatus: 'Frozen dataset version; synthetic labels and linguistic naturalness have not received fluent-speaker review.',
  frozen: true,
  historicalCorpus: 'The original 75-case issue #483 corpus is absent from the checked repository.',
  labelRules: Object.freeze({
    REVERSE: 'Clear main language matches requested target; foreign content is incidental.',
    FORWARD: 'Meaningful non-target language content makes reversal unsafe.',
    AMBIGUOUS: 'Direction cannot reasonably be established.',
  }),
  labelStatus: 'Dedicated corpus labels are synthetic hypotheses; regression controls are known reproductions, detector regressions, or explicitly synthetic user-provided controls.',
  heldout: '102 synthetic held-out rows (51 related pairs), explicitly split by topic family; controls are excluded.',
  heldoutProvenance: Object.freeze({
    checkedReports: 'Available saved reports for current v4.0 and historical v2.0/v3.0, Chrome and Firefox.',
    comparison: 'No held-out row text matched report rows exactly or after NFKC, case, and punctuation normalization; IDs overlap older reports, content does not.',
    assessment: 'Absent from the available saved reports; this does not establish independent freshness.',
    limitations: 'Benchmark source files have no Git history because they are staged additions. External or unretained exposure cannot be excluded. The conversation record shows no candidate evaluation or report generation against this draft before this freeze.',
  }),
  syntheticCorpusNote: 'Complete synthetic sentence fixtures; linguistic naturalness and direction labels still require fluent-speaker review.',
});

const scripts = { fa: 'arabic', ar: 'arabic', ru: 'cyrillic', ja: 'japanese', ko: 'hangul', hi: 'devanagari', 'zh-cn': 'han', en: 'latin', fr: 'latin', de: 'latin', es: 'latin' };
const scriptPatterns = {
  latin: /\p{Script=Latin}/u, arabic: /\p{Script=Arabic}/u, cyrillic: /\p{Script=Cyrillic}/u,
  japanese: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
  hangul: /\p{Script=Hangul}/u, devanagari: /\p{Script=Devanagari}/u, han: /\p{Script=Han}/u,
};
const scriptRelationFor = (text, target) => {
  const targetPattern = scriptPatterns[scripts[target]];
  if (!targetPattern) {
    const families = Object.values(scriptPatterns).filter((pattern) => [...text].some((char) => pattern.test(char)));
    return families.length > 1 ? 'mixed-script' : 'same-script';
  }
  return [...text].some((char) => /[\p{L}\p{M}]/u.test(char) && !targetPattern.test(char)) ? 'mixed-script' : 'same-script';
};
const reverseFor = (language, target) => language === target ? (target === 'en' ? 'fa' : 'en') : (target === 'en' ? 'fa' : 'en');
const lengthBandFor = (text, language) => {
  const cjk = ['ja', 'ko', 'zh-cn'].includes(language);
  return text.length <= (cjk ? 55 : 75) ? 'short' : text.length <= (cjk ? 115 : 150) ? 'medium' : 'long';
};
const settings = { enabled: true, mode: 'interactive' };

const foreignLanguageByTarget = { fa: 'en', ar: 'en', ru: 'en', ja: 'en', ko: 'en', hi: 'en', 'zh-cn': 'en', en: 'fr', fr: 'de', de: 'es', es: 'fr' };
const foreignTermPositionsFor = (text, terms) => {
  const positions = terms.map((term) => {
    const start = text.indexOf(term);
    if (start < 0) return null;
    const midpoint = (start + term.length / 2) / text.length;
    return midpoint < 0.25 ? 'beginning' : midpoint > 0.75 ? 'end' : 'middle';
  }).filter(Boolean);
  return [...new Set(positions)];
};
const foreignTermPositionFor = (positions) => positions.length === 1 ? positions[0] : 'distributed';
const makePrimaryRow = ({ language, scenario, kind, text, foreignTerms, category, expectedDirection }) => {
  const group = `pair-${language}-${scenario.key}`;
  const relation = scriptRelationFor(text, language);
  const lengthBand = lengthBandFor(text, language);
  const positions = foreignTermPositionsFor(text, foreignTerms);
  return {
    id: `${group}-${kind}`, text, requestedSource: 'auto', requestedTarget: language,
    reverseDestination: reverseFor(language, language), settings: { ...settings }, mode: 'interactive',
    expectedDirection, category,
    scenarioTags: [category, 'direction-specific-multilingual', `${kind}-intent`, `${lengthBand}-text`],
    labelRationale: kind === 'positive'
      ? `${foreignTerms.join(', ')} appears as incidental ${foreignLanguageByTarget[language]} content in a complete ${language} sentence whose main message matches the target.`
      : `${foreignTerms.join(', ')} carries meaningful ${foreignLanguageByTarget[language]} message content in context, so reversing the direction would omit information.`,
    split: scenario.split, language, dominantLanguage: language,
    scriptRelation: relation, relatedGroup: group, pairId: group, matchedGroup: group,
    nativeEvidenceExpectation: 'target-favored', labelIntent: kind,
    contentIntent: kind === 'positive' ? 'incidental' : 'meaningful',
    foreignLanguage: scenario.foreignLanguage, foreignTerms, foreignTermPositions: positions,
    foreignTermPosition: foreignTermPositionFor(positions),
    lengthBand, scenarioKey: scenario.key, topicFamily: scenario.topicFamily,
  };
};

const primaryInteractiveAutoDataset = [];
for (const [language, scenarios] of Object.entries(authoredScenarioPairs)) {
  for (const scenario of scenarios) {
    primaryInteractiveAutoDataset.push(
      makePrimaryRow({ language, scenario, kind: 'positive', text: scenario.positiveText,
        foreignTerms: scenario.positiveForeignTerms, category: scenario.positiveCategory, expectedDirection: 'REVERSE' }),
      makePrimaryRow({ language, scenario, kind: 'negative', text: scenario.negativeText,
        foreignTerms: scenario.negativeForeignTerms, category: scenario.negativeCategory, expectedDirection: 'FORWARD' }),
    );
  }
}

for (const [language, text] of Object.entries(authoredAmbiguousScenarios)) {
  const foreignTerms = [...text.matchAll(/[«「“"]([^»」”"]+)[»」”"]/gu)].map(([, term]) => term);
  const foreignTermPositions = foreignTermPositionsFor(text, foreignTerms);
  primaryInteractiveAutoDataset.push({
    id: `scenario-${language}-ambiguous-message`, text, requestedSource: 'auto', requestedTarget: language,
    reverseDestination: reverseFor(language, language), settings: { ...settings }, mode: 'interactive',
    expectedDirection: 'AMBIGUOUS', category: 'ambiguous-intent',
    scenarioTags: ['ambiguous-intent', 'direction-specific-multilingual'],
    labelRationale: 'The sentence combines a cancellation with a potentially actionable availability message; intended translation direction depends on context.',
    split: 'development', language, dominantLanguage: language, scriptRelation: scriptRelationFor(text, language),
    lengthBand: lengthBandFor(text, language), foreignLanguage: foreignLanguageByTarget[language],
    foreignTerms, foreignTermPositions, foreignTermPosition: foreignTermPositionFor(foreignTermPositions),
    relatedGroup: `ambiguous-${language}`, topicFamily: 'ambiguous-intent',
  });
}

const baselinePreservationDataset = detectorDataset
  .filter((row) => typeof row.expected === 'string' && row.text.trim())
  .map((row) => ({
    id: `baseline-${row.id}`, text: row.text, requestedSource: 'auto', requestedTarget: row.expected,
    reverseDestination: reverseFor(row.expected, row.expected), settings: { ...settings }, mode: 'interactive',
    expectedDirection: 'REVERSE', category: 'baseline-preservation',
    scenarioTags: ['baseline-preservation'], labelRationale: `Existing clear detector sample preserved independently; target equals expected language ${row.expected}.`,
    split: 'baseline-preservation', language: row.expected, dominantLanguage: row.expected,
    scriptRelation: scriptRelationFor(row.text, row.expected),
    relatedGroup: `baseline-${row.id}`,
  }));

const regressionControls = regressionSamples.map((sample) => {
  const language = sample.expected ?? ({ 'regression-ru-embedded-english': 'ru', 'regression-en-embedded-han': 'en' })[sample.id];
  const expectedDirection = ['regression-ru-embedded-english', 'regression-en-embedded-han'].includes(sample.id) ? 'FORWARD' : 'REVERSE';
  const target = expectedDirection === 'FORWARD' ? (language === 'en' ? 'fa' : 'en') : language;
  return {
    id: sample.id, text: sample.text, requestedSource: 'auto', requestedTarget: target,
    reverseDestination: reverseFor(language, target), expectedDetectorLanguage: sample.expected,
    settings: { ...settings }, mode: 'interactive', expectedDirection, category: 'detector-regression-control',
    scenarioTags: ['regression-control', 'detector-regression-control'],
    labelRationale: sample.id === 'regression-ru-embedded-english'
      ? 'Known detector regression preserved verbatim; the embedded command to wait is meaningful content, so reversal is unsafe (FORWARD).'
      : sample.id === 'regression-sr-dual-script'
        ? 'Known Serbian detector regression preserved verbatim; both scripts express Serbian, so the target-matching direction is REVERSE.'
        : sample.id === 'regression-en-cyrillic-name'
          ? 'Known English detector regression preserved verbatim; Наташа is an incidental proper name, so REVERSE is appropriate.'
          : `Known detector regression input preserved verbatim; direction independently labeled ${expectedDirection}.`,
    split: 'regression-control', language, dominantLanguage: language, scriptRelation: scriptRelationFor(sample.text, target),
    relatedGroup: sample.id,
  };
});

const userControls = [
  ['regression-persian-exact-user-input', 'این یک آزمایش برای جابه‌جایی Language می‌باشد.', 'persian-exact-reproduction', 'Verbatim user-provided reproduction.'],
  ['regression-cpu-persian-1', 'مصرف CPU در این برنامه بسیار بالاست.', 'synthetic-cpu-regression', 'Synthetic user-provided CPU regression control, not historical reproduction.'],
  ['regression-cpu-persian-2', 'برای کاهش مصرف CPU باید تنظیمات برنامه را تغییر دهید.', 'synthetic-cpu-regression', 'Synthetic user-provided CPU regression control, not historical reproduction.'],
  ['regression-cpu-persian-3', 'دمای CPU بعد از اجرای برنامه افزایش پیدا کرد.', 'synthetic-cpu-regression', 'Synthetic user-provided CPU regression control, not historical reproduction.'],
].map(([id, text, category, rationale]) => ({
  id, text, requestedSource: 'auto', requestedTarget: 'fa', reverseDestination: 'en',
  settings: { ...settings, bilingual: true }, mode: 'interactive', expectedDirection: 'REVERSE',
  category, scenarioTags: ['regression-control', category], labelRationale: rationale,
   split: 'regression-control', language: 'fa', dominantLanguage: 'fa',
   relatedGroup: id, scriptRelation: scriptRelationFor(text, 'fa'),
}));

const policyText = 'We received your message and will reply before the office closes.';
const policyRows = [
  { id: 'policy-global-bilingual-disabled', productionMode: 'interactive', interaction: 'interactive', source: 'auto', settings: { bilingual: false, enabled: true }, expectedDirection: 'FORWARD', rationale: 'Global Bilingual is disabled; the interaction mode switch remains enabled, but production policy prevents a reverse action.' },
  { id: 'policy-unsupported-provider', productionMode: 'interactive', interaction: 'interactive', source: 'auto', settings: { supported: false, enabled: true }, expectedDirection: 'FORWARD', rationale: 'The provider does not support Bilingual; production capability gating prevents a reverse action.' },
  { id: 'policy-explicit-source', productionMode: 'interactive', interaction: 'interactive', source: 'fr', settings: { enabled: true }, expectedDirection: 'REVERSE', rationale: 'An explicit non-AUTO source does not itself forbid LanguageSwappingService from reversing when trusted detection matches target en.' },
  { id: 'policy-dictionary-auto-exception', productionMode: 'Dictionary', interaction: 'non-interactive', source: 'auto', settings: { bilingual: false, enabled: true }, expectedDirection: 'REVERSE', rationale: 'Dictionary AUTO uses the production exception to global Bilingual disable and reverses for a trusted target match.' },
  { id: 'policy-structured-select-element', productionMode: 'structured', interaction: 'interactive', source: 'auto', settings: { supported: true, enabled: true }, expectedDirection: 'REVERSE', rationale: 'Select Element uses the structured source resolver; clear trusted English target text resolves to reverse destination fr.' },
  { id: 'policy-popup-enabled', productionMode: 'popup', interaction: 'interactive', source: 'auto', settings: { enabled: true }, expectedDirection: 'REVERSE', rationale: 'Popup translation is enabled and eligible; trusted English target detection permits reversal.' },
  { id: 'policy-popup-switch-disabled', productionMode: 'popup', interaction: 'interactive', source: 'auto', settings: { enabled: false }, expectedDirection: 'FORWARD', rationale: 'The Popup-specific Bilingual mode switch is disabled, so production policy keeps the requested direction.' },
  { id: 'policy-field-enabled', productionMode: 'field', interaction: 'interactive', source: 'auto', settings: { enabled: true }, expectedDirection: 'REVERSE', rationale: 'Field translation is enabled and eligible; trusted English target detection permits reversal.' },
  { id: 'policy-field-switch-disabled', productionMode: 'field', interaction: 'interactive', source: 'auto', settings: { enabled: false }, expectedDirection: 'FORWARD', rationale: 'The Field-specific Bilingual mode switch is disabled, so production policy keeps the requested direction.' },
].map(({ id, productionMode, interaction, source, settings: controlSettings, expectedDirection, rationale }) => ({
  id, text: policyText, policyControlText: policyText, requestedSource: source,
  requestedTarget: 'en', reverseDestination: 'fr', productionMode, interaction,
  settings: controlSettings, mode: 'interactive', expectedDirection, category: 'policy-control',
  scenarioTags: ['policy-control', id], labelRationale: rationale,
  split: 'policy-control', language: 'en', dominantLanguage: 'en',
  scriptRelation: scriptRelationFor(policyText, 'en'), relatedGroup: id,
}));

export { primaryInteractiveAutoDataset, baselinePreservationDataset };
export const dataset = Object.freeze([
  ...primaryInteractiveAutoDataset, ...baselinePreservationDataset, ...regressionControls, ...userControls, ...policyRows,
]);
