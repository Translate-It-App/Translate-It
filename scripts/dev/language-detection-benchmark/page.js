import browser from 'webextension-polyfill';
import { isTrustedSourceDetection, LanguageDetectionService } from '@/shared/services/LanguageDetectionService.js';
import { getCanonicalCode, LANGUAGE_CODE_TO_NAME_MAP } from '@/shared/config/languageConstants.js';
import { getLanguageDetectionPreferencesAsync } from '@/shared/config/config.js';
import { dataset, supportedLanguages, datasetGaps } from './dataset.mjs';
import { isStrictScored, makeReport, matchesExpected, scoreAccuracy } from './report.mjs';

const $ = selector => document.querySelector(selector);
const supportedSet = new Set(supportedLanguages);
const normalize = code => {
  if (!code || ['und', 'unknown'].includes(String(code).toLowerCase())) return null;
  const canonical = getCanonicalCode(String(code));
  if (supportedSet.has(canonical)) return canonical;
  const primary = canonical.split('-')[0];
  return supportedSet.has(primary) ? primary : canonical;
};
const classify = code => !code ? 'unknown' : LANGUAGE_CODE_TO_NAME_MAP[code] ? 'supported' : 'unsupported';
let latestReport = null;
let running = false;

for (const code of supportedLanguages) {
  const option = document.createElement('option');
  option.value = code;
  option.textContent = `${code} — ${LANGUAGE_CODE_TO_NAME_MAP[code]}`;
  $('#expected').append(option);
}

async function compare(sample) {
  const serviceStart = performance.now();
  const service = await LanguageDetectionService.detectDetailed(sample.text);
  const serviceMs = performance.now() - serviceStart;

  const nativeStart = performance.now();
  let native;
  try {
    native = await browser.i18n.detectLanguage(sample.text);
  } catch (error) {
    native = { languages: [], error: String(error?.message ?? error) };
  }
  const nativeMs = performance.now() - nativeStart;
  const rawNative = native?.languages?.[0]?.language ?? null;
  const canonicalService = normalize(service.language);
  const canonicalNative = normalize(rawNative);
  return {
    ...sample,
    accuracy: scoreAccuracy(sample, { service: canonicalService, native: canonicalNative }),
    service: {
      language: canonicalService,
      rawLanguage: service.language,
      confidence: service.confidence,
      reliable: service.reliable,
      percentage: service.percentage,
      provenance: service.provenance,
      mixedLanguage: service.mixedLanguage,
      trustedSource: isTrustedSourceDetection(service),
      ms: serviceMs,
      status: classify(canonicalService),
    },
    native: {
      language: canonicalNative,
      rawLanguage: rawNative,
      reliable: native?.isReliable ?? null,
      percentage: native?.languages?.[0]?.percentage ?? null,
      mixedLanguage: new Set((native?.languages ?? [])
        .filter(item => item?.language && Number.isFinite(item.percentage) && item.percentage > 0)
        .map(item => getCanonicalCode(item.language))).size > 1,
      error: native?.error ?? null,
      ms: nativeMs,
      status: native?.error != null ? 'error' : classify(canonicalNative),
    },
  };
}

function makeArtifact(rows, effectiveDetectionPreferences) {
  return makeReport({
    schemaVersion: 2,
    evaluation: {
      scope: 'language detection only',
      bilingualDirectionCorrectness: 'not measured; do not infer direction correctness from detector accuracy or mixed-language status',
    },
    source: __SOURCE_METADATA__,
    browser: {
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      uiLanguage: browser.i18n.getUILanguage(),
      extensionVersion: browser.runtime.getManifest().version,
      api: 'browser.i18n.detectLanguage',
    },
    effectiveDetectionPreferences,
    dataset: {
      coverageBasis: 'LANGUAGE_NAME_TO_CODE_MAP canonicalized by getCanonicalCode; this is the production detector language map, not provider-specific language coverage',
      total: rows.length,
      productionDetectorLanguageCount: supportedLanguages.length,
      supportedLanguages,
      curatedLanguageCoverage: supportedLanguages.filter(code => !datasetGaps.includes(code)),
      runExpectedLanguages: [...new Set(rows.filter(isStrictScored).map(row => row.expected))].sort(),
      runAccuracyExcludedLanguages: [...new Set(rows.filter(row => row.accuracyScope === 'out-of-map').map(row => row.expected))].sort(),
      gaps: datasetGaps,
    },
    rows,
  });
}

