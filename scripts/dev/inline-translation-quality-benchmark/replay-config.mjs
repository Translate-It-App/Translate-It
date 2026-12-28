import { basename, dirname, join, resolve } from 'node:path';

export function benchmarkOutputPaths(configuredPath) {
  const json = resolve(configuredPath ?? '/tmp/opencode/inline-translation-quality-benchmark.json');
  if (!/\.json$/iu.test(json)) {
    throw new Error('BENCH_OUTPUT must end in .json (case-insensitive) so the Markdown report can use a distinct .md path.');
  }
  const markdown = json.replace(/\.json$/iu, '.md');
  if (json === markdown) throw new Error('BENCH_OUTPUT JSON and Markdown paths must be distinct.');
  return { json, markdown };
}

export function replayPaths(env, {
  fileKey, comparisonKey, outputKey, defaultOutputSuffix, requireOutput = false, inferComparisonFromInput = false,
}) {
  const configured = [fileKey, comparisonKey, outputKey].some(key => env[key] !== undefined);
  if (!configured) return null;
  if (!env[fileKey]) throw new Error(`${fileKey} is required when configuring this replay lane.`);
  if (requireOutput && !env[outputKey]) throw new Error(`${outputKey} is required when configuring this replay lane.`);

  const input = resolve(env[fileKey]);
  const comparison = env[comparisonKey]
    ? resolve(env[comparisonKey])
    : inferComparisonFromInput && basename(input) === 'consolidated-runs.json'
      ? join(dirname(input), 'consolidated-comparison.json')
      : null;
  const output = resolve(env[outputKey] ?? input.replace(/\.json$/iu, defaultOutputSuffix));
  if (output === input || output === comparison) {
    throw new Error(`${outputKey} must not overwrite the replay input or comparison evidence.`);
  }
  return { input, comparison, output };
}

export function rateLimitedSkip(identity) {
  return {
    ...identity,
    status: 'skipped-rate-limited',
    skipReason: 'provider-rate-limited',
    transportStatus: 'not-attempted',
    providerValidity: 'not-attempted',
    validationStatus: 'not-evaluated',
    markerStatus: 'not-evaluated',
    structure: 'not-evaluated',
    reconstructionStatus: 'not-attempted',
    restorationStatus: 'not-attempted',
    semanticStatus: 'not-evaluated',
    fallbackStatus: 'not-evaluated',
    output: null,
    error: null,
    metrics: { providerRequests: 0 },
  };
}

export const isConfirmedRateLimit = error => error?.statusCode === 429;
