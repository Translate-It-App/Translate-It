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

function classify(strategy, output, targetFixture = fixture) {
  const root = document.createElement('main');
  root.innerHTML = targetFixture.html;
  const target = root.querySelector(targetFixture.targetSelector);
  const input = createStrategyInput(strategy, root, target);
  return classifyFailure({ status: 'complete', strategy, input: input.input, output: [output] }, targetFixture, document);
}

describe('inline benchmark failure classification', () => {
  const replayConfig = replayPaths(process.env, {
    fileKey: 'BENCH_CLASSIFICATION_REPLAY_FILE',
    comparisonKey: 'BENCH_CLASSIFICATION_REPLAY_COMPARISON',
    outputKey: 'BENCH_CLASSIFICATION_REPLAY_OUTPUT',
    defaultOutputSuffix: '.classified.json',
    inferComparisonFromInput: true,
  });
  it.each(['/tmp/classified.JSON', '/tmp/classified.JsOn'])('derives classification replay output for mixed-case input suffix %s', input => {
    expect(replayPaths({ BENCH_CLASSIFICATION_REPLAY_FILE: input }, {
      fileKey: 'BENCH_CLASSIFICATION_REPLAY_FILE',
      comparisonKey: 'BENCH_CLASSIFICATION_REPLAY_COMPARISON',
      outputKey: 'BENCH_CLASSIFICATION_REPLAY_OUTPUT',
      defaultOutputSuffix: '.classified.json',
      inferComparisonFromInput: true,
    }).output).toBe('/tmp/classified.classified.json');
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

  it('classifies repeated identical D tags as ambiguity, not structural success', () => {
    const repeated = {
      id: 'repeated-identical-links',
      html: '<p>Read <a href="/first">the guide</a> or <a href="/second">the guide</a>.</p>',
      targetSelector: 'p',
    };
    const root = document.createElement('main');
    root.innerHTML = repeated.html;
    const input = createStrategyInput('D', root, root.querySelector('p'));
    const classified = classifyFailure({
      status: 'complete', strategy: 'D', input: input.input,
      output: ['Read <a>la guía</a> o <a>la guía</a>.'],
    }, repeated, document);
    expect(classified.validationErrors).toContain('repeated-tag-association-ambiguity');
    expect(classified.categories).toContain('ambiguous-formatting-associations');
    expect(classified.categories).not.toContain('structurally-valid');
  });

  it('classifies valid nested D trees without a false unsupported-parsing result', () => {
    const nested = { id: 'nested', html: '<p>lead <a href="/x">link <em>emphasis</em></a> tail</p>', targetSelector: 'p' };
    const result = classify('D', 'lead <a>link <em>emphasis</em></a> tail', nested);
    expect(result.categories).toContain('structurally-valid');
    expect(result.categories).not.toContain('unsupported-parsing');
  });

  it('keeps missing nested text-slot diagnostics local to that sibling group', () => {
    const nested = { id: 'nested-gap', html: '<p><a>before <em>inside</em> after</a></p>', targetSelector: 'p' };
    const result = classify('D', '<a><em>inside</em> after</a>', nested);
    expect(result.categories).toContain('missing-leading-text-slot');
    expect(result.categories).not.toContain('unsupported-parsing');
  });

  it('supports sibling elements whose descendants are nested', () => {
    const nested = { id: 'siblings-nested', html: '<p><a>one <em>deep</em></a> gap <b>two <i>deeper</i></b></p>', targetSelector: 'p' };
    const result = classify('D', '<a>one <em>deep</em></a> gap <b>two <i>deeper</i></b>', nested);
    expect(result.categories).toContain('structurally-valid');
    expect(result.categories).not.toContain('unsupported-parsing');
  });

  it('distinguishes missing and duplicate marker edges independently', () => {
    const root = document.createElement('main');
    root.innerHTML = fixture.html;
    const input = createStrategyInput('E', root, root.querySelector('p'));
    const open = input.input.match(/\[\[BENCH[^:]*:\d+:OPEN\]\]/u)?.[0];
    const close = input.input.match(/\[\[BENCH[^:]*:\d+:CLOSE\]\]/u)?.[0];
    expect(open).toBeTruthy();
    expect(close).toBeTruthy();
    const classifyE = output => classifyFailure({
      status: 'complete', strategy: 'E', input: input.input, output: [output],
    }, fixture, document);
    const duplicate = classifyE(`${input.input}${open}`);
    const missing = classifyE(input.input.replace(close, ''));
    const both = classifyE(`${input.input.replace(close, '')}${open}`);

    expect(duplicate.categories).toContain('duplicate-markers');
    expect(duplicate.categories).not.toContain('missing-markers');
    expect(missing.categories).toContain('missing-markers');
    expect(missing.categories).not.toContain('duplicate-markers');
    expect(both.categories).toContain('missing-markers');
    expect(both.categories).toContain('duplicate-markers');
  });

  it('classifies unknown markers without treating them as missing expected markers', () => {
    const root = document.createElement('main');
    root.innerHTML = fixture.html;
    const input = createStrategyInput('F', root, root.querySelector('p'));
    const result = classifyFailure({
      status: 'complete', strategy: 'F', input: input.input,
      output: [`${input.input}__${input.nonce}TAG999__`],
    }, fixture, document);
    expect(result.categories).toContain('unknown-markers');
    expect(result.categories).not.toContain('missing-markers');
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
