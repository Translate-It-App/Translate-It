import { Buffer } from 'node:buffer';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { describe, expect, it } from 'vitest';
import { fixtureSupportsSourceLanguage, inlineTranslationFixtures } from '../inline-translation-quality-benchmark/fixtures.mjs';
import { createStrategyInput, parseStrategyOutput } from '../inline-translation-quality-benchmark/strategies.mjs';
import { evaluateLiveReconstruction, restoreValidatedSpans } from '../inline-translation-quality-benchmark/reconstruction.mjs';
import { evaluateReplayEntry } from '../inline-translation-quality-benchmark/replay.mjs';
import { replayPaths, rateLimitedSkip, isConfirmedRateLimit, benchmarkOutputPaths } from '../inline-translation-quality-benchmark/replay-config.mjs';
import { buildReport, buildReplaySummary, renderMarkdownReport } from '../inline-translation-quality-benchmark/report.mjs';
import { collectTextNodes } from '../../../src/features/element-selection/core/DomTranslatorUtils.js';
import { GoogleTranslateV2Provider } from '../../../src/features/translation/providers/GoogleTranslateV2Provider.js';
import { GoogleTranslateProvider } from '../../../src/features/translation/providers/GoogleTranslate.js';
import { YandexTranslateProvider } from '../../../src/features/translation/providers/YandexTranslate.js';

const enabled = process.env.BENCH_LIVE === '1';
const selected = (key, fallback) => (process.env[key] ?? fallback).split(',').filter(Boolean);
const providers = {
  googlev2: GoogleTranslateV2Provider,
  googleclassic: GoogleTranslateProvider,
  yandex: YandexTranslateProvider,
};
const pairs = selected('BENCH_PAIRS', `${process.env.BENCH_SOURCE ?? 'en'}:${process.env.BENCH_TARGET ?? 'fa'}`)
  .map(pair => {
    const [sourceLanguage, targetLanguage] = pair.split(':');
    if (!sourceLanguage || !targetLanguage) throw new Error(`Invalid language pair: ${pair}`);
    return { sourceLanguage, targetLanguage };
  });
const strategyIds = selected('BENCH_STRATEGIES', 'A,B,C,D,E,F');
const fixtureIds = selected('BENCH_FIXTURES', 'readme-zero-pressure,readme-providers');
const providerIds = selected('BENCH_PROVIDERS', 'googlev2,googleclassic,yandex');
const repeats = Number(process.env.BENCH_REPEATS ?? 1);
const wait = ms => new Promise(resolveWait => setTimeout(resolveWait, ms));
const pauseMs = Number(process.env.BENCH_DELAY_MS ?? 700);

function productionSelectBaseline(root, paragraph, fixture) {
  const extractionRoot = fixture.category === 'interference' ? root : paragraph;
  return collectTextNodes(extractionRoot).map(item => item.text);
}

function textTargets(root) {
  const nodes = [];
  const visit = node => {
    for (const child of node.childNodes) child.nodeType === Node.TEXT_NODE ? nodes.push(child) : visit(child);
  };
  visit(root);
  return nodes.map((node, index) => ({ id: String(index + 1), node, original: node.nodeValue }));
}

function captureDOMSnapshot(root) {
  return {
    html: root.innerHTML,
    textTargets: textTargets(root),
    elements: [...root.querySelectorAll('*')].map(node => ({
      node,
      attributes: [...node.attributes].map(({ name, value }) => [name, value]),
    })),
  };
}

function identitiesAndAttributesMatch(root, snapshot) {
  const current = [...root.querySelectorAll('*')];
  return current.length === snapshot.elements.length && snapshot.elements.every(({ node, attributes }, index) =>
    current[index] === node
    && JSON.stringify([...node.attributes].map(({ name, value }) => [name, value])) === JSON.stringify(attributes),
  );
}

