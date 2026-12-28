import { describe, expect, it } from 'vitest';
import { inspectPairedOutput, inspectTagOutput, applyValidatedSpans, evaluateLiveReconstruction, reconstructValidatedOutput, restoreValidatedSpans } from '../inline-translation-quality-benchmark/reconstruction.mjs';
import { buildReport, buildReplaySummary, compareReports, renderMarkdownReport } from '../inline-translation-quality-benchmark/report.mjs';
import { createStrategyInput, parseStrategyOutput } from '../inline-translation-quality-benchmark/strategies.mjs';
import { evaluateReplayEntry } from '../inline-translation-quality-benchmark/replay.mjs';

const open = id => `[[BENCH:${id}:OPEN]]`;
const close = id => `[[BENCH:${id}:CLOSE]]`;
const valid = `${open(1)}Bonjour${close(1)} and ${open(2)}guide${close(2)}`;

describe('inline benchmark marker reconstruction safety', () => {
  it.each([
    ['duplicate OPEN', `${open(1)}a${open(1)}b${close(1)}`, false],
    ['duplicate CLOSE', `${open(1)}a${close(1)}${close(1)}`, false],
    ['missing OPEN', `a${close(1)}`, false],
    ['missing CLOSE', `${open(1)}a`, false],
    ['reordered but surviving', `${open(2)}b${close(2)}${open(1)}a${close(1)}`, true],
  ])('counts marker edges independently: %s', (_label, output, survival) => {
    const result = inspectPairedOutput(output, [1, 2], 'BENCH');
    expect(result.markerSurvival).toBe(survival);
  });

  it.each([
    ['missing opening', `${close(1)}Bonjour${open(2)}guide${close(2)}`],
    ['missing closing', `${open(1)}Bonjour and ${open(2)}guide${close(2)}`],
    ['duplicate marker', `${open(1)}Bonjour${close(1)} ${open(1)}again${close(1)} ${open(2)}guide${close(2)}`],
    ['unknown marker', `${open(9)}x${close(9)} ${open(2)}guide${close(2)}`],
    ['modified syntax', valid.replace('BENCH:1', 'OTHER:1')],
    ['reordered markers', `${open(2)}guide${close(2)} ${open(1)}Bonjour${close(1)}`],
    ['invalid nesting', `${open(1)}${open(2)}guide${close(1)}${close(2)}`],
    ['empty content', `${open(1)} ${close(1)} ${open(2)}guide${close(2)}`],
    ['unexpected HTML', `${open(1)}<img src=x>${close(1)} ${open(2)}guide${close(2)}`],
    ['truncated response', `${open(1)}Bonjour`],
  ])('rejects %s before any DOM mutation', (_label, output) => {
    const validation = inspectPairedOutput(output, [1, 2], 'BENCH');
    const first = document.createTextNode('name');
    const second = document.createTextNode('link');
    const root = document.createElement('p');
    root.append(first, second);
    document.body.append(root);
    const result = applyValidatedSpans({
      validation,
      targets: [{ id: '1', node: first, original: 'name' }, { id: '2', node: second, original: 'link' }],
    });
    expect(result.applied).toBe(false);
    expect(first.nodeValue).toBe('name');
    expect(second.nodeValue).toBe('link');
    root.remove();
  });

  it('reconstructs the complete paragraph while preserving trusted topology and restores exactly', () => {
    const root = document.createElement('p');
    root.innerHTML = 'Before <a href="https://example.test/x"><strong>name</strong></a> after';
    const originalHTML = root.innerHTML;
    document.body.append(root);
    const strong = root.querySelector('strong');
    const anchor = root.querySelector('a');
    let fired = false;
    anchor.addEventListener('click', () => { fired = true; });
    // Explicit stable IDs in DOM order, including all unmarked paragraph text.
    const textTargets = [
      { id: 'a', node: root.firstChild, original: 'Before ' },
      { id: 'b', node: strong.firstChild, original: 'name' },
      { id: 'c', node: root.lastChild, original: ' after' },
    ];
    const output = `Avant ${open(1)}${open(2)}nom${close(2)}${close(1)} ensuite`;
    const validation = inspectPairedOutput(output, [1, 2], 'BENCH');
    const applied = reconstructValidatedOutput({ validation, output, root, targets: textTargets });
    expect(applied.applied).toBe(true);
    expect(root.querySelector('strong')).toBe(strong);
    expect(root.querySelector('a')).toBe(anchor);
    expect(anchor.getAttribute('href')).toBe('https://example.test/x');
    expect(root.textContent).toBe('Avant nom ensuite');
    expect(root.textContent).not.toMatch(/BENCH|OPEN|CLOSE/u);
    anchor.click();
    expect(fired).toBe(true);
    expect(restoreValidatedSpans(textTargets, applied.originals).restored).toBe(true);
    expect(root.textContent).toBe('Before name after');
    expect(root.innerHTML).toBe(originalHTML);
    root.remove();
  });

  it('rejects stale and detached targets independently; invalid validation is a cancellation-safe no-op', () => {
    const root = document.createElement('p');
    const node = document.createTextNode('source');
    root.append(node);
    document.body.append(root);
    const validation = inspectPairedOutput(`${open(1)}translated${close(1)}`, [1], 'BENCH');
    const target = { id: '1', node, original: 'source' };
    node.nodeValue = 'mutated';
    expect(applyValidatedSpans({ validation, targets: [target] }).applied).toBe(false);
    node.nodeValue = 'source';
    expect(applyValidatedSpans({ validation, targets: [target] }).applied).toBe(true);
    node.nodeValue = 'source';
    node.remove();
    expect(applyValidatedSpans({ validation, targets: [target] }).applied).toBe(false);
    expect(applyValidatedSpans({ validation: { valid: false }, targets: [target] }).reason).toBe('invalid-marker-output');
    root.remove();
  });

  it('rolls back deterministic partial text writes after a later node setter fails', () => {
    const root = document.createElement('p');
    root.innerHTML = 'left<span>middle</span>right';
    document.body.append(root);
    const [left, span, right] = root.childNodes;
    const middle = span.firstChild;
    let rejectOnce = true;
    Object.defineProperty(middle, 'nodeValue', {
      configurable: true,
      get: () => middle.data,
      set: value => {
        if (rejectOnce) { rejectOnce = false; throw new Error('controlled write failure'); }
        middle.data = value;
      },
    });
    const targets = [
      { id: 'a', node: left, original: 'left' },
      { id: 'b', node: middle, original: 'middle' },
      { id: 'c', node: right, original: 'right' },
    ];
    const output = `leftish${open(1)}center${close(1)}rightish`;
    const validation = inspectPairedOutput(output, [1], 'BENCH');
    const result = reconstructValidatedOutput({ validation, output, root, targets });
    expect(result).toMatchObject({ applied: false, reason: 'write-failed-rolled-back' });
    expect(root.textContent).toBe('leftmiddleright');
    root.remove();
  });

  it('validates D tag output strictly and reconstructs without parsing provider markup', () => {
    const root = document.createElement('p');
    root.innerHTML = 'Before <a href="/safe"><strong>name</strong></a> after';
    const originalHTML = root.innerHTML;
    document.body.append(root);
    const targets = [
      { id: '1', node: root.firstChild, original: 'Before ' },
      { id: '2', node: root.querySelector('strong').firstChild, original: 'name' },
      { id: '3', node: root.lastChild, original: ' after' },
    ];
    const output = 'Avant <a><strong>nom</strong></a> ensuite';
    const validation = inspectTagOutput(output, root);
    expect(validation.valid).toBe(true);
    const result = reconstructValidatedOutput({ validation, output, root, targets });
    expect(result.applied).toBe(true);
    expect(root.textContent).toBe('Avant nom ensuite');
    expect(root.querySelector('a').getAttribute('href')).toBe('/safe');
    expect(inspectTagOutput('Avant <a><strong>oops</a></strong>', root).valid).toBe(false);
    expect(inspectTagOutput('Avant <a href="javascript:bad"><strong>nom</strong></a> ensuite', root).valid).toBe(false);
    restoreValidatedSpans(targets, result.originals);
    expect(root.innerHTML).toBe(originalHTML);
    root.remove();
  });

  it('keeps protected text untouched and cancels a valid connected reconstruction before writes', () => {
    const root = document.createElement('p');
    root.innerHTML = `Keep <span translate="no">LOCK</span> <strong>name</strong>`;
    document.body.append(root);
    const targets = [
      { id: 'a', node: root.firstChild, original: 'Keep ' },
      { id: 'b', node: root.querySelector('span').firstChild, original: 'LOCK' },
      { id: 'c', node: root.querySelector('span').nextSibling, original: ' ' },
      { id: 'd', node: root.lastChild.firstChild, original: 'name' },
    ];
    const output = `Gardez <span>LOCK</span> <strong>nom</strong>`;
    // Protected content is represented as trusted markup by D and is not eligible for provider mutation.
    const invalid = inspectTagOutput(output, root);
    expect(invalid.valid).toBe(true);
    const aborted = new AbortController();
    aborted.abort();
    expect(reconstructValidatedOutput({ validation: invalid, output, root, targets, signal: aborted.signal }))
      .toMatchObject({ applied: false, reason: 'cancelled' });
    expect(root.textContent).toBe('Keep LOCK name');
    expect(reconstructValidatedOutput({
      validation: inspectTagOutput('Gardez <span>LIBRE</span> <strong>nom</strong>', root),
      output: 'Gardez <span>LIBRE</span> <strong>nom</strong>', root, targets,
      protectedNodes: [{ node: root.querySelector('span'), original: 'LOCK' }],
    })).toMatchObject({ applied: false, reason: 'protected-content-would-change' });
    root.remove();
  });

  it.each(['D', 'E', 'F'])('round-trips protected subtrees through %s with opaque text boundaries', strategy => {
    const root = document.createElement('p');
    root.innerHTML = 'Before <code>private &amp; <em>nested-secret</em></code> middle <span translate="no">BrandName</span> after <strong>visible</strong>.';
    document.body.append(root);
    const originalHTML = root.innerHTML;
    const elements = [...root.querySelectorAll('*')];
    const protectedNodes = [...root.querySelectorAll('code,[translate="no"]')]
      .map(node => ({ node, original: node.textContent }));
    const input = createStrategyInput(strategy, root, root);
    expect(input.input).not.toContain('private');
    expect(input.input).not.toContain('nested-secret');
    expect(input.input).not.toContain('BrandName');
    expect(input.protectedSlots).toHaveLength(3);
    const parsed = parseStrategyOutput(input, input.input);
    expect(parsed.valid).toBe(true);
    document.body.append(root);
    const targets = [];
    const visit = node => { for (const child of node.childNodes) child.nodeType === Node.TEXT_NODE ? targets.push({ id: `${targets.length + 1}`, node: child, original: child.nodeValue }) : visit(child); };
    visit(root);
    const applied = reconstructValidatedOutput({ validation: parsed, output: input.input, root, targets, protectedNodes });
    expect(applied.applied).toBe(true);
    expect([...root.querySelectorAll('*')]).toEqual(elements);
    expect(protectedNodes.map(({ node }) => node.textContent)).toEqual(['private & nested-secret', 'BrandName']);
    const restored = restoreValidatedSpans(applied.targets, applied.originals);
    expect(restored.restored).toBe(true);
    expect(root.innerHTML).toBe(originalHTML);
    expect([...root.querySelectorAll('*')]).toEqual(elements);
    root.remove();
  });

  it.each(['D', 'E', 'F'])('round-trips escaped entities and literal markup-like text through %s once', strategy => {
    const root = document.createElement('p');
    root.innerHTML = 'Amp &amp; less &lt;item&gt; literal &amp;amp; nbsp&nbsp; and &gt;.';
    document.body.append(root);
    const originalHTML = root.innerHTML;
    const originalText = root.textContent;
    const input = createStrategyInput(strategy, root, root);
    const parsed = parseStrategyOutput(input, input.input);
    expect(parsed.valid).toBe(true);
    const targets = [{ id: '1', node: root.firstChild, original: root.firstChild.nodeValue }];
    const applied = reconstructValidatedOutput({ validation: parsed, output: input.input, root, targets });
    expect(applied.applied).toBe(true);
    expect(root.textContent).toBe(originalText);
    expect(root.textContent).toContain('&amp;');
    expect(root.textContent).toContain('<item>');
    expect(root.textContent).toContain('\u00a0');
    expect(restoreValidatedSpans(applied.targets, applied.originals).restored).toBe(true);
    expect(root.innerHTML).toBe(originalHTML);
    root.remove();
  });

  it.each(['D', 'E', 'F'])('rejects loss of non-whitespace source content in %s and permits whitespace-only slots', strategy => {
    const root = document.createElement('p');
    root.innerHTML = '<b>hello</b>';
    document.body.append(root);
    const input = createStrategyInput(strategy, root, root);
    const lost = strategy === 'D'
      ? '<b>   </b>'
      : strategy === 'E'
        ? '[[BENCH:1:OPEN]]   [[BENCH:1:CLOSE]]'
        : '__BENCHTAG1__   __ENDBENCHTAG1__';
    const parsedLost = parseStrategyOutput(input, lost);
    expect(parsedLost.valid).toBe(false);
    expect(parsedLost.errors).toContain('lost-translatable-content');
    const before = root.innerHTML;
    expect(reconstructValidatedOutput({
      validation: parsedLost, output: lost, root,
      targets: [{ id: '1', node: root.querySelector('b').firstChild, original: 'hello' }],
    }).applied).toBe(false);
    expect(root.innerHTML).toBe(before);
    root.innerHTML = '<b>   </b>';
    const whitespaceInput = createStrategyInput(strategy, root, root);
    const whitespaceParsed = parseStrategyOutput(whitespaceInput, whitespaceInput.input);
    expect(whitespaceParsed.valid).toBe(true);
    const target = { id: '1', node: root.querySelector('b').firstChild, original: '   ' };
    const applied = reconstructValidatedOutput({ validation: whitespaceParsed, output: whitespaceInput.input, root, targets: [target] });
    expect(applied.applied).toBe(true);
    expect(restoreValidatedSpans(applied.targets, applied.originals).restored).toBe(true);
    expect(root.textContent).toBe('   ');
    root.remove();
  });

  it('validates paired placeholder spans separately from numbered-marker spans', () => {
    const output = '__BENCHTAG1__bonjour__ENDBENCHTAG1__';
    expect(inspectPairedOutput(output, [1], 'BENCH', 'placeholder')).toMatchObject({ valid: true, markerSurvival: true });
    expect(inspectPairedOutput('__BENCHTAG1__bonjour', [1], 'BENCH', 'placeholder').valid).toBe(false);
  });
});