function cell(row, text, className) {
  const td = document.createElement('td');
  td.textContent = text;
  if (className) td.className = className;
  row.append(td);
}
function table(headers, bodyRows) {
  const tableNode = document.createElement('table');
  const thead = document.createElement('thead');
  const heading = document.createElement('tr');
  for (const item of headers) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = item;
    heading.append(th);
  }
  thead.append(heading);
  const tbody = document.createElement('tbody');
  for (const values of bodyRows) {
    const tr = document.createElement('tr');
    for (const value of values) cell(tr, value.text, value.className);
    tbody.append(tr);
  }
  tableNode.append(thead, tbody);
  return tableNode;
}
const ms = value => Number.isFinite(value) ? `${value.toFixed(2)} ms` : '—';
const pct = value => value == null ? '—' : `${(value * 100).toFixed(1)}%`;

function render(report) {
  const summary = report.summary;
  $('#overall').replaceChildren(table(
    ['Implementation', 'Accuracy', 'Correct / scored', 'Unknown', 'Unsupported', 'Mixed', 'Trusted source', 'API errors', 'Mean / median / p95 latency'],
    ['service', 'native'].map(key => {
      const value = summary[key];
      return [
        { text: key === 'service' ? 'Production service' : 'Native browser API' },
        { text: pct(value.accuracy) },
        { text: `${value.correct} / ${value.total}` },
        { text: String(value.unknown) },
        { text: String(value.unsupported) },
        { text: String(value.mixedLanguage) },
        { text: key === 'service' ? String(value.trustedSource) : '—' },
        { text: key === 'native' ? String(summary.nativeApiErrors.total) : '—' },
        { text: `${ms(value.latency.meanMs)} / ${ms(value.latency.medianMs)} / ${ms(value.latency.p95Ms)}` },
      ];
    }),
  ));
  const categories = new Set([
    ...Object.keys(summary.byCategory.service),
    ...Object.keys(summary.byCategory.native),
  ]);
  $('#per-category').replaceChildren(table(
    ['Input category', 'Service accuracy', 'Service n', 'Native accuracy', 'Native n', 'Native API errors'],
    [...categories].sort().map(category => {
      const service = summary.byCategory.service[category];
      const native = summary.byCategory.native[category];
      return [
        { text: category },
        { text: service ? pct(service.accuracy) : '—' },
        { text: service ? String(service.total) : '0' },
        { text: native ? pct(native.accuracy) : '—' },
        { text: native ? String(native.total) : '0' },
        { text: String(native?.errors ?? 0) },
      ];
    }),
  ));
  $('#per-language').replaceChildren(table(
    ['Language', 'Service accuracy', 'Service n', 'Native accuracy', 'Native n', 'Native API errors'],
    report.dataset.supportedLanguages.map(code => {
      const service = summary.service.perLanguage[code];
      const native = summary.native.perLanguage[code];
      return [
        { text: `${code} — ${LANGUAGE_CODE_TO_NAME_MAP[code]}` },
        { text: service ? pct(service.accuracy) : '—' },
        { text: service ? String(service.total) : '0' },
        { text: native ? pct(native.accuracy) : '—' },
        { text: native ? String(native.total) : '0' },
        { text: String(native?.errors ?? 0) },
      ];
    }),
  ));
  $('#results').replaceChildren(table(
    ['ID', 'Category', 'Expected', 'Text', 'Service result / time · mixed · trusted', 'Native result / time · mixed', 'Outcome'],
    report.rows.map(row => {
      const serviceCorrect = matchesExpected(row, row.service.language);
      const nativeCorrect = matchesExpected(row, row.native.language);
      const outcome = row.accuracyScope === 'out-of-map'
        ? 'historical out-of-map sample · excluded from scoring'
        : row.expected == null
        ? 'special input'
        : `${serviceCorrect ? 'service correct' : 'service miss'} · ${row.native.status === 'error' ? 'native API error' : nativeCorrect ? 'native correct' : 'native miss'}`;
      const className = outcome === 'special input' ? 'muted' : serviceCorrect && nativeCorrect ? 'good' : 'bad';
      return [
        { text: row.id },
        { text: row.category },
        { text: row.expected ?? '—' },
        { text: row.text, className: 'text' },
        { text: `${row.service.rawLanguage ?? 'unknown'} · ${row.service.confidence ?? '—'} · reliable ${row.service.reliable ?? '—'} · ${row.service.percentage == null ? '—' : `${row.service.percentage}%`} · ${ms(row.service.ms)} · mixed ${row.service.mixedLanguage} · trusted ${row.service.trustedSource}${row.service.provenance ? ` · ${row.service.provenance}` : ''}` },
        { text: `${row.native.rawLanguage ?? 'unknown'} · ${ms(row.native.ms)} · mixed ${row.native.mixedLanguage}${row.native.percentage == null ? '' : ` · ${row.native.percentage}%`}${row.native.error != null ? ` · API error: ${row.native.error || '(empty message)'}` : ''}` },
        { text: outcome, className },
      ];
    }),
  ));
  $('#export').disabled = false;
  $('#copy').disabled = false;
}

