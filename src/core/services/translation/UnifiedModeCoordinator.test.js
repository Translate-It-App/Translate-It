import { describe, it, expect, beforeEach, vi } from 'vitest';
import { UnifiedModeCoordinator } from './UnifiedModeCoordinator.js';
import { TranslationMode } from '@/shared/config/config.js';
import { RequestStatus } from './TranslationRequestTracker.js';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';
import { TRANSLATION_BATCH_EXECUTION_TIMEOUT_MS } from '@/shared/constants/translation.js';
import { isFatalError, matchErrorToType } from '@/shared/error-management/ErrorMatcher.js';
import { resolveOperationSourceLanguage } from '@/features/translation/core/OperationSourceLanguageResolver.js';

// Mock RateLimitManager
vi.mock('@/features/translation/core/RateLimitManager.js', () => ({
  TranslationPriority: {
    HIGH: 10,
    NORMAL: 5,
    LOW: 1
  }
}));

// Mock ErrorMatcher
vi.mock('@/shared/error-management/ErrorMatcher.js');
vi.mock('@/features/translation/core/OperationSourceLanguageResolver.js', () => ({
  resolveOperationSourceLanguage: vi.fn().mockResolvedValue({
    canBypassSequentialGate: false,
    effectiveSourceLanguage: 'auto',
    effectiveTargetLanguage: 'fa',
  }),
}));