function exactSnapshotRestored(root, snapshot) {
  return root.innerHTML === snapshot.html
    && identitiesAndAttributesMatch(root, snapshot)
    && snapshot.textTargets.every(({ node, original }) => node.nodeValue === original);
}

async function translateChunk(provider, texts, sourceLanguage, targetLanguage) {
  const chunks = await provider._createChunks(texts);
  const outputs = [];
  const nativeFetch = globalThis.fetch;
  const observed = [];
  globalThis.fetch = async (input, init) => {
    const body = init?.body ?? '';
    observed.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof body === 'string' ? body : body.toString(),
      bytes: typeof body === 'string' ? Buffer.byteLength(body, 'utf8') : Buffer.byteLength(String(body), 'utf8'),
    });
    return nativeFetch(input, init);
  };
  try {
  for (let index = 0; index < chunks.length; index++) {
    const chunk = chunks[index];
    const result = await provider._translateChunk(
      chunk.texts, sourceLanguage, targetLanguage, 'Page', null, 0,
      chunk.texts.length, index, chunks.length,
    );
    outputs.push(...(Array.isArray(result) ? result : [result]));
  }
  return { outputs, batchCount: chunks.length, requests: observed };
  } catch (error) {
    error.benchmarkBatchCount = chunks.length;
    error.benchmarkRequests = observed;
    throw error;
  } finally {
    globalThis.fetch = nativeFetch;
  }
}

