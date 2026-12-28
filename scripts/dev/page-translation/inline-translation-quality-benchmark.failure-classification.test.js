// @vitest-environment jsdom
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { describe, expect, it } from 'vitest';
import { inlineTranslationFixtures } from '../inline-translation-quality-benchmark/fixtures.mjs';
import { classifyFailure, summarizeFailures } from '../inline-translation-quality-benchmark/failure-classification.mjs';
import { createStrategyInput } from '../inline-translation-quality-benchmark/strategies.mjs';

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

  it('runs the saved-corpus replay only when explicitly configured', async () => {
    if (!process.env.BENCH_REPLAY_FILE) return;
    const comparisonPath = resolve(process.env.BENCH_REPLAY_COMPARISON
      ?? process.env.BENCH_REPLAY_FILE.replace(/consolidated-runs\.json$/u, 'consolidated-comparison.json'));
    const raw = JSON.parse(await readFile(resolve(process.env.BENCH_REPLAY_FILE), 'utf8'));
    const comparison = await readFile(comparisonPath, 'utf8').then(JSON.parse);
    const excluded = new Set((comparison.excludedRedundantRuns ?? []).map(run =>
      [run.artifact, run.provider, run.fixture, run.strategy, run.repeat].join('|')));
    const fixtures = new Map(inlineTranslationFixtures.map(item => [item.id, item]));
    const runs = raw.runs.filter(run => ['D', 'E', 'F'].includes(run.strategy)
      && !excluded.has([run.artifact, run.provider, run.fixture, run.strategy, run.repeat].join('|')));
    const summary = summarizeFailures(runs.map(run => classifyFailure(run, fixtures.get(run.fixture), document)));
    summary.normalization = { rawRecords: raw.runs.length, excludedRedundantRuns: excluded.size, analyzedDEF: runs.length };
    const destination = resolve(process.env.BENCH_REPLAY_OUTPUT ?? process.env.BENCH_REPLAY_FILE.replace(/\.json$/u, '.classified.json'));
    await writeFile(destination, `${JSON.stringify(summary, null, 2)}\n`);
    expect(runs.length).toBeGreaterThan(0);
  });
});
