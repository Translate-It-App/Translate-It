/* global __PRODUCTION_PROVENANCE__ */
import { providerCoordinator } from '@/features/translation/core/ProviderCoordinator.js';
import browser from 'webextension-polyfill';
import { resolveOperationSourceLanguage } from '@/features/translation/core/OperationSourceLanguageResolver.js';
import { GoogleTranslateProvider } from '@/features/translation/providers/GoogleTranslate.js';
import { VajehyabProvider } from '@/features/translation/providers/VajehyabProvider.js';
import { CONFIG, TranslationMode } from '@/shared/config/config.js';
import { storageManager } from '@/shared/storage/core/StorageCore.js';
import direction from './data/direction.json';
import safety from './data/safety.json';
import directionControls from './data/controls.json';
import safetyControls from './data/safety-controls.json';
import baseline from './data/baseline-preservation.json';
import { coordinatorInput, decisionFingerprint, effectiveSettings, executeOnce, instrumentDetector, validateCapture } from './runtime.mjs';
import { fingerprint } from './fingerprint.mjs';
import { createRunLifecycle } from './run-lifecycle.mjs';

const provider = new GoogleTranslateProvider();
provider._batchTranslate = async (_texts, source, target) => `${source}->${target}`;
provider.translate = async () => { throw new Error('Unexpected provider transport path'); };
const unsupportedProvider = new VajehyabProvider();
unsupportedProvider._batchTranslate = async (_texts, source, target) => `${source}->${target}`;
unsupportedProvider.translate = async () => { throw new Error('Unexpected provider transport path'); };
const storageKeys = ['BILINGUAL_TRANSLATION', 'BILINGUAL_TRANSLATION_MODES', 'LANGUAGE_DETECTION_PREFERENCES'];
const unsupportedCapabilityControl = row => row.id === 'policy-unsupported-provider';
const stableJson = value => JSON.stringify(value, (_key, current) =>
  current && typeof current === 'object' && !Array.isArray(current)
    ? Object.fromEntries(Object.entries(current).sort(([a], [b]) => a.localeCompare(b))) : current);

async function runCoordinator(row, trace) {
  const activeProvider = unsupportedCapabilityControl(row) ? unsupportedProvider : provider;
  const input = coordinatorInput(row, TranslationMode);
  const started = performance.now();
  const firstCall = trace.length;
  try {
    const result = await providerCoordinator.execute(activeProvider, input.text, input.source, input.target, input.options);
    return { id: row.id, status: 'complete',
      effectivePair: { source: result.sourceLanguage, target: result.targetLanguage },
      detectedLanguage: result.detectedLanguage, wallMs: performance.now() - started,
      detectorCallStart: firstCall, detectorCallEnd: trace.length };
  } catch (error) {
    return { id: row.id, status: 'invalid', error: String(error),
      wallMs: performance.now() - started, detectorCallStart: firstCall, detectorCallEnd: trace.length };
  }
}

async function runResolver(row, trace) {
  const mode = TranslationMode.Select_Element;
  const firstCall = trace.length;
  const started = performance.now();
  try {
    const result = await resolveOperationSourceLanguage({
      text: row.text, sourceLanguage: row.requestedSource, originalSourceLanguage: row.reverseDestination,
      targetLanguage: row.requestedTarget, mode, originalMode: mode, supportsBilingual: true,
    });
    return { id: row.id, status: 'complete',
      effectivePair: { source: result.effectiveSourceLanguage, target: result.effectiveTargetLanguage },
      detectedLanguage: result.detectedSourceLanguage ?? result.detection?.language,
      wallMs: performance.now() - started, detectorCallStart: firstCall, detectorCallEnd: trace.length };
  } catch (error) {
    return { id: row.id, status: 'invalid', error: String(error),
      wallMs: performance.now() - started, detectorCallStart: firstCall, detectorCallEnd: trace.length };
  }
}