describe('inline translation quality live provider benchmark', () => {
  it('requires BENCH_OUTPUT to have a case-insensitive .json suffix and derives a distinct Markdown path', () => {
    expect(() => benchmarkOutputPaths('/tmp/report')).toThrow(/must end in \.json/i);
    expect(benchmarkOutputPaths('/tmp/report.json')).toEqual({
      json: '/tmp/report.json',
      markdown: '/tmp/report.md',
    });
    expect(benchmarkOutputPaths('/tmp/report.JSON')).toEqual({
      json: '/tmp/report.JSON',
      markdown: '/tmp/report.md',
    });
  });

  it.each(['/tmp/strict.JSON', '/tmp/strict.JsOn'])('derives strict replay output for mixed-case input suffix %s', input => {
    expect(replayPaths({ FILE: input }, {
      fileKey: 'FILE',
      comparisonKey: 'COMPARISON',
      outputKey: 'OUTPUT',
      defaultOutputSuffix: '.replayed.json',
    }).output).toBe('/tmp/strict.replayed.json');
  });

  const replayConfig = replayPaths(process.env, {
    fileKey: 'BENCH_REPLAY_FILE',
    comparisonKey: 'BENCH_REPLAY_COMPARISON',
    outputKey: 'BENCH_REPLAY_OUTPUT',
    defaultOutputSuffix: '.replayed.json',
  });
  it.skipIf(!replayConfig)('replays raw D/E/F provider outputs offline', async () => {
    const report = JSON.parse(await readFile(replayConfig.input, 'utf8'));
    const byId = new Map(inlineTranslationFixtures.map(fixture => [fixture.id, fixture]));
    for (const run of report.runs ?? []) {
      if (!['D', 'E', 'F'].includes(run.strategy)) continue;
      run.replayEvaluation = Array.isArray(run.output) && run.status === 'complete'
        ? evaluateReplayEntry(run, byId.get(run.fixture), document)
        : {
          status: Array.isArray(run.output) ? 'excluded-provider-run' : 'excluded-no-raw-output',
          inputMatches: null,
          exclusionReason: Array.isArray(run.output) ? 'provider-run-not-complete' : 'no-raw-output',
          markerSurvival: 'not-evaluated',
          reconstructionAttempted: false,
          reconstruction: 'not-attempted',
          restoration: 'not-attempted',
        };
    }
    report.replaySummary = buildReplaySummary(report.runs ?? []);
    await writeFile(replayConfig.output, `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`Replayed structural validations: ${replayConfig.output}\n`);
    expect(report.runs).toBeInstanceOf(Array);
  });

  it.skipIf(!enabled)('runs selected production provider request/parser paths and writes JSON/Markdown', async () => {
    const outputPaths = benchmarkOutputPaths(process.env.BENCH_OUTPUT);
    const selectedProviders = providerIds.map(id => {
      if (!providers[id]) throw new Error(`Unknown BENCH_PROVIDERS entry: ${id}`);
      return [id, providers[id]];
    });
    const requestedFixtures = fixtureIds.map(id => {
      const fixture = inlineTranslationFixtures.find(item => item.id === id);
      if (!fixture) throw new Error(`Unknown BENCH_FIXTURES entry: ${id}`);
      return fixture;
    });
    if (strategyIds.some(id => !['A', 'B', 'C', 'D', 'E', 'F'].includes(id))) {
      throw new Error('BENCH_STRATEGIES must be a subset of A,B,C,D,E,F.');
    }
    if (!Number.isInteger(repeats) || repeats < 1) throw new Error('BENCH_REPEATS must be a positive integer.');
    const selectedFixtures = requestedFixtures;
    const incompatible = selectedFixtures.flatMap(fixture => pairs
      .filter(({ sourceLanguage }) => !fixtureSupportsSourceLanguage(fixture, sourceLanguage))
      .map(pair => `${fixture.id} (${fixture.sourceLanguage}) for ${pair.sourceLanguage}:${pair.targetLanguage}`));
    if (incompatible.length) throw new Error(`Incompatible fixture/language selection: ${incompatible.join(', ')}`);
    const expectedMatrix = selectedProviders.flatMap(([provider]) => selectedFixtures.flatMap(fixture =>
      pairs.flatMap(({ sourceLanguage, targetLanguage }) => strategyIds.flatMap(strategy =>
        Array.from({ length: repeats }, (_, index) => ({
          provider,
          sourceLanguage,
          targetLanguage,
          strategy,
          fixture: fixture.id,
          repeat: index + 1,
        })),
      )),
    ));
    const runs = [];
    for (const [providerId, Provider] of selectedProviders) {
      const provider = new Provider();
      let providerRateLimited = false;
      for (const fixture of selectedFixtures) {
        const root = document.createElement('main');
        root.innerHTML = fixture.html;
        const paragraph = root.querySelector(fixture.targetSelector);
        if (!paragraph) throw new Error(`Missing targetSelector ${fixture.targetSelector} for fixture ${fixture.id}`);
        for (const { sourceLanguage, targetLanguage } of pairs) for (const strategy of strategyIds) for (let repeat = 1; repeat <= repeats; repeat++) {
          const identity = { provider: providerId, sourceLanguage, targetLanguage, strategy, fixture: fixture.id, repeat };
          if (providerRateLimited) {
            runs.push(rateLimitedSkip(identity));
            continue;
          }
          const strategyInput = strategy === 'B' ? null : createStrategyInput(strategy, root, paragraph);
          const payload = strategy === 'B' ? productionSelectBaseline(root, paragraph, fixture) : strategy === 'C' ? strategyInput.units : [strategyInput.input];
          const inputCharacters = payload.reduce((sum, value) => sum + value.length, 0);
          const sourceText = paragraph.textContent ?? '';
          const started = performance.now();
          const record = {
            ...identity,
            source: sourceText,
            sourceMarkdown: fixture.source,
            fixtureSourceLanguage: fixture.sourceLanguage,
            input: payload.join('\n'),
            status: 'incomplete',
            output: null,
            error: null,
            metrics: {
              logicalUnits: payload.length,
              inputCharacters,
              inputUtf8Bytes: Buffer.byteLength(payload.join('\n'), 'utf8'),
              payloadBytes: Buffer.byteLength(payload.join('\n'), 'utf8'),
              markerOverheadCharacters: Math.max(0, inputCharacters - sourceText.length),
              providerRequests: 0,
              cache: 'not-exercised; provider class direct request path',
            },
          };
          let evaluationSnapshot = null;
          let appliedReconstruction = null;
          try {
            const response = await translateChunk(provider, payload, sourceLanguage, targetLanguage);
            record.status = 'complete';
            record.transportStatus = 'success';
            record.providerValidity = 'valid';
            record.output = response.outputs.map(item => typeof item === 'string' ? item : item?.translatedText ?? String(item));
            record.metrics.batchCount = response.batchCount;
            record.metrics.providerRequests = response.requests.length;
            record.metrics.requestPayloadBytes = response.requests.reduce((sum, request) => sum + request.bytes, 0);
            record.metrics.requestBodyBytes = record.metrics.requestPayloadBytes;
            record.metrics.retries = Math.max(0, response.requests.length - response.batchCount);
            record.metrics.endpoints = [...new Set(response.requests.map(request => {
              const url = new URL(request.url);
              return `${url.origin}${url.pathname}`;
            }))];
            record.requests = response.requests.map(request => ({
              endpoint: `${new URL(request.url).origin}${new URL(request.url).pathname}`,
              method: request.method,
              body: request.body,
              payloadBytes: request.bytes,
            }));
            const parsed = strategyInput ? parseStrategyOutput(strategyInput, record.output.join('')) : null;
            record.markerStatus = strategyInput?.markers?.length
              ? parsed?.markerSurvival ? 'survived' : 'invalid'
              : 'not-applicable';
            const hasStructuralValidation = ['D', 'E', 'F'].includes(strategy);
            record.validationStatus = hasStructuralValidation ? parsed?.valid ? 'valid' : 'invalid' : 'not-applicable';
            record.structure = record.validationStatus;
            record.reconstructionAttempted = false;
            record.reconstructionStatus = ['D', 'E', 'F'].includes(strategy) ? 'not-attempted' : 'not-measured';
            record.restorationStatus = ['D', 'E', 'F'].includes(strategy) ? 'not-attempted' : 'not-measured';
            record.semanticStatus = 'not-measured';
            record.fallbackStatus = hasStructuralValidation && !parsed?.valid ? 'eligible' : 'not-required';
            if (['D', 'E', 'F'].includes(strategy)) {
              if (!parsed?.valid) {
                evaluateLiveReconstruction({ record, validation: parsed });
                record.domUnchanged = true;
              } else {
                document.body.append(root);
                const snapshot = captureDOMSnapshot(paragraph);
                evaluationSnapshot = snapshot;
                const protectedNodes = [...paragraph.querySelectorAll('code,[translate="no"]')]
                  .map(node => ({ node, original: node.textContent }));
                const evaluation = evaluateLiveReconstruction({
                  record,
                  validation: parsed,
                  output: record.output.join(''),
                  root: paragraph,
                  targets: snapshot.textTargets,
                  protectedNodes,
                });
                const reconstruction = evaluation.result;
                if (reconstruction.applied) appliedReconstruction = reconstruction;
                if (reconstruction.applied) {
                  record.identityAttributesPreservedDuringApplication = identitiesAndAttributesMatch(paragraph, snapshot);
                  if (!record.identityAttributesPreservedDuringApplication) {
                    record.reconstructionStatus = 'failed-identity-or-attributes-changed';
                    record.fallbackStatus = 'eligible';
                  }
                  const restoration = restoreValidatedSpans(reconstruction.targets, reconstruction.originals);
                  record.restorationStatus = restoration.restored && exactSnapshotRestored(paragraph, snapshot)
                    ? 'exact'
                    : 'failed';
                  record.exactRestoration = record.restorationStatus === 'exact';
                } else {
                  record.restorationStatus = 'not-attempted';
                  record.domUnchanged = exactSnapshotRestored(paragraph, snapshot);
                }
                root.remove();
              }
            }
          } catch (error) {
            if (record.status === 'complete') {
              record.status = 'benchmark-validation-error';
              record.validationStatus = 'error';
              record.benchmarkError = { name: error.name, message: error.message };
              if (appliedReconstruction && evaluationSnapshot) {
                const restored = restoreValidatedSpans(appliedReconstruction.targets, appliedReconstruction.originals);
                record.restorationStatus = restored.restored && exactSnapshotRestored(paragraph, evaluationSnapshot) ? 'exact' : 'failed';
                record.exactRestoration = record.restorationStatus === 'exact';
                record.reconstructionStatus = 'benchmark-validation-error-after-apply';
              } else {
                record.reconstructionStatus = ['D', 'E', 'F'].includes(strategy) ? 'not-attempted' : 'not-measured';
                record.restorationStatus = ['D', 'E', 'F'].includes(strategy) ? 'not-attempted' : 'not-measured';
              }
              record.domUnchanged = evaluationSnapshot ? exactSnapshotRestored(paragraph, evaluationSnapshot) : true;
              root.remove();
              record.fallbackStatus = 'eligible';
              record.metrics.elapsedMs = Math.round(performance.now() - started);
              runs.push(record);
              await wait(pauseMs);
              continue;
            }
            const failedRequests = error.benchmarkRequests ?? [];
            record.status = error.statusCode === 429 || /429|rate.?limit/i.test(error.message) ? 'rate-limited'
              : error.type === 'API_RESPONSE_INVALID' ? 'invalid-provider-response'
                : Number(error.statusCode) >= 500 ? 'provider-http-error'
                  : /language|unsupported/i.test(error.message) ? 'unsupported-capability'
                    : 'provider-error';
            record.transportStatus = error.statusCode ? 'success' : failedRequests.length ? 'failure' : 'unknown';
            record.providerValidity = error.type === 'API_RESPONSE_INVALID' ? 'invalid' : error.statusCode ? 'provider-http-error' : 'not-available';
            record.markerStatus = strategyInput?.markers?.length ? 'not-evaluated' : 'not-applicable';
            record.structure = 'not-evaluated';
            record.reconstructionStatus = 'not-attempted';
            record.restorationStatus = 'not-attempted';
            record.semanticStatus = 'not-evaluated';
            record.fallbackStatus = 'not-evaluated';
            record.metrics.batchCount = error.benchmarkBatchCount ?? null;
            record.metrics.providerRequests = failedRequests.length;
            record.metrics.requestPayloadBytes = failedRequests.reduce((sum, request) => sum + request.bytes, 0);
            record.metrics.requestBodyBytes = record.metrics.requestPayloadBytes;
            record.requests = failedRequests.map(request => ({
              endpoint: `${new URL(request.url).origin}${new URL(request.url).pathname}`,
              method: request.method,
              body: request.body,
              payloadBytes: request.bytes,
            }));
            record.error = { name: error.name, message: error.message, type: error.type ?? null, statusCode: error.statusCode ?? null };
            if (isConfirmedRateLimit(error)) providerRateLimited = true;
          }
          record.metrics.elapsedMs = Math.round(performance.now() - started);
          runs.push(record);
          await wait(pauseMs);
        }
      }
    }
    const commit = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    const report = buildReport({
      runs,
      expectedMatrix,
      source: { commit, branch: spawnSync('git', ['branch', '--show-current'], { encoding: 'utf8' }).stdout.trim() },
      environment: { browser: `jsdom/${navigator.userAgent}`, execution: 'direct production provider chunk request/parser path; not extension end-to-end', providerClasses: providerIds },
      fixtureCount: inlineTranslationFixtures.length,
    });
    await mkdir(dirname(outputPaths.json), { recursive: true });
    await writeFile(outputPaths.json, `${JSON.stringify(report, null, 2)}\n`);
    await writeFile(outputPaths.markdown, renderMarkdownReport(report));
    process.stdout.write(`Inline benchmark report: ${outputPaths.json}\n`);
    expect(report.validity.requestedRuns).toBe(expectedMatrix.length);
  }, Number(process.env.BENCH_TIMEOUT_MS ?? 900_000));
});
