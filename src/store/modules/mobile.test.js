// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useMobileStore } from './mobile.js';

describe('mobile store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('resets failed page translations', () => {
    const store = useMobileStore();
    store.setPageTranslation({ failedCount: 3 });

    store.resetPageTranslation();

    expect(store.pageTranslationData.failedCount).toBe(0);
  });

  it('clears manual continuity on reset without lowering its generation', () => {
    const store = useMobileStore();
    store.setPageTranslation({ hasManualContinuity: false, manualContinuityGeneration: 5 });

    store.resetPageTranslation();

    expect(store.pageTranslationData.hasManualContinuity).toBe(false);
    expect(store.pageTranslationData.manualContinuityGeneration).toBe(5);
  });

  it('dismisses page translation errors without clearing manual continuity', () => {
    const store = useMobileStore();
    store.setPageTranslation({
      hasManualContinuity: true,
      manualContinuityGeneration: 6,
      translatedCount: 0,
      failedCount: 2,
      totalCount: 2,
      status: 'error',
      errorMessage: 'failure',
    });

    store.dismissPageTranslationError();

    expect(store.pageTranslationData).toMatchObject({
      hasManualContinuity: true,
      manualContinuityGeneration: 6,
      translatedCount: 0,
      failedCount: 0,
      totalCount: 0,
      status: 'idle',
      errorMessage: null,
    });
  });

  it('does not expose Mobile Whole Page retry state', () => {
    const store = useMobileStore();

    expect(store.pageTranslationData).not.toHaveProperty('canRetry');

    store.setPageTranslation({ status: 'error' });
    store.resetPageTranslation();

    expect(store.pageTranslationData).not.toHaveProperty('canRetry');
  });

  it('keeps input recovery drafts in memory and consumes them once', () => {
    const store = useMobileStore();
    store.saveInputRecoveryDraft('unsaved draft');

    expect(store.takeInputRecoveryDraft()).toBe('unsaved draft');
    expect(store.takeInputRecoveryDraft()).toBeNull();

    store.saveInputRecoveryDraft('stale draft');
    store.updateSelectionData({ text: 'selected text' });
    expect(store.takeInputRecoveryDraft()).toBeNull();
  });

  it('clears stale translation language metadata when replacing or resetting a result', () => {
    const store = useMobileStore();
    store.updateSelectionData({
      translation: 'English result',
      translationTargetLanguage: 'en',
    });

    store.updateSelectionData({ translation: 'replacement' });
    expect(store.selectionData.translationTargetLanguage).toBeNull();

    store.updateSelectionData({
      translation: 'English result',
      translationTargetLanguage: 'en',
    });
    store.resetSelectionData();
    expect(store.selectionData.translationTargetLanguage).toBeNull();
  });
});
