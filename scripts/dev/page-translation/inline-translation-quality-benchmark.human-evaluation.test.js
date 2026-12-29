import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  NAMED_HTML_ENTITIES,
  splitImportedMatchedPairsDataset,
  validateAnswerKey,
  validateBlindDataset,
  validateProgressExport,
  parseHtmlToAst,
  getLangDir,
  hasMarkerLeak,
} from '../inline-translation-quality-benchmark/human-evaluation/public/schema.js';
import {
  computeRevealedReport,
  formatReportCsv,
  formatRatio,
} from '../inline-translation-quality-benchmark/human-evaluation/public/stats.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SYNTHETIC_PATH = resolve(
  __dirname,
  '../inline-translation-quality-benchmark/human-evaluation/examples/synthetic-dataset.json',
);

function loadSyntheticRaw() {
  return JSON.parse(readFileSync(SYNTHETIC_PATH, 'utf8'));
}

function buildSessionForDataset(blindDataset, overrides = {}) {
  const order = blindDataset.cases.map((c) => c.caseId);
  const abMap = Object.fromEntries(
    order.map((id, idx) => [id, idx % 2 === 0 ? { A: 'v1', B: 'v2' } : { A: 'v2', B: 'v1' }]),
  );
  return {
    sessionId: 'sess-unit-test',
    datasetId: blindDataset.datasetId,
    datasetHash: blindDataset.datasetHash,
    selectedPairs: [...new Set(blindDataset.cases.map((c) => c.pair))],
    order,
    abMap,
    currentIndex: 0,
    responses: {},
    completed: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    ...overrides,
  };
}

