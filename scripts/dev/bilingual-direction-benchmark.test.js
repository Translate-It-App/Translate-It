import { describe, expect, it } from 'vitest';
import { regressionSamples } from './language-detection-benchmark/dataset.mjs';
import { computeEvidence } from './bilingual-direction-benchmark/candidates.mjs';
import { authoredScenarioPairs, authoredAmbiguousScenarios } from './bilingual-direction-benchmark/authored-scenarios.mjs';
import {
  baselinePreservationDataset,
  dataset,
  datasetMetadata,
  datasetVersion,
  primaryInteractiveAutoDataset,
} from './bilingual-direction-benchmark/dataset.mjs';

const containsQuotation = (text) => /["“”„«»「」『』]/u.test(text)
  || /(?:^|[^\p{L}\p{M}])‘[^’]+’(?=$|[^\p{L}\p{M}])/u.test(text);

describe('bilingual direction dataset', () => {
  it('defines explicit direction rules and a sufficiently sized mixed corpus', () => {
    expect(datasetVersion).toBe('4.1.0');
    expect(datasetMetadata).toMatchObject({ frozen: true, reviewStatus: expect.stringMatching(/Frozen dataset version/i) });
    expect(datasetMetadata.heldoutProvenance.assessment).toMatch(/does not establish independent freshness/i);
    expect(datasetMetadata.heldoutProvenance.limitations).toMatch(/cannot be excluded/i);
    expect(datasetMetadata.historicalCorpus).toMatch(/75-case.*absent/i);
    expect(datasetMetadata.labelRules.REVERSE).toMatch(/incidental/i);
    expect(datasetMetadata.labelRules.FORWARD).toMatch(/meaningful/i);
    expect(datasetMetadata.labelRules.AMBIGUOUS).toMatch(/cannot reasonably/i);
    expect(primaryInteractiveAutoDataset.length).toBeGreaterThanOrEqual(250);
    expect(new Set(primaryInteractiveAutoDataset.map(({ text }) =>
      text.toLocaleLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/gu, ' '))).size)
      .toBe(primaryInteractiveAutoDataset.length);
    expect(new Set(dataset.map(({ id }) => id)).size).toBe(dataset.length);
    for (const row of dataset) {
      expect(row).toEqual(expect.objectContaining({
        id: expect.any(String), text: expect.any(String), requestedSource: expect.any(String),
        requestedTarget: expect.any(String), reverseDestination: expect.any(String),
        expectedDirection: expect.stringMatching(/^(REVERSE|FORWARD|AMBIGUOUS)$/),
        category: expect.any(String), scenarioTags: expect.any(Array),
        labelRationale: expect.any(String), split: expect.any(String), language: expect.any(String),
        dominantLanguage: expect.any(String), relatedGroup: expect.any(String),
      }));
      expect(row.labelRationale.length).toBeGreaterThan(10);
    }
    expect(primaryInteractiveAutoDataset.every(({ category }) => category !== 'baseline-preservation')).toBe(true);
  });

  it('uses the final authored sentence literals verbatim', () => {
    for (const [language, scenarios] of Object.entries(authoredScenarioPairs)) {
      for (const scenario of scenarios) {
        const group = `pair-${language}-${scenario.key}`;
        expect(primaryInteractiveAutoDataset.find(({ pairId, labelIntent }) => pairId === group && labelIntent === 'positive')?.text)
          .toBe(scenario.positiveText);
        expect(primaryInteractiveAutoDataset.find(({ pairId, labelIntent }) => pairId === group && labelIntent === 'negative')?.text)
          .toBe(scenario.negativeText);
      }
    }
    for (const [language, text] of Object.entries(authoredAmbiguousScenarios))
      expect(primaryInteractiveAutoDataset.find(({ id }) => id === `scenario-${language}-ambiguous-message`)?.text).toBe(text);
  });

  it('keeps related pairs within one split and holds out at least 30%', () => {
    const groups = new Map();
    for (const row of primaryInteractiveAutoDataset.filter(({ pairId }) => pairId)) {
      const entries = groups.get(row.pairId) ?? [];
      entries.push(row);
      groups.set(row.pairId, entries);
    }
    expect(groups.size).toBeGreaterThan(100);
    for (const entries of groups.values()) {
      expect(entries).toHaveLength(2);
      expect(new Set(entries.map(({ split }) => split)).size).toBe(1);
      expect(new Set(entries.map(({ matchedGroup }) => matchedGroup))).toEqual(new Set([entries[0].pairId]));
      expect(new Set(entries.map(({ labelIntent }) => labelIntent))).toEqual(new Set(['positive', 'negative']));
      expect(entries.find(({ labelIntent }) => labelIntent === 'positive').expectedDirection).toBe('REVERSE');
      expect(entries.find(({ labelIntent }) => labelIntent === 'negative').expectedDirection).toBe('FORWARD');
      expect(entries[0].language).toBe(entries[0].requestedTarget);
    }
    const heldout = [...groups.values()].filter(([row]) => row.split === 'heldout').length;
    expect(heldout / groups.size).toBeGreaterThanOrEqual(0.3);
  });

  it('keeps full texts unique and topic families isolated across splits', () => {
    const normalize = (text) => text.toLocaleLowerCase().normalize('NFKC')
      .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/gu, ' ');
    const paired = primaryInteractiveAutoDataset.filter(({ pairId }) => pairId);
    const development = new Set(paired.filter(({ split }) => split === 'development')
      .map((row) => normalize(row.text)));
    const heldout = paired.filter(({ split }) => split === 'heldout');
    for (const row of heldout) expect(development.has(normalize(row.text))).toBe(false);
    expect(new Set(primaryInteractiveAutoDataset.map(({ text }) => normalize(text))).size)
      .toBe(primaryInteractiveAutoDataset.length);
    for (const row of primaryInteractiveAutoDataset) {
      const sentences = row.text.split(/[.!?。！？]+/u).map(normalize).filter(Boolean);
      expect(new Set(sentences).size).toBe(sentences.length);
      expect(row.foreignTerms).toEqual(expect.arrayContaining([expect.any(String)]));
      for (const term of row.foreignTerms) expect(row.text).toContain(term);
      expect(row.foreignLanguage).not.toBe(row.language);
      const positionBands = [...new Set(row.foreignTerms.map((term) => {
        const midpoint = (row.text.indexOf(term) + term.length / 2) / row.text.length;
        return midpoint < 0.25 ? 'beginning' : midpoint > 0.75 ? 'end' : 'middle';
      }))];
      expect(row.foreignTermPositions).toEqual(positionBands);
      expect(row.foreignTermPosition).toBe(positionBands.length === 1 ? positionBands[0] : 'distributed');
      if (row.scriptRelation === 'mixed-script') {
        const targetLetter = {
          fa: /\p{Script=Arabic}/u, ar: /\p{Script=Arabic}/u, ru: /\p{Script=Cyrillic}/u,
          ja: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, ko: /\p{Script=Hangul}/u,
          hi: /\p{Script=Devanagari}/u, 'zh-cn': /\p{Script=Han}/u,
        }[row.language];
        if (targetLetter) for (const term of row.foreignTerms) {
          expect([...term].some((character) => /[\p{L}\p{M}]/u.test(character) && !targetLetter.test(character))).toBe(true);
          expect([...term].some((character) => /[\p{L}\p{M}]/u.test(character) && targetLetter.test(character))).toBe(false);
        }
      }
      if (!row.pairId) {
        expect(row.expectedDirection).toBe('AMBIGUOUS');
        expect(row.foreignTerms.length).toBeGreaterThan(0);
        continue;
      }
    }
    const developmentFamilies = new Set(paired.filter(({ split }) => split === 'development').map(({ topicFamily }) => topicFamily));
    const heldoutFamilies = new Set(heldout.map(({ topicFamily }) => topicFamily));
    expect([...heldoutFamilies].every((family) => !developmentFamilies.has(family))).toBe(true);
    for (const band of ['short', 'medium', 'long']) {
      expect(paired.some((row) => row.split === 'development' && row.lengthBand === band)).toBe(true);
      expect(heldout.some((row) => row.lengthBand === band)).toBe(true);
    }
    expect(paired.filter(({ lengthBand }) => lengthBand === 'long').length / paired.length).toBeGreaterThanOrEqual(0.2);
    expect(primaryInteractiveAutoDataset.filter(({ expectedDirection }) => expectedDirection === 'AMBIGUOUS').length)
      .toBeGreaterThanOrEqual(5);
    for (const language of ['fa', 'ar', 'ru', 'ja', 'ko', 'hi', 'zh-cn', 'en', 'fr', 'de', 'es']) {
      expect(paired.some((row) => row.language === language)).toBe(true);
      expect(new Set(paired.filter((row) => row.language === language && row.lengthBand === 'long')
        .map(({ pairId }) => pairId)).size).toBeGreaterThanOrEqual(4);
    }
  });

  it('varies quotation use independently of paired direction labels', () => {
    const paired = primaryInteractiveAutoDataset.filter(({ pairId }) => pairId);
    const isQuoted = ({ text }) => containsQuotation(text);
    for (const split of ['development', 'heldout']) for (const direction of ['REVERSE', 'FORWARD']) {
      const rows = paired.filter((row) => row.split === split && row.expectedDirection === direction);
      expect(rows.some(isQuoted)).toBe(true);
      expect(rows.some((row) => !isQuoted(row))).toBe(true);
    }
    const quotedReverse = paired.filter((row) => row.expectedDirection === 'REVERSE' && isQuoted(row));
    const unquotedForward = paired.filter((row) => row.expectedDirection === 'FORWARD' && !isQuoted(row));
    expect(new Set(quotedReverse.map(({ language }) => language)).size).toBeGreaterThanOrEqual(5);
    expect(new Set(unquotedForward.map(({ language }) => language)).size).toBeGreaterThanOrEqual(5);
    const unquotedCodeSwitch = paired.filter((row) =>
      row.expectedDirection === 'FORWARD' && row.category === 'genuine-code-switch' && !isQuoted(row));
    expect(new Set(unquotedCodeSwitch.map(({ language }) => language)).size).toBeGreaterThanOrEqual(5);
    for (const split of ['development', 'heldout'])
      expect(unquotedCodeSwitch.some((row) => row.split === split)).toBe(true);
  });

  it('does not treat language apostrophes as quotation marks', () => {
    expect(containsQuotation('J’ai changé l’horaire après avoir lu l’avis.')).toBe(false);
    expect(containsQuotation('The neighbor’s plans changed before today’s meeting.')).toBe(false);
    expect(containsQuotation('He read ‘closed today’ on the sign.')).toBe(true);
    expect(containsQuotation('The driver said “road closed ahead”.')).toBe(true);
  });

  it('includes held-out single-word positives with matched meaningful foreign-fragment controls', () => {
    const targetScripts = {
      fa: 'Arabic', ar: 'Arabic', ru: 'Cyrillic', ja: ['Han', 'Hiragana', 'Katakana'],
      ko: 'Hangul', hi: 'Devanagari', 'zh-cn': 'Han',
    };
    const singleSpanPairByLanguage = new Map();
    const singleSpanForeignTerms = new Set();
    for (const language of Object.keys(targetScripts)) {
      const positive = primaryInteractiveAutoDataset.find((row) =>
        row.language === language && row.split === 'heldout' && row.expectedDirection === 'REVERSE'
          && row.scenarioKey?.startsWith('single-span-'));
      expect(positive).toBeDefined();
      expect(positive.foreignTerms).toHaveLength(1);
      expect(positive.foreignTerms[0].trim().split(/\s+/u)).toHaveLength(1);
      const foreignTerm = positive.foreignTerms[0].toLocaleLowerCase();
      expect(singleSpanForeignTerms.has(foreignTerm)).toBe(false);
      singleSpanForeignTerms.add(foreignTerm);
      const evidence = computeEvidence({
        text: positive.text, requestedTarget: language, targetScript: targetScripts[language],
      });
      expect(evidence.targetScriptForeignSpanCount).toBe(1);
      const negative = primaryInteractiveAutoDataset.find((row) =>
        row.pairId === positive.pairId && row.expectedDirection === 'FORWARD');
      expect(negative).toEqual(expect.objectContaining({ split: 'heldout', category: 'meaningful-foreign-fragment' }));
      expect(negative.foreignTerms).toHaveLength(1);
      expect(computeEvidence({
        text: negative.text, requestedTarget: language, targetScript: targetScripts[language],
      }).targetScriptForeignSpanCount).toBeGreaterThan(1);
      singleSpanPairByLanguage.set(language, positive.category);
    }
    for (const category of ['incidental-ordinary-word', 'technical-term', 'acronym', 'product-name'])
      expect([...singleSpanPairByLanguage.values()]).toContain(category);
    expect(singleSpanForeignTerms.size).toBe(7);
  });

  it('records the full Chinese product name in authored foreign-term metadata', () => {
    const weekendMeal = authoredScenarioPairs['zh-cn'].find(({ key }) => key === 'weekend-meal');
    expect(weekendMeal.positiveText).toContain('BBC Good Food');
    expect(weekendMeal.positiveForeignTerms).toEqual(['BBC Good Food']);
  });

  it('labels the Persian road warning as a meaningful foreign message', () => {
    const cityCrossing = authoredScenarioPairs.fa.find(({ key }) => key === 'city-crossing');
    expect(cityCrossing.negativeText).toContain('Road closed ahead');
    expect(cityCrossing.negativeForeignTerms).toEqual(['Road closed ahead']);
    expect(cityCrossing.negativeCategory).toMatch(/^meaningful-foreign-(clause|fragment)$/u);
  });

  it('removes the reviewed Persian grammar switches from garden and festival controls', () => {
    const persianGarden = authoredScenarioPairs.fa.find(({ key }) => key === 'home-garden');
    const persianFestival = authoredScenarioPairs.fa.find(({ key }) => key === 'neighborhood-festival');
    expect(persianGarden.positiveText).not.toMatch(/شلنگ\s+hose/u);
    for (const language of ['fa', 'ar', 'ru', 'ja', 'ko', 'hi', 'zh-cn']) {
      const garden = authoredScenarioPairs[language].find(({ key }) => key === 'home-garden');
      expect(garden.positiveText).not.toMatch(/\b(?:hose|compost|mulch)\b/iu);
    }
    expect(persianFestival.negativeText).toContain('Event cancelled');
    expect(persianFestival.negativeText).not.toMatch(/\bplans\b/u);
    expect(persianFestival.negativeForeignTerms).toEqual(['Event cancelled']);
    expect(persianFestival.negativeCategory).toBe('meaningful-foreign-fragment');
  });

  it('measures actual target-script spans and confirms cross-script structural coverage on both sides of policy limits', () => {
    const targetScripts = {
      fa: 'Arabic', ar: 'Arabic', ru: 'Cyrillic', ja: ['Han', 'Hiragana', 'Katakana'],
      ko: 'Hangul', hi: 'Devanagari', 'zh-cn': 'Han', en: 'Latin', fr: 'Latin', de: 'Latin', es: 'Latin',
    };
    const measured = primaryInteractiveAutoDataset.filter(({ split }) => split !== 'baseline-preservation')
      .map((row) => ({ ...row, evidence: computeEvidence({ text: row.text, requestedTarget: row.requestedTarget, targetScript: targetScripts[row.requestedTarget] }) }));
    const cross = measured.filter(({ scriptRelation }) => scriptRelation === 'mixed-script');
    const distribution = (rows) => Object.fromEntries(['1', '2', '3', '4+'].map((band) => [
      band, rows.filter(({ evidence }) => band === '4+' ? evidence.targetScriptForeignSpanCount >= 4 : evidence.targetScriptForeignSpanCount === Number(band)).length,
    ]));
    expect(distribution(cross)['1']).toBeGreaterThan(0);
    expect(distribution(cross)['2']).toBeGreaterThan(0);
    expect(distribution(cross)['3']).toBeGreaterThan(0);
    expect(distribution(cross)['4+']).toBeGreaterThan(0);
    for (const split of ['development', 'heldout']) for (const direction of ['REVERSE', 'FORWARD']) {
      const rows = cross.filter((row) => row.split === split && row.expectedDirection === direction);
      expect(distribution(rows)['1']).toBeGreaterThan(0);
      expect(distribution(rows)['2']).toBeGreaterThan(0);
      expect(distribution(rows)['3']).toBeGreaterThan(0);
      expect(distribution(rows)['4+']).toBeGreaterThan(0);
      const corroborated = rows.filter(({ evidence }) => evidence.targetScriptCharacterShare >= 0.75
        && evidence.targetScriptForeignSpanCount <= 3);
      const strict = rows.filter(({ evidence }) => evidence.targetScriptCharacterShare >= 0.85
        && evidence.targetScriptForeignSpanCount <= 3);
      expect(corroborated.length).toBeGreaterThan(0);
      expect(corroborated.length).toBeLessThan(rows.length);
      expect(strict.length).toBeGreaterThan(0);
      expect(strict.length).toBeLessThan(corroborated.length);
      expect(rows.some(({ evidence }) => evidence.targetScriptCharacterShare >= 0.75
        && evidence.targetScriptCharacterShare < 0.85
        && evidence.targetScriptForeignSpanCount <= 3)).toBe(true);
      expect(rows.some(({ evidence }) => evidence.targetScriptCharacterShare < 0.75)).toBe(true);
      expect(rows.some(({ evidence }) => evidence.targetScriptForeignSpanCount > 3)).toBe(true);
    }
  });

  it('covers required languages and separates legacy monolingual baseline rows', () => {
    const languages = new Set(primaryInteractiveAutoDataset.map(({ language }) => language));
    for (const language of ['fa', 'ar', 'ru', 'ja', 'ko', 'hi', 'zh-cn', 'en', 'fr', 'de', 'es']) expect(languages.has(language)).toBe(true);
    expect(primaryInteractiveAutoDataset.some(({ category }) => category === 'incidental-ordinary-word')).toBe(true);
    expect(primaryInteractiveAutoDataset.some(({ category }) => category === 'proper-name')).toBe(true);
    expect(primaryInteractiveAutoDataset.some(({ category }) => category === 'product-name')).toBe(true);
    expect(primaryInteractiveAutoDataset.some(({ category }) => category === 'technical-term')).toBe(true);
    expect(primaryInteractiveAutoDataset.some(({ category, foreignTerms }) => category === 'multiple-isolated-terms' && foreignTerms.length > 1)).toBe(true);
    expect(primaryInteractiveAutoDataset.some(({ category }) => category === 'meaningful-foreign-clause')).toBe(true);
    expect(primaryInteractiveAutoDataset.some(({ category }) => category === 'genuine-code-switch')).toBe(true);
    expect(primaryInteractiveAutoDataset.some(({ language, scriptRelation }) =>
      ['en', 'fr', 'de', 'es'].includes(language) && scriptRelation === 'same-script')).toBe(true);
    expect(primaryInteractiveAutoDataset.some(({ language, scriptRelation }) =>
      ['fa', 'ar', 'ru', 'ja', 'ko', 'hi', 'zh-cn'].includes(language) && scriptRelation === 'mixed-script')).toBe(true);
    expect(new Set(primaryInteractiveAutoDataset.map(({ lengthBand }) => lengthBand))).toEqual(new Set(['short', 'medium', 'long']));
    for (const row of primaryInteractiveAutoDataset) {
      expect(row.lengthBand).toMatch(/^(short|medium|long)$/u);
      const cjk = ['ja', 'ko', 'zh-cn'].includes(row.language);
       const textLength = row.text.length;
       if (row.lengthBand === 'short') expect(textLength).toBeLessThanOrEqual(cjk ? 55 : 75);
       if (row.lengthBand === 'medium') {
         expect(textLength).toBeGreaterThan(cjk ? 55 : 75);
         expect(textLength).toBeLessThanOrEqual(cjk ? 115 : 150);
       }
       if (row.lengthBand === 'long') expect(textLength).toBeGreaterThan(cjk ? 115 : 150);
    }
    expect(baselinePreservationDataset.length).toBeGreaterThan(0);
    expect(baselinePreservationDataset.every(({ category, split, expectedDirection, requestedTarget, language }) =>
      category === 'baseline-preservation' && split === 'baseline-preservation' &&
      expectedDirection === 'REVERSE' && requestedTarget === language)).toBe(true);
    expect(primaryInteractiveAutoDataset.every(({ split }) => ['development', 'heldout'].includes(split))).toBe(true);
    const ambiguous = primaryInteractiveAutoDataset.filter(({ expectedDirection }) => expectedDirection === 'AMBIGUOUS');
    expect(ambiguous.length).toBeGreaterThanOrEqual(5);
    expect(ambiguous.every(({ category, labelRationale }) =>
      category === 'ambiguous-intent' && labelRationale.length > 10)).toBe(true);
    expect(new Set(ambiguous.map(({ language }) => language)).size).toBeGreaterThanOrEqual(5);
  });

  it('derives script relation and length metadata from the complete authored text', () => {
    const targetScripts = {
      fa: /[\p{Script=Arabic}]/u, ar: /[\p{Script=Arabic}]/u, ru: /[\p{Script=Cyrillic}]/u,
      ja: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, ko: /[\p{Script=Hangul}]/u,
      hi: /[\p{Script=Devanagari}]/u, 'zh-cn': /[\p{Script=Han}]/u,
      en: /[\p{Script=Latin}]/u, fr: /[\p{Script=Latin}]/u, de: /[\p{Script=Latin}]/u, es: /[\p{Script=Latin}]/u,
    };
    for (const row of primaryInteractiveAutoDataset) {
      const targetScript = targetScripts[row.language];
      const mixed = [...row.text].some((character) => /[\p{L}\p{M}]/u.test(character) && !targetScript.test(character));
      expect(row.scriptRelation).toBe(mixed ? 'mixed-script' : 'same-script');
      const cjk = ['ja', 'ko', 'zh-cn'].includes(row.language);
      expect(row.lengthBand).toBe(row.text.length <= (cjk ? 55 : 75) ? 'short'
        : row.text.length <= (cjk ? 115 : 150) ? 'medium' : 'long');
    }
  });

  it('restores all detector regression samples without changing text, IDs, or null expectations', () => {
    const controls = dataset.filter(({ category }) => category === 'detector-regression-control');
    expect(controls).toHaveLength(7);
    for (const original of regressionSamples) {
      expect(controls.find(({ id }) => id === original.id)).toEqual(expect.objectContaining({
        id: original.id, text: original.text, expectedDetectorLanguage: original.expected,
        split: 'regression-control',
      }));
    }
    expect(controls.find(({ id }) => id === 'regression-ru-embedded-english')?.expectedDetectorLanguage).toBeNull();
    expect(controls.find(({ id }) => id === 'regression-en-embedded-han')?.expectedDetectorLanguage).toBeNull();
    expect(controls.find(({ id }) => id === 'regression-en-cyrillic-name')).toEqual(expect.objectContaining({
      expectedDirection: 'REVERSE', labelRationale: expect.stringMatching(/incidental proper name/i),
    }));
    expect(controls.find(({ id }) => id === 'regression-sr-dual-script')).toEqual(expect.objectContaining({
      expectedDirection: 'REVERSE', labelRationale: expect.stringMatching(/both scripts express Serbian/i),
    }));
    expect(controls.find(({ id }) => id === 'regression-ru-embedded-english')).toEqual(expect.objectContaining({
      expectedDirection: 'FORWARD', labelRationale: expect.stringMatching(/command to wait is meaningful/i),
    }));
    expect(controls.find(({ id }) => id === 'regression-en-embedded-han')?.expectedDirection).toBe('FORWARD');
    expect(controls.every(({ split }) => split !== 'heldout')).toBe(true);
  });

  it('preserves the exact Persian, API, and synthetic CPU regression inputs', () => {
    const byId = (id) => dataset.find((row) => row.id === id);
    expect(byId('regression-persian-exact-user-input')).toEqual(expect.objectContaining({
      text: 'این یک آزمایش برای جابه‌جایی Language می‌باشد.', requestedSource: 'auto',
      requestedTarget: 'fa', reverseDestination: 'en', expectedDirection: 'REVERSE',
      split: 'regression-control', category: 'persian-exact-reproduction',
    }));
    expect(byId('regression-fa-inline-technical-terms').text).toBe('برای تبدیل تصویر به متن می\u200cتوانید از سرویس Microsoft و API آن استفاده کنید. تصویر را بارگذاری کنید تا متن استخراج\u200cشده نمایش داده شود.');
    expect(byId('regression-ja-inline-technical-terms').text).toBe('画像からテキストを抽出するには、Microsoft の OCR API を使用してください。設定画面から認識言語を変更できます。');
    expect(dataset.filter(({ id }) => id === 'regression-fa-inline-technical-terms' || id === 'regression-ja-inline-technical-terms')).toHaveLength(2);
    expect(byId('regression-cpu-persian-1').text).toBe('مصرف CPU در این برنامه بسیار بالاست.');
    expect(byId('regression-cpu-persian-2').text).toBe('برای کاهش مصرف CPU باید تنظیمات برنامه را تغییر دهید.');
    expect(byId('regression-cpu-persian-3').text).toBe('دمای CPU بعد از اجرای برنامه افزایش پیدا کرد.');
    for (const suffix of [1, 2, 3]) expect(byId(`regression-cpu-persian-${suffix}`)).toEqual(expect.objectContaining({
      requestedSource: 'auto', requestedTarget: 'fa', reverseDestination: 'en',
      expectedDirection: 'REVERSE', split: 'regression-control', category: 'synthetic-cpu-regression',
    }));
    expect(byId('regression-cpu-persian-1').labelRationale).toMatch(/synthetic.*not historical/i);
  });

  it('models production-backed policy controls outside primary scoring', () => {
    const policies = dataset.filter(({ split }) => split === 'policy-control');
    const ids = new Set(policies.map(({ id }) => id));
    expect(ids).toEqual(new Set([
      'policy-global-bilingual-disabled', 'policy-unsupported-provider', 'policy-explicit-source',
      'policy-dictionary-auto-exception', 'policy-structured-select-element', 'policy-popup-enabled',
      'policy-popup-switch-disabled', 'policy-field-enabled', 'policy-field-switch-disabled',
    ]));
    expect(new Set(policies.map(({ text }) => text))).toEqual(new Set(['We received your message and will reply before the office closes.']));
    expect(policies.every(({ requestedTarget, reverseDestination, category, split }) =>
      requestedTarget === 'en' && reverseDestination === 'fr' && category === 'policy-control' && split === 'policy-control')).toBe(true);
    const byId = (id) => policies.find((row) => row.id === id);
    expect(byId('policy-global-bilingual-disabled')).toMatchObject({ expectedDirection: 'FORWARD', requestedSource: 'auto', productionMode: 'interactive' });
    expect(byId('policy-global-bilingual-disabled').settings).toEqual({ bilingual: false, enabled: true });
    expect(byId('policy-unsupported-provider').settings).toEqual({ supported: false, enabled: true });
    expect(byId('policy-explicit-source')).toMatchObject({ requestedSource: 'fr', expectedDirection: 'REVERSE', interaction: 'interactive' });
    expect(byId('policy-dictionary-auto-exception')).toMatchObject({ requestedSource: 'auto', productionMode: 'Dictionary', interaction: 'non-interactive', expectedDirection: 'REVERSE' });
    expect(byId('policy-dictionary-auto-exception').settings.bilingual).toBe(false);
    expect(byId('policy-structured-select-element')).toMatchObject({ productionMode: 'structured', interaction: 'interactive', expectedDirection: 'REVERSE' });
    expect(byId('policy-popup-enabled')).toMatchObject({ productionMode: 'popup', expectedDirection: 'REVERSE' });
    expect(byId('policy-popup-switch-disabled')).toMatchObject({ productionMode: 'popup', expectedDirection: 'FORWARD', settings: { enabled: false } });
    expect(byId('policy-field-enabled')).toMatchObject({ productionMode: 'field', expectedDirection: 'REVERSE' });
    expect(byId('policy-field-switch-disabled')).toMatchObject({ productionMode: 'field', expectedDirection: 'FORWARD', settings: { enabled: false } });
    expect(primaryInteractiveAutoDataset.every(({ split }) => split !== 'policy-control')).toBe(true);
    expect(dataset.filter(({ split }) => split === 'regression-control')).toHaveLength(11);
    expect(primaryInteractiveAutoDataset.every(({ requestedSource, mode, settings }) =>
      requestedSource === 'auto' && mode === 'interactive' && settings.enabled && settings.mode === 'interactive')).toBe(true);
  });
});
