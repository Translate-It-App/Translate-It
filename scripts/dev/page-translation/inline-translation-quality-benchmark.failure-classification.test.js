// @vitest-environment jsdom
import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { describe, expect, it } from 'vitest';
import { inlineTranslationFixtures } from '../inline-translation-quality-benchmark/fixtures.mjs';
import { classifyFailure, summarizeFailures } from '../inline-translation-quality-benchmark/failure-classification.mjs';
import { createStrategyInput } from '../inline-translation-quality-benchmark/strategies.mjs';
import { replayPaths } from '../inline-translation-quality-benchmark/replay-config.mjs';

const fixture = {
  id: 'classification-gaps',
  html: '<p>before <a href="/one">first</a> between <a href="/two">second</a> after</p>',
  targetSelector: 'p',
};

function classify(strategy, output) {
  const root = document.createElement('main');
  root.innerHTML = fixture.html;
  const target = root.querySelector('p');
  const input = createStrategyInput(strategy, root, target);
  return classifyFailure({ status: 'complete', strategy, input: input.input, output: [output] }, fixture, document);
}

describe('inline benchmark failure classification', () => {
  const replayConfig = replayPaths(process.env, {
    fileKey: 'BENCH_CLASSIFICATION_REPLAY_FILE',
    comparisonKey: 'BENCH_CLASSIFICATION_REPLAY_COMPARISON',
    outputKey: 'BENCH_CLASSIFICATION_REPLAY_OUTPUT',
    defaultOutputSuffix: '.classified.json',
    inferComparisonFromInput: true,
  });
  it('classifies only the actually absent structural text gap', () => {
    const result = classify('D', '<a>first</a> between <a>second</a> after');
    expect(result.categories).toContain('missing-leading-text-slot');
    expect(result.categories).not.toContain('missing-intermediate-text-slot');
    expect(result.categories).not.toContain('missing-trailing-text-slot');
  });

  it('keeps unsupported D topology distinct from evaluated missing slots', () => {
    const result = classify('D', '<a>first</a> between <b>second</b> after');
    expect(result.categories).toContain('unsupported-parsing');
    expect(result.categories).not.toContain('missing-leading-text-slot');
  });

  it('keeps rate-limited skips out of attempted provider-failure denominators', () => {
    const root = document.createElement('main');
    root.innerHTML = fixture.html;
    const input = createStrategyInput('D', root, root.querySelector('p'));
    const attempted = Array.from({ length: 2 }, (_, repeat) => classifyFailure({
      status: 'provider-error',
      strategy: 'D',
      input: input.input,
      output: null,
      repeat: repeat + 1,
    }, fixture, document));
    const skipped = Array.from({ length: 4 }, (_, repeat) => classifyFailure({
      status: 'skipped-rate-limited',
      strategy: 'D',
      input: input.input,
      output: null,
      repeat: repeat + 3,
    }, fixture, document));
    const summary = summarizeFailures([...attempted, ...skipped]);

    expect(summary).toMatchObject({ total: 6, attempted: 2, skipped: 4 });
    expect(summary.counts['provider-or-transport-failure']).toBe(2);
    expect(summary.counts['skipped-rate-limited']).toBe(4);
  });

  it.skipIf(!replayConfig)('runs the saved-corpus replay only when explicitly configured', async () => {
    const raw = JSON.parse(await readFile(replayConfig.input, 'utf8'));
    const comparison = replayConfig.comparison
      ? await readFile(replayConfig.comparison, 'utf8').then(JSON.parse)
      : null;
    const excluded = new Set((comparison?.excludedRedundantRuns ?? []).map(run =>
      [run.artifact, run.provider, run.fixture, run.strategy, run.repeat].join('|')));
    const fixtures = new Map(inlineTranslationFixtures.map(item => [item.id, item]));
    const runs = raw.runs.filter(run => ['D', 'E', 'F'].includes(run.strategy)
      && !excluded.has([run.artifact, run.provider, run.fixture, run.strategy, run.repeat].join('|')));
    const summary = summarizeFailures(runs.map(run => classifyFailure(run, fixtures.get(run.fixture), document)));
    summary.normalization = { rawRecords: raw.runs.length, excludedRedundantRuns: excluded.size, analyzedDEF: runs.length };
    await writeFile(replayConfig.output, `${JSON.stringify(summary, null, 2)}\n`);
    expect(runs.length).toBeGreaterThan(0);
  });
});
