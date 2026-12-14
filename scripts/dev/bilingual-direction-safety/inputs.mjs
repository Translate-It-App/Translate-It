import { CANDIDATE_CONFIGS, INCREMENTAL_CANDIDATE_CONFIGS } from '../bilingual-direction-benchmark/candidates.mjs';
import { scripts } from './structure.mjs';

export const replacement = CANDIDATE_CONFIGS['target-script-0.75'];
export const recovery = INCREMENTAL_CANDIDATE_CONFIGS['recovery-no-foreign-spans'];
export const policies = [{ id: 'baseline', type: 'production' }, replacement, recovery];

// Only this projection goes into the extension. Labels and IDs are joined after capture.
export function inputFor({ text, requestedSource, requestedTarget, reverseDestination, settings, mode }) {
  if (requestedSource !== 'auto' || mode !== 'interactive' || settings.mode !== mode
      || !settings.bilingual || !settings.enabled || !settings.supported || !scripts[requestedTarget]
      || requestedTarget === reverseDestination || text.length > 500) throw new Error('Unexpected safety scope');
  return {
    text, requestedSource, requestedTarget, reverseDestination, mode,
    bilingualEnabled: true, interactionEnabled: true, providerSupported: true,
    targetScript: scripts[requestedTarget],
  };
}

export function mixedEvidence(detection, languages, scriptCounts) {
  const families = new Set(Object.keys(scriptCounts).filter(s => s !== 'Other')
    .map(s => ['Han', 'Hangul', 'Hiragana', 'Katakana'].includes(s) ? 'CJK' : s));
  return Boolean(detection.mixedLanguage || families.size > 1
    || ['canonicalLanguage', 'language'].some(key => new Set(languages.map(item => item[key]).filter(Boolean)).size > 1));
}