describe('inline-translation-quality-benchmark human evaluation tool', () => {
  it('parses allowlisted HTML into AST and decodes entities verbatim', () => {
    const parsed = parseHtmlToAst(
      '<p>Check 2 &lt; 3 &amp; 5 &gt; 4 in <strong>very <em>nested</em></strong> <a href="https://example.invalid">link</a>.</p>',
    );
    expect(parsed.sourceNodes).toEqual([
      'Check 2 < 3 & 5 > 4 in ',
      'very ',
      'nested',
      ' ',
      'link',
      '.',
    ]);
    expect(parsed.template[0].tag).toBe('p');
  });

  it('rejects disallowed tags, comments, void tags, and unbalanced HTML', () => {
    expect(() => parseHtmlToAst('<p><script>alert(1)</script></p>')).toThrow();
    expect(() => parseHtmlToAst('<p><!-- comment --></p>')).toThrow();
    expect(() => parseHtmlToAst('<p>Line<br/>break</p>')).toThrow();
    expect(() => parseHtmlToAst('<p><strong>unclosed</p>')).toThrow();
  });

  it('parses quoted and valueless HTML attributes accurately and rejects malformed attributes', () => {
    expect(parseHtmlToAst('<p><a title="x > y">hello</a></p>').sourceNodes).toEqual(['hello']);
    expect(parseHtmlToAst("<p><a title='a > b < c'>hello</a></p>").sourceNodes).toEqual(['hello']);
    expect(parseHtmlToAst('<p><span data-note="1 > 0" hidden>ok</span></p>').sourceNodes).toEqual(['ok']);
    expect(parseHtmlToAst('<p><span data-x=plain>ok</span></p>').sourceNodes).toEqual(['ok']);
    expect(parseHtmlToAst('<p hidden dir="ltr">hello</p>').sourceNodes).toEqual(['hello']);
    expect(parseHtmlToAst('<p hidden disabled readonly>hello</p>').sourceNodes).toEqual(['hello']);
    expect(parseHtmlToAst('<p hidden>hello</p>').sourceNodes).toEqual(['hello']);
    expect(parseHtmlToAst('<p dir = "ltr">hello</p>').sourceNodes).toEqual(['hello']);
    expect(
      parseHtmlToAst("<p hidden dir = \"ltr\" data-x = 'a > b' disabled>hello</p>").sourceNodes,
    ).toEqual(['hello']);

    expect(() => parseHtmlToAst('<p><a title="unterminated>hello</a></p>')).toThrow();
    expect(() => parseHtmlToAst("<p><a title='mismatched\">hello</a></p>")).toThrow();
    expect(() => parseHtmlToAst('<p><a title=>hello</a></p>')).toThrow();
    expect(() => parseHtmlToAst('<p><a title="a"b="c">hello</a></p>')).toThrow();
    expect(() => parseHtmlToAst('<p><a bad<attr="1">hello</a></p>')).toThrow();
    expect(() => parseHtmlToAst('<p hidden"foo">hello</p>')).toThrow();
    expect(() => parseHtmlToAst('<p hidden/dir="ltr">hello</p>')).toThrow();
  });

  it('preserves canonical identity and variant mappings when only descriptive metadata changes', async () => {
    const rawV1 = {
      datasetId: 'metadata-only-update',
      datasetLabel: 'Old Label',
      evidenceStatus: 'synthetic-example',
      evidenceNote: 'old-note',
      matchedPairs: [
        {
          fixture: 'meta-case',
          pair: 'en-fa',
          category: 'old-cat',
          sourcePlainText: 'Hello world',
          sourceHtml: '<p>Hello world</p>',
          baselineNodeValues: ['سلام دنیا'],
          candidateNodeValues: ['درود جهان'],
        },
      ],
    };
    const rawV2 = {
      ...rawV1,
      datasetLabel: 'New Label',
      evidenceStatus: 'unseen',
      evidenceNote: 'new-note',
      matchedPairs: [{ ...rawV1.matchedPairs[0], category: 'new-cat' }],
    };

    const first = await splitImportedMatchedPairsDataset(rawV1);
    const second = await splitImportedMatchedPairsDataset(rawV2);

    expect(second.blindDataset.datasetHash).toBe(first.blindDataset.datasetHash);
    expect(second.blindDataset.cases.map((c) => c.caseId)).toEqual(
      first.blindDataset.cases.map((c) => c.caseId),
    );
    const caseId = first.blindDataset.cases[0].caseId;
    expect(second.answerKey.entries[caseId].v1).toBe(first.answerKey.entries[caseId].v1);
    expect(second.answerKey.entries[caseId].v2).toBe(first.answerKey.entries[caseId].v2);

    expect(second.blindDataset.datasetLabel).toBe('New Label');
    expect(second.blindDataset.evidenceStatus).toBe('unseen');
    expect(second.blindDataset.evidenceNote).toBe('new-note');
    expect(second.answerKey.entries[caseId].category).toBe('new-cat');
    expect(JSON.stringify(second.blindDataset)).not.toContain('new-cat');

    const session = buildSessionForDataset(first.blindDataset, {
      completed: true,
      completedAt: '2026-01-01T00:05:00.000Z',
    });
    const report = computeRevealedReport({
      blindDataset: second.blindDataset,
      answerKey: second.answerKey,
      session,
    });
    expect(report.dataset.datasetLabel).toBe('New Label');
    expect(report.dataset.evidenceStatus).toBe('unseen');
    expect(report.dataset.evidenceNote).toBe('new-note');
    expect(Object.keys(report.breakdownByCategory)).toEqual(['new-cat']);
  });

  it('preserves reserved prototype property names as fixture categories without polluting Object.prototype', async () => {
    const raw = {
      datasetId: 'reserved-categories',
      evidenceStatus: 'synthetic-example',
      matchedPairs: [
        {
          fixture: 'cat-constructor',
          pair: 'en-fa',
          category: 'constructor',
          sourcePlainText: 'Alpha',
          sourceHtml: '<p>Alpha</p>',
          baselineNodeValues: ['الف'],
          candidateNodeValues: ['آلفا'],
        },
        {
          fixture: 'cat-toString',
          pair: 'en-fa',
          category: 'toString',
          sourcePlainText: 'Beta',
          sourceHtml: '<p>Beta</p>',
          baselineNodeValues: ['ب'],
          candidateNodeValues: ['بتا'],
        },
        {
          fixture: 'cat-proto',
          pair: 'en-fa',
          category: '__proto__',
          sourcePlainText: 'Gamma',
          sourceHtml: '<p>Gamma</p>',
          baselineNodeValues: ['گ'],
          candidateNodeValues: ['گاما'],
        },
      ],
    };

    const { blindDataset, answerKey, validationReport } = await splitImportedMatchedPairsDataset(raw);
    expect(Object.getOwnPropertyNames(validationReport.categoryCounts).sort()).toEqual([
      '__proto__',
      'constructor',
      'toString',
    ]);
    expect(validationReport.categoryCounts.constructor).toBe(1);
    expect(validationReport.categoryCounts.toString).toBe(1);
    expect(validationReport.categoryCounts['__proto__']).toBe(1);

    const session = buildSessionForDataset(blindDataset, {
      completed: true,
      completedAt: '2026-01-01T00:05:00.000Z',
    });
    const report = computeRevealedReport({ blindDataset, answerKey, session });
    expect(Object.getOwnPropertyNames(report.breakdownByCategory).sort()).toEqual([
      '__proto__',
      'constructor',
      'toString',
    ]);
    expect(report.breakdownByCategory.constructor.overall.totalCases).toBe(1);
    expect(report.breakdownByCategory.toString.overall.totalCases).toBe(1);
    expect(report.breakdownByCategory['__proto__'].overall.totalCases).toBe(1);
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'semantic')).toBe(false);

    const csv = formatReportCsv(report);
    expect(csv).toContain(',constructor,');
    expect(csv).toContain(',toString,');
    expect(csv).toContain(',__proto__,');
  });

  it('validates optional session revision field cleanly', async () => {
    const { blindDataset } = await splitImportedMatchedPairsDataset(loadSyntheticRaw());
    const session = buildSessionForDataset(blindDataset);

    const normalized = validateProgressExport(
      { type: 'ti-inline-eval-progress', schemaVersion: 1, session },
      blindDataset,
    );
    expect(normalized.revision).toBe(1);

    const withRev = validateProgressExport(
      { type: 'ti-inline-eval-progress', schemaVersion: 1, session: { ...session, revision: 5 } },
      blindDataset,
    );
    expect(withRev.revision).toBe(5);

    for (const badRev of [0, -1, '1', 1.5, null]) {
      expect(() =>
        validateProgressExport(
          { type: 'ti-inline-eval-progress', schemaVersion: 1, session: { ...session, revision: badRev } },
          blindDataset,
        ),
      ).toThrow();
    }
  });

  it('assigns independent RTL/LTR direction by language code', () => {
    expect(getLangDir('fa')).toBe('rtl');
    expect(getLangDir('ar')).toBe('rtl');
    expect(getLangDir('en')).toBe('ltr');
    expect(getLangDir('de')).toBe('ltr');
    expect(getLangDir('ja')).toBe('ltr');
  });

  it('produces identical canonical identity and v1/v2 slots regardless of input order', async () => {
    const raw = loadSyntheticRaw();
    const reversed = { ...raw, matchedPairs: [...raw.matchedPairs].reverse() };

    const first = await splitImportedMatchedPairsDataset(raw);
    const second = await splitImportedMatchedPairsDataset(reversed);

    validateBlindDataset(first.blindDataset);
    validateAnswerKey(first.answerKey, first.blindDataset);

    expect(second.blindDataset.datasetHash).toBe(first.blindDataset.datasetHash);
    expect(second.blindDataset.datasetId).toBe(first.blindDataset.datasetId);
    expect(second.blindDataset.cases).toEqual(first.blindDataset.cases);
    expect(second.answerKey.entries).toEqual(first.answerKey.entries);
    expect(first.validationReport.allSlotsMatch).toBe(true);
    expect(first.validationReport.anyMarkerLeak).toBe(false);
  });

  it('changes datasetHash when translation text, whitespace, BiDi marks, or formatting change', async () => {
    const raw = loadSyntheticRaw();
    const base = await splitImportedMatchedPairsDataset(raw);

    const changedText = structuredClone(raw);
    changedText.matchedPairs[0].candidateNodeValues[0] += ' ';
    const resText = await splitImportedMatchedPairsDataset(changedText);
    expect(resText.blindDataset.datasetHash).not.toBe(base.blindDataset.datasetHash);

    const changedBidi = structuredClone(raw);
    changedBidi.matchedPairs[0].baselineNodeValues[0] = `\u200F${changedBidi.matchedPairs[0].baselineNodeValues[0]}`;
    const resBidi = await splitImportedMatchedPairsDataset(changedBidi);
    expect(resBidi.blindDataset.datasetHash).not.toBe(base.blindDataset.datasetHash);

    const changedFmt = structuredClone(raw);
    changedFmt.matchedPairs[0].sourceHtml = changedFmt.matchedPairs[0].sourceHtml
      .replace('<strong>', '<em>')
      .replace('</strong>', '</em>');
    const resFmt = await splitImportedMatchedPairsDataset(changedFmt);
    expect(resFmt.blindDataset.datasetHash).not.toBe(base.blindDataset.datasetHash);
  });

  it('preserves text, empty leading slots, and Unicode marks verbatim with zero leaks in blindDataset', async () => {
    const raw = loadSyntheticRaw();
    const { blindDataset, answerKey } = await splitImportedMatchedPairsDataset(raw);

    const serializedBlind = JSON.stringify(blindDataset);
    expect(serializedBlind).not.toContain('"baseline"');
    expect(serializedBlind).not.toContain('"candidate"');
    expect(serializedBlind).not.toContain('TIINL');
    expect(serializedBlind).not.toContain('postBytes');
    expect(serializedBlind).not.toContain('unitCount');
    expect(serializedBlind).not.toContain('"fixture"');
    expect(serializedBlind).not.toContain('"category"');

    for (const c of blindDataset.cases) {
      const k = answerKey.entries[c.caseId];
      const orig = raw.matchedPairs.find((x) => x.fixture === k.fixture);
      const bNodes = k.v1 === 'baseline' ? c.variants.v1 : c.variants.v2;
      const candNodes = k.v1 === 'candidate' ? c.variants.v1 : c.variants.v2;
      expect(bNodes).toEqual(orig.baselineNodeValues);
      expect(candNodes).toEqual(orig.candidateNodeValues);
      expect(c.sourceNodes.join('')).toBe(orig.sourcePlainText);
    }
  });

  it('decodes standard source HTML entities in a single pass and rejects unsupported forms', () => {
    expect(parseHtmlToAst('<p>A&nbsp;<b>B</b></p>').sourceNodes).toEqual(['A\u00A0', 'B']);
    expect(parseHtmlToAst('<p>A&#160;B</p>').sourceNodes).toEqual(['A\u00A0B']);
    expect(parseHtmlToAst('<p>A&#xa0;B</p>').sourceNodes).toEqual(['A\u00A0B']);
    expect(parseHtmlToAst('<p>A&#X00A0;B</p>').sourceNodes).toEqual(['A\u00A0B']);
    expect(parseHtmlToAst('<p>A&#00060;B</p>').sourceNodes).toEqual(['A<B']);
    expect(
      parseHtmlToAst('<p>&lsquo;hi&rsquo;&mdash;&hellip;&zwnj;&copy;</p>').sourceNodes,
    ).toEqual(['\u2018hi\u2019\u2014\u2026\u200C\u00A9']);

    // Single-pass decoding: escaped entity strings stay literal
    expect(parseHtmlToAst('<p>&amp;nbsp; &amp;lt; &amp;#60;</p>').sourceNodes).toEqual([
      '&nbsp; &lt; &#60;',
    ]);
    // Literal non-entity ampersands pass through unchanged
    expect(parseHtmlToAst('<p>AT&T and 2 & 3</p>').sourceNodes).toEqual(['AT&T and 2 & 3']);

    // Unsupported or malformed entities fail explicitly
    expect(() => parseHtmlToAst('<p>A&hat;B</p>')).toThrow();
    expect(() => parseHtmlToAst('<p>A&notarealentity;B</p>')).toThrow();
    expect(() => parseHtmlToAst('<p>A&#;B</p>')).toThrow();
    expect(() => parseHtmlToAst('<p>A&#x;B</p>')).toThrow();
    expect(() => parseHtmlToAst('<p>A&#99999999;B</p>')).toThrow();
    expect(() => parseHtmlToAst('<p>A&#xD800;B</p>')).toThrow();
  });

  it('matches JSDOM HTML decoding for every supported named entity and HTML5 numeric compatibility case', () => {
    const textarea = document.createElement('textarea');
    const jsdomDecode = (entity) => {
      textarea.innerHTML = entity;
      return textarea.value;
    };

    for (const [name, expected] of Object.entries(NAMED_HTML_ENTITIES)) {
      const entity = `&${name};`;
      const jsdomValue = jsdomDecode(entity);
      expect(expected, `Mismatch for ${entity}`).toBe(jsdomValue);
      expect(parseHtmlToAst(`<p>${entity}</p>`).sourceNodes).toEqual([jsdomValue]);
    }
    expect(parseHtmlToAst('<p>&tilde;</p>').sourceNodes).toEqual(['\u02DC']);

    // HTML5 numeric character reference compatibility: NUL and 0x80-0x9F
    const numericCodes = [0, ...Array.from({ length: 32 }, (_, i) => 0x80 + i)];
    for (const code of numericCodes) {
      const decEntity = `&#${code};`;
      const hexLower = `&#x${code.toString(16)};`;
      const hexUpper = `&#X${code.toString(16).toUpperCase()};`;
      const expected = jsdomDecode(decEntity);
      expect(parseHtmlToAst(`<p>${decEntity}</p>`).sourceNodes, decEntity).toEqual([expected]);
      expect(parseHtmlToAst(`<p>${hexLower}</p>`).sourceNodes, hexLower).toEqual([expected]);
      expect(parseHtmlToAst(`<p>${hexUpper}</p>`).sourceNodes, hexUpper).toEqual([expected]);
    }
    expect(parseHtmlToAst('<p>&#128;</p>').sourceNodes).toEqual(['\u20AC']);
    expect(parseHtmlToAst('<p>&#0;</p>').sourceNodes).toEqual(['\uFFFD']);
  });

  it('matches sourcePlainText with U+00A0 while never decoding translated node values', async () => {
    const raw = {
      matchedPairs: [
        {
          fixture: 'entity-nbsp',
          pair: 'en-fa',
          sourcePlainText: 'A\u00A0B',
          sourceHtml: '<p>A&nbsp;<b>B</b></p>',
          baselineNodeValues: ['&nbsp;الف', 'ب'],
          candidateNodeValues: ['الف&#160;', 'ب'],
        },
      ],
    };
    const { blindDataset, answerKey } = await splitImportedMatchedPairsDataset(raw);
    const c = blindDataset.cases[0];
    expect(c.sourceNodes).toEqual(['A\u00A0', 'B']);
    const k = answerKey.entries[c.caseId];
    const bNodes = k.v1 === 'baseline' ? c.variants.v1 : c.variants.v2;
    const candNodes = k.v1 === 'candidate' ? c.variants.v1 : c.variants.v2;
    expect(bNodes).toEqual(['&nbsp;الف', 'ب']);
    expect(candNodes).toEqual(['الف&#160;', 'ب']);
  });

  it('enforces strict marker-leak rejection by default across namespaces and preserves source literals', async () => {
    const raw = loadSyntheticRaw();

    const leakedVariants = [
      '[[TIINL:1:OPEN]]leak',
      '[[TIINL:1:CLOSE]]leak',
      '[[TIINL2:1:OPEN]]leak',
      '[[TIINL16:3:CLOSE]]leak',
      '[[TI INL:1:OPEN]leak',
      '[[BENCH:1:OPEN]]leak',
      '[[BENCH_X:2:CLOSE]]leak',
      '__BENCHTAG1__leak__ENDBENCHTAG1__',
      '§§BENCHOPAQUE_1§§',
      ':1:CLOSE]leak',
    ];
    for (const payload of leakedVariants) {
      expect(hasMarkerLeak('Ordinary sentence.', payload)).toBe(true);
      const contaminated = structuredClone(raw);
      contaminated.matchedPairs[0].candidateNodeValues[0] = payload;
      await expect(splitImportedMatchedPairsDataset(contaminated)).rejects.toThrow();
    }

    // Opt-in diagnostic override still records the leak explicitly
    const optOut = structuredClone(raw);
    optOut.matchedPairs[0].candidateNodeValues[0] = '[[TIINL2:1:OPEN]]leak';
    const allowed = await splitImportedMatchedPairsDataset(optOut, 'diag', {
      strictNoMarkerLeak: false,
    });
    expect(allowed.validationReport.anyMarkerLeak).toBe(true);

    // Ordinary prose does not trigger false positives
    for (const prose of ['See [1] for details.', 'array[[0]]', 'Keep (open) status', '[[note]]', '10:30:00']) {
      expect(hasMarkerLeak('Plain source.', prose)).toBe(false);
    }

    // Legitimate literal token preserved unchanged from source is allowed; duplication is rejected
    const literalDataset = {
      matchedPairs: [
        {
          fixture: 'literal-marker',
          pair: 'en-en',
          sourcePlainText: 'Keep [[BENCH:1:OPEN]] here.',
          sourceHtml: '<p>Keep [[BENCH:1:OPEN]] here.</p>',
          baselineNodeValues: ['Keep [[BENCH:1:OPEN]] here.'],
          candidateNodeValues: ['Keep [[BENCH:1:OPEN]] here.'],
        },
      ],
    };
    await expect(splitImportedMatchedPairsDataset(literalDataset)).resolves.toBeTruthy();

    const duplicated = structuredClone(literalDataset);
    duplicated.matchedPairs[0].candidateNodeValues = ['Keep [[BENCH:1:OPEN]] [[BENCH:1:OPEN]] here.'];
    await expect(splitImportedMatchedPairsDataset(duplicated)).rejects.toThrow();
  });

  it('rejects duplicate fixtures and slot mismatches', async () => {
    const raw = loadSyntheticRaw();

    const dup = structuredClone(raw);
    dup.matchedPairs.push(structuredClone(dup.matchedPairs[0]));
    await expect(splitImportedMatchedPairsDataset(dup)).rejects.toThrow();

    const mismatch = structuredClone(raw);
    mismatch.matchedPairs[0].baselineNodeValues = ['wrong-length'];
    await expect(splitImportedMatchedPairsDataset(mismatch)).rejects.toThrow();
  });

  it('normalizes missing optional response fields and rejects malformed progress imports', async () => {
    const { blindDataset } = await splitImportedMatchedPairsDataset(loadSyntheticRaw());
    const session = buildSessionForDataset(blindDataset);

    const normalized = validateProgressExport(
      {
        type: 'ti-inline-eval-progress',
        schemaVersion: 1,
        session: {
          ...session,
          responses: { [session.order[0]]: {} },
        },
      },
      blindDataset,
    );
    expect(normalized.responses[session.order[0]]).toEqual({
      votes: {},
      issues: {},
      notes: '',
      skipped: false,
      updatedAt: null,
    });

    // Free-text reviewer notes mentioning "baseline" remain allowed
    expect(() =>
      validateProgressExport(
        {
          type: 'ti-inline-eval-progress',
          schemaVersion: 1,
          session: {
            ...session,
            responses: {
              [session.order[0]]: {
                votes: { overall: 'A' },
                issues: {},
                notes: 'looks like "baseline" phrasing',
                skipped: false,
              },
            },
          },
        },
        blindDataset,
      ),
    ).not.toThrow();

    const badPayloads = [
      { type: 'wrong', schemaVersion: 1, session },
      { type: 'ti-inline-eval-progress', schemaVersion: 2, session },
      { type: 'ti-inline-eval-progress', schemaVersion: 1, session: { ...session, datasetId: 'other' } },
      { type: 'ti-inline-eval-progress', schemaVersion: 1, session: { ...session, datasetHash: '0'.repeat(64) } },
      { type: 'ti-inline-eval-progress', schemaVersion: 1, session: { ...session, completed: 'true' } },
      { type: 'ti-inline-eval-progress', schemaVersion: 1, session: { ...session, completed: true, completedAt: null } },
      { type: 'ti-inline-eval-progress', schemaVersion: 1, session: { ...session, completed: false, completedAt: '2026-01-01T00:00:00.000Z' } },
      { type: 'ti-inline-eval-progress', schemaVersion: 1, session: { ...session, selectedPairs: ['en-fa'] } },
      { type: 'ti-inline-eval-progress', schemaVersion: 1, session: { ...session, responses: { [session.order[0]]: { votes: null } } } },
      { type: 'ti-inline-eval-progress', schemaVersion: 1, session: { ...session, responses: { [session.order[0]]: { votes: [] } } } },
      { type: 'ti-inline-eval-progress', schemaVersion: 1, session: { ...session, responses: { [session.order[0]]: { issues: null } } } },
      { type: 'ti-inline-eval-progress', schemaVersion: 1, session: { ...session, responses: { [session.order[0]]: { votes: { overall: 'Z' } } } } },
      { type: 'ti-inline-eval-progress', schemaVersion: 1, session: { ...session, extraStrategy: 'candidate' } },
    ];
    for (const payload of badPayloads) {
      expect(() => validateProgressExport(payload, blindDataset)).toThrow();
    }
  });

  it('maps A/B votes and issues accurately to hidden strategies with explicit denominators and safe CSV export', async () => {
    const { blindDataset, answerKey } = await splitImportedMatchedPairsDataset(loadSyntheticRaw());
    const session = buildSessionForDataset(blindDataset, {
      completed: true,
      completedAt: '2026-01-01T00:05:00.000Z',
    });

    const [id0, id1, id2, id3] = session.order;
    const candSlot0 = answerKey.entries[id0][session.abMap[id0].A] === 'candidate' ? 'A' : 'B';
    const baseSlot0 = candSlot0 === 'A' ? 'B' : 'A';
    const baseSlot1 = answerKey.entries[id1][session.abMap[id1].A] === 'baseline' ? 'A' : 'B';

    session.responses = {
      [id0]: {
        votes: { semantic: candSlot0, fluency: candSlot0, formatting: candSlot0, overall: candSlot0 },
        issues: { awkward_phrasing: baseSlot0 },
        notes: '=SUM(A1:A2) "quoted", comma',
        skipped: false,
      },
      [id1]: {
        votes: { semantic: baseSlot1, fluency: 'tie', formatting: 'both_unacceptable', overall: 'unable' },
        issues: { missing_content: 'both' },
        notes: '+CMD note',
        skipped: false,
      },
      [id2]: {
        votes: { semantic: 'tie', fluency: 'tie', formatting: 'tie', overall: 'tie' },
        issues: {},
        notes: '',
        skipped: false,
      },
      [id3]: {
        votes: {},
        issues: {},
        notes: '',
        skipped: true,
      },
    };

    const report = computeRevealedReport({ blindDataset, answerKey, session });
    expect(report.summaryByCriterion.semantic.candidateWins).toBe(1);
    expect(report.summaryByCriterion.semantic.baselineWins).toBe(1);
    expect(report.summaryByCriterion.semantic.ties).toBe(1);
    expect(report.summaryByCriterion.semantic.skipped).toBe(1);
    expect(report.summaryByCriterion.semantic.rates.candidateAmongDecisive).toEqual({
      numerator: 1,
      denominator: 2,
    });
    expect(report.summaryByCriterion.semantic.rates.candidateAmongEvaluable).toEqual({
      numerator: 1,
      denominator: 3,
    });
    expect(report.summaryByCriterion.semantic.rates.candidateAmongAllCases).toEqual({
      numerator: 1,
      denominator: 4,
    });
    expect(report.summaryByCriterion.overall.unable).toBe(1);
    expect(report.summaryByCriterion.formatting.bothUnacceptable).toBe(1);
    expect(formatRatio({ numerator: 1, denominator: 2 })).toBe('1/2 (50%)');
    expect(formatRatio(null)).toBe('— (0/0)');

    const awkward = report.breakdownByIssue.find((i) => i.id === 'awkward_phrasing');
    expect(awkward.baselineCount).toBe(1);
    expect(awkward.candidateCount).toBe(0);
    const missing = report.breakdownByIssue.find((i) => i.id === 'missing_content');
    expect(missing.bothCount).toBe(1);
    expect(missing.candidateCount).toBe(1);
    expect(missing.baselineCount).toBe(1);

    // Skipped case retaining previous votes/issues remains excluded until resumed
    session.responses[id0].skipped = true;
    const reportWithSkippedRetained = computeRevealedReport({ blindDataset, answerKey, session });
    expect(reportWithSkippedRetained.summaryByCriterion.overall.skipped).toBe(2);
    expect(reportWithSkippedRetained.summaryByCriterion.overall.candidateWins).toBe(0);
    expect(reportWithSkippedRetained.breakdownByIssue.find((i) => i.id === 'awkward_phrasing').baselineCount).toBe(0);

    session.responses[id0].skipped = false;
    const reportAfterResume = computeRevealedReport({ blindDataset, answerKey, session });
    expect(reportAfterResume.summaryByCriterion.overall.skipped).toBe(1);
    expect(reportAfterResume.summaryByCriterion.overall.candidateWins).toBe(1);
    expect(reportAfterResume.breakdownByIssue.find((i) => i.id === 'awkward_phrasing').baselineCount).toBe(1);

    const csv = formatReportCsv(report);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).toContain("'+CMD note");
    expect(csv).toContain('""quoted""');
    expect(csv.slice(1).trim().split('\r\n')).toHaveLength(5);
  });
});
