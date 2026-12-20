import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock extension polyfill before anything else
vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: { getBrowserInfo: vi.fn(), getManifest: () => ({ version: '1.0.0' }) },
    storage: { local: { get: vi.fn(), set: vi.fn() } }
  }
}));

// Mock ErrorMatcher
vi.mock("@/shared/error-management/ErrorMatcher.js");

import { providerCoordinator } from './ProviderCoordinator.js';
import { streamingManager } from './StreamingManager.js';
import { queueManager } from './QueueManager.js';
import { PROVIDER_CONFIGURATIONS } from './ProviderConfigurations.js';
import { ResponseFormat } from "@/shared/config/translationConstants.js";
import { AUTO_DETECT_VALUE } from "@/shared/constants/core.js";
import { TranslationMode } from "@/shared/config/config.js";
import { ErrorTypes } from "@/shared/error-management/ErrorTypes.js";
import { isFatalError, isTransientError, matchErrorToType } from "@/shared/error-management/ErrorMatcher.js";
import { TranslationCallPurpose } from '@/features/translation/providers/ProviderConstants.js';
import { createTranslationOperation } from '@/features/translation/ir/TranslationOperation.js';

// Mock dependencies
vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  })
}));

vi.mock("@/features/translation/providers/LanguageSwappingService.js", () => ({
  readBilingualEnabledForMode: vi.fn(() => Promise.resolve(true)),
  LanguageSwappingService: {
    applyLanguageSwapping: vi.fn((text, src, tgt) => Promise.resolve([src, tgt]))
  }
}));

vi.mock("@/shared/services/LanguageDetectionService.js", () => ({
  isTrustedSourceDetection: (detection) => detection?.provenance === 'statistical'
    && detection.confidence === 'high' && detection.reliable === true && detection.mixedLanguage !== true,
  LanguageDetectionService: {
    detectDetailed: vi.fn(() => Promise.resolve({
      language: 'en', confidence: 'high', provenance: 'statistical', reliable: true, percentage: 100,
    })),
  }
}));

vi.mock("@/features/translation/providers/utils/AIResponseParser.js", () => ({
  AIResponseParser: {
    cleanAIResponse: vi.fn((res) => res)
  }
}));

vi.mock("./QueueManager.js", () => ({
  queueManager: {
    enqueue: vi.fn((name, task) => task())
  }
}));