describe('inline benchmark report validity', () => {
  it('keeps incomplete fixtures in the denominator and renders both report formats', () => {
    const report = buildReport({
      source: { commit: 'abc123' },
      environment: { browser: 'offline' },
      generatedAt: '2026-12-28T00:00:00.000Z',
      runs: [
        { provider: 'Google V2', sourceLanguage: 'en', targetLanguage: 'fa', strategy: 'A', fixture: 'one', status: 'complete', metrics: { providerRequests: 1, inputCharacters: 12, payloadBytes: 14, elapsedMs: 30 } },
        { provider: 'Google V2', sourceLanguage: 'en', targetLanguage: 'fa', strategy: 'A', fixture: 'two', status: 'transport-failure', metrics: { providerRequests: 1, inputCharacters: 10, payloadBytes: 11 } },
      ],
    });
    expect(report.validity).toMatchObject({ status: 'incomplete', requestedRuns: 2, completeRuns: 1, incompleteRuns: 1 });
    expect(report.summaries[0]).toMatchObject({ requested: 2, successful: 1, failures: 1 });
    expect(renderMarkdownReport(report)).toContain('1/2');
    expect(compareReports(report, report).comparisons[0].presentInBoth).toBe(true);
  });

  it('aggregates grouped marker rates from canonical marker statuses and renders the group rate', () => {
    const base = { provider: 'p', sourceLanguage: 'en', targetLanguage: 'fa', strategy: 'E', status: 'complete' };
    const report = buildReport({
      source: {}, environment: {},
      runs: [
        { ...base, fixture: 'survived', markerStatus: 'survived', structure: 'marker-invalid' },
        { ...base, fixture: 'invalid', markerStatus: 'invalid', structure: 'marker-survived' },
        { ...base, fixture: 'not-applicable', markerStatus: 'not-applicable', structure: 'marker-survived' },
        { ...base, fixture: 'not-evaluated', markerStatus: 'not-evaluated', structure: 'marker-invalid' },
      ],
    });

    expect(report.summaries[0].markerSurvivalRate).toEqual({ numerator: 1, denominator: 2 });
    expect(renderMarkdownReport(report)).toContain('| p | en → fa | E | 4/4 | 1/2 |');
  });

  it('detects missing, duplicate, and unexpected configured run identities independently of observed runs', () => {
    const base = { provider: 'p', sourceLanguage: 'en', targetLanguage: 'fa', strategy: 'D' };
    const report = buildReport({
      source: {}, environment: {},
      expectedMatrix: [{ ...base, fixture: 'expected-a', repeat: 1 }, { ...base, fixture: 'expected-b', repeat: 1 }],
      runs: [
        { ...base, fixture: 'expected-a', repeat: 1, status: 'complete', transportStatus: 'success', providerValidity: 'valid', metrics: { inputUtf8Bytes: 3, requestBodyBytes: 5 } },
        { ...base, fixture: 'expected-a', repeat: 1, status: 'complete', transportStatus: 'success', providerValidity: 'valid', metrics: { inputUtf8Bytes: 3, requestBodyBytes: 5 } },
        { ...base, fixture: 'unexpected', repeat: 1, status: 'complete' },
      ],
    });
    expect(report.validity).toMatchObject({ status: 'incomplete', requestedRuns: 2, expectedRuns: 2, identityComplete: false });
    expect(report.validity.identityIssues.missing).toHaveLength(1);
    expect(report.validity.identityIssues.duplicate).toHaveLength(1);
    expect(report.validity.identityIssues.unexpected).toHaveLength(1);
    expect(report.summaries[0]).toMatchObject({ inputUtf8Bytes: 6, requestBodyBytes: 10 });
    expect(report.structural.reconstruction).toMatchObject({ attempted: 0, successful: 0, denominator: 0 });
  });

  it('excludes replay input mismatches and keeps marker survival independent of topology', () => {
    const fixture = {
      id: 'replay-test',
      html: '<p><em>one</em> and <strong>two</strong></p>',
      targetSelector: 'p',
    };
    const root = document.createElement('main');
    root.innerHTML = fixture.html;
    const input = createStrategyInput('E', root, root.querySelector('p'));
    const mismatch = evaluateReplayEntry({
      strategy: 'E', input: `${input.input} altered`, output: [input.input], fixture: fixture.id,
    }, fixture, document);
    expect(mismatch).toMatchObject({
      status: 'excluded-input-mismatch',
      markerSurvival: 'not-evaluated',
      reconstruction: 'not-attempted',
      restoration: 'not-attempted',
      domUnchanged: true,
    });
    expect(mismatch).not.toHaveProperty('exactRestoration');

    const marker = (id, edge) => `[[${input.nonce}:${id}:${edge}]]`;
    const reordered = `${marker(2, 'OPEN')}two${marker(2, 'CLOSE')} and ${marker(1, 'OPEN')}one${marker(1, 'CLOSE')}`;
    const evidence = evaluateReplayEntry({
      strategy: 'E', input: input.input, output: [reordered], fixture: fixture.id,
    }, fixture, document);
    expect(evidence).toMatchObject({
      status: 'structurally-invalid',
      markerSurvival: 'survived',
      reconstruction: 'not-attempted',
      restoration: 'not-attempted',
      domUnchanged: true,
    });
    expect(evidence).not.toHaveProperty('exactRestoration');
  });

  it('reports benchmark validation errors separately from transport/provider outcomes', () => {
    const report = buildReport({
      source: {}, environment: {},
      runs: [{
        provider: 'p', sourceLanguage: 'en', targetLanguage: 'fa', strategy: 'E', fixture: 'f',
        status: 'benchmark-validation-error',
        transportStatus: 'success',
        providerValidity: 'valid',
        validationStatus: 'error',
        reconstructionStatus: 'not-attempted',
        restorationStatus: 'not-attempted',
      }],
    });
    expect(report.statusDimensions.transportStatus).toEqual({ success: 1 });
    expect(report.statusDimensions.providerValidity).toEqual({ valid: 1 });
    expect(report.statusDimensions.validationStatus).toEqual({ error: 1 });
    expect(report.validity.status).toBe('incomplete');
  });

  it('separates structural rejection from reconstruction attempts and reports end-to-end success', () => {
    const report = buildReport({
      source: {}, environment: {},
      expectedMatrix: [
        { provider: 'p', sourceLanguage: 'en', targetLanguage: 'fa', strategy: 'D', fixture: 'bad', repeat: 1 },
        { provider: 'p', sourceLanguage: 'en', targetLanguage: 'fa', strategy: 'D', fixture: 'good', repeat: 1 },
      ],
      runs: [
        { provider: 'p', sourceLanguage: 'en', targetLanguage: 'fa', strategy: 'D', fixture: 'bad', repeat: 1, status: 'complete', validationStatus: 'invalid', reconstructionAttempted: false, reconstructionStatus: 'rejected-structural-validation', restorationStatus: 'not-attempted' },
        { provider: 'p', sourceLanguage: 'en', targetLanguage: 'fa', strategy: 'D', fixture: 'good', repeat: 1, status: 'complete', validationStatus: 'valid', reconstructionAttempted: true, reconstructionStatus: 'success', restorationStatus: 'exact', identityAttributesPreservedDuringApplication: true },
      ],
    });
    expect(report.structural.reconstruction).toMatchObject({
      attempted: 1,
      successful: 1,
      denominator: 1,
      structuralRejected: 1,
      endToEnd: { successful: 1, denominator: 2 },
    });
  });

  it('keeps the live reconstruction attempt false for an invalid provider response', () => {
    const root = document.createElement('main');
    root.innerHTML = '<p><em>one</em> two</p>';
    const paragraph = root.querySelector('p');
    const input = createStrategyInput('E', root, paragraph);
    const invalid = parseStrategyOutput(input, input.input.replace('[[BENCH:1:CLOSE]]', ''));
    expect(invalid.valid).toBe(false);
    const record = {
      provider: 'offline',
      sourceLanguage: 'en',
      targetLanguage: 'fa',
      strategy: 'E',
      fixture: 'test',
      status: 'complete',
      validationStatus: 'invalid',
      reconstructionAttempted: false,
    };

    evaluateLiveReconstruction({ record, validation: invalid });
    const report = buildReport({ source: {}, environment: {}, runs: [record] });

    expect(record).toMatchObject({
      reconstructionAttempted: false,
      reconstructionStatus: 'rejected-structural-validation',
    });
    expect(report.structural.reconstruction).toMatchObject({
      structuralRejected: 1,
      attempted: 0,
      successful: 0,
      denominator: 0,
    });
  });

  it('builds separate replay aggregates without rewriting original measurement summaries', () => {
    const report = {
      structural: { reconstruction: { successful: 0, denominator: 12 } },
      runs: [
        { provider: 'g', strategy: 'D', replayEvaluation: { inputMatches: true, status: 'structurally-valid', markerSurvival: 'not-applicable', reconstructionAttempted: true, reconstruction: 'success', restoration: 'complete', exactRestoration: true, identityAttributesPreservedDuringApplication: true } },
        { provider: 'g', strategy: 'E', replayEvaluation: { inputMatches: true, status: 'structurally-invalid', markerSurvival: 'survived', reconstructionAttempted: false, reconstruction: 'not-attempted', restoration: 'not-attempted', domUnchanged: true } },
        { provider: 'y', strategy: 'F', replayEvaluation: { inputMatches: true, status: 'structurally-valid', markerSurvival: 'survived', reconstructionAttempted: true, reconstruction: 'rejected-stale-target', restoration: 'not-attempted', domUnchanged: true } },
        { provider: 'y', strategy: 'F', replayEvaluation: { inputMatches: false, status: 'excluded-input-mismatch', markerSurvival: 'not-evaluated', reconstructionAttempted: false, reconstruction: 'not-attempted', restoration: 'not-attempted' } },
      ],
    };
    const replay = buildReplaySummary(report.runs);
    expect(report.structural.reconstruction).toEqual({ successful: 0, denominator: 12 });
    expect(replay.total).toMatchObject({
      entries: { configured: 4, eligible: 3, excluded: 1 },
      structuralValidity: { valid: 2, invalid: 1, denominator: 3 },
      markerSurvival: { survived: 2, denominator: 2 },
      reconstruction: { attempted: 2, successful: 1, denominator: 2, rejectedWithoutMutation: 1 },
      rejectionsWithoutMutation: { structural: 1, reconstruction: 1, total: 2, denominator: 3 },
      exactRestoration: { exact: 1, denominator: 1 },
      endToEndSuccess: { successful: 1, denominator: 3 },
    });
    expect(replay.byProvider.g.reconstruction).toMatchObject({ attempted: 1, successful: 1, denominator: 1 });
    expect(replay.byStrategy.F.entries).toMatchObject({ configured: 2, eligible: 1, excluded: 1 });
  });
});
