import { fingerprint } from './fingerprint.mjs';

export function instrumentDetector(api, onCall) {
  const original = api.detectLanguage;
  function wrapped(...args) {
    const started = performance.now();
    let output;
    try {
      output = Reflect.apply(original, this, args);
    } catch (error) {
      onCall({ durationMs: performance.now() - started, error: String(error) });
      throw error;
    }
    Promise.resolve(output).then(
      result => onCall({ durationMs: performance.now() - started, error: null,
        languages: Array.isArray(result?.languages) ? result.languages : null }),
      error => onCall({ durationMs: performance.now() - started, error: String(error) }),
    );
    return output;
  }
  api.detectLanguage = wrapped;
  return () => { api.detectLanguage = original; };
}

const modeNames = {
  interactive: 'Popup_Translate', popup: 'Popup_Translate', field: 'Field',
  Dictionary: 'Dictionary_Translation', dictionary: 'Dictionary_Translation', selection: 'Selection',
  structured: 'Select_Element', 'select-element': 'Select_Element',
};
export const resolveMode = (value, modes) => {
  const name = modeNames[value];
  if (name && modes[name]) return modes[name];
  if (Object.values(modes).includes(value)) return value;
  throw new Error(`Unsupported production mode: ${value}`);
};

export function coordinatorInput(row, modes) {
  const mode = resolveMode(row.productionMode ?? row.mode ?? 'interactive', modes);
  const originalMode = resolveMode(row.originalMode ?? row.productionMode ?? row.mode ?? 'interactive', modes);
  return {
    text: row.text,
    source: row.requestedSource,
    target: row.requestedTarget,
    options: {
      mode, originalMode, originalSourceLang: row.reverseDestination,
      originalTargetLang: row.requestedTarget, reverseDestination: row.reverseDestination,
    },
  };
}

export function effectiveSettings(row, defaults, modes) {
  const setting = row.settings ?? {};
  const mode = resolveMode(row.productionMode ?? row.mode ?? 'interactive', modes);
  const modeEnabled = setting.enabled ?? true;
  const nextModes = { ...defaults, [mode]: modeEnabled };
  if (mode === modes.Field && Object.hasOwn(nextModes, 'field')) nextModes.field = modeEnabled;
  return {
    BILINGUAL_TRANSLATION: setting.bilingual ?? true,
    BILINGUAL_TRANSLATION_MODES: nextModes,
  };
}

export function validateCapture(rows, results, knownResults = new Map()) {
  if (!Array.isArray(results) || results.length !== rows.length) throw new Error('Capture length mismatch');
  if (rows.some((row, i) => results[i]?.id !== row.id)) throw new Error('Capture IDs or order mismatch');
  if (results.some(result => !['complete', 'invalid', 'unavailable'].includes(result.status))) {
    throw new Error('Capture contains an unknown execution status');
  }
  const seen = knownResults;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i], result = results[i];
    if (!result.inputFingerprint || !result.scenarioFingerprint || !result.configurationFingerprint
      || (result.status === 'complete' && (!result.effectivePair || typeof result.effectivePair.source !== 'string'
      || !result.effectivePair.source || typeof result.effectivePair.target !== 'string' || !result.effectivePair.target))) {
      throw new Error(`Incomplete capture evidence: ${row.id}`);
    }
    if ((!result.reusedFrom && (!Number.isFinite(result.wallMs) || result.wallMs < 0))
      || !Number.isInteger(result.detectorCalls)
      || result.detectorCalls < 0 || !Array.isArray(result.detectorMs)
      || result.detectorMs.length !== result.detectorCalls
      || !Array.isArray(result.detectorEvidence) || result.detectorEvidence.length !== result.detectorCalls
      || result.detectorMs.some(ms => !Number.isFinite(ms) || ms < 0)
      || !Number.isInteger(result.detectorErrors) || result.detectorErrors < 0 || result.detectorErrors > result.detectorCalls) {
      throw new Error(`Invalid timing or detector accounting: ${row.id}`);
    }
    if (!result.reusedFrom && (!Number.isInteger(result.detectorCallStart) || !Number.isInteger(result.detectorCallEnd)
      || result.detectorCallEnd - result.detectorCallStart !== result.detectorCalls
      || result.detectorCallStart < 0)) throw new Error(`Invalid detector trace range: ${row.id}`);
    if (result.reusedFrom) {
      const original = seen.get(result.reusedFrom);
      if (!original || original.inputFingerprint !== result.inputFingerprint
        || original.configurationFingerprint !== result.configurationFingerprint
        || JSON.stringify(original.effectivePair ?? null) !== JSON.stringify(result.effectivePair ?? null)
        || original.status !== result.status || original.error !== result.error || original.reason !== result.reason
        || result.detectorCalls !== 0 || result.detectorMs.length || result.wallMs !== null) {
        throw new Error(`Invalid alias evidence: ${row.id}`);
      }
    } else {
      seen.set(row.id, result);
    }
  }
  return true;
}

export function decisionFingerprint({ execution, providerId, input, effectiveSettings }) {
  return JSON.stringify({ execution, providerId, input, effectiveSettings });
}

export async function executeOnce(cache, key, id, execute) {
  if (cache.has(key)) {
    const source = cache.get(key);
    return { ...source, id, reusedFrom: source.id, uniqueExecution: false,
      wallMs: null, detectorCalls: 0, detectorMs: [], detectorEvidence: [], detectorErrors: 0, detectorCallStart: null, detectorCallEnd: null };
  }
  const result = { ...await execute(), id, uniqueExecution: true };
  cache.set(key, result);
  return result;
}

export async function validateCaptureFingerprints(capture) {
  if (!capture || !capture.datasets || Array.isArray(capture.datasets)
    || !capture.configuration || Array.isArray(capture.configuration)
    || typeof capture.datasetFingerprint !== 'string'
    || typeof capture.configurationFingerprint !== 'string'
    || capture.datasetFingerprint !== await fingerprint(capture.datasets)
    || capture.configurationFingerprint !== await fingerprint(capture.configuration)) {
    throw new Error('Capture aggregate dataset or configuration fingerprint mismatch.');
  }
  return true;
}

export function validateBrowserIdentity(browser, version, context) {
  const versionPattern = /^\d+(?:\.\d+){1,3}$/u;
  const hostPatterns = { chrome: /^[a-p]{32}$/u, firefox: /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu };
  let url;
  try { url = new URL(context); } catch { /* invalid execution context */ }
  if (!hostPatterns[browser] || typeof version !== 'string' || !versionPattern.test(version) || !url
    || url.protocol !== (browser === 'chrome' ? 'chrome-extension:' : 'moz-extension:')
    || !hostPatterns[browser].test(url.hostname) || url.pathname !== '/harness.html'
    || url.port || url.search || url.hash || url.username || url.password) {
    throw new Error('Invalid browser identity or extension execution context');
  }
  return true;
}
