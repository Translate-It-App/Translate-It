// @vitest-environment jsdom
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import process from 'node:process';
import { describe, expect, it } from 'vitest';
import { inlineTranslationFixtures } from '../inline-translation-quality-benchmark/fixtures.mjs';
import { createStrategyInput, parseStrategyOutput } from '../inline-translation-quality-benchmark/strategies.mjs';
import { evaluateFlexibleReplay, runFlexibleReplay } from '../inline-translation-quality-benchmark/flexible-replay.mjs';
import { evaluateReplayEntry } from '../inline-translation-quality-benchmark/replay.mjs';
import { replayPaths } from '../inline-translation-quality-benchmark/replay-config.mjs';

describe('flexible reconstruction replay', () => {
  const replayConfig = replayPaths(process.env, {
    fileKey: 'INLINE_BENCHMARK_REPLAY_INPUT',
    comparisonKey: 'INLINE_BENCHMARK_REPLAY_COMPARISON',
    outputKey: 'INLINE_BENCHMARK_REPLAY_OUTPUT',
    defaultOutputSuffix: '.flexible.json',
    requireOutput: true,
  });
  it('runs the real E parser and restores the exact English→Persian multiple-link relocation', () => {
    const fixture = {
      id: 'synthetic-en-fa-links', languageClass: 'formatted',
      html: '<p>Read <a>the guide</a> or <a>the FAQ</a>.</p>', targetSelector: 'p',
    };
    const input = 'Read [[BENCH:1:OPEN]]the guide[[BENCH:1:CLOSE]] or [[BENCH:2:OPEN]]the FAQ[[BENCH:2:CLOSE]].';
    const output = '[[BENCH:1:OPEN]]راهنما[[BENCH:1:CLOSE]] یا [[BENCH:2:OPEN]]سوالات متداول[[BENCH:2:CLOSE]] را بخوانید.';
    const run = { provider: 'Google V2', strategy: 'E', sourceLanguage: 'en', targetLanguage: 'fa',
      fixture: fixture.id, input, output: [output], status: 'complete' };
    const result = evaluateFlexibleReplay(run, fixture, document, 'R1');
    expect(result.status).toBe('structural-recovery');
    expect(result.restoration).toBe('exact');
    expect(result.identityAttributesPreserved).toBe(true);
    expect(result.domUnchanged).toBe(false);
    expect(result.mapping).toEqual(['', 'راهنما', ' یا ', 'سوالات متداول', ' را بخوانید.']);
  });

  it('rejects D ambiguity in strict replay and both flexible policies', () => {
    const fixture = {
      id: 'repeated-identical-links', languageClass: 'formatted',
      html: '<p>Read <a href="/first">the guide</a> or <a href="/second">the guide</a>.</p>', targetSelector: 'p',
    };
    const host = document.createElement('main');
    host.innerHTML = fixture.html;
    const input = createStrategyInput('D', host, host.querySelector('p'));
    const run = { provider: 'test', strategy: 'D', fixture: fixture.id, input: input.input,
      output: ['Read <a>la guía</a> o <a>la guía</a>.'], status: 'complete' };
    const strict = evaluateReplayEntry(run, fixture, document);
    expect(strict.status).toBe('structurally-invalid');
    expect(strict.reconstruction).toBe('not-attempted');
    for (const mode of ['R1', 'R2']) {
      const flexible = evaluateFlexibleReplay(run, fixture, document, mode);
      expect(flexible.status).toBe('rejected-repeated-tag-association-ambiguity');
      expect(flexible.applied).toBe(false);
    }
  });

  it('retains a parsed tree without changing strict R0 structure classification', () => {
    const fixture = { id: 'strict-structure-baseline', languageClass: 'formatted',
      html: '<p>Read <b>guide</b> now.</p>', targetSelector: 'p' };
    const input = 'Read [[BENCH:1:OPEN]]guide[[BENCH:1:CLOSE]] now.';
    const output = '[[BENCH:1:OPEN]]راهنما[[BENCH:1:CLOSE]] را بخوانید.';
    const host = document.createElement('main');
    host.innerHTML = fixture.html;
    const strategyInput = createStrategyInput('E', host, host.querySelector('p'));
    const validation = parseStrategyOutput(strategyInput, output);
    expect(validation.valid).toBe(false);
    expect(validation.structuralValidity).toBe(false);
    expect(validation.parsedTreeAvailable).toBe(true);
    expect(validation.anchorValidation).toBe('safe');
    const run = { provider: 'Google V2', strategy: 'E', sourceLanguage: 'en', targetLanguage: 'fa',
      fixture: fixture.id, input, output: [output], status: 'complete' };
    const r0 = evaluateReplayEntry(run, fixture, document);
    expect(r0.status).toBe('structurally-invalid');
    expect(r0.reconstruction).toBe('not-attempted');
    host.remove();
  });

  it.each(['D', 'E', 'F'])('%s rejects a translated-empty meaningful link under R1 and R2', strategy => {
    const fixture = { id: `synthetic-lost-link-${strategy}`, languageClass: 'formatted',
      html: '<p>Read <a>guide</a> now</p>', targetSelector: 'p' };
    const host = document.createElement('main');
    host.innerHTML = fixture.html;
    const input = createStrategyInput(strategy, host, host.querySelector('p'));
    const id = input.markers[0];
    const emptyAnchor = strategy === 'D' ? '<a></a>'
      : strategy === 'E' ? `[[${input.nonce}:${id}:OPEN]][[${input.nonce}:${id}:CLOSE]]`
        : `__${input.nonce}TAG${id}____END${input.nonce}TAG${id}__`;
    const output = strategy === 'D' ? `${emptyAnchor} بخوانید اکنون`
      : `${emptyAnchor} بخوانید اکنون`;
    const run = { provider: 'Yandex', strategy, sourceLanguage: 'en', targetLanguage: 'fa',
      fixture: fixture.id, input: input.input, output: [output], status: 'complete' };
    for (const mode of ['R1', 'R2']) {
      const result = evaluateFlexibleReplay(run, fixture, document, mode);
      expect(result.status).toBe('rejected-lost-inline-content');
      expect(result.domUnchanged).toBe(true);
    }
    host.remove();
  });

  it.each(['R1', 'R2'])('rejects the saved Yandex E bold-content loss under %s', mode => {
    const fixture = { id: 'mixed-formatting', languageClass: 'formatted',
      html: '<p><strong>Bold</strong>, <em>italic</em>, and <u>underlined</u> text.</p>', targetSelector: 'p' };
    const run = { provider: 'yandex', strategy: 'E', sourceLanguage: 'en', targetLanguage: 'fa',
      fixture: fixture.id,
      input: '[[BENCH:1:OPEN]]Bold[[BENCH:1:CLOSE]], [[BENCH:2:OPEN]]italic[[BENCH:2:CLOSE]], and [[BENCH:3:OPEN]]underlined[[BENCH:3:CLOSE]] text.',
      output: ['[[BENCH:1:OPEN]] [[BENCH:1:CLOSE]] ، [[BENCH:2:OPEN]]italic [[BENCH:2:CLOSE]] ، و[[BENCH:3:OPEN]]زیرنویس [[BENCH:3:CLOSE]] متن.'],
      status: 'complete' };
    const result = evaluateFlexibleReplay(run, fixture, document, mode);
    expect(result.status).toBe('rejected-lost-inline-content');
    expect(result.domUnchanged).toBe(true);
  });

  it('rejects the saved Yandex E R2 whitespace insertion into BR', () => {
    const fixture = { id: 'line-break-and-whitespace', languageClass: 'formatted',
      html: '<p>A sentence<br>continues after the break with  spaces.</p>', targetSelector: 'p' };
    const run = { provider: 'yandex', strategy: 'E', sourceLanguage: 'en', targetLanguage: 'fa',
      fixture: fixture.id,
      input: 'A sentence[[BENCH:1:OPEN]][[BENCH:1:CLOSE]]continues after the break with  spaces.',
      output: ['یک جمله[[BENCH:1:OPEN]] [[BENCH:1:CLOSE]]بعد از استراحت با فاصله ها ادامه می یابد.'],
      status: 'complete' };
    const result = evaluateFlexibleReplay(run, fixture, document, 'R2');
    expect(result.status).toBe('rejected-unsupported-insertion-context');
    expect(result.domUnchanged).toBe(true);
  });

  it.each(['D', 'E', 'F'])('%s decodes inserted serialized text once according to strategy semantics', strategy => {
    const fixture = { id: `synthetic-insert-entity-${strategy}`, languageClass: 'formatted',
      html: '<p><b></b></p>', targetSelector: 'p' };
    const host = document.createElement('main');
    host.innerHTML = fixture.html;
    const input = createStrategyInput(strategy, host, host.querySelector('p'));
    const id = input.markers[0];
    const markup = strategy === 'D' ? '<b></b>'
      : strategy === 'E' ? `[[${input.nonce}:${id}:OPEN]][[${input.nonce}:${id}:CLOSE]]`
        : `__${input.nonce}TAG${id}____END${input.nonce}TAG${id}__`;
    const run = { provider: 'Google V2', strategy, sourceLanguage: 'en', targetLanguage: 'fa',
      fixture: fixture.id, input: input.input, output: [`A &amp; B${markup}`], status: 'complete' };
    const result = evaluateFlexibleReplay(run, fixture, document, 'R2');
    expect(result.status).toBe('structural-recovery');
    expect(result.restoration).toBe('exact');
    expect(result.mapping).toEqual([strategy === 'F' ? 'A &amp; B' : 'A & B']);
    host.remove();
  });

  it('applies safe D output to original nodes and restores them exactly', () => {
    const fixture = {
      id: 'synthetic-d-anchors', languageClass: 'formatted',
      html: '<p>Read <a>the guide</a> or <em>the FAQ</em>.</p>', targetSelector: 'p',
    };
    const host = document.createElement('main');
    host.innerHTML = fixture.html;
    const input = createStrategyInput('D', host, host.querySelector('p'));
    const run = { provider: 'Google V2', strategy: 'D', sourceLanguage: 'en', targetLanguage: 'fa',
      fixture: fixture.id, input: input.input,
      output: ['<a>راهنما</a> یا <em>سوالات متداول</em> را بخوانید.'], status: 'complete' };
    const result = evaluateFlexibleReplay(run, fixture, document, 'R1');
    expect(result.status).toBe('structural-recovery');
    expect(result.restoration).toBe('exact');
    expect(result.identityAttributesPreserved).toBe(true);
    expect(result.protectedPreserved).toBe(true);
    host.remove();
  });

  it('round-trips D opaque protected tokens to original protected content', () => {
    const fixture = {
      id: 'synthetic-d-protected', languageClass: 'formatted',
      html: '<p>Use <code>AcmeSDK</code> now.</p>', targetSelector: 'p',
    };
    const host = document.createElement('main');
    host.innerHTML = fixture.html;
    const input = createStrategyInput('D', host, host.querySelector('p'));
    const token = input.protectedSlots[0].token;
    const run = { provider: 'Google V2', strategy: 'D', sourceLanguage: 'en', targetLanguage: 'fa',
      fixture: fixture.id, input: input.input,
      output: [`از <code>${token}</code> استفاده کنید.`], status: 'complete' };
    const result = evaluateFlexibleReplay(run, fixture, document, 'R1');
    expect(result.status).toBe('structural-recovery');
    expect(result.restoration).toBe('exact');
    expect(result.protectedPreserved).toBe(true);
    host.remove();
  });

  it.each(['D', 'E', 'F'])('%s preserves protected opaque tokens and rejects modified tokens', strategy => {
    const fixture = { id: `synthetic-protected-${strategy}`, languageClass: 'formatted',
      html: '<p>Use <code>AcmeSDK</code> now.</p>', targetSelector: 'p' };
    const host = document.createElement('main');
    host.innerHTML = fixture.html;
    const input = createStrategyInput(strategy, host, host.querySelector('p'));
    const slot = input.protectedSlots[0];
    const protectedOutput = strategy === 'D' ? `<code>${slot.token}</code>`
      : strategy === 'E' ? `[[${input.nonce}:${input.markers[0]}:OPEN]]${slot.token}[[${input.nonce}:${input.markers[0]}:CLOSE]]`
        : `__${input.nonce}TAG${input.markers[0]}__${slot.token}__END${input.nonce}TAG${input.markers[0]}__`;
    const run = output => evaluateFlexibleReplay({
      provider: 'Google V2', strategy, sourceLanguage: 'en', targetLanguage: 'fa',
      fixture: fixture.id, input: input.input, output: [`از ${output} استفاده کنید.`], status: 'complete',
    }, fixture, document, 'R1');
    const safe = run(protectedOutput);
    expect(safe.status).toBe('structural-recovery');
    expect(safe.restoration).toBe('exact');
    expect(safe.protectedPreserved).toBe(true);
    const changed = run(protectedOutput.replace(slot.token, 'modified-token'));
    expect(changed.status).not.toBe('structural-recovery');
    expect(changed.domUnchanged).toBe(true);
    host.remove();
  });

  it('decodes D serialized entities through safe tag parsing', () => {
    const fixture = { id: 'synthetic-d-entity', languageClass: 'formatted',
      html: '<p>One <em>two</em>.</p>', targetSelector: 'p' };
    const host = document.createElement('main');
    host.innerHTML = fixture.html;
    const input = createStrategyInput('D', host, host.querySelector('p'));
    const run = { provider: 'Google V2', strategy: 'D', sourceLanguage: 'en', targetLanguage: 'fa',
      fixture: fixture.id, input: input.input, output: ['Uno &amp; <em>dos</em>.'], status: 'complete' };
    const result = evaluateFlexibleReplay(run, fixture, document, 'R1');
    expect(result.status).toBe('structural-recovery');
    expect(result.mapping).toEqual(['Uno & ', 'dos', '.']);
    expect(result.restoration).toBe('exact');
    host.remove();
  });

  it('reports D repeated-tag association as unsupported rather than guessing', () => {
    const fixture = { id: 'synthetic-d-repeated', languageClass: 'formatted',
      html: '<p><a>one</a> and <a>two</a></p>', targetSelector: 'p' };
    const host = document.createElement('main');
    host.innerHTML = fixture.html;
    const input = createStrategyInput('D', host, host.querySelector('p'));
    const run = { provider: 'Google V2', strategy: 'D', sourceLanguage: 'en', targetLanguage: 'fa',
      fixture: fixture.id, input: input.input, output: ['<a>یک</a> و <a>دو</a>'], status: 'complete' };
    const result = evaluateFlexibleReplay(run, fixture, document, 'R1');
    expect(result.status).toBe('rejected-repeated-tag-association-ambiguity');
    expect(result.domUnchanged).toBe(true);
    host.remove();
  });

  it('runs F placeholder parsing without injecting provider markup', () => {
    const fixture = { id: 'synthetic-f-entities', languageClass: 'formatted',
      html: '<p>Hi <b>world</b>!</p>', targetSelector: 'p' };
    const run = { provider: 'Google V2', strategy: 'F', sourceLanguage: 'en', targetLanguage: 'fa',
      fixture: fixture.id, input: 'Hi __BENCHTAG1__world__ENDBENCHTAG1__!', status: 'complete',
      output: ['سلام __BENCHTAG1__دنیا__ENDBENCHTAG1__ &amp; خوش آمدید'] };
    const result = evaluateFlexibleReplay(run, fixture, document, 'R1');
    expect(result.status).toBe('structural-recovery');
    expect(result.restoration).toBe('exact');
    expect(result.mapping).toEqual(['سلام ', 'دنیا', ' &amp; خوش آمدید']);
  });

  it('rejects malformed nesting, reordered anchors and missing meaningful output without mutation', () => {
    const fixture = { id: 'synthetic-invalid-markers', languageClass: 'formatted',
      html: '<p><a>x</a><em>y</em></p>', targetSelector: 'p' };
    const run = output => evaluateFlexibleReplay({
      provider: 'Google V2', strategy: 'E', sourceLanguage: 'en', targetLanguage: 'fa',
      fixture: fixture.id, input: '[[BENCH:1:OPEN]]x[[BENCH:1:CLOSE]][[BENCH:2:OPEN]]y[[BENCH:2:CLOSE]]',
      output: [output], status: 'complete',
    }, fixture, document, 'R1');
    expect(run('[[BENCH:1:OPEN]][[BENCH:2:OPEN]]y[[BENCH:2:CLOSE]]x[[BENCH:1:CLOSE]]').domUnchanged).toBe(true);
    expect(run('[[BENCH:2:OPEN]]y[[BENCH:2:CLOSE]][[BENCH:1:OPEN]]x[[BENCH:1:CLOSE]]').domUnchanged).toBe(true);
    expect(run('[[BENCH:1:OPEN]][[BENCH:1:CLOSE]][[BENCH:2:OPEN]][[BENCH:2:CLOSE]]').status)
      .toBe('rejected-lost-inline-content');
  });

  it('cancels before mutation through parsed E evaluation', () => {
    const fixture = { id: 'synthetic-cancel', languageClass: 'formatted',
      html: '<p>source</p>', targetSelector: 'p' };
    const result = evaluateFlexibleReplay({
      provider: 'Google V2', strategy: 'E', sourceLanguage: 'en', targetLanguage: 'fa',
      fixture: fixture.id, input: 'source', output: ['translated'], status: 'complete',
    }, fixture, document, 'R1', { signal: AbortSignal.abort() });
    expect(result.status).toBe('rejected-cancelled');
    expect(result.domUnchanged).toBe(true);
  });

  it.skipIf(!replayConfig)('keeps full saved-corpus replay explicitly opt-in', async () => {
    const payload = JSON.parse(await readFile(replayConfig.input, 'utf8'));
    const comparison = replayConfig.comparison ? JSON.parse(await readFile(replayConfig.comparison, 'utf8')) : payload.comparison;
    const runs = payload.runs ?? comparison?.runs ?? payload.comparison?.runs;
    const excluded = payload.excludedRedundantRuns ?? comparison?.excludedRedundantRuns ?? [];
    expect(Array.isArray(runs)).toBe(true);
    const fixtures = payload.fixtures ?? inlineTranslationFixtures;
    const result = runFlexibleReplay(runs, excluded, fixtures, document);
    const report = {
      inputRecords: result.inputRecords,
      eligibleRecords: result.eligibleRecords,
      excluded: result.excludedCounts,
      aggregations: result.aggregations,
      lostR0Successes: result.lostR0Successes,
      newlyRepresentableAndRecoveredEnFa: result.recoveredEnFa,
      semanticPolicy: 'manual review required; semantic acceptance is never automated',
    };
    await mkdir(dirname(replayConfig.output), { recursive: true });
    await writeFile(replayConfig.output, `${JSON.stringify({ report, rows: result.rows }, null, 2)}\n`);
  }, 60000);
});
