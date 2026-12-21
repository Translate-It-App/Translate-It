// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  FIXTURES,
  PR553_BATCH_CASES,
  countExpectedDomUnits,
  resolveExpectedAnnotation,
} from './same-language-benchmark/fixtures.mjs';
import {
  POLICY_IDS,
  createPolicyEvaluator,
  extractBlockContextSnapshot,
  findEnclosingBlock,
  languagesMatchTarget,
} from './same-language-benchmark/policies.mjs';
import { renderMarkdownReport, scoreCapture } from './same-language-benchmark/report.mjs';

describe('Page Translation same-language benchmark', () => {
  it('defines unique fixtures separated into tuning and validation splits with exact reported snippet', () => {
    const ids = FIXTURES.map(f => f.id);
    expect(new Set(ids).size).toBe(ids.length);

    const tuning = FIXTURES.filter(f => f.split === 'tuning');
    const validation = FIXTURES.filter(f => f.split === 'validation');
    expect(tuning.length).toBeGreaterThanOrEqual(20);
    expect(validation.length).toBeGreaterThanOrEqual(15);
    expect(FIXTURES.every(f => f.split === 'tuning' || f.split === 'validation')).toBe(true);

    const tweet = FIXTURES.find(f => f.id === 'fa-tweet-reported-snippet');
    expect(tweet).toBeDefined();
    expect(tweet.split).toBe('tuning');
    expect(tweet.provenance).toBe('reported-snippet-reconstructed-context');
    expect(tweet.targetLanguage).toBe('fa');
    expect(tweet.html).toContain('من قبلا');
    expect(tweet.html).toContain('data-reported-exact="true"');

    const root = document.createElement('div');
    root.innerHTML = tweet.html;
    const units = countExpectedDomUnits(root);
    const exact = units.find(a => a.text === 'من قبلا');
    expect(exact).toEqual({ text: 'من قبلا', expect: 'skip', segmentKind: 'short-fragment', reportedExact: true });
    expect(units.some(a => a.segmentKind === 'mention' && a.expect === 'ignore')).toBe(true);
    expect(units.some(a => a.segmentKind === 'hashtag' && a.expect === 'ignore')).toBe(true);
    expect(units.some(a => a.segmentKind === 'url' && a.expect === 'ignore')).toBe(true);
    expect(PR553_BATCH_CASES.length).toBeGreaterThanOrEqual(4);
  });

  it('counts nested, ambiguous, multilingual, and excluded DOM units accurately', () => {
    const fixture = FIXTURES.find(f => f.id === 'val-nested-notranslate-wrapper');
    const root = document.createElement('div');
    root.innerHTML = fixture.html;
    const units = countExpectedDomUnits(root);
    expect(units.some(u => u.segmentKind === 'notranslate' && u.expect === 'ignore')).toBe(true);
    expect(units.some(u => u.text === 'Jetzt starten' && u.expect === 'translate')).toBe(true);
    const span = root.querySelector('span');
    expect(resolveExpectedAnnotation(span, root).expect).toBe('translate');
  });

  it('enforces BCP-47 subtag specificity in languagesMatchTarget', () => {
    expect(languagesMatchTarget('fa', 'fa')).toBe(true);
    expect(languagesMatchTarget('pt-br', 'pt')).toBe(true);
    expect(languagesMatchTarget('zh', 'zh-cn')).toBe(false);
    expect(languagesMatchTarget('zh-tw', 'zh-cn')).toBe(false);
    expect(languagesMatchTarget('zh-cn', 'zh-cn')).toBe(true);
    expect(languagesMatchTarget('ar', 'fa')).toBe(false);
  });

  it('excludes translate="no", mentions, hashtags, and URLs from block context snapshots', () => {
    const fixture = FIXTURES.find(f => f.id === 'block-context-excludes-notranslate');
    const root = document.createElement('div');
    root.innerHTML = fixture.html;
    const span = root.querySelector('span');
    const block = findEnclosingBlock(span, root);
    const snapshot = extractBlockContextSnapshot(block, root);
    expect(snapshot).toBe('Read more');
    expect(snapshot).not.toContain('این متن');
  });

  it('compares item-only vs block-corroborated policies safely', async () => {
    const detectNative = async (text) => {
      if (text === 'من قبلا') return { isReliable: false, languages: [{ language: 'ar', percentage: 100 }] };
      if (/[\u0600-\u06FF]/u.test(text) && text.length >= 20) {
        return { isReliable: true, languages: [{ language: 'fa', percentage: 100 }] };
      }
      if (text === 'The weather is warm; aber morgen regnet es.') {
        return { isReliable: true, languages: [{ language: 'en', percentage: 98 }] };
      }
      if (text.includes('aber morgen regnet es')) {
        return { isReliable: true, languages: [{ language: 'de', percentage: 98 }] };
      }
      if (text.includes('The weather is warm')) {
        return { isReliable: true, languages: [{ language: 'en', percentage: 98 }] };
      }
      return { isReliable: false, languages: [] };
    };

    const evaluator = createPolicyEvaluator({ detectNative });

    const tweetRoot = document.createElement('div');
    tweetRoot.innerHTML = FIXTURES.find(f => f.id === 'fa-tweet-reported-snippet').html;
    const shortSpan = tweetRoot.querySelector('[data-reported-exact="true"]');
    const shortResult = await evaluator.evaluateNode({
      text: shortSpan.textContent.trim(),
      targetLanguage: 'fa',
      blockElement: findEnclosingBlock(shortSpan, tweetRoot),
      root: tweetRoot,
      blockCache: new Map(),
    });
    expect(shortResult['none'].skip).toBe(false);
    expect(shortResult['item-p4c-split'].skip).toBe(false);
    expect(shortResult['block-corroborated'].skip).toBe(true);

    const mixedRoot = document.createElement('div');
    mixedRoot.innerHTML = FIXTURES.find(f => f.id === 'mixed-same-script-en-de-issue-485').html;
    const mixedP = mixedRoot.querySelector('p');
    const mixedResult = await evaluator.evaluateNode({
      text: mixedP.textContent.trim(),
      targetLanguage: 'en',
      blockElement: mixedP,
      root: mixedRoot,
      blockCache: new Map(),
    });
    expect(mixedResult['item-trusted-only'].skip).toBe(true);
    expect(mixedResult['item-p4c-split'].skip).toBe(false);
    expect(mixedResult['block-corroborated'].skip).toBe(false);
  });

  it('scores tuning and validation splits separately with discovery and scheduler summaries', () => {
    const capture = {
      browser: 'chrome',
      browserVersion: 'test',
      capturedAt: '2026-12-21T00:00:00Z',
      elapsedMs: 12,
      detectorStats: { rawCalls: 2, avgCallMs: 0.5, totalMs: 1 },
      deterministicResults: {
        fixtures: [
          {
            id: 't1',
            split: 'tuning',
            category: 'reported-regression',
            targetLanguage: 'fa',
            evaluatedCount: 1,
            discoveryAudit: { expectedBridgeUnits: 1, discoveredUnits: 1, allAccountedFor: true },
            schedulerVerification: { enqueuedCount: 1, dispatchedItems: 1, batchCount: 1, passed: true },
            nodes: [{
              text: 'من قبلا',
              length: 7,
              shouldTranslate: true,
              expect: 'skip',
              segmentKind: 'short-fragment',
              reportedExact: true,
              policies: Object.fromEntries(POLICY_IDS.map(id => [
                id, { skip: id === 'block-corroborated', reason: 'test', calls: 1 },
              ])),
            }],
          },
          {
            id: 'v1',
            split: 'validation',
            category: 'short-foreign-shared-script',
            targetLanguage: 'fa',
            evaluatedCount: 1,
            discoveryAudit: { expectedBridgeUnits: 1, discoveredUnits: 1, allAccountedFor: true },
            schedulerVerification: { enqueuedCount: 1, dispatchedItems: 1, batchCount: 1, passed: true },
            nodes: [{
              text: 'عرض المزيد الآن',
              length: 15,
              shouldTranslate: true,
              expect: 'translate',
              segmentKind: 'short-fragment',
              reportedExact: false,
              policies: Object.fromEntries(POLICY_IDS.map(id => [
                id, { skip: id === 'block-corroborated', reason: 'block-corroborated:p4c-split-match', calls: 2 },
              ])),
            }],
          },
        ],
        pr553Verification: [{ id: 'pr553-1', description: 'ok', passed: true }],
      },
      liveProviderDistortion: { included: false, status: 'not-run', note: 'separate' },
    };

    const report = scoreCapture(capture);
    expect(report.splitSummaries.tuning.fixtureCount).toBe(1);
    expect(report.splitSummaries.validation.fixtureCount).toBe(1);
    expect(report.discoverySummary.allAccountedFor).toBe(true);
    expect(report.schedulerSummary.allPassed).toBe(true);

    const valBlock = report.splitSummaries.validation.policies.find(s => s.policyId === 'block-corroborated');
    expect(valBlock.falseSkips).toBe(1);
    expect(valBlock.falseSkipDetails[0].split).toBe('validation');

    const md = renderMarkdownReport(report);
    expect(md).toContain('## Pipeline Verification');
    expect(md).toContain('## Tuning Split');
    expect(md).toContain('## Validation Split — Independent Holdout');
    expect(md).toContain('## False Skip Details (Individual)');
  });
});