async function run(rows, label) {
  if (running) return;
  running = true;
  $('#run-all').disabled = true;
  $('#run-custom').disabled = true;
  const results = [];
  try {
    let effectiveDetectionPreferences = null;
    try {
      effectiveDetectionPreferences = await getLanguageDetectionPreferencesAsync();
    } catch (error) {
      effectiveDetectionPreferences = { unavailable: String(error?.message ?? error) };
    }
    for (let index = 0; index < rows.length; index++) {
      results.push(await compare(rows[index]));
      if (index % 10 === 0 || index === rows.length - 1) $('#status').textContent = `${label}: ${index + 1}/${rows.length}`;
    }
    latestReport = makeArtifact(results, effectiveDetectionPreferences);
    render(latestReport);
    $('#status').textContent = `${label} complete · ${latestReport.summary.scoredSamples} scored · ${datasetGaps.length} dataset gaps`;
  } catch (error) {
    $('#status').textContent = `Benchmark failed: ${error?.message ?? error}`;
  } finally {
    running = false;
    $('#run-all').disabled = false;
    $('#run-custom').disabled = false;
  }
}

$('#run-all').addEventListener('click', () => void run(dataset, 'Complete dataset'));
  $('#run-custom').addEventListener('click', () => {
  const text = $('#custom-text').value;
  if (!text.trim()) { $('#status').textContent = 'Enter non-empty custom text.'; return; }
  const expected = $('#expected').value || null;
  void run([{
    id: 'custom',
    expected,
    acceptableLanguages: ['tl', 'fil'].includes(expected) ? ['tl', 'fil'] : expected ? [expected] : undefined,
    category: expected ? 'custom' : 'ambiguous-custom',
    text,
  }], 'Custom text');
});
$('#open-tab').addEventListener('click', () => {
  void browser.tabs.create({ url: browser.runtime.getURL('harness.html') });
});
function exportJson() {
  return JSON.stringify(latestReport, null, 2);
}
$('#export').addEventListener('click', () => {
  if (!latestReport) return;
  const url = URL.createObjectURL(new Blob([exportJson()], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'translate-it-language-detection-benchmark.json';
  link.click();
  URL.revokeObjectURL(url);
});
$('#copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(exportJson());
    $('#status').textContent = 'JSON copied.';
  } catch {
    $('#status').textContent = 'Clipboard unavailable; use Export JSON instead.';
  }
});