describe('ProviderCoordinator', () => {
  let mockProvider;

  beforeEach(async () => {
    vi.clearAllMocks();
    const { LanguageSwappingService } = await import("@/features/translation/providers/LanguageSwappingService.js");
    LanguageSwappingService.applyLanguageSwapping.mockImplementation((text, src, tgt) => Promise.resolve([src, tgt]));
    
    // Default mock behavior for ErrorMatcher
    matchErrorToType.mockReturnValue('API_ERROR');
    isFatalError.mockImplementation((err) => err?.message === 'FATAL');
    isTransientError.mockReturnValue(false);

    // Reset AIResponseParser to default identity function
    const { AIResponseParser } = await import("@/features/translation/providers/utils/AIResponseParser.js");
    AIResponseParser.cleanAIResponse.mockImplementation(res => res);

    mockProvider = {
      providerName: 'TestAI',
      constructor: { isAI: true, supportsStreaming: false },
      translate: vi.fn().mockResolvedValue('Translated Text'),
      convertLanguage: vi.fn(lang => lang)
    };
  });

  describe('Language Resolution', () => {
    it('should detect language when source is set to auto', async () => {
      const { LanguageDetectionService } = await import("@/shared/services/LanguageDetectionService.js");
      LanguageDetectionService.detectDetailed.mockResolvedValue({
        language: 'fr', confidence: 'high', provenance: 'statistical', reliable: true,
      });

      const result = await providerCoordinator.execute(
        mockProvider, 'Bonjour', AUTO_DETECT_VALUE, 'en'
      );

      expect(LanguageDetectionService.detectDetailed).toHaveBeenCalled();
      expect(result.sourceLanguage).toBe('fr');
      expect(mockProvider.translate).toHaveBeenCalledWith(
        expect.anything(), 'fr', 'en', expect.anything()
      );
    });

    it('dispatches the separate Select Element candidate source while keeping the pair unresolved', async () => {
      const { LanguageDetectionService } = await import("@/shared/services/LanguageDetectionService.js");
      const { LanguageSwappingService } = await import("@/features/translation/providers/LanguageSwappingService.js");

      const result = await providerCoordinator.execute(
        mockProvider,
        'عالیه، همینو نگه دار.',
        'fa',
        'en',
        { mode: TranslationMode.Select_Element, languagePairResolved: false },
      );

      expect(LanguageDetectionService.detectDetailed).not.toHaveBeenCalled();
      expect(LanguageSwappingService.applyLanguageSwapping).not.toHaveBeenCalled();
      expect(mockProvider.translate).toHaveBeenCalledWith(
        expect.anything(),
        'fa',
        'en',
        expect.objectContaining({ languagePairResolved: false }),
      );
      expect(result).toMatchObject({ sourceLanguage: 'fa', targetLanguage: 'en' });
    });

    it('keeps DeepL Page AUTO per-item and skips local detection and swapping', async () => {
      const { LanguageDetectionService } = await import("@/shared/services/LanguageDetectionService.js");
      const { LanguageSwappingService } = await import("@/features/translation/providers/LanguageSwappingService.js");
      mockProvider.providerName = 'DeepLTranslate';
      mockProvider.constructor = { isAI: false, supportsStreaming: false };
      mockProvider.translate.mockResolvedValue(['Good morning', 'Hello']);

      const result = await providerCoordinator.execute(
        mockProvider, ['Guten Morgen', 'Hola'], AUTO_DETECT_VALUE, 'en', { mode: TranslationMode.Page }
      );

      expect(mockProvider.translate).toHaveBeenCalledWith(
        ['Guten Morgen', 'Hola'], AUTO_DETECT_VALUE, 'en', expect.objectContaining({ mode: TranslationMode.Page })
      );
      expect(LanguageDetectionService.detectDetailed).not.toHaveBeenCalled();
      expect(LanguageSwappingService.applyLanguageSwapping).not.toHaveBeenCalled();
      expect(result.translatedText).toEqual(['Good morning', 'Hello']);
    });

    it('should preserve an authoritative operation-level language pair', async () => {
      const { LanguageDetectionService } = await import("@/shared/services/LanguageDetectionService.js");
      const { LanguageSwappingService } = await import("@/features/translation/providers/LanguageSwappingService.js");

      const results = await Promise.all([
        providerCoordinator.execute(mockProvider, 'Batch 1', 'en', 'fa', { languagePairResolved: true }),
        providerCoordinator.execute(mockProvider, 'Batch 2', 'en', 'fa', { languagePairResolved: true }),
        providerCoordinator.execute(mockProvider, 'Batch 3', 'en', 'fa', { languagePairResolved: true }),
        providerCoordinator.execute(mockProvider, 'Batch 4', 'en', 'fa', { languagePairResolved: true }),
      ]);

      expect(results).toHaveLength(4);
      expect(results.every(({ sourceLanguage, targetLanguage }) => sourceLanguage === 'en' && targetLanguage === 'fa')).toBe(true);
      expect(LanguageDetectionService.detectDetailed).not.toHaveBeenCalled();
      expect(LanguageSwappingService.applyLanguageSwapping).not.toHaveBeenCalled();
    });

    it('applies Bilingual swapping to window language-pair selections', async () => {
      const { LanguageSwappingService } = await import("@/features/translation/providers/LanguageSwappingService.js");
      LanguageSwappingService.applyLanguageSwapping.mockResolvedValue(['fr', 'en']);
      const { LanguageDetectionService } = await import("@/shared/services/LanguageDetectionService.js");
      LanguageDetectionService.detectDetailed.mockResolvedValue({
        language: 'fr', confidence: 'high', provenance: 'statistical', reliable: true,
      });

      const selected = await providerCoordinator.execute(
        mockProvider, 'Bonjour', AUTO_DETECT_VALUE, 'fa',
      );
      expect(selected.targetLanguage).toBe('en');
      expect(selected.sourceLanguage).toBe('fr');
      expect(LanguageDetectionService.detectDetailed).toHaveBeenCalled();
      expect(LanguageSwappingService.applyLanguageSwapping).toHaveBeenCalled();

      const ordinary = await providerCoordinator.execute(mockProvider, 'Bonjour', AUTO_DETECT_VALUE, 'fa');
      expect(LanguageSwappingService.applyLanguageSwapping).toHaveBeenCalled();
      expect(ordinary.targetLanguage).toBe('en');
    });

    it('lets ordinary explicit inputs use bilingual direction without AUTO source detection', async () => {
      const { LanguageSwappingService } = await import("@/features/translation/providers/LanguageSwappingService.js");
      const { LanguageDetectionService } = await import("@/shared/services/LanguageDetectionService.js");
      LanguageSwappingService.applyLanguageSwapping.mockResolvedValue(['fa', 'de']);
      const result = await providerCoordinator.execute(mockProvider, 'Persian text', 'de', 'fa');

      expect(LanguageSwappingService.applyLanguageSwapping).toHaveBeenCalledWith(
        'Persian text', 'de', 'fa', 'de', expect.not.objectContaining({ detection: expect.anything() }),
      );
      expect(LanguageDetectionService.detectDetailed).not.toHaveBeenCalled();
      expect(result).toMatchObject({ sourceLanguage: 'fa', targetLanguage: 'de' });
    });

    it('shares preference metadata with swapping without using it to resolve AUTO', async () => {
      const { LanguageSwappingService } = await import("@/features/translation/providers/LanguageSwappingService.js");
      const { LanguageDetectionService } = await import("@/shared/services/LanguageDetectionService.js");
      const detection = { language: 'fa', provenance: 'user-language', confidence: 'low', reliable: false };
      LanguageDetectionService.detectDetailed.mockResolvedValue(detection);

      const result = await providerCoordinator.execute(mockProvider, 'کتاب', AUTO_DETECT_VALUE, 'en');

      expect(LanguageDetectionService.detectDetailed).toHaveBeenCalledTimes(1);
      expect(LanguageSwappingService.applyLanguageSwapping).toHaveBeenCalledWith(
        'کتاب', AUTO_DETECT_VALUE, 'en', AUTO_DETECT_VALUE, expect.objectContaining({ detection }),
      );
      expect(result).toMatchObject({ sourceLanguage: AUTO_DETECT_VALUE, targetLanguage: 'en' });
    });

    it.each([AUTO_DETECT_VALUE, 'en'])('applies Bilingual policy for a window pair with source %s', async (source) => {
      const { LanguageSwappingService } = await import("@/features/translation/providers/LanguageSwappingService.js");
      const { LanguageDetectionService } = await import("@/shared/services/LanguageDetectionService.js");
      LanguageDetectionService.detectDetailed.mockResolvedValue({
        language: 'fa', provenance: 'user-language', confidence: 'low', reliable: false,
      });
      LanguageSwappingService.applyLanguageSwapping.mockResolvedValue(['fa', 'en']);
      const result = await providerCoordinator.execute(
        mockProvider, 'کتاب', source, 'fa',
      );
      expect(LanguageSwappingService.applyLanguageSwapping).toHaveBeenCalledWith(
        'کتاب', source, 'fa', source, expect.anything(),
      );
      expect(result).toMatchObject({ sourceLanguage: 'fa', targetLanguage: 'en' });
      expect(mockProvider.translate).toHaveBeenCalledWith(
        expect.anything(), 'fa', 'en', expect.anything(),
      );
    });

    it('keeps the requested pair when the shared Bilingual policy does not authorize a reversal', async () => {
      const { LanguageSwappingService } = await import("@/features/translation/providers/LanguageSwappingService.js");
      LanguageSwappingService.applyLanguageSwapping.mockResolvedValue(['en', 'fa']);

      const result = await providerCoordinator.execute(mockProvider, 'Hello', 'en', 'fa');

      expect(result).toMatchObject({ sourceLanguage: 'en', targetLanguage: 'fa' });
      expect(mockProvider.translate).toHaveBeenCalledWith(
        expect.anything(), 'en', 'fa', expect.anything(),
      );
    });

    it('uses trusted AUTO detection without registering feedback', async () => {
      const { LanguageDetectionService } = await import("@/shared/services/LanguageDetectionService.js");
      LanguageDetectionService.detectDetailed.mockResolvedValue({
        language: 'en', confidence: 'high', provenance: 'statistical', reliable: true,
      });
      const result = await providerCoordinator.execute(
        mockProvider, 'Guten Tag', AUTO_DETECT_VALUE, 'en'
      );

      expect(result.detectedLanguage).toBe('en');
    });

    it('keeps AUTO and skips swapping for mixed-language detection', async () => {
      const { LanguageDetectionService } = await import("@/shared/services/LanguageDetectionService.js");
      const { LanguageSwappingService } = await import("@/features/translation/providers/LanguageSwappingService.js");
      LanguageDetectionService.detectDetailed.mockResolvedValue({
        language: 'en', confidence: 'high', provenance: 'statistical', reliable: true, mixedLanguage: true,
      });

      const result = await providerCoordinator.execute(
        mockProvider, 'Latin text кириллица', AUTO_DETECT_VALUE, 'fa',
      );

      expect(result.sourceLanguage).toBe('auto');
      expect(LanguageSwappingService.applyLanguageSwapping).not.toHaveBeenCalled();
      expect(mockProvider.translate).toHaveBeenCalledWith(
        expect.anything(), 'auto', 'fa', expect.objectContaining({ mixedLanguageRisk: true }),
      );
    });

    it('keeps AUTO and skips local detection and swapping for operation mixed-language risk', async () => {
      const { LanguageDetectionService } = await import("@/shared/services/LanguageDetectionService.js");
      const { LanguageSwappingService } = await import("@/features/translation/providers/LanguageSwappingService.js");

      const result = await providerCoordinator.execute(
        mockProvider, 'mixed text', AUTO_DETECT_VALUE, 'fa', { mixedLanguageRisk: true },
      );

      expect(result.sourceLanguage).toBe(AUTO_DETECT_VALUE);
      expect(LanguageDetectionService.detectDetailed).not.toHaveBeenCalled();
      expect(LanguageSwappingService.applyLanguageSwapping).not.toHaveBeenCalled();
      expect(mockProvider.translate).toHaveBeenCalledWith(
        expect.anything(), AUTO_DETECT_VALUE, 'fa', expect.anything(),
      );
    });

    it('keeps provider metadata out of the public coordinator result', async () => {
      const operation = createTranslationOperation('coordinator-internal-metadata');
      mockProvider.translate.mockImplementation(async (_text, _source, _target, options) => {
        options.executionContext.operation.recordProviderExecutionMetadata({ detectedLanguage: 'en' });
        return 'Translated Text';
      });

      const result = await providerCoordinator.execute(
        mockProvider,
        'Hello',
        'en',
        'fa',
        { executionContext: { operation }, languagePairResolved: true },
      );

      expect(operation.snapshotAggregatedProviderMetadata()).toEqual({ detectedLanguage: 'en' });
      expect(result).not.toHaveProperty('providerMetadata');
      expect(result).not.toHaveProperty('metadata.provider');
    });

    it('does not leak stale detection state into explicit-source metadata', async () => {
      const result = await providerCoordinator.execute(
        mockProvider,
        'Guten Tag',
        'de',
        'en',
        { languagePairResolved: true },
      );

      expect(result.sourceLanguage).toBe('de');
      expect(result.detectedLanguage).toBe('de');
    });

    it('keeps concurrent response metadata request-local', async () => {
      const sharedProvider = {
        ...mockProvider,
        translate: vi.fn(async (text) => {
          if (text === 'request-a') {
            await new Promise(resolve => setTimeout(resolve, 10));
          }
          return `translated-${text}`;
        }),
      };

      const [requestA, requestB] = await Promise.all([
        providerCoordinator.execute(sharedProvider, 'request-a', 'ja', 'en', {
          languagePairResolved: true,
          parallelExecution: true,
        }),
        providerCoordinator.execute(sharedProvider, 'request-b', 'ko', 'en', {
          languagePairResolved: true,
          parallelExecution: true,
        }),
      ]);

      expect(requestA.detectedLanguage).toBe('ja');
      expect(requestB.detectedLanguage).toBe('ko');
    });

    it('does not invent a source for Vajehyab when detection is unknown', async () => {
      const { LanguageDetectionService } = await import("@/shared/services/LanguageDetectionService.js");
      const { LanguageSwappingService } = await import("@/features/translation/providers/LanguageSwappingService.js");

      mockProvider.providerName = 'Vajehyab';
      LanguageDetectionService.detectDetailed.mockResolvedValue({
        language: null, confidence: 'unknown', provenance: 'unknown', reliable: false,
      });

      const result = await providerCoordinator.execute(
        mockProvider, 'test', AUTO_DETECT_VALUE, 'fa'
      );

      expect(mockProvider.translate).toHaveBeenCalledWith(
        expect.anything(), 'auto', 'fa', expect.anything()
      );
      expect(result.sourceLanguage).toBe('auto');
      expect(LanguageSwappingService.applyLanguageSwapping).not.toHaveBeenCalled();
    });

    it.each([TranslationMode.Select_Element, TranslationMode.Subtitle])(
      'does not detect or swap for explicit source batch requests in %s', async (mode) => {
        const { LanguageSwappingService } = await import("@/features/translation/providers/LanguageSwappingService.js");
        const { LanguageDetectionService } = await import("@/shared/services/LanguageDetectionService.js");
        const v3Text = [
          { t: 'سلام دنیا', i: 'n1' },
          { t: 'چطوری؟', i: 'n2' },
        ];
        await providerCoordinator.execute(mockProvider, v3Text, 'en', 'fa', { mode });
        expect(LanguageDetectionService.detectDetailed).not.toHaveBeenCalled();
        expect(LanguageSwappingService.applyLanguageSwapping).not.toHaveBeenCalled();
      },
    );
  });

  describe('Queue retry policy snapshot', () => {
    it.each([
      ['GoogleTranslate', 3],
      ['GoogleTranslateV2', 3],
      ['MicrosoftEdge', 3],
    ])('passes configured RATE_LIMIT_REACHED budget for %s', async (providerName, maxExecutions) => {
      mockProvider.providerName = providerName;

      await providerCoordinator.execute(mockProvider, 'hello', 'en', 'fa');

      const options = queueManager.enqueue.mock.calls.at(-1)[4];
      expect(options.queueRetryPolicy).toEqual({
        maxExecutions: { RATE_LIMIT_REACHED: maxExecutions },
      });
    });

    it('does not pass Google policy to unrelated providers', async () => {
      mockProvider.providerName = 'OpenAI';

      await providerCoordinator.execute(mockProvider, 'hello', 'en', 'fa');

      const options = queueManager.enqueue.mock.calls.at(-1)[4];
      expect(options.queueRetryPolicy).toBeUndefined();
    });

    it('snapshots policy instead of retaining provider configuration reference', async () => {
      mockProvider.providerName = 'GoogleTranslate';
      const original = PROVIDER_CONFIGURATIONS.GoogleTranslate.queueRetryPolicy.maxExecutions.RATE_LIMIT_REACHED;

      try {
        await providerCoordinator.execute(mockProvider, 'hello', 'en', 'fa');
        const options = queueManager.enqueue.mock.calls.at(-1)[4];
        PROVIDER_CONFIGURATIONS.GoogleTranslate.queueRetryPolicy.maxExecutions.RATE_LIMIT_REACHED = 5;

        expect(options.queueRetryPolicy.maxExecutions.RATE_LIMIT_REACHED).toBe(3);
        expect(options.queueRetryPolicy).not.toBe(PROVIDER_CONFIGURATIONS.GoogleTranslate.queueRetryPolicy);
        expect(options.queueRetryPolicy.maxExecutions)
          .not.toBe(PROVIDER_CONFIGURATIONS.GoogleTranslate.queueRetryPolicy.maxExecutions);
      } finally {
        PROVIDER_CONFIGURATIONS.GoogleTranslate.queueRetryPolicy.maxExecutions.RATE_LIMIT_REACHED = original;
      }
    });
  });

  describe('Streaming initialization', () => {
    it('registers sender and initializes streaming for long AI requests', async () => {
      const messageId = 'streaming-message';
      const sender = { tab: { id: 123 }, frameId: 2 };
      const engine = { registerStreamingSender: vi.fn() };
      const initializeStream = vi.spyOn(streamingManager, 'initializeStream').mockImplementation(() => undefined);
      const longText = 'a'.repeat(501);

      await providerCoordinator.execute(
        {
          ...mockProvider,
          constructor: { isAI: true, supportsStreaming: true },
        },
        longText,
        'en',
        'fa',
        {
          messageId, engine, sender, languagePairResolved: true,
          mode: TranslationMode.Dictionary_Translation,
        },
      );

      expect(engine.registerStreamingSender).toHaveBeenCalledWith(messageId, sender);
      expect(initializeStream).toHaveBeenCalledWith(
        messageId,
        sender,
        expect.objectContaining({ providerName: 'TestAI' }),
        [longText],
        undefined,
        false,
        TranslationMode.Dictionary_Translation,
      );

      initializeStream.mockRestore();
    });
  });

  describe('Result Normalization', () => {
    it('should clean AI response using AIResponseParser', async () => {
      const { AIResponseParser } = await import("@/features/translation/providers/utils/AIResponseParser.js");
      AIResponseParser.cleanAIResponse.mockReturnValue('Cleaned Result');
      mockProvider.translate.mockResolvedValue('Dirty Result with AI Chatter');

      const result = await providerCoordinator.execute(
        mockProvider, 'Input Text', 'en', 'fa'
      );

      expect(AIResponseParser.cleanAIResponse).toHaveBeenCalledWith(
        'Dirty Result with AI Chatter', expect.anything()
      );
      expect(result.translatedText).toBe('Cleaned Result');
    });

    it('should ensure the final result is a string even if provider returns an object', async () => {
      mockProvider.translate.mockResolvedValue({ t: 'Extracted Text' });

      const result = await providerCoordinator.execute(
        mockProvider, 'Input', 'en', 'fa'
      );

      expect(result.translatedText).toBe('Extracted Text');
    });

    it('accepts same-cardinality traditional arrays positionally without provenance checks', async () => {
      mockProvider.constructor.isAI = false;
      mockProvider.providerName = 'GoogleTranslate';
      mockProvider.translate.mockResolvedValue(['TA', 'TC', 'TB']);

      const result = await providerCoordinator.execute(
        mockProvider, ['A', 'B', 'C'], 'en', 'fa'
      );

      expect(result.translatedText).toEqual(['TA', 'TC', 'TB']);
    });

    it('accepts deterministic structural reconstruction for traditional multi-input strings', async () => {
      mockProvider.constructor.isAI = false;
      mockProvider.providerName = 'GoogleTranslate';
      mockProvider.translate.mockResolvedValue('TA\n[[---]]\nTB');

      const result = await providerCoordinator.execute(
        mockProvider, ['A', 'B'], 'en', 'fa'
      );

      expect(result.translatedText).toEqual(['TA', 'TB']);
    });

    it.each([
      ['ambiguous mapping', 'TA TB', ['A', 'B']],
      ['incomplete structural mapping', 'TA\n[[---]]\nTB', ['A', 'B', 'C']],
    ])('converts %s to API_RESPONSE_INVALID', async (_label, translatedText, source) => {
      mockProvider.constructor.isAI = false;
      mockProvider.providerName = 'GoogleTranslate';
      mockProvider.translate.mockResolvedValue(translatedText);

      await expect(providerCoordinator.execute(
        mockProvider, source, 'en', 'fa'
      )).rejects.toMatchObject({ type: ErrorTypes.API_RESPONSE_INVALID });
    });

    it('does not classify ambiguous mapping as UNKNOWN transient failure', async () => {
      mockProvider.constructor.isAI = false;
      mockProvider.providerName = 'GoogleTranslate';
      mockProvider.translate.mockResolvedValue('TA TB');
      isTransientError.mockReturnValue(true);

      await expect(providerCoordinator.execute(
        mockProvider, ['A', 'B'], 'en', 'fa'
      )).rejects.toMatchObject({ type: ErrorTypes.API_RESPONSE_INVALID });
      expect(matchErrorToType).not.toHaveBeenCalled();
    });

    it('keeps single-input multi-part array normalization', async () => {
      mockProvider.constructor.isAI = false;
      mockProvider.providerName = 'GoogleTranslate';
      mockProvider.translate.mockResolvedValue(['Part 1', 'Part 2']);

      const result = await providerCoordinator.execute(
        mockProvider, 'Input', 'en', 'fa'
      );

      expect(result.translatedText).toBe('Part 1\nPart 2');
    });

    it('should handle array results by joining them if expected format is STRING', async () => {
      mockProvider.translate.mockResolvedValue(['Part 1', 'Part 2']);
      
      const result = await providerCoordinator.execute(
        mockProvider, 'Input', 'en', 'fa', { expectedFormat: ResponseFormat.STRING }
      );

      expect(result.translatedText).toBe('Part 1\nPart 2');
    });

    it('should pass recovery-shaped array through JSON_OBJECT cleaning without collapsing to empty string', async () => {
      mockProvider.translate.mockResolvedValue(['Bonjour']);

      const result = await providerCoordinator.execute(
        mockProvider, 'Input', 'en', 'fa', { expectedFormat: ResponseFormat.JSON_OBJECT }
      );

      expect(result.translatedText).toEqual(['Bonjour']);
      expect(result.translatedText).not.toBe('');
    });

    describe('JSON-wrapped output validation', () => {
      const executeWrapped = (source, providerResult) => {
        mockProvider.translate.mockResolvedValue(providerResult);
        return providerCoordinator._executeJsonWrapped(
          mockProvider,
          source,
          'en',
          'fa',
          'selection',
          {},
        );
      };

      it('reconstructs valid results while preserving metadata', async () => {
        const source = [
          { i: 'a', t: 'A', blockId: 'x' },
          { i: 'b', t: 'B', blockId: 'y' },
        ];

        const result = await executeWrapped(source, ['A2', 'B2']);

        expect(JSON.parse(result)).toEqual([
          { i: 'a', t: 'A2', blockId: 'x' },
          { i: 'b', t: 'B2', blockId: 'y' },
        ]);
      });

      it('accepts identity translation', async () => {
        const result = await executeWrapped([{ t: 'URL' }], ['URL']);

        expect(JSON.parse(result)).toEqual([{ t: 'URL' }]);
      });

      it.each(['', '   ', null, undefined, 0, 42, false, true, {}, []])(
        'rejects invalid nonblank result %p',
        async (value) => {
          await expect(executeWrapped([{ t: 'SOURCE' }], [value]))
            .rejects.toMatchObject({ type: ErrorTypes.API_RESPONSE_INVALID });
        },
      );

      it('rejects a sparse result slot', async () => {
        const results = [];
        results.length = 1;

        await expect(executeWrapped([{ t: 'SOURCE' }], results))
          .rejects.toMatchObject({ type: ErrorTypes.API_RESPONSE_INVALID });
      });

      it('preserves blank-source blank-output compatibility', async () => {
        const result = await executeWrapped([{ t: '' }], ['']);

        expect(JSON.parse(result)).toEqual([{ t: '' }]);
      });

      it.each([
        [[{ t: 'A' }, { t: 'B' }, { t: 'C' }], ['A2', 'B2']],
        [[{ t: 'A' }, { t: 'B' }], ['A2', 'B2', 'C2']],
      ])('rejects cardinality mismatch', async (source, providerResult) => {
        await expect(executeWrapped(source, providerResult))
          .rejects.toMatchObject({ type: ErrorTypes.API_RESPONSE_INVALID });
      });

      it('keeps rawJsonPayload calls on standard execution path', async () => {
        const jsonInput = JSON.stringify([{ t: 'SOURCE' }]);
        mockProvider.translate.mockResolvedValue('TRANSLATED');

        const result = await providerCoordinator.execute(
          mockProvider,
          jsonInput,
          'en',
          'fa',
          { rawJsonPayload: true },
        );

        expect(mockProvider.translate).toHaveBeenCalledWith(
          jsonInput,
          'en',
          'fa',
          expect.objectContaining({ rawJsonPayload: true }),
        );
        expect(result.translatedText).toBe('TRANSLATED');
      });
    });
  });

  describe('Error Resilience', () => {
    it('propagates operation abort without matcher classification', async () => {
      const operationAbort = Object.assign(new Error('operation stopped'), {
        name: 'AbortError',
        operationAborted: true,
        cancellationReason: 'operation-abort',
      });
      mockProvider.translate.mockRejectedValue(operationAbort);

      await expect(providerCoordinator.execute(
        mockProvider, 'Original Text', 'en', 'fa'
      )).rejects.toBe(operationAbort);

      expect(matchErrorToType).not.toHaveBeenCalled();
      expect(isTransientError).not.toHaveBeenCalled();
      expect(isFatalError).not.toHaveBeenCalled();
      expect(operationAbort).toMatchObject({
        operationAborted: true,
        cancellationReason: 'operation-abort',
      });
      expect(operationAbort.type).not.toBe(ErrorTypes.USER_CANCELLED);
    });

    it('preserves typed timeout AbortError without matcher classification', async () => {
      const timeoutError = Object.assign(new Error('timed out'), {
        name: 'AbortError',
        type: ErrorTypes.TRANSLATION_TIMEOUT,
      });
      mockProvider.translate.mockRejectedValue(timeoutError);

      await expect(providerCoordinator.execute(
        mockProvider, 'Original Text', 'en', 'fa'
      )).rejects.toBe(timeoutError);

      expect(matchErrorToType).not.toHaveBeenCalled();
      expect(timeoutError.type).toBe(ErrorTypes.TRANSLATION_TIMEOUT);
      expect(timeoutError.operationAborted).not.toBe(true);
      expect(isTransientError).toHaveBeenCalledWith(expect.objectContaining({
        type: ErrorTypes.TRANSLATION_TIMEOUT,
      }));
      expect(isFatalError).toHaveBeenCalledWith(expect.objectContaining({
        type: ErrorTypes.TRANSLATION_TIMEOUT,
      }));
    });

    it('continues matching ordinary untyped provider errors', async () => {
      const ordinaryError = new Error('Temporary API Error');
      mockProvider.translate.mockRejectedValue(ordinaryError);

      await expect(providerCoordinator.execute(
        mockProvider, 'Original Text', 'en', 'fa'
      )).rejects.toBe(ordinaryError);

      expect(matchErrorToType).toHaveBeenCalledWith(ordinaryError);
    });

    it('propagates explicit USER_CANCELLED without matcher classification', async () => {
      const userError = Object.assign(new Error('cancelled'), {
        type: ErrorTypes.USER_CANCELLED,
      });
      mockProvider.translate.mockRejectedValue(userError);

      await expect(providerCoordinator.execute(
        mockProvider, 'Original Text', 'en', 'fa'
      )).rejects.toBe(userError);

      expect(matchErrorToType).not.toHaveBeenCalled();
    });

    it('should throw if provider fails with a non-fatal non-transient error instead of fabricating success', async () => {
      mockProvider.translate.mockRejectedValue(new Error('Temporary API Error'));

      await expect(providerCoordinator.execute(
        mockProvider, 'Original Text', 'en', 'fa'
      )).rejects.toThrow('Temporary API Error');
    });

    it('should throw immediately if provider fails with a fatal error', async () => {
      const fatalError = new Error('FATAL');
      mockProvider.translate.mockRejectedValue(fatalError);

      await expect(providerCoordinator.execute(
        mockProvider, 'Original Text', 'en', 'fa'
      )).rejects.toThrow('FATAL');
    });
  });

  describe('Queue routing', () => {
    it('preserves explicit parent recovery purpose through queue/provider execution', async () => {
      await providerCoordinator.execute(mockProvider, 'Input Text', 'en', 'fa', {
        mode: 'select_element',
        callPurpose: TranslationCallPurpose.PARENT_RECOVERY,
        messageId: 'parent-recovery'
      });

      expect(mockProvider.translate).toHaveBeenCalledWith(
        'Input Text',
        'en',
        'fa',
        expect.objectContaining({ callPurpose: TranslationCallPurpose.PARENT_RECOVERY })
      );
    });

    it('should route parallel Select Element work through the parallel queue key', async () => {
      const result = await providerCoordinator.execute(
        mockProvider,
        'Input Text',
        'en',
        'fa',
        {
          mode: 'select_element',
          parallelExecution: true,
          messageId: 'msg-1'
        }
      );

      const { queueManager } = await import('./QueueManager.js');
      expect(queueManager.enqueue).toHaveBeenCalledWith(
        'TestAI::parallel',
        expect.any(Function),
        expect.any(Number),
        'select_element',
        expect.objectContaining({
          messageId: 'msg-1',
          parallelExecution: true
        })
      );
      expect(result.translatedText).toBe('Translated Text');
    });

    it('should keep the default provider queue key unchanged when parallelExecution is disabled', async () => {
      await providerCoordinator.execute(
        mockProvider,
        'Input Text',
        'en',
        'fa',
        {
          mode: 'page',
          messageId: 'msg-2'
        }
      );

      const { queueManager } = await import('./QueueManager.js');
      expect(queueManager.enqueue).toHaveBeenCalledWith(
        'TestAI',
        expect.any(Function),
        expect.any(Number),
        'page',
        expect.objectContaining({
          messageId: 'msg-2',
          parallelExecution: false
        })
      );
    });
  });
});
