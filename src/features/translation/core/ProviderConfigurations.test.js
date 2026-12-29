import { describe, it, expect, vi } from 'vitest';

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  })
}));

import {
  PROVIDER_CONFIGURATIONS,
  getProviderConfiguration,
  getProviderBatching,
  getProviderRateLimit,
  resolveKnownProviderConfiguration,
} from './ProviderConfigurations.js';

describe('ProviderConfigurations optimization scaling', () => {
  it('resolves registry aliases and canonical names without falling back to Custom', () => {
    for (const [providerId, canonicalName] of [
      ['deepl', 'DeepLTranslate'],
      ['googlev2', 'GoogleTranslateV2'],
      ['googleadvanced', 'GoogleTranslateAdvanced'],
      ['edge', 'MicrosoftEdge'],
      ['bing', 'BingTranslate'],
      ['gemini', 'Gemini'],
      ['browser', 'BrowserAPI'],
      ['custom', 'Custom'],
      ['custom-openai', 'Custom'],
    ]) {
      expect(resolveKnownProviderConfiguration(providerId))
        .toBe(PROVIDER_CONFIGURATIONS[canonicalName]);
      expect(resolveKnownProviderConfiguration(canonicalName))
        .toBe(PROVIDER_CONFIGURATIONS[canonicalName]);
    }
  });

  it('keeps Google Advanced out of Dictionary capability', () => {
    expect(PROVIDER_CONFIGURATIONS.GoogleTranslateAdvanced.features.supportsDictionary).toBe(false);
  });

  it('returns null for unknown or invalid providers while keeping getProviderConfiguration fallback', () => {
    for (const providerName of ['unknown-provider', '', null, undefined, 42, {}]) {
      expect(resolveKnownProviderConfiguration(providerName)).toBeNull();
    }

    expect(getProviderConfiguration('unknown-provider')).toBe(PROVIDER_CONFIGURATIONS.Custom);
  });

  it('configures explicit traditional network Queue budgets without affecting BrowserAPI', () => {
    for (const providerName of [
      'GoogleTranslate',
      'GoogleTranslateV2',
      'BingTranslate',
      'DeepLTranslate',
      'YandexTranslate',
      'MicrosoftEdge',
      'Lingva',
      'Vajehyab',
    ]) {
      expect(getProviderConfiguration(providerName).queueRetryPolicy.maxExecutions.RATE_LIMIT_REACHED)
        .toBe(3);
    }

    expect(getProviderConfiguration('BrowserAPI').queueRetryPolicy).toBeUndefined();
    expect(getProviderConfiguration('OpenAI').queueRetryPolicy).toBeUndefined();
  });

  it('uses the shared Google concurrency curve without changing batching or request policy', () => {
    const levels = [1, 2, 3, 4, 5];
    for (const providerName of ['GoogleTranslate', 'GoogleTranslateV2']) {
      const configs = levels.map(level => getProviderConfiguration(providerName, level));

      expect(configs.map(config => config.rateLimit.maxConcurrent)).toEqual([1, 2, 6, 7, 8]);
      expect(configs[2]).toMatchObject({
        batching: { strategy: 'character_limit', optimalSize: 40, characterLimit: 5000 },
        queueRetryPolicy: { maxExecutions: { RATE_LIMIT_REACHED: 3 } },
      });
      expect(configs[2].rateLimit.adaptiveBackoff)
        .toEqual(PROVIDER_CONFIGURATIONS[providerName].rateLimit.adaptiveBackoff);
      expect(configs[2].errorHandling).toBe(PROVIDER_CONFIGURATIONS[providerName].errorHandling);
    }
  });

  it('applies the approved Google Advanced batching matrix at every optimization level', () => {
    const expected = [
      [1, 7500, 60, 225],
      [2, 6000, 48, 180],
      [6, 5000, 40, 150],
      [7, 4000, 32, 120],
      [8, 3000, 24, 120],
    ];
    for (const [index, level] of [1, 2, 3, 4, 5].entries()) {
      const config = getProviderConfiguration('GoogleTranslateAdvanced', level);
      expect([
        config.rateLimit.maxConcurrent,
        config.batching.characterLimit,
        config.batching.optimalSize,
        config.batching.maxChunksPerBatch,
      ]).toEqual(expected[index]);
    }
    expect(PROVIDER_CONFIGURATIONS.GoogleTranslateAdvanced.batching.delimiter).toBe('\n[[---]]\n');
  });

  it('uses the shared Google concurrency curve while preserving Yandex batching and request policy', () => {
    const levels = [1, 2, 3, 4, 5];
    const configs = levels.map(level => getProviderConfiguration('YandexTranslate', level));

    expect(configs.map(config => config.rateLimit.maxConcurrent)).toEqual([1, 2, 6, 7, 8]);
    expect(configs[2]).toMatchObject({
      batching: { strategy: 'character_limit', optimalSize: 40, maxChunksPerBatch: 100, characterLimit: 10000 },
      queueRetryPolicy: { maxExecutions: { RATE_LIMIT_REACHED: 3 } },
    });
    expect(configs[2].rateLimit.adaptiveBackoff)
      .toEqual(PROVIDER_CONFIGURATIONS.YandexTranslate.rateLimit.adaptiveBackoff);
    expect(configs[2].errorHandling).toBe(PROVIDER_CONFIGURATIONS.YandexTranslate.errorHandling);
  });

  it('preserves Bing internal retry and circuit settings', () => {
    expect(PROVIDER_CONFIGURATIONS.BingTranslate.batching.maxRetries).toBe(3);
    expect(PROVIDER_CONFIGURATIONS.BingTranslate.errorHandling.circuitBreakThreshold).toBe(3);
  });

  it('uses the Edge concurrency curve without changing its batching or retry policy', () => {
    const levels = [1, 2, 3, 4, 5];
    const edgeConfigs = levels.map(level => getProviderConfiguration('MicrosoftEdge', level));

    expect(edgeConfigs.map(config => config.rateLimit.maxConcurrent)).toEqual([2, 3, 6, 8, 10]);
    expect(edgeConfigs[2]).toMatchObject({
      batching: { strategy: 'character_limit', optimalSize: 40, characterLimit: 5000 },
      queueRetryPolicy: { maxExecutions: { RATE_LIMIT_REACHED: 3 } },
    });
    expect(edgeConfigs[2].rateLimit.adaptiveBackoff)
      .toEqual(PROVIDER_CONFIGURATIONS.MicrosoftEdge.rateLimit.adaptiveBackoff);
    expect(edgeConfigs[2].errorHandling).toBe(PROVIDER_CONFIGURATIONS.MicrosoftEdge.errorHandling);
    expect(getProviderRateLimit('GoogleTranslate', 3).maxConcurrent).toBe(6);
  });

  it('uses the WebAI concurrency curve while preserving its Select Element override', () => {
    const levels = [1, 2, 3, 4, 5];
    expect(levels.map(level => getProviderRateLimit('WebAI', level).maxConcurrent))
      .toEqual([1, 2, 4, 5, 6]);
    expect(levels.map(level => getProviderRateLimit('WebAI', level).modeOverrides.select_element.maxConcurrent))
      .toEqual([1, 2, 2, 3, 4]);
    for (const providerName of ['OpenRouter', 'Requesty']) {
      expect(levels.map(level => getProviderRateLimit(providerName, level).maxConcurrent))
        .toEqual([1, 2, 3, 3, 4]);
      expect(levels.map(level => getProviderRateLimit(providerName, level).modeOverrides.select_element.maxConcurrent))
        .toEqual([1, 2, 3, 5, 6]);
      expect(getProviderRateLimit(providerName, 3).modeOverrides.select_element.maxConcurrent).toBe(3);
    }
    expect(levels.map(level => getProviderRateLimit('OpenAI', level).maxConcurrent))
      .toEqual([1, 2, 3, 3, 4]);
    expect(levels.map(level => getProviderRateLimit('DeepSeek', level).maxConcurrent))
      .toEqual([1, 2, 3, 3, 4]);
    expect(getProviderConfiguration('DeepSeek', 3).batching)
      .toEqual(PROVIDER_CONFIGURATIONS.DeepSeek.batching);
  });

  it('uses the Custom concurrency curve while preserving unrelated provider configuration', () => {
    const customLevel3 = getProviderConfiguration('Custom', 3);

    expect([1, 2, 3, 4, 5].map(level => getProviderRateLimit('Custom', level).maxConcurrent))
      .toEqual([1, 2, 3, 3, 4]);
    expect(customLevel3.rateLimit.modeOverrides.select_element.maxConcurrent).toBe(2);
    expect(customLevel3.rateLimit.delayBetweenRequests)
      .toBe(PROVIDER_CONFIGURATIONS.Custom.rateLimit.delayBetweenRequests);
    expect(customLevel3.rateLimit.adaptiveBackoff)
      .toEqual(PROVIDER_CONFIGURATIONS.Custom.rateLimit.adaptiveBackoff);
    expect(customLevel3.batching).toEqual(PROVIDER_CONFIGURATIONS.Custom.batching);
    expect([1, 2, 3, 4, 5].map(level => getProviderBatching('Custom', null, level).optimalSize))
      .toEqual([50, 30, 20, 12, 6]);
    expect([1, 2, 3, 4, 5].map(level => getProviderBatching('Custom', 'select_element', level).optimalSize))
      .toEqual([25, 25, 25, 25, 25]);
    expect(customLevel3.errorHandling).toEqual(PROVIDER_CONFIGURATIONS.Custom.errorHandling);
    expect(getProviderRateLimit('OpenAI', 3).maxConcurrent).toBe(3);
  });

  it('should keep representative AI concurrency monotonic while allowing collisions', () => {
    for (const providerName of ['WebAI', 'OpenAI', 'DeepSeek', 'OpenRouter', 'Requesty', 'Custom', 'Gemini']) {
      const concurrency = [1, 2, 3, 4, 5].map(level => getProviderRateLimit(providerName, level).maxConcurrent);
      expect(concurrency.slice(1).every((value, index) => value >= concurrency[index])).toBe(true);
    }
  });

  it('should keep base-1 providers on the conservative matrix', () => {
    const levels = [1, 2, 3, 4, 5];
    const expected = [1, 1, 1, 2, 2];
    const originalMaxConcurrent = PROVIDER_CONFIGURATIONS.Custom.rateLimit.maxConcurrent;

    try {
      PROVIDER_CONFIGURATIONS.Custom.rateLimit.maxConcurrent = 1;

      expect(levels.map(level => getProviderRateLimit('Custom', level).maxConcurrent))
        .toEqual(expected);
    } finally {
      PROVIDER_CONFIGURATIONS.Custom.rateLimit.maxConcurrent = originalMaxConcurrent;
    }
  });

  it('should keep higher-base providers on sensible growth curves', () => {
    expect([1, 2, 3, 4, 5].map(level => getProviderRateLimit('Gemini', level).maxConcurrent))
      .toEqual([1, 2, 3, 5, 6]);

    expect([1, 2, 3, 4, 5].map(level => getProviderRateLimit('DeepLTranslate', level).maxConcurrent))
      .toEqual([2, 3, 5, 8, 10]);
  });

  it('keeps WebAI delay behavior while using the requested concurrency curve', () => {
    expect(getProviderRateLimit('WebAI', 2).maxConcurrent).toBe(2);
    expect(getProviderRateLimit('WebAI', 3).delayBetweenRequests).toBe(0);
    expect(getProviderRateLimit('WebAI', 5).maxConcurrent).toBe(6);
    expect(getProviderRateLimit('WebAI', 5).delayBetweenRequests).toBe(0);
  });

  it('should scale select element mode overrides for base-2 providers', () => {
    const levels = [1, 2, 3, 4, 5];
    const expected = [1, 2, 2, 3, 4];

    expect(levels.map(level => getProviderRateLimit('WebAI', level).modeOverrides.select_element.maxConcurrent))
      .toEqual(expected);
  });

  it('keeps the AI Select Element character ceiling stable across levels', () => {
    const levels = [1, 2, 3, 4, 5];
    const batching = levels.map(level => getProviderBatching('WebAI', 'select_element', level));

    expect(batching.map(config => config.optimalSize)).toEqual([25, 25, 25, 25, 25]);
    expect(batching.map(config => config.characterLimit)).toEqual([3500, 3500, 3500, 3500, 3500]);
    expect(batching[4]).toMatchObject({
      maxComplexity: 150,
    });
    expect(getProviderRateLimit('WebAI', 3).maxConcurrent).toBe(4);
    expect(getProviderRateLimit('WebAI', 5).maxConcurrent).toBe(6);
  });

  it('keeps generic AI batching scaling for non-Select Element modes', () => {
    expect([1, 2, 3, 4, 5].map(level => getProviderBatching('WebAI', null, level).optimalSize))
      .toEqual([50, 30, 20, 12, 6]);
  });

  it('keeps batching mode-aware while treating rate mode overrides as declarative', () => {
    const batching = getProviderBatching('OpenRouter', 'select_element', 3);
    const rateLimit = getProviderRateLimit('OpenRouter', 3);

    expect(batching).toMatchObject({ optimalSize: 25, characterLimit: 3500 });
    expect(rateLimit.maxConcurrent).toBe(3);
    expect(rateLimit.delayBetweenRequests).toBe(0);
    expect(rateLimit.modeOverrides.select_element.maxConcurrent).toBe(3);
  });

  it('keeps traditional provider character scaling unchanged', () => {
    expect(getProviderBatching('GoogleTranslate', null, 5).characterLimit).toBe(3000);
    expect(getProviderBatching('BingTranslate', null, 5).characterLimit).toBe(2400);
    expect(getProviderRateLimit('GoogleTranslate', 5).delayBetweenRequests).toBe(0);
  });

  it('caps DeepL segment batches at its physical request limit', () => {
    const levels = [1, 2, 3, 4, 5];
    const batching = levels.map(level => getProviderBatching('DeepLTranslate', null, level));

    expect(getProviderConfiguration('DeepLTranslate', 1).batching.maxChunksPerBatch).toBe(75);
    expect(batching.map(config => config.maxChunksPerBatch)).toEqual([50, 50, 50, 40, 40]);
    expect(batching.map(config => config.maxSegmentsPerRequest)).toEqual([50, 50, 50, 50, 50]);
  });

  it('keeps traditional segment scaling unchanged without a hard ceiling', () => {
    const levels = [1, 2, 3, 4, 5];

    expect(levels.map(level => getProviderBatching('GoogleTranslate', null, level).maxChunksPerBatch))
      .toEqual([225, 180, 150, 120, 120]);
    expect(levels.map(level => getProviderBatching('YandexTranslate', null, level).maxChunksPerBatch))
      .toEqual([150, 120, 100, 80, 80]);
  });
});