describe('UnifiedModeCoordinator', () => {
  let coordinator;
  let mockEngine;

  beforeEach(() => {
    coordinator = new UnifiedModeCoordinator();
    resolveOperationSourceLanguage.mockClear();
    resolveOperationSourceLanguage.mockResolvedValue({
      canBypassSequentialGate: false,
      effectiveSourceLanguage: 'auto',
      effectiveTargetLanguage: 'fa',
    });
    mockEngine = {
      getProvider: vi.fn(),
      handleTranslateMessage: vi.fn(),
      lifecycleRegistry: {
        registerRequest: vi.fn(() => new AbortController()),
        unregisterRequest: vi.fn(),
        getCancellationReason: vi.fn(() => null)
      }
    };
  });

  describe('processRequest', () => {
    it('should set status to PROCESSING and assign priority', async () => {
      const request = {
        mode: TranslationMode.Field,
        data: {}
      };

      // Mock processFieldTranslation to avoid further depth in this test
      coordinator.processFieldTranslation = vi.fn().mockResolvedValue({ success: true });

      await coordinator.processRequest(request, { translationEngine: mockEngine });

      expect(request.status).toBe(RequestStatus.PROCESSING);
      expect(request.data.priority).toBe(10); // HIGH for Field mode
    });

    it('should assign LOW priority to Page and Select_Element modes', async () => {
      const request = { mode: TranslationMode.Page, data: {} };
      coordinator.processPageTranslation = vi.fn().mockResolvedValue({ success: true });
      await coordinator.processRequest(request, { translationEngine: mockEngine });
      expect(request.data.priority).toBe(1); // LOW
    });

    it('should assign LOW priority to PDF mode and dispatch through the PDF path', async () => {
      const request = {
        mode: TranslationMode.PDF,
        data: { text: JSON.stringify([{ text: 'hello' }]), provider: 'google' },
        messageId: 'm-pdf',
        context: 'pdf-translation'
      };

      coordinator.processPdfTranslation = vi.fn().mockResolvedValue({ success: true });
      await coordinator.processRequest(request, { translationEngine: mockEngine });

      expect(request.data.priority).toBe(1);
      expect(coordinator.processPdfTranslation).toHaveBeenCalledWith(request, { translationEngine: mockEngine });
    });

    it('should delegate to processFieldTranslation for Field mode', async () => {
      const request = {
        mode: TranslationMode.Field,
        data: {},
        messageId: 'm1',
        sender: { tab: { id: 1 } }
      };
      
      const expectedResult = { success: true, translatedText: 'hi' };
      mockEngine.handleTranslateMessage.mockResolvedValue(expectedResult);

      const result = await coordinator.processRequest(request, { translationEngine: mockEngine });

      expect(mockEngine.handleTranslateMessage).toHaveBeenCalled();
      expect(result).toBe(expectedResult);
    });

    it('should delegate to processPageTranslation for Page mode', async () => {
      const request = {
        mode: TranslationMode.Page,
        data: { text: JSON.stringify([{ text: 'hello' }]), provider: 'google' },
        messageId: 'm1'
      };

      const mockProvider = {
        translate: vi.fn().mockResolvedValue(['bonjour'])
      };
      mockEngine.getProvider.mockResolvedValue(mockProvider);

      const result = await coordinator.processRequest(request, { translationEngine: mockEngine });

      expect(result.success).toBe(true);
      expect(JSON.parse(result.translatedText)[0].text).toBe('bonjour');
    });

    it('should delegate to processStandardTranslation for other modes', async () => {
      const request = { mode: TranslationMode.Selection, data: { text: 'test' }, messageId: 'm1' };
      await coordinator.processRequest(request, { translationEngine: mockEngine });
      expect(mockEngine.handleTranslateMessage).toHaveBeenCalled();
    });
  });

  describe('processPageTranslation', () => {
    it.each([
      ['custom', true], ['openai', true], ['bing', false],
    ])('opts independent Page batches into the parallel lane only for AI (%s)', async (provider, isAI) => {
      const providerInstance = {
        constructor: { isAI },
        translate: vi.fn().mockResolvedValue({ translatedText: ['translated'], sourceLanguage: 'en', targetLanguage: 'ja' }),
      };
      mockEngine.getProvider.mockResolvedValue(providerInstance);
      const result = await coordinator.processRequest({
        mode: TranslationMode.Page,
        messageId: `page-${provider}`,
        data: { provider, sourceLanguage: 'en', targetLanguage: 'ja', text: JSON.stringify([{ id: 'original-unit', text: 'source' }]) },
      }, { translationEngine: mockEngine });
      const options = providerInstance.translate.mock.calls[0][3];
      if (isAI) expect(options.parallelExecution).toBe(true);
      else expect(options).not.toHaveProperty('parallelExecution');
      expect(JSON.parse(result.translatedText)).toEqual([{ id: 'original-unit', text: 'translated' }]);
    });

    it.each(['deepl', 'yandex', 'google', 'googlev2', 'edge'])('passes manifest Page parallel capability to %s only in Page mode', async provider => {
      const providerInstance = {
        constructor: { isAI: false },
        translate: vi.fn().mockResolvedValue({ translatedText: ['translated'], sourceLanguage: 'en', targetLanguage: 'ja' }),
      };
      mockEngine.getProvider.mockResolvedValue(providerInstance);
      await coordinator.processRequest({
        mode: TranslationMode.Page,
        messageId: `page-${provider}`,
        data: { provider, sourceLanguage: 'en', targetLanguage: 'ja', text: JSON.stringify([{ id: 'unit', text: 'source' }]) },
      }, { translationEngine: mockEngine });
      expect(providerInstance.translate.mock.calls[0][3].parallelExecution).toBe(true);

      await coordinator.processRequest({
        mode: TranslationMode.Subtitle,
        messageId: `selection-${provider}`,
        data: { provider, sourceLanguage: 'en', targetLanguage: 'ja', items: [{ id: 'cue', text: 'source' }] },
      }, { translationEngine: mockEngine });
      expect(providerInstance.translate.mock.calls[1][3]).not.toHaveProperty('parallelExecution');
    });

    it('retains the ordinary lane for AI Subtitle batches', async () => {
      const providerInstance = { constructor: { isAI: true }, translate: vi.fn().mockResolvedValue(['translated']) };
      mockEngine.getProvider.mockResolvedValue(providerInstance);
      await coordinator.processRequest({
        mode: TranslationMode.Subtitle, messageId: 'subtitle',
        data: { provider: 'custom', sourceLanguage: 'en', targetLanguage: 'ja', items: [{ id: 'cue', text: 'source' }] },
      }, { translationEngine: mockEngine });
      expect(providerInstance.translate.mock.calls[0][3]).not.toHaveProperty('parallelExecution');
    });

    it('returns empty batches without provider or lifecycle work', async () => {
      const request = {
        mode: TranslationMode.Page,
        messageId: 'empty-batch',
        data: { text: JSON.stringify([]), provider: 'google' }
      };

      const result = await coordinator.processRequest(request, { translationEngine: mockEngine });

      expect(result).toMatchObject({ success: true, translatedText: '[]' });
      expect(mockEngine.getProvider).not.toHaveBeenCalled();
      expect(mockEngine.lifecycleRegistry.registerRequest).not.toHaveBeenCalled();
      expect(mockEngine.lifecycleRegistry.unregisterRequest).not.toHaveBeenCalled();
    });

    it('does not dispatch provider work when lifecycle registration was pre-cancelled', async () => {
      const request = {
        mode: TranslationMode.Page,
        messageId: 'pre-cancelled',
        data: { text: JSON.stringify([{ text: 'hello' }]), provider: 'google' }
      };
      const provider = { translate: vi.fn() };
      mockEngine.getProvider.mockResolvedValue(provider);
      mockEngine.lifecycleRegistry.registerRequest.mockReturnValue(null);

      const result = await coordinator.processRequest(request, { translationEngine: mockEngine });

       expect(result).toMatchObject({
         success: false,
         cancelled: true,
         error: { operationAborted: true, cancellationReason: 'operation-abort' },
       });
      expect(mockEngine.getProvider).not.toHaveBeenCalled();
      expect(provider.translate).not.toHaveBeenCalled();
    });

    it.each([
      ['document-replaced', { operationAborted: true, cancellationReason: 'document-replaced' }],
      ['user-cancelled', { type: 'USER_CANCELLED' }],
    ])('preserves %s pre-cancel provenance without dispatching provider work', async (reason, expectedError) => {
      const request = {
        mode: TranslationMode.Page,
        messageId: `pre-cancelled-${reason}`,
        data: { text: JSON.stringify([{ text: 'hello' }]), provider: 'google' }
      };
      const provider = { translate: vi.fn() };
      mockEngine.getProvider.mockResolvedValue(provider);
      mockEngine.lifecycleRegistry.registerRequest.mockReturnValue(null);
      mockEngine.lifecycleRegistry.getCancellationReason.mockReturnValue(reason);

      const result = await coordinator.processRequest(request, { translationEngine: mockEngine });

      expect(result).toMatchObject({ success: false, cancelled: true, error: expectedError });
      expect(mockEngine.getProvider).not.toHaveBeenCalled();
      expect(provider.translate).not.toHaveBeenCalled();
    });

    it('should handle array of segments correctly', async () => {
      const request = {
        mode: TranslationMode.Page,
        data: { 
          text: [{ text: 'p1' }, { text: 'p2' }], 
          provider: 'openai',
          sourceLanguage: 'en',
          targetLanguage: 'fa'
        },
        messageId: 'm-page'
      };

      const mockProvider = {
        translate: vi.fn().mockResolvedValue(['ت۱', 'ت۲'])
      };
      mockEngine.getProvider.mockResolvedValue(mockProvider);

      const result = await coordinator.processPageTranslation(request, { translationEngine: mockEngine });

      expect(result.success).toBe(true);
      const parsed = JSON.parse(result.translatedText);
      expect(parsed[0].text).toBe('ت۱');
      expect(parsed[1].text).toBe('ت۲');
      expect(mockProvider.translate).toHaveBeenCalledWith(
        ['p1', 'p2'], 'en', 'fa', expect.any(Object)
      );
    });

    it('should fallback to "auto" for source language in Page mode', async () => {
      const request = {
        mode: TranslationMode.Page,
        data: { text: [{ text: 'p1' }], provider: 'google', targetLanguage: 'fa' },
        messageId: 'm1'
      };
      const mockProvider = { translate: vi.fn().mockResolvedValue(['ت۱']) };
      mockEngine.getProvider.mockResolvedValue(mockProvider);

      await coordinator.processPageTranslation(request, { translationEngine: mockEngine });

      expect(mockProvider.translate).toHaveBeenCalledWith(
        ['p1'], 'auto', 'fa', expect.any(Object)
      );
    });

    it('should handle non-array response from provider', async () => {
      const request = {
        mode: TranslationMode.Page,
        data: { text: [{ text: 'p1' }], provider: 'google' },
        messageId: 'm1'
      };
      mockEngine.getProvider.mockResolvedValue({
        translate: vi.fn().mockResolvedValue({ translatedText: 'single' })
      });

      const result = await coordinator.processPageTranslation(request, { translationEngine: mockEngine });
      expect(JSON.parse(result.translatedText)[0].text).toBe('single');
    });

    it('should throw if no text provided', async () => {
      const request = { mode: TranslationMode.Page, data: {}, messageId: 'm1' };
      await expect(coordinator.processPageTranslation(request, { translationEngine: mockEngine }))
        .rejects.toThrow('No text provided');
    });

    it('should handle provider initialization failure', async () => {
      const request = { mode: TranslationMode.Page, data: { text: '["text"]', provider: 'invalid' }, messageId: 'm1' };
      mockEngine.getProvider.mockResolvedValue(null);
      await expect(coordinator.processPageTranslation(request, { translationEngine: mockEngine }))
        .rejects.toThrow("Provider 'invalid' initialization failed");
    });

    it('should handle provider errors and report failure with fallback content', async () => {
      const request = {
        mode: TranslationMode.Page,
        data: { text: [{ text: 'orig' }], provider: 'google' },
        messageId: 'm-err'
      };

      const providerError = new Error('API Down');
      Object.assign(providerError, {
        type: 'PROVIDER_ERROR',
        originalType: 'HTTP_ERROR',
        statusCode: 503,
        context: 'page-batch',
        providerName: 'Provider',
        providerId: 'provider-id',
        code: 'UPSTREAM_FAILURE',
        errorCode: 'E_UPSTREAM',
        translationOutcome: { partial: true },
        cause: 'private',
        arbitrary: { ignored: true }
      });
      mockEngine.getProvider.mockResolvedValue({
        translate: vi.fn().mockRejectedValue(providerError)
      });

      const result = await coordinator.processPageTranslation(request, { translationEngine: mockEngine });

      expect(result.success).toBe(false); // Failed batch reports failure, not fabricated success
      expect(result.hasError).toBe(true);
      expect(JSON.parse(result.translatedText)[0].text).toBe('orig');
      expect(result.error).toBe('API Down');
      expect(result.errorType).toBeDefined();
      expect(result.errorDetails).toMatchObject({
        message: 'API Down',
        type: 'PROVIDER_ERROR',
        originalType: 'HTTP_ERROR',
        statusCode: 503,
        context: 'page-batch',
        providerName: 'Provider',
        providerId: 'provider-id',
        code: 'UPSTREAM_FAILURE',
        errorCode: 'E_UPSTREAM',
        translationOutcome: { partial: true }
      });
      expect(result.errorDetails).not.toHaveProperty('cause');
      expect(result.errorDetails).not.toHaveProperty('arbitrary');
    });
  });

  describe('processSelectElementTranslation', () => {
    it('should enhance data with forceStreaming', async () => {
      const request = {
        mode: TranslationMode.Select_Element,
        data: { text: 'some text' },
        messageId: 'm-sel',
        sender: { tab: { id: 1 } }
      };

      await coordinator.processSelectElementTranslation(request, { translationEngine: mockEngine });

      expect(mockEngine.handleTranslateMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            options: expect.objectContaining({ forceStreaming: true })
          })
        }),
        request.sender
      );
    });
  });

  describe('processFieldTranslation', () => {
    it('should call handleTranslateMessage with Field mode', async () => {
      const request = { mode: TranslationMode.Field, data: { text: 'hi' }, messageId: 'm1' };
      await coordinator.processFieldTranslation(request, { translationEngine: mockEngine });
      expect(mockEngine.handleTranslateMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ mode: TranslationMode.Field })
        }),
        undefined
      );
    });
  });

  describe('per-batch Page AUTO source-language resolution', () => {
    function pageBatchRequest({
      sessionId = 's1',
      messageId,
      sourceLanguage,
      targetLanguage = 'fa',
      provider = 'google',
      items = [{ text: 'p1' }, { text: 'p2' }],
    }) {
      return {
        mode: TranslationMode.Page,
        messageId,
        sessionId,
        data: {
          text: JSON.stringify(items),
          provider,
          targetLanguage,
          ...(sourceLanguage ? { sourceLanguage } : {})
        }
      };
    }

    const flush = () => new Promise(resolve => setTimeout(resolve, 5));

    function deferred() {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
      return { promise, resolve, reject };
    }

    function deferredProvider({ isAI = false } = {}) {
      return {
        constructor: { isAI },
        sources: [],
        targets: [],
        options: [],
        payloads: [],
        pending: [],
        translate(payload, source, target, options) {
          this.payloads.push(payload);
          this.sources.push(source);
          this.targets.push(target);
          this.options.push(options);
          const next = deferred();
          this.pending.push(next);
          return next.promise;
        },
        success(detectedLanguage, effectiveSourceLanguage = detectedLanguage, effectiveTargetLanguage = 'fa') {
          return {
            translatedText: ['ت۱', 'ت۲'],
            detectedLanguage,
            sourceLanguage: effectiveSourceLanguage,
            targetLanguage: effectiveTargetLanguage
          };
        }
      };
    }

    describe('Per-item AUTO capability providers', () => {
      it.each(['edge', 'deepl'])(
        'dispatches concurrent %s Page AUTO batches without local source resolution',
        async (providerName) => {
          const provider = deferredProvider();
          mockEngine.getProvider.mockResolvedValue(provider);

          const batches = ['m1', 'm2'].map(messageId => coordinator.processRequest(
            pageBatchRequest({ sessionId: `${providerName}-auto`, messageId, provider: providerName }),
            { translationEngine: mockEngine }
          ));

          await vi.waitFor(() => expect(provider.sources).toEqual(['auto', 'auto']));
          expect(provider.targets).toEqual(['fa', 'fa']);
          expect(provider.options.every(options => options.languagePairResolved === undefined)).toBe(true);
          expect(provider.options.every(options => options.mixedLanguageRisk === undefined)).toBe(true);
          expect(resolveOperationSourceLanguage).not.toHaveBeenCalled();

          provider.pending.forEach(pending => pending.resolve(provider.success('en')));
          const results = await Promise.all(batches);
          expect(results.every(result => result.success)).toBe(true);
        }
      );
    });

    describe('Sequential and concurrent multilingual batches', () => {
      it('resolves sequential batches independently across different languages and scripts without inheriting earlier batches', async () => {
        const provider = deferredProvider();
        mockEngine.getProvider.mockResolvedValue(provider);
        const batchPlan = [
          {
            messageId: 'seq-en',
            items: [{ text: 'First English section on the page.' }],
            resolution: { canBypassSequentialGate: true, effectiveSourceLanguage: 'en', effectiveTargetLanguage: 'fa', mixedLanguageRisk: false },
            expectedSource: 'en',
          },
          {
            messageId: 'seq-fa',
            items: [{ text: 'بخش دوم به زبان فارسی در همان صفحه است.' }],
            resolution: { canBypassSequentialGate: false, effectiveSourceLanguage: 'auto', effectiveTargetLanguage: 'fa', mixedLanguageRisk: false },
            expectedSource: 'auto',
          },
          {
            messageId: 'seq-ja',
            items: [{ text: '同じページの日本語セクションです。' }],
            resolution: { canBypassSequentialGate: true, effectiveSourceLanguage: 'ja', effectiveTargetLanguage: 'fa', mixedLanguageRisk: false },
            expectedSource: 'ja',
          },
          {
            messageId: 'seq-ru',
            items: [{ text: 'Четвертый раздел страницы на русском языке.' }],
            resolution: { canBypassSequentialGate: true, effectiveSourceLanguage: 'ru', effectiveTargetLanguage: 'fa', mixedLanguageRisk: false },
            expectedSource: 'ru',
          },
        ];

        for (let index = 0; index < batchPlan.length; index++) {
          const step = batchPlan[index];
          resolveOperationSourceLanguage.mockResolvedValueOnce(step.resolution);
          const pending = coordinator.processRequest(
            pageBatchRequest({ sessionId: 'multilingual-seq', messageId: step.messageId, provider: 'googlev2', items: step.items }),
            { translationEngine: mockEngine }
          );
          await vi.waitFor(() => expect(provider.pending).toHaveLength(index + 1));
          expect(provider.sources[index]).toBe(step.expectedSource);
          expect(provider.targets[index]).toBe('fa');
          expect(provider.options[index].languagePairResolved).toBe(true);
          provider.pending[index].resolve({ translatedText: [`translated-${index}`], sourceLanguage: step.expectedSource, targetLanguage: 'fa' });
          expect((await pending).success).toBe(true);
        }

        expect(resolveOperationSourceLanguage).toHaveBeenCalledTimes(batchPlan.length);
        expect(provider.sources).toEqual(['en', 'auto', 'ja', 'ru']);
      });

      it('resolves concurrent multilingual batches independently without serialization or cross-batch leakage', async () => {
        const provider = deferredProvider({ isAI: true });
        const detections = new Map([
          ['en-batch', deferred()],
          ['de-batch', deferred()],
          ['ko-batch', deferred()],
          ['mixed-batch', deferred()],
        ]);
        resolveOperationSourceLanguage.mockImplementation(({ items }) => detections.get(items[0].id).promise);
        mockEngine.getProvider.mockResolvedValue(provider);

        const requests = [
          coordinator.processRequest(
            pageBatchRequest({ sessionId: 'concurrent-multi', messageId: 'c1', provider: 'openai', targetLanguage: 'es', items: [{ id: 'en-batch', text: 'English section' }] }),
            { translationEngine: mockEngine }
          ),
          coordinator.processRequest(
            pageBatchRequest({ sessionId: 'concurrent-multi', messageId: 'c2', provider: 'openai', targetLanguage: 'es', items: [{ id: 'de-batch', text: 'Deutscher Abschnitt' }] }),
            { translationEngine: mockEngine }
          ),
          coordinator.processRequest(
            pageBatchRequest({ sessionId: 'concurrent-multi', messageId: 'c3', provider: 'openai', targetLanguage: 'es', items: [{ id: 'ko-batch', text: '한국어 섹션' }] }),
            { translationEngine: mockEngine }
          ),
          coordinator.processRequest(
            pageBatchRequest({ sessionId: 'concurrent-multi', messageId: 'c4', provider: 'openai', targetLanguage: 'es', items: [{ id: 'mixed-batch', text: 'English 日本語' }] }),
            { translationEngine: mockEngine }
          ),
        ];

        await vi.waitFor(() => expect(resolveOperationSourceLanguage).toHaveBeenCalledTimes(4));
        expect(provider.sources).toEqual([]);

        // Resolve out of order to verify batches do not wait on an "owner" batch.
        detections.get('ko-batch').resolve({ canBypassSequentialGate: true, effectiveSourceLanguage: 'ko', effectiveTargetLanguage: 'es', mixedLanguageRisk: false });
        detections.get('mixed-batch').resolve({ canBypassSequentialGate: false, effectiveSourceLanguage: 'auto', effectiveTargetLanguage: 'es', mixedLanguageRisk: true });
        detections.get('de-batch').resolve({ canBypassSequentialGate: true, effectiveSourceLanguage: 'de', effectiveTargetLanguage: 'es', mixedLanguageRisk: false });
        detections.get('en-batch').resolve({ canBypassSequentialGate: true, effectiveSourceLanguage: 'en', effectiveTargetLanguage: 'es', mixedLanguageRisk: false });

        await vi.waitFor(() => expect(provider.pending).toHaveLength(4));
        expect(provider.sources).toEqual(['ko', 'auto', 'de', 'en']);
        expect(provider.targets).toEqual(['es', 'es', 'es', 'es']);
        expect(provider.options.map(({ languagePairResolved }) => languagePairResolved)).toEqual([true, true, true, true]);
        expect(provider.options.map(({ mixedLanguageRisk }) => mixedLanguageRisk)).toEqual([undefined, true, undefined, undefined]);
        expect(provider.options.every(({ parallelExecution }) => parallelExecution === true)).toBe(true);

        provider.pending.forEach((pending, idx) => pending.resolve({ translatedText: [`out-${idx}`], sourceLanguage: provider.sources[idx], targetLanguage: 'es' }));
        const results = await Promise.all(requests);
        expect(results.every(result => result.success)).toBe(true);
      });

      it('passes batch items, Page mode, provider name, and cancellation hook to OperationSourceLanguageResolver', async () => {
        const provider = deferredProvider();
        resolveOperationSourceLanguage.mockResolvedValue({
          canBypassSequentialGate: true,
          effectiveSourceLanguage: 'fr',
          effectiveTargetLanguage: 'ja',
          mixedLanguageRisk: false,
        });
        mockEngine.getProvider.mockResolvedValue(provider);

        const items = [{ id: 'u1', text: 'Bonjour tout le monde' }, { id: 'u2', text: 'Merci beaucoup' }];
        const pending = coordinator.processRequest(
          pageBatchRequest({ sessionId: 's-args', messageId: 'm-args', provider: 'yandex', targetLanguage: 'ja', items }),
          { translationEngine: mockEngine }
        );

        await vi.waitFor(() => expect(provider.pending).toHaveLength(1));
        expect(resolveOperationSourceLanguage).toHaveBeenCalledTimes(1);
        expect(resolveOperationSourceLanguage).toHaveBeenCalledWith(expect.objectContaining({
          items,
          sourceLanguage: 'auto',
          originalSourceLanguage: 'auto',
          targetLanguage: 'ja',
          mode: TranslationMode.Page,
          providerName: 'yandex',
          supportsBilingual: true,
          checkCancellation: expect.any(Function),
        }));
        expect(provider.sources).toEqual(['fr']);
        expect(provider.targets).toEqual(['ja']);
        expect(provider.options[0]).toMatchObject({ languagePairResolved: true, parallelExecution: true });

        provider.pending[0].resolve(provider.success('fr', 'fr', 'ja'));
        expect((await pending).success).toBe(true);
      });
    });

    describe('Mixed-language and uncertain detection preservation', () => {
      it('keeps AUTO and forwards mixedLanguageRisk only for the mixed batch', async () => {
        const provider = deferredProvider({ isAI: true });
        mockEngine.getProvider.mockResolvedValue(provider);
        resolveOperationSourceLanguage
          .mockResolvedValueOnce({
            canBypassSequentialGate: false,
            effectiveSourceLanguage: 'auto',
            effectiveTargetLanguage: 'fa',
            mixedLanguageRisk: true,
            bypassReason: 'MIXED_LANGUAGE_RISK',
          })
          .mockResolvedValueOnce({
            canBypassSequentialGate: true,
            effectiveSourceLanguage: 'de',
            effectiveTargetLanguage: 'fa',
            mixedLanguageRisk: false,
          });

        const mixed = coordinator.processRequest(
          pageBatchRequest({ sessionId: 'mixed-iso', messageId: 'm-mixed', provider: 'gemini' }),
          { translationEngine: mockEngine }
        );
        const german = coordinator.processRequest(
          pageBatchRequest({ sessionId: 'mixed-iso', messageId: 'm-de', provider: 'gemini' }),
          { translationEngine: mockEngine }
        );

        await vi.waitFor(() => expect(provider.pending).toHaveLength(2));
        expect(provider.sources).toEqual(['auto', 'de']);
        expect(provider.options[0]).toMatchObject({ languagePairResolved: true, mixedLanguageRisk: true });
        expect(provider.options[1].languagePairResolved).toBe(true);
        expect(provider.options[1].mixedLanguageRisk).toBeUndefined();

        provider.pending.forEach(pending => pending.resolve(provider.success('en')));
        expect((await Promise.all([mixed, german])).every(result => result.success)).toBe(true);
      });

      it.each([
        ['non-concrete source with bypass flag', { canBypassSequentialGate: true, effectiveSourceLanguage: 'auto', effectiveTargetLanguage: 'ja', mixedLanguageRisk: false }],
        ['mixed risk even if concrete source present', { canBypassSequentialGate: true, effectiveSourceLanguage: 'en', effectiveTargetLanguage: 'ja', mixedLanguageRisk: true }],
        ['low confidence / gate denied', { canBypassSequentialGate: false, effectiveSourceLanguage: 'en', effectiveTargetLanguage: 'ja', mixedLanguageRisk: false }],
        ['unknown language', { canBypassSequentialGate: false, effectiveSourceLanguage: 'auto', effectiveTargetLanguage: 'ja', mixedLanguageRisk: false }],
      ])('preserves AUTO with languagePairResolved for %s', async (_label, candidate) => {
        const provider = deferredProvider();
        resolveOperationSourceLanguage.mockResolvedValue(candidate);
        mockEngine.getProvider.mockResolvedValue(provider);

        const pending = coordinator.processRequest(
          pageBatchRequest({ sessionId: 'uncertain', messageId: 'm-uncertain', targetLanguage: 'ja' }),
          { translationEngine: mockEngine }
        );

        await vi.waitFor(() => expect(provider.pending).toHaveLength(1));
        expect(provider.sources).toEqual(['auto']);
        expect(provider.targets).toEqual(['ja']);
        expect(provider.options[0].languagePairResolved).toBe(true);
        if (candidate.mixedLanguageRisk) {
          expect(provider.options[0].mixedLanguageRisk).toBe(true);
        } else {
          expect(provider.options[0].mixedLanguageRisk).toBeUndefined();
        }

        provider.pending[0].resolve(provider.success('auto', 'auto', 'ja'));
        expect((await pending).success).toBe(true);
      });

      it('falls back to AUTO when local resolution throws a non-abort error without failing the batch', async () => {
        const provider = deferredProvider();
        resolveOperationSourceLanguage.mockRejectedValueOnce(new Error('detector unavailable'));
        mockEngine.getProvider.mockResolvedValue(provider);

        const pending = coordinator.processRequest(
          pageBatchRequest({ sessionId: 'detector-err', messageId: 'm-det-err', targetLanguage: 'fa' }),
          { translationEngine: mockEngine }
        );

        await vi.waitFor(() => expect(provider.pending).toHaveLength(1));
        expect(provider.sources).toEqual(['auto']);
        expect(provider.targets).toEqual(['fa']);
        expect(provider.options[0].languagePairResolved).toBe(true);

        provider.pending[0].resolve(provider.success('en'));
        expect((await pending).success).toBe(true);
      });
    });

    describe('Recoverable failures, cancellation, and timeouts', () => {
      it('isolates a recoverable provider failure to that batch without rejecting concurrent or subsequent batches', async () => {
        const provider = deferredProvider();
        resolveOperationSourceLanguage
          .mockResolvedValueOnce({ canBypassSequentialGate: true, effectiveSourceLanguage: 'en', effectiveTargetLanguage: 'fa', mixedLanguageRisk: false })
          .mockResolvedValueOnce({ canBypassSequentialGate: true, effectiveSourceLanguage: 'ar', effectiveTargetLanguage: 'fa', mixedLanguageRisk: false })
          .mockResolvedValueOnce({ canBypassSequentialGate: true, effectiveSourceLanguage: 'ja', effectiveTargetLanguage: 'fa', mixedLanguageRisk: false });
        mockEngine.getProvider.mockResolvedValue(provider);

        const failing = coordinator.processRequest(
          pageBatchRequest({ sessionId: 'recoverable', messageId: 'm-fail' }),
          { translationEngine: mockEngine }
        );
        const sibling = coordinator.processRequest(
          pageBatchRequest({ sessionId: 'recoverable', messageId: 'm-ok' }),
          { translationEngine: mockEngine }
        );

        await vi.waitFor(() => expect(provider.pending).toHaveLength(2));
        expect(provider.sources).toEqual(['en', 'ar']);

        provider.pending[0].reject(new Error('temporary network error'));
        provider.pending[1].resolve(provider.success('ar'));

        const [failResult, siblingResult] = await Promise.all([failing, sibling]);
        expect(failResult.success).toBe(false);
        expect(siblingResult.success).toBe(true);

        const subsequent = coordinator.processRequest(
          pageBatchRequest({ sessionId: 'recoverable', messageId: 'm-next' }),
          { translationEngine: mockEngine }
        );
        await vi.waitFor(() => expect(provider.pending).toHaveLength(3));
        expect(provider.sources).toEqual(['en', 'ar', 'ja']);
        provider.pending[2].resolve(provider.success('ja'));
        expect((await subsequent).success).toBe(true);
      });

      it.each(['user-cancelled', 'document-replaced'])(
        'aborts only the cancelled batch during local detection (%s) without dispatching or affecting siblings',
        async (reason) => {
          const provider = deferredProvider();
          const detections = [deferred(), deferred()];
          resolveOperationSourceLanguage
            .mockReturnValueOnce(detections[0].promise)
            .mockReturnValueOnce(detections[1].promise);
          mockEngine.getProvider.mockResolvedValue(provider);
          const controllers = new Map();
          mockEngine.lifecycleRegistry.registerRequest.mockImplementation(messageId => {
            const controller = new AbortController();
            controllers.set(messageId, controller);
            return controller;
          });

          const cancelled = coordinator.processRequest(
            pageBatchRequest({ sessionId: 'cancel-local', messageId: 'c-0' }),
            { translationEngine: mockEngine }
          );
          const healthy = coordinator.processRequest(
            pageBatchRequest({ sessionId: 'cancel-local', messageId: 'c-1' }),
            { translationEngine: mockEngine }
          );

          await vi.waitFor(() => expect(resolveOperationSourceLanguage).toHaveBeenCalledTimes(2));
          const signal = controllers.get('c-0').signal;
          const removeListener = vi.spyOn(signal, 'removeEventListener');

          controllers.get('c-0').abort(reason);
          const cancelledResult = await cancelled;
          expect(cancelledResult.success).toBe(false);
          if (reason === 'document-replaced') expect(cancelledResult.suppressed).toBe(true);
          else expect(cancelledResult.errorType).toBe(ErrorTypes.USER_CANCELLED);
          expect(mockEngine.lifecycleRegistry.unregisterRequest).toHaveBeenCalledWith('c-0');
          expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));

          // Late resolution of the cancelled batch must not dispatch to the provider.
          detections[0].resolve({ canBypassSequentialGate: true, effectiveSourceLanguage: 'en', effectiveTargetLanguage: 'fa' });
          detections[1].resolve({ canBypassSequentialGate: true, effectiveSourceLanguage: 'fr', effectiveTargetLanguage: 'fa' });
          await vi.waitFor(() => expect(provider.pending).toHaveLength(1));
          expect(provider.sources).toEqual(['fr']);

          provider.pending[0].resolve(provider.success('fr'));
          expect((await healthy).success).toBe(true);
        }
      );

      it('aborts pending local resolution at the canonical batch deadline without dispatching on late settlement', async () => {
        vi.useFakeTimers();
        try {
          const detection = deferred();
          resolveOperationSourceLanguage.mockReturnValue(detection.promise);
          const provider = deferredProvider();
          mockEngine.getProvider.mockResolvedValue(provider);

          const pending = coordinator.processRequest(
            pageBatchRequest({ sessionId: 'local-timeout', messageId: 'local-timeout' }),
            { translationEngine: mockEngine }
          );
          const result = pending.then(value => value);
          for (let index = 0; index < 20 && !resolveOperationSourceLanguage.mock.calls.length; index++) {
            await Promise.resolve();
          }
          expect(resolveOperationSourceLanguage).toHaveBeenCalledTimes(1);

          await vi.advanceTimersByTimeAsync(TRANSLATION_BATCH_EXECUTION_TIMEOUT_MS);
          await expect(result).resolves.toMatchObject({ success: false, errorType: ErrorTypes.TRANSLATION_TIMEOUT });
          expect(provider.sources).toEqual([]);
          expect(mockEngine.lifecycleRegistry.unregisterRequest).toHaveBeenCalledWith('local-timeout');

          detection.resolve({ canBypassSequentialGate: true, effectiveSourceLanguage: 'en', effectiveTargetLanguage: 'ja' });
          await Promise.resolve();
          expect(provider.sources).toEqual([]);
        } finally {
          vi.useRealTimers();
        }
      });

      it('never emits an unhandled rejection when aborted while local resolution is pending', async () => {
        const provider = deferredProvider();
        const detection = deferred();
        const controller = new AbortController();
        resolveOperationSourceLanguage.mockReturnValue(detection.promise);
        mockEngine.getProvider.mockResolvedValue(provider);
        mockEngine.lifecycleRegistry.registerRequest.mockReturnValue(controller);
        const unhandled = [];
        const onUnhandled = (event) => unhandled.push(event.reason);
        process.on('unhandledRejection', onUnhandled);

        try {
          const pending = coordinator.processRequest(
            pageBatchRequest({ sessionId: 'no-unhandled', messageId: 'm-unhandled' }),
            { translationEngine: mockEngine }
          );
          await vi.waitFor(() => expect(resolveOperationSourceLanguage).toHaveBeenCalledTimes(1));

          controller.abort('user-cancelled');
          await pending;
          detection.reject(new Error('late detection failure'));
          await flush();
        } finally {
          process.off('unhandledRejection', onUnhandled);
        }

        expect(unhandled).toHaveLength(0);
      });
    });

    describe('Explicit source language', () => {
      it.each(['google', 'googlev2', 'deepl', 'openai'])(
        'passes explicit "de" to concurrent %s batches without calling local resolution',
        async providerName => {
          const provider = deferredProvider();
          mockEngine.getProvider.mockResolvedValue(provider);

          const batch1 = coordinator.processRequest(
            pageBatchRequest({ sessionId: 's1', messageId: 'm1', sourceLanguage: 'de', provider: providerName }),
            { translationEngine: mockEngine }
          );
          const batch2 = coordinator.processRequest(
            pageBatchRequest({ sessionId: 's1', messageId: 'm2', sourceLanguage: 'de', provider: providerName }),
            { translationEngine: mockEngine }
          );

          await vi.waitFor(() => expect(provider.sources).toEqual(['de', 'de']));
          expect(resolveOperationSourceLanguage).not.toHaveBeenCalled();
          expect(provider.options.every((o) => o.languagePairResolved === undefined)).toBe(true);

          provider.pending[0].resolve(provider.success('de'));
          provider.pending[1].resolve(provider.success('de'));
          await Promise.all([batch1, batch2]);
        }
      );
    });

    describe('Other modes unaffected', () => {
      it('Subtitle batches keep per-batch auto behavior without Page source resolution', async () => {
        const provider = deferredProvider();
        mockEngine.getProvider.mockResolvedValue(provider);

        const request = { mode: TranslationMode.Subtitle, messageId: 'm1', data: { provider: 'google', sourceLanguage: 'auto', targetLanguage: 'fa' }, items: [{ id: 'A', text: 'A' }] };
        const request2 = { mode: TranslationMode.Subtitle, messageId: 'm2', data: { provider: 'google', sourceLanguage: 'auto', targetLanguage: 'fa' }, items: [{ id: 'A', text: 'A' }] };
        const workload = (req) => coordinator._processGenericBatch(
          { ...req, data: { ...req.data } },
          { translationEngine: mockEngine },
          { mode: TranslationMode.Subtitle, items: req.items, useRawItems: true, transformOutput: (results) => results }
        );

        const r1 = workload(request);
        const r2 = workload(request2);
        await vi.waitFor(() => expect(provider.sources).toEqual(['auto', 'auto']));
        expect(resolveOperationSourceLanguage).not.toHaveBeenCalled();
        expect(provider.options.every((o) => o.languagePairResolved === undefined)).toBe(true);

        provider.pending[0].resolve(provider.success('de'));
        provider.pending[1].resolve(provider.success('de'));
        await Promise.all([r1, r2]);
      });

      it('Select Element, Field, and Selection never run Page coordinator source resolution', async () => {
        mockEngine.handleTranslateMessage.mockResolvedValue({ success: true });

        await coordinator.processSelectElementTranslation(
          { mode: TranslationMode.Select_Element, messageId: 'm-sel', data: { text: 'x' } },
          { translationEngine: mockEngine }
        );
        await coordinator.processFieldTranslation(
          { messageId: 'm-field', data: { text: 'x' } },
          { translationEngine: mockEngine }
        );
        await coordinator.processStandardTranslation(
          { messageId: 'm-pop', data: { text: 'x', mode: TranslationMode.Selection } },
          { translationEngine: mockEngine }
        );

        expect(resolveOperationSourceLanguage).not.toHaveBeenCalled();
      });
    });

    it('keeps no session-level source-resolution state on the coordinator', () => {
      expect(coordinator.pageSourceResolvers).toBeUndefined();
      expect(coordinator.clearPageSourceLanguage).toBeUndefined();
    });
  });

  describe('_processGenericBatch unresolved-result marker', () => {
    function batchOptions(items) {
      return {
        mode: TranslationMode.Subtitle,
        items,
        useRawItems: true,
        transformOutput: (results) => results
      };
    }

    function batchRequest() {
      return {
        mode: TranslationMode.Subtitle,
        messageId: 'm-sub',
        data: { provider: 'google', sourceLanguage: 'en', targetLanguage: 'fa' }
      };
    }

    it('unregisters a request when provider acquisition rejects and propagates the original error', async () => {
      const providerError = new Error('provider acquisition failed');
      const handleError = vi.fn();
      mockEngine.getProvider.mockRejectedValue(providerError);

      await expect(coordinator._processGenericBatch(
        batchRequest(), { translationEngine: mockEngine }, { ...batchOptions([{ text: 'source' }]), handleError }
      )).rejects.toBe(providerError);

      expect(mockEngine.lifecycleRegistry.registerRequest).toHaveBeenCalledTimes(1);
      expect(mockEngine.lifecycleRegistry.registerRequest).toHaveBeenCalledWith('m-sub', 'source', 'subtitle-translation');
      expect(mockEngine.lifecycleRegistry.unregisterRequest).toHaveBeenCalledTimes(1);
      expect(mockEngine.lifecycleRegistry.unregisterRequest).toHaveBeenCalledWith('m-sub');
      expect(handleError).not.toHaveBeenCalled();
    });

    it.each([null, undefined])('unregisters when provider acquisition returns %s', async missingProvider => {
      const handleError = vi.fn();
      mockEngine.getProvider.mockResolvedValue(missingProvider);

      await expect(coordinator._processGenericBatch(
        batchRequest(), { translationEngine: mockEngine }, { ...batchOptions([{ text: 'source' }]), handleError }
      )).rejects.toThrow("Provider 'google' initialization failed");

      expect(mockEngine.lifecycleRegistry.registerRequest).toHaveBeenCalledTimes(1);
      expect(mockEngine.lifecycleRegistry.registerRequest).toHaveBeenCalledWith('m-sub', 'source', 'subtitle-translation');
      expect(mockEngine.lifecycleRegistry.unregisterRequest).toHaveBeenCalledTimes(1);
      expect(mockEngine.lifecycleRegistry.unregisterRequest).toHaveBeenCalledWith('m-sub');
      expect(handleError).not.toHaveBeenCalled();
    });

    it('unregisters a successfully translated request exactly once', async () => {
      const provider = { translate: vi.fn().mockResolvedValue(['translated']) };
      mockEngine.getProvider.mockResolvedValue(provider);

      await expect(coordinator._processGenericBatch(
        batchRequest(), { translationEngine: mockEngine }, batchOptions([{ text: 'source' }])
      )).resolves.toEqual([{ text: 'translated' }]);

      expect(mockEngine.lifecycleRegistry.unregisterRequest).toHaveBeenCalledTimes(1);
      expect(mockEngine.lifecycleRegistry.unregisterRequest).toHaveBeenCalledWith('m-sub');
      expect(provider.translate).toHaveBeenCalledTimes(1);
    });

    it('tags only under-returned items with isSkipped', async () => {
      mockEngine.getProvider.mockResolvedValue({
        translate: vi.fn().mockResolvedValue(['ترجمهٔ A'])
      });

      const items = [{ id: 'A', text: 'A' }, { id: 'B', text: 'B' }];
      const result = await coordinator._processGenericBatch(
        batchRequest(),
        { translationEngine: mockEngine },
        batchOptions(items)
      );

      expect(result[0]).toEqual({ id: 'A', text: 'ترجمهٔ A' });
      expect(result[1]).toEqual({ id: 'B', text: 'B', isSkipped: true });
      expect(result[0].isSkipped).toBeUndefined();
    });

    it('marks missing plain-string results as skipped', async () => {
      mockEngine.getProvider.mockResolvedValue({
        translate: vi.fn().mockResolvedValue(['A2', 'B2'])
      });

      const result = await coordinator._processGenericBatch(
        batchRequest(),
        { translationEngine: mockEngine },
        batchOptions(['A', 'B', 'C'])
      );

      expect(result).toEqual([
        { text: 'A2' },
        { text: 'B2' },
        { text: 'C', isSkipped: true }
      ]);
    });

    it('does not mark complete plain-string results as skipped', async () => {
      mockEngine.getProvider.mockResolvedValue({
        translate: vi.fn().mockResolvedValue(['A2', 'B2'])
      });

      const result = await coordinator._processGenericBatch(
        batchRequest(),
        { translationEngine: mockEngine },
        batchOptions(['A', 'B'])
      );

      expect(result).toEqual([{ text: 'A2' }, { text: 'B2' }]);
      result.forEach(item => expect(item.isSkipped).toBeUndefined());
    });

    it('marks missing mixed string and object results according to item shape', async () => {
      mockEngine.getProvider.mockResolvedValue({
        translate: vi.fn().mockResolvedValue(['A2'])
      });

      const result = await coordinator._processGenericBatch(
        batchRequest(),
        { translationEngine: mockEngine },
        batchOptions(['A', { text: 'B' }, 'C'])
      );

      expect(result).toEqual([
        { text: 'A2' },
        { text: 'B', isSkipped: true },
        { text: 'C', isSkipped: true }
      ]);
    });

    it('fires the generic batch guard exactly at the canonical batch execution budget', async () => {
      vi.useFakeTimers();
      try {
        mockEngine.getProvider.mockResolvedValue({
          translate: vi.fn(() => new Promise(() => {}))
        });

        const promise = coordinator._processGenericBatch(
          batchRequest(),
          { translationEngine: mockEngine },
          batchOptions([{ id: 'A', text: 'A' }])
        );
        let rejected = false;
        promise.catch(() => { rejected = true; });

        await vi.advanceTimersByTimeAsync(TRANSLATION_BATCH_EXECUTION_TIMEOUT_MS - 1);
        expect(rejected).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        await expect(promise).rejects.toMatchObject({ type: ErrorTypes.TRANSLATION_TIMEOUT });
      } finally {
        vi.useRealTimers();
      }
    });

    it('rejects a batch timeout as TRANSLATION_TIMEOUT, never USER_CANCELLED', async () => {
      vi.useFakeTimers();
      try {
        mockEngine.getProvider.mockResolvedValue({
          translate: vi.fn(() => new Promise(() => {}))
        });

        const items = [{ id: 'A', text: 'A' }];
        const promise = coordinator._processGenericBatch(
          batchRequest(),
          { translationEngine: mockEngine },
          batchOptions(items)
        );

        const assertion = promise.then(
          () => { throw new Error('expected a timeout rejection'); },
          (error) => {
            expect(error.type).toBe(ErrorTypes.TRANSLATION_TIMEOUT);
            expect(error.type).not.toBe(ErrorTypes.USER_CANCELLED);
          }
        );

        await vi.advanceTimersByTimeAsync(301000);
        await assertion;
      } finally {
        vi.useRealTimers();
      }
    });

    it('reports a pre-execution cancellation as operation abort, never a timeout', async () => {
      mockEngine.lifecycleRegistry.registerRequest.mockReturnValue(undefined);

      const items = [{ id: 'A', text: 'A' }];
      const result = await coordinator._processGenericBatch(
        batchRequest(),
        { translationEngine: mockEngine },
        batchOptions(items)
      );

      expect(result.cancelled).toBe(true);
      expect(result.error.operationAborted).toBe(true);
      expect(result.error.cancellationReason).toBe('operation-abort');
      expect(result.error.type).not.toBe(ErrorTypes.USER_CANCELLED);
      expect(result.error.type).not.toBe(ErrorTypes.TRANSLATION_TIMEOUT);
    });

    it('never adds isSkipped when every item resolves', async () => {
      mockEngine.getProvider.mockResolvedValue({
        translate: vi.fn().mockResolvedValue(['ترجمهٔ A', 'ترجمهٔ B'])
      });

      const items = [{ id: 'A', text: 'A' }, { id: 'B', text: 'B' }];
      const result = await coordinator._processGenericBatch(
        batchRequest(),
        { translationEngine: mockEngine },
        batchOptions(items)
      );

      expect(result).toHaveLength(2);
      result.forEach(item => expect(item.isSkipped).toBeUndefined());
      expect(result[0].text).toBe('ترجمهٔ A');
      expect(result[1].text).toBe('ترجمهٔ B');
    });
  });

  describe('generic batch abort ownership', () => {
    const operationAbort = () => Object.assign(new Error('operation stopped'), {
      name: 'AbortError',
      operationAborted: true,
      cancellationReason: 'operation-abort',
    });

    it.each([TranslationMode.Page, TranslationMode.Subtitle])(
      'suppresses operation abort for %s without public cancellation error',
      async (mode) => {
        const provider = { translate: vi.fn().mockRejectedValue(operationAbort()) };
        mockEngine.getProvider.mockResolvedValue(provider);
        matchErrorToType.mockClear();
        isFatalError.mockClear();

        const request = mode === TranslationMode.Page
          ? {
            mode,
            messageId: `abort-${mode}`,
            data: { text: JSON.stringify([{ text: 'source' }]), provider: 'google', sourceLanguage: 'en', targetLanguage: 'fa' },
          }
          : {
            mode,
            messageId: `abort-${mode}`,
            data: { items: [{ id: 'cue-1', text: 'source' }], provider: 'google', sourceLanguage: 'en', targetLanguage: 'fa' },
          };

        const result = await coordinator.processRequest(request, { translationEngine: mockEngine });

        expect(result).toMatchObject({ success: false, suppressed: true });
        expect(result).not.toHaveProperty('error');
        expect(result).not.toHaveProperty('errorDetails');
        expect(result).not.toHaveProperty('cancelled');
        expect(result).not.toHaveProperty('status');
        expect(result).not.toHaveProperty('operationAborted');
        expect(result).not.toHaveProperty('cancellationReason');
        expect(matchErrorToType).not.toHaveBeenCalled();
        expect(isFatalError).not.toHaveBeenCalled();
      },
    );

    it('preserves typed timeout AbortError in Page error details', async () => {
      const timeoutError = Object.assign(new Error('timed out'), {
        name: 'AbortError',
        type: ErrorTypes.TRANSLATION_TIMEOUT,
      });
      mockEngine.getProvider.mockResolvedValue({ translate: vi.fn().mockRejectedValue(timeoutError) });
      matchErrorToType.mockClear();

      const result = await coordinator.processPageTranslation({
        mode: TranslationMode.Page,
        messageId: 'typed-timeout-page',
        data: { text: JSON.stringify([{ text: 'source' }]), provider: 'google', sourceLanguage: 'en', targetLanguage: 'fa' },
      }, { translationEngine: mockEngine });

      expect(result.errorDetails.type).toBe(ErrorTypes.TRANSLATION_TIMEOUT);
      expect(result.errorDetails.type).not.toBe(ErrorTypes.USER_CANCELLED);
      expect(matchErrorToType).not.toHaveBeenCalled();
    });

    it('preserves explicit USER_CANCELLED in Page error details', async () => {
      const userError = Object.assign(new Error('cancelled'), { type: ErrorTypes.USER_CANCELLED });
      mockEngine.getProvider.mockResolvedValue({ translate: vi.fn().mockRejectedValue(userError) });
      matchErrorToType.mockClear();

      const result = await coordinator.processPageTranslation({
        mode: TranslationMode.Page,
        messageId: 'user-cancel-page',
        data: { text: JSON.stringify([{ text: 'source' }]), provider: 'google', sourceLanguage: 'en', targetLanguage: 'fa' },
      }, { translationEngine: mockEngine });

      expect(result.errorDetails.type).toBe(ErrorTypes.USER_CANCELLED);
      expect(matchErrorToType).not.toHaveBeenCalled();
    });

    it('keeps matcher classification for ordinary untyped Page failures', async () => {
      const ordinaryError = new Error('ordinary failure');
      mockEngine.getProvider.mockResolvedValue({ translate: vi.fn().mockRejectedValue(ordinaryError) });
      matchErrorToType.mockReturnValue(ErrorTypes.NETWORK_ERROR);
      matchErrorToType.mockClear();

      const result = await coordinator.processPageTranslation({
        mode: TranslationMode.Page,
        messageId: 'ordinary-page-failure',
        data: { text: JSON.stringify([{ text: 'source' }]), provider: 'google', sourceLanguage: 'en', targetLanguage: 'fa' },
      }, { translationEngine: mockEngine });

      expect(result.errorDetails.type).toBe(ErrorTypes.NETWORK_ERROR);
      expect(matchErrorToType).toHaveBeenCalledWith(ordinaryError);
    });
  });

  describe('Page plain-string batch payloads', () => {
    it('marks under-returned string-array payload items as skipped', async () => {
      mockEngine.getProvider.mockResolvedValue({
        translate: vi.fn().mockResolvedValue(['A2'])
      });

      const result = await coordinator.processPageTranslation({
        mode: TranslationMode.Page,
        messageId: 'm-page-strings',
        data: {
          text: JSON.stringify(['A', 'B']),
          provider: 'google',
          sourceLanguage: 'en',
          targetLanguage: 'fa'
        }
      }, { translationEngine: mockEngine });

      expect(JSON.parse(result.translatedText)).toEqual([
        { text: 'A2' },
        { text: 'B', isSkipped: true }
      ]);
    });
  });
});
