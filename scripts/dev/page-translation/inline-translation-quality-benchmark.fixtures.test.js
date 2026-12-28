import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { fixtureSupportsSourceLanguage, inlineTranslationFixtures } from '../inline-translation-quality-benchmark/fixtures.mjs';
import { createStrategyInput, parseStrategyOutput } from '../inline-translation-quality-benchmark/strategies.mjs';
import { evaluateLiveReconstruction } from '../inline-translation-quality-benchmark/reconstruction.mjs';
import { collectTextNodes } from '../../../src/features/element-selection/core/DomTranslatorUtils.js';

const visible = value => value.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

describe('inline translation quality fixture corpus', () => {
  it('contains at least 30 uniquely identified, annotated fixtures', () => {
    const ids = inlineTranslationFixtures.map(fixture => fixture.id);
    expect(ids.length).toBeGreaterThanOrEqual(30);
    expect(new Set(ids).size).toBe(ids.length);
    for (const fixture of inlineTranslationFixtures) {
      expect(fixture).toMatchObject({ category: expect.any(String), source: expect.any(String), html: expect.any(String), structural: expect.any(Object), translatableContent: expect.any(String), protectedContent: expect.any(Array), anchors: expect.any(Array) });
      expect(fixture.languageClass).toMatch(/^(monolingual|mixed)$/u);
      expect(fixture.sourceLanguage === null || typeof fixture.sourceLanguage === 'string').toBe(true);
      expect(fixture.targetSelector).toEqual(expect.any(String));
    }
    expect(inlineTranslationFixtures.some(item => item.category === 'marker-safety')).toBe(true);
    expect(inlineTranslationFixtures.some(item => item.structural.tags.includes('a'))).toBe(true);
    expect(inlineTranslationFixtures.some(item => item.structural.tags.includes('code'))).toBe(true);
  });

  it('keeps its first two source paragraphs semantically aligned with README', async () => {
    const readme = await readFile('README.md', 'utf8');
    const paragraphs = readme.split(/\r?\n/).filter(line => line.startsWith('**Translate It**') || line.startsWith('Powered by **10+'));
    expect(paragraphs).toHaveLength(2);
    expect(inlineTranslationFixtures.slice(0, 2).map(item => item.source)).toEqual(paragraphs);
  });

  it('captures the real Select Element V2 text-node baseline for the README inline paragraph', () => {
    const fixture = inlineTranslationFixtures.find(item => item.id === 'readme-zero-pressure');
    const root = document.createElement('main');
    root.innerHTML = fixture.html;
    const units = collectTextNodes(root.querySelector(fixture.targetSelector)).map(item => item.text);
    expect(units).toHaveLength(4);
    expect(units.join('')).toBe(fixture.source.replaceAll('**', ''));
    expect(units[0]).toBe('Translate It');
    expect(units[2]).toBe('zero-pressure');
  });
});