globalThis.bilingualDirectionReady = false;
const runButton = document.querySelector('#run');
const status = document.querySelector('#status');
const output = document.querySelector('#output');
const runLifecycle = createRunLifecycle({ button: runButton, status, output });
runButton.addEventListener('click', () => runLifecycle(async () => {
  let previous;
  let hasPrevious = false;
  let restoreDetector;
  const trace = [];
  const captures = {};
  const effectiveConfigurations = {};
  const executionCache = new Map();
  const validatedExecutions = new Map();
  let capture;
  let cleanupError;
  try {
    previous = await storageManager.getFresh(storageKeys);
    hasPrevious = true;
    restoreDetector = instrumentDetector(browser.i18n, call => trace.push(call));
    const groups = {
      direction, safety,
      regressionControls: [...directionControls.filter(row => row.category !== 'policy-control'), ...safetyControls],
      policyControls: directionControls.filter(row => row.category === 'policy-control' && row.execution !== 'structured-resolver'),
      structuredResolverControls: directionControls.filter(row => row.execution === 'structured-resolver'),
      baselinePreservation: baseline,
    };
    for (const [name, rows] of Object.entries(groups)) {
      captures[name] = [];
      for (const row of rows) {
        const requested = effectiveSettings(row, CONFIG.BILINGUAL_TRANSLATION_MODES, TranslationMode);
        const settings = { ...requested,
          LANGUAGE_DETECTION_PREFERENCES: CONFIG.LANGUAGE_DETECTION_PREFERENCES };
        await storageManager.set(settings);
        const persistedSettings = await storageManager.getFresh(Object.keys(settings));
        const actualSettings = Object.fromEntries(Object.keys(settings).map(key => [key, persistedSettings[key]]));
        const mismatchedSetting = Object.keys(settings).find(key => !Object.hasOwn(persistedSettings, key)
          || stableJson(actualSettings[key]) !== stableJson(settings[key]));
        if (mismatchedSetting) throw new Error(`Effective setting ${mismatchedSetting} mismatch for ${row.id}: expected ${JSON.stringify(settings[mismatchedSetting])}, received ${JSON.stringify(actualSettings[mismatchedSetting])}`);
        effectiveConfigurations[row.id] = actualSettings;
        const start = trace.length;
        const resolver = name === 'structuredResolverControls';
        const input = resolver ? {
          execution: 'structured-resolver', providerId: 'OperationSourceLanguageResolver',
          input: { text: row.text, source: row.requestedSource, target: row.requestedTarget,
            reverseDestination: row.reverseDestination, mode: TranslationMode.Select_Element,
            originalMode: TranslationMode.Select_Element },
        } : {
          execution: 'ProviderCoordinator', providerId: unsupportedCapabilityControl(row) ? 'vajehyab' : 'google',
          input: coordinatorInput(row, TranslationMode),
        };
        const key = decisionFingerprint({ ...input, effectiveSettings: actualSettings });
        const result = await executeOnce(executionCache, key, row.id, async () => {
          const outcome = resolver ? await runResolver(row, trace) : await runCoordinator(row, trace);
          outcome.detectorCalls = trace.length - start;
          outcome.detectorMs = trace.slice(start).map(call => call.durationMs);
          outcome.detectorEvidence = trace.slice(start).map(call => call.languages);
          outcome.detectorErrors = trace.slice(start).filter(call => call.error).length;
          return outcome;
        });
        result.inputFingerprint = await fingerprint(input);
        result.scenarioFingerprint = await fingerprint(row);
        result.configurationFingerprint = await fingerprint(actualSettings);
        result.detectorEvidence ??= [];
        result.originalScenarioId = row.originalScenarioId ?? row.id;
        result.corpus = row.corpus ?? name;
        captures[name].push(result);
      }
      validateCapture(rows, captures[name], validatedExecutions);
    }
    if (!trace.length) throw new Error('Production execution made no native detector calls.');
    const datasets = Object.fromEntries(await Promise.all(Object.entries(groups)
      .map(async ([name, rows]) => [name, await fingerprint(rows)])));
    const configuration = { defaults: CONFIG.BILINGUAL_TRANSLATION_MODES,
      languageDetectionPreferences: CONFIG.LANGUAGE_DETECTION_PREFERENCES, effective: effectiveConfigurations };
    capture = {
      ...captures, detectorCallsObserved: trace.length, detectorErrors: trace.filter(call => call.error).length,
      executionAccounting: {
        uniqueExecutions: [...executionCache.values()].length,
        aliases: Object.values(captures).flat().filter(result => result.reusedFrom).length,
      },
      configuration, configurationFingerprint: await fingerprint(configuration),
      datasets, datasetFingerprint: await fingerprint(datasets),
      executionContext: location.href, browserVersion: navigator.userAgent,
      productionProvenance: __PRODUCTION_PROVENANCE__,
    };
  } finally {
    try { restoreDetector?.(); } catch (error) { cleanupError = error; }
    if (hasPrevious) {
      const restores = await Promise.allSettled(storageKeys.map(key => Object.hasOwn(previous, key)
        ? storageManager.set({ [key]: previous[key] })
        : storageManager.remove(key)));
      let restoreError = restores.find(result => result.status === 'rejected');
      if (!restoreError) {
        try {
          const restored = await storageManager.getFresh(storageKeys);
          const mismatch = storageKeys.find(key => Object.hasOwn(previous, key) !== Object.hasOwn(restored, key)
            || (Object.hasOwn(previous, key) && stableJson(previous[key]) !== stableJson(restored[key])));
          if (mismatch) restoreError = { reason: new Error(`Storage restoration mismatch for ${mismatch}`) };
        } catch (error) { restoreError = { reason: error }; }
      }
      if (restoreError) cleanupError = restoreError.reason;
    }
  }
  if (cleanupError) throw new Error(`Cleanup failed: ${cleanupError}`);
  return capture;
}));
globalThis.bilingualDirectionReady = true;
