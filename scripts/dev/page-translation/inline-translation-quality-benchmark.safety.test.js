import { describe, expect, it } from 'vitest';
import { replayPaths, rateLimitedSkip, isConfirmedRateLimit } from '../inline-translation-quality-benchmark/replay-config.mjs';
import { buildReport } from '../inline-translation-quality-benchmark/report.mjs';

describe('inline benchmark replay and rate-limit safety', () => {
  it('blocks provider continuation only after a confirmed HTTP 429 response', () => {
    expect(isConfirmedRateLimit({ statusCode: 429, message: 'Too Many Requests' })).toBe(true);
    expect(isConfirmedRateLimit({ message: 'rate limit exceeded' })).toBe(false);
    expect(isConfirmedRateLimit({ statusCode: 503, message: 'rate limit' })).toBe(false);
  });
  it('isolates opt-in replay lanes and rejects incomplete or destructive paths', () => {
    expect(replayPaths({}, {
      fileKey: 'FILE', comparisonKey: 'COMPARISON', outputKey: 'OUTPUT', defaultOutputSuffix: '.replayed.json',
    })).toBeNull();
    expect(() => replayPaths({ OUTPUT: '/tmp/output.json' }, {
      fileKey: 'FILE', comparisonKey: 'COMPARISON', outputKey: 'OUTPUT', defaultOutputSuffix: '.replayed.json',
    })).toThrow('FILE is required');
    expect(() => replayPaths({ FILE: '/tmp/source.json', OUTPUT: '/tmp/source.json' }, {
      fileKey: 'FILE', comparisonKey: 'COMPARISON', outputKey: 'OUTPUT', defaultOutputSuffix: '.replayed.json',
    })).toThrow('must not overwrite');
    expect(() => replayPaths({ FILE: '/tmp/source.json', COMPARISON: '/tmp/compare.json', OUTPUT: '/tmp/compare.json' }, {
      fileKey: 'FILE', comparisonKey: 'COMPARISON', outputKey: 'OUTPUT', defaultOutputSuffix: '.replayed.json',
    })).toThrow('must not overwrite');
    expect(() => replayPaths({
      FILE: '/tmp/consolidated-runs.json',
      OUTPUT: '/tmp/consolidated-comparison.json',
    }, {
      fileKey: 'FILE', comparisonKey: 'COMPARISON', outputKey: 'OUTPUT',
      defaultOutputSuffix: '.classified.json', inferComparisonFromInput: true,
    })).toThrow('must not overwrite');
    expect(replayPaths({ FILE: '/tmp/consolidated-runs.json' }, {
      fileKey: 'FILE', comparisonKey: 'COMPARISON', outputKey: 'OUTPUT',
      defaultOutputSuffix: '.classified.json', inferComparisonFromInput: true,
    }).comparison).toBe('/tmp/consolidated-comparison.json');
    expect(replayPaths({ FILE: '/tmp/raw.json' }, {
      fileKey: 'FILE', comparisonKey: 'COMPARISON', outputKey: 'OUTPUT',
      defaultOutputSuffix: '.classified.json', inferComparisonFromInput: true,
    }).comparison).toBeNull();
    expect(replayPaths({ FILE: '/tmp/source.json' }, {
      fileKey: 'FILE', comparisonKey: 'COMPARISON', outputKey: 'OUTPUT', defaultOutputSuffix: '.replayed.json',
    }).output).toBe('/tmp/source.replayed.json');
  });

  it('marks remaining provider entries as skipped and keeps report incomplete without counting them as attempts or failures', () => {
    const runs = [
      { provider: 'a', sourceLanguage: 'en', targetLanguage: 'fa', strategy: 'D', fixture: 'one', repeat: 1,
        status: 'rate-limited', metrics: { providerRequests: 1 } },
      rateLimitedSkip({ provider: 'a', sourceLanguage: 'en', targetLanguage: 'fa', strategy: 'E', fixture: 'one', repeat: 1 }),
      { provider: 'b', sourceLanguage: 'en', targetLanguage: 'fa', strategy: 'D', fixture: 'one', repeat: 1,
        status: 'complete', metrics: { providerRequests: 1 } },
    ];
    const expectedMatrix = runs.map(({ provider, sourceLanguage, targetLanguage, strategy, fixture, repeat }) =>
      ({ provider, sourceLanguage, targetLanguage, strategy, fixture, repeat }));
    const report = buildReport({ runs, expectedMatrix, source: {}, environment: {} });
    expect(report.validity.status).toBe('incomplete');
    expect(report.validity.requestedRuns).toBe(3);
    expect(report.validity.completeRuns).toBe(1);
    expect(report.validity.skippedRuns).toBe(1);
    const limited = report.summaries.find(summary => summary.provider === 'a' && summary.strategy === 'E');
    expect(limited).toMatchObject({ requested: 1, attempted: 0, skipped: 1, failures: 0, successful: 0 });
    const attempted = report.summaries.find(summary => summary.provider === 'a' && summary.strategy === 'D');
    expect(attempted).toMatchObject({ requested: 1, attempted: 1, skipped: 0, failures: 1, successful: 0 });
  });
});