describe('benchmark-only strategy inputs and marker parsing', () => {
  function setup(markup) {
    const root = document.createElement('main');
    root.innerHTML = markup;
    return { root, paragraph: root.querySelector('p') };
  }

  it('provides equivalent visible source across A/C/D/E/F without passing href values', () => {
    const { root, paragraph } = setup('<p>Read <a href="https://private.example/path">the <strong>guide</strong></a> now.</p>');
    const inputs = ['A', 'C', 'D', 'E', 'F'].map(strategy => createStrategyInput(strategy, root, paragraph));
    expect(inputs.map(item => item.source)).toEqual(Array(5).fill('Read the guide now.'));
    expect(visible(inputs[2].input)).toBe('Read the guide now.');
    expect(inputs[2].input).not.toContain('href');
    expect(inputs[2].input).not.toContain('private.example');
    expect(inputs[0].input).not.toBe(inputs[1].input);
    expect(inputs[1].units).toEqual(collectTextNodes(paragraph).map(item => item.text));
    expect(inputs[0].units).toHaveLength(1);
    expect(inputs[1].units.length).toBeGreaterThan(1);
  });

  it('isolates ordinary production extraction and exposes interference only for the controlled fixture', () => {
    const fixture = inlineTranslationFixtures.find(item => item.category === 'interference');
    const root = document.createElement('main');
    root.innerHTML = fixture.html;
    const target = root.querySelector(fixture.targetSelector);
    const productionRootUnits = collectTextNodes(root).map(item => item.text);
    const isolatedUnits = createStrategyInput('C', root, target).units;
    expect(isolatedUnits).toEqual(collectTextNodes(target).map(item => item.text));
    expect(productionRootUnits).toContain('Neighbor paragraph must stay outside the target.');
    expect(isolatedUnits.join('')).toBe(target.textContent);
    const normalRoot = document.createElement('main');
    normalRoot.innerHTML = inlineTranslationFixtures.find(item => item.id === 'readme-zero-pressure').html;
    const normalTarget = normalRoot.querySelector('p');
    expect(collectTextNodes(normalRoot).map(x => x.text)).toEqual(collectTextNodes(normalTarget).map(x => x.text));
  });

  it('uses actual separate paragraph elements and classified Persian/mixed fixtures', () => {
    const fixture = inlineTranslationFixtures.find(item => item.id === 'multi-paragraph');
    const root = document.createElement('main');
    root.innerHTML = fixture.html;
    expect(root.querySelectorAll('p')).toHaveLength(2);
    expect(root.querySelector(fixture.targetSelector).textContent).toContain('First paragraph');
    const persian = inlineTranslationFixtures.find(item => item.id === 'persian-source-inline');
    expect(persian.sourceLanguage).toBe('fa');
    expect(persian.html).toContain('متن فارسی');
    const mixed = ['mixed-language-fa-en', 'mixed-scripts', 'rtl-ltr-mixed'].map(id => inlineTranslationFixtures.find(item => item.id === id));
    expect(mixed.every(item => item.languageClass === 'mixed' && item.sourceLanguage === null)).toBe(true);
    expect(fixtureSupportsSourceLanguage(persian, 'fa')).toBe(true);
    expect(fixtureSupportsSourceLanguage(persian, 'en')).toBe(false);
    expect(fixtureSupportsSourceLanguage(persian, 'auto')).toBe(true);
    expect(fixtureSupportsSourceLanguage(mixed[0], 'auto')).toBe(true);
    expect(fixtureSupportsSourceLanguage(mixed[0], 'en')).toBe(false);
  });

  it('avoids collisions with literal marker-like source text', () => {
    const { root, paragraph } = setup('<p>Keep [[BENCH:1:OPEN]] and __BENCH_1__ literal around <em>this</em>.</p>');
    const input = createStrategyInput('E', root, paragraph);
    expect(input.nonce).not.toBe('BENCH');
    expect(input.input).toContain('[[BENCH:1:OPEN]]');
    expect(parseStrategyOutput(input, input.input).valid).toBe(true);
  });

  it('strictly validates D tag identity, count, order, attributes, and original nesting', () => {
    const { root, paragraph } = setup('<p><a href="/guide"><em>guide</em></a> and <strong>details</strong></p>');
    const input = createStrategyInput('D', root, paragraph);
    expect(parseStrategyOutput(input, '<a><em>Guía</em></a> y <strong>detalles</strong>').valid).toBe(true);
    for (const invalid of [
      '<a><em>Guía</em> y <strong>detalles</strong></a>',
      '<a><em>Guía</em></a> y <b>detalles</b>',
      '<a href="/guide"><em>Guía</em></a> y <strong>detalles</strong>',
      '<a><em>Guía</em></a> y <strong>detalles</strong><i>extra</i>',
      '<strong>detalles</strong> y <a><em>Guía</em></a>',
    ]) expect(parseStrategyOutput(input, invalid).valid).toBe(false);
  });

  it('does not credit ambiguous repeated siblings while preserving parse and anchor diagnostics', () => {
    const readme = inlineTranslationFixtures.find(item => item.id === 'readme-zero-pressure');
    const root = document.createElement('main');
    root.innerHTML = readme.html;
    const result = parseStrategyOutput(createStrategyInput('D', root, root.querySelector('p')),
      '<strong>Translate It</strong> is more than a translator, it’s a modular translation ecosystem built around a <strong>zero-pressure</strong> philosophy. Designed to stay lightweight during everyday browsing, it brings text, page, document, image, subtitle, and live-audio translation into one extension across desktop, touch, and mobile environments.');
    expect(result).toMatchObject({
      valid: false, structuralValidity: true, parsedTreeAvailable: true, anchorValidation: 'ambiguous',
    });
    expect(result.errors).toContain('repeated-tag-association-ambiguity');

    const links = setup('<p>Read <a href="/first">the guide</a> or <a href="/second">the guide</a>.</p>');
    const linkResult = parseStrategyOutput(createStrategyInput('D', links.root, links.paragraph),
      'Read <a>el manual</a> o <a>el manual</a>.');
    expect(linkResult.valid).toBe(false);
    expect(linkResult.errors).toContain('repeated-tag-association-ambiguity');
    expect(linkResult.parsedTreeAvailable).toBe(true);
    const record = {};
    expect(evaluateLiveReconstruction({ record, validation: linkResult }).attempted).toBe(false);
    expect(record.reconstructionStatus).toBe('rejected-structural-validation');
  });

  it('omits protected code and translate=no content from every strategy input', () => {
    const { root, paragraph } = setup('<p>Keep <code>npm install secret</code> and <span translate="no">BrandName</span> unchanged around <em>this</em>.</p>');
    for (const strategy of ['A', 'C', 'D', 'E', 'F']) {
      const input = createStrategyInput(strategy, root, paragraph);
      expect(input.input).not.toContain('npm install secret');
      expect(input.input).not.toContain('BrandName');
      expect(input.source).not.toContain('BrandName');
    }
  });

  it('rejects malformed, unbalanced, nested-out-of-order, and reordered paired markers', () => {
    const { root, paragraph } = setup('<p>A <em>one <b>two</b></em>.</p>');
    const input = createStrategyInput('E', root, paragraph);
    const marker = (id, edge) => `[[${input.nonce}:${id}:${edge}]]`;
    expect(parseStrategyOutput(input, `${marker(1, 'OPEN')}A${marker(1, 'CLOSE')}`).errors).toContain('malformed-markers');
    expect(parseStrategyOutput(input, `${marker(1, 'OPEN')}A${marker(2, 'OPEN')}B${marker(1, 'CLOSE')}${marker(2, 'CLOSE')}`).errors).toContain('malformed-or-nested-markers');
    const reordered = parseStrategyOutput(input, `${marker(2, 'OPEN')}two${marker(2, 'CLOSE')}${marker(1, 'OPEN')}one${marker(1, 'CLOSE')}`);
    expect(reordered.errors).toContain('reordered-markers');
    expect(parseStrategyOutput(input, `A ${marker(1, 'OPEN')}one ${marker(2, 'OPEN')}two${marker(2, 'CLOSE')}${marker(1, 'CLOSE')}.`).valid).toBe(true);
  });

  it('uses paired placeholders and preserves source text exactly when markers are removed', () => {
    const { root, paragraph } = setup('<p>Use <em>one &amp; two</em> here.</p>');
    const input = createStrategyInput('F', root, paragraph);
    const open = id => `__${input.nonce}TAG${id}__`;
    const close = id => `__END${input.nonce}TAG${id}__`;
    expect(input.input).toContain(`${open(1)}one & two${close(1)}`);
    expect(parseStrategyOutput(input, input.input).text).toBe(input.source);
    expect(parseStrategyOutput(input, `Use ${open(1)}translated${close(1)} here.`).valid).toBe(true);
  });

  it('checks placeholder nesting, pair integrity, identity and translated phrase order', () => {
    const { root, paragraph } = setup('<p><em>one <b>two</b></em> and <i>three</i></p>');
    const input = createStrategyInput('F', root, paragraph);
    const open = id => `__${input.nonce}TAG${id}__`;
    const close = id => `__END${input.nonce}TAG${id}__`;
    const nested = `${open(1)}one ${open(2)}two${close(2)}${close(1)} and ${open(3)}three${close(3)}`;
    expect(parseStrategyOutput(input, nested).valid).toBe(true);
    expect(parseStrategyOutput(input, `${open(1)}one${close(2)}${close(1)}${open(2)}two${close(2)}${open(3)}three${close(3)}`).errors).toContain('malformed-or-nested-markers');
    expect(parseStrategyOutput(input, `${open(1)}one${open(2)}two${close(2)}${close(1)}${open(3)}three`).errors).toContain('missing-or-duplicate-markers');
    expect(parseStrategyOutput(input, `${open(1)}one${open(2)}two${close(2)}${close(1)}${open(3)}three${close(3)}${open(3)}again${close(3)}`).errors).toContain('missing-or-duplicate-markers');
    expect(parseStrategyOutput(input, `${open(9)}unknown${close(9)}`).errors).toContain('unknown-markers');
    expect(parseStrategyOutput(input, `${open(1)}one${close(1)}${open(3)}three${close(3)}${open(2)}two${close(2)}`).errors).toContain('reordered-markers');
    expect(parseStrategyOutput(input, `__${input.nonce}TAG1x__ altered`).errors).toContain('modified-markers');
  });
});
