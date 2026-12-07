import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WindowsState } from './WindowsState.js';

// Mock logger
vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }))
}));

describe('WindowsState', () => {
  let state;
  const frameId = 'test-frame-123';

  beforeEach(() => {
    vi.clearAllMocks();
    state = new WindowsState(frameId);
  });

  it('should initialize with correct default values', () => {
    expect(state.frameId).toBe(frameId);
    expect(state.isVisible).toBe(false);
    expect(state.isIconMode).toBe(false);
    expect(state.pendingTranslationWindow).toBe(false);
    expect(state.isTranslationCancelled).toBe(false);
    expect(state.originalText).toBe(null);
    expect(state.provider).toBe(null);
  });

  it('should reset to initial state', () => {
    state.setVisible(true);
    state.setIconMode(true);
    state.setOriginalText('hello');
    state.setProvider('bing');
    
    state.reset();
    
    expect(state.isVisible).toBe(false);
    expect(state.isIconMode).toBe(false);
    expect(state.originalText).toBe(null);
    expect(state.provider).toBe(null);
  });

  it('tracks initial loading by window ID and ignores stale clears', () => {
    state.setActiveWindowId('window-1');
    state.setInitialLoadingWindow('window-1');
    expect(state.isInitialLoadingWindow()).toBe(true);
    state.setInitialLoadingWindow('window-2');
    expect(state.clearInitialLoadingWindow('window-1')).toBe(false);
    expect(state.isInitialLoadingWindow('window-2')).toBe(true);
    state.reset();
    expect(state.isInitialLoadingWindow('window-2')).toBe(false);
  });

  it('should update visibility and log changes', () => {
    state.setVisible(true);
    expect(state.isVisible).toBe(true);
    
    state.setVisible(false);
    expect(state.isVisible).toBe(false);
  });

  it('should update icon mode', () => {
    state.setIconMode(true);
    expect(state.isIconMode).toBe(true);
  });

  it('should manage translation cancellation', () => {
    state.setTranslationCancelled(true);
    expect(state.isTranslationCancelled).toBe(true);
  });

  it('should manage dragging state', () => {
    const offset = { x: 10, y: 20 };
    state.startDragging(offset);
    expect(state.isDragging).toBe(true);
    expect(state.dragOffset).toEqual(offset);
    
    state.stopDragging();
    expect(state.isDragging).toBe(false);
    expect(state.dragOffset).toEqual({ x: 0, y: 0 });
  });

  it('should compute canShowWindow correctly', () => {
    expect(state.canShowWindow).toBe(true);
    
    state.setTranslationCancelled(true);
    expect(state.canShowWindow).toBe(false);
    
    state.setTranslationCancelled(false);
    state.setPendingTranslationWindow(true);
    expect(state.canShowWindow).toBe(false);
  });

  it('should compute hasActiveElements correctly', () => {
    expect(state.hasActiveElements).toBe(false);
    
    state.setVisible(true);
    expect(state.hasActiveElements).toBe(true);
    
    state.setVisible(false);
    state.setIconMode(true);
    expect(state.hasActiveElements).toBe(true);
  });

  it('should validate state and identify issues', () => {
    // Both visible and icon mode is an issue
    state.setVisible(true);
    state.setIconMode(true);
    expect(state.validateState()).toBe(false);
    
    state.reset();
    // Dragging when not visible is an issue
    state.startDragging({ x: 0, y: 0 });
    expect(state.validateState()).toBe(false);
    
    state.reset();
    expect(state.validateState()).toBe(true);
  });

  it('should provide a snapshot of current state', () => {
    state.setVisible(true);
    state.setOriginalText('test');
    
    const snapshot = state.getSnapshot();
    expect(snapshot.isVisible).toBe(true);
    expect(snapshot.hasOriginalText).toBe(true);
    expect(snapshot.frameId).toBe(frameId);
  });

  it('records successful snapshots, deduplicates the current result, and truncates forward history on a new branch', () => {
    const first = state.commitTranslation('one', {
      translatedText: 'uno', provider: 'p1', sourceLanguage: 'en', targetLanguage: 'es', mode: 'selection',
    });
    expect(state.commitTranslation('one', {
      translatedText: 'uno', provider: 'p1', sourceLanguage: 'en', targetLanguage: 'es', mode: 'selection',
    })).toBe(first);
    state.commitTranslation('two', { translatedText: 'dos', provider: 'p2', targetLanguage: 'fr' });
    expect(state.navigateHistory('previous')).toMatchObject({ sourceText: 'one', translatedText: 'uno' });
    state.commitTranslation('branch', { translatedText: 'branche', provider: 'p3' });
    expect(state.translationHistory.map(({ sourceText }) => sourceText)).toEqual(['one', 'branch']);
    expect(state.historyIndex).toBe(1);
  });

  it('updates the guard on a deduplicated translation without adding history', () => {
    const firstGuard = () => true;
    const nextGuard = () => false;
    const first = state.commitTranslation('same source', {
      translatedText: 'same result', provider: 'p1',
    }, { canSubmitSelection: firstGuard });

    const deduplicated = state.commitTranslation('same source', {
      translatedText: 'same result', provider: 'p1',
    }, { canSubmitSelection: nextGuard });

    expect(deduplicated).toBe(first);
    expect(state.translationHistory).toHaveLength(1);
    expect(deduplicated.canSubmitSelection).toBe(nextGuard);
  });

  it('retains guards owned by history when active selection changes and releases them on clear', async () => {
    const historyGuard = vi.fn().mockResolvedValue(true);
    historyGuard.release = vi.fn();
    const activeGuard = vi.fn();
    activeGuard.release = vi.fn();
    state.setActiveSelectionSubmission('window-a', 'source', historyGuard);
    state.commitTranslation('source', { translatedText: 'result' }, { canSubmitSelection: historyGuard });

    state.setActiveSelectionSubmission('window-b', 'other', activeGuard);

    expect(historyGuard.release).not.toHaveBeenCalled();
    await expect(historyGuard()).resolves.toBe(true);
    state.clearTranslationHistory();
    expect(historyGuard.release).toHaveBeenCalledTimes(1);
    expect(activeGuard.release).toHaveBeenCalledTimes(1);
  });

  it('releases replaced and pruned guards, but not guards still retained elsewhere', () => {
    const firstGuard = vi.fn();
    firstGuard.release = vi.fn();
    const forwardGuard = vi.fn();
    forwardGuard.release = vi.fn();
    state.commitTranslation('one', { translatedText: 'uno' }, { canSubmitSelection: firstGuard });
    state.commitTranslation('two', { translatedText: 'dos' }, { canSubmitSelection: forwardGuard });
    state.navigateHistory('previous');
    state.commitTranslation('branch', { translatedText: 'branche' });

    expect(forwardGuard.release).toHaveBeenCalledTimes(1);
    expect(firstGuard.release).not.toHaveBeenCalled();
    state.reset();
    expect(firstGuard.release).toHaveBeenCalledTimes(1);
  });

  it('releases an active guard on reset', () => {
    const guard = vi.fn();
    guard.release = vi.fn();
    state.setActiveSelectionSubmission('window-a', 'source', guard);

    state.reset();

    expect(guard.release).toHaveBeenCalledTimes(1);
  });

  it('keeps the previous active guard available for a blocked-update rollback', () => {
    const previousGuard = vi.fn();
    previousGuard.release = vi.fn();
    const provisionalGuard = vi.fn();
    provisionalGuard.release = vi.fn();
    state.setActiveSelectionSubmission('window-a', 'old', previousGuard);

    state.setActiveSelectionSubmission('window-a', 'new', provisionalGuard);
    expect(previousGuard.release).not.toHaveBeenCalled();
    state.setActiveSelectionSubmission('window-a', 'old', previousGuard);

    expect(state.activeSelectionSubmission.canSubmitSelection).toBe(previousGuard);
    expect(previousGuard.release).not.toHaveBeenCalled();
    expect(provisionalGuard.release).toHaveBeenCalledTimes(1);
    state.reset();
    expect(previousGuard.release).toHaveBeenCalledTimes(1);
    expect(provisionalGuard.release).toHaveBeenCalledTimes(1);
  });

  it('releases dismissed or replaced icon guards but preserves an icon-to-window handoff', () => {
    const dismissedGuard = vi.fn();
    dismissedGuard.release = vi.fn();
    const replacementGuard = vi.fn();
    replacementGuard.release = vi.fn();
    state.setIconClickContext({ canSubmitSelection: dismissedGuard });
    state.setIconClickContext({ canSubmitSelection: replacementGuard });
    expect(dismissedGuard.release).toHaveBeenCalledTimes(1);
    state.clearIconClickContext();
    expect(replacementGuard.release).toHaveBeenCalledTimes(1);

    const transitionGuard = vi.fn();
    transitionGuard.release = vi.fn();
    state.setIconClickContext({ canSubmitSelection: transitionGuard });
    state.clearTranslationHistory();
    state.setActiveSelectionSubmission('window-a', 'source', transitionGuard);
    state.clearIconClickContext();

    expect(transitionGuard.release).not.toHaveBeenCalled();
    state.reset();
    expect(transitionGuard.release).toHaveBeenCalledTimes(1);
  });

  it('restores provider, source, languages and mode when navigating history', () => {
    state.commitTranslation('source', {
      translatedText: 'result', provider: 'chosen', requestedSourceLanguage: 'auto', requestedTargetLanguage: 'fa',
      sourceLanguage: 'fa', providerDetectedSourceLanguage: 'fa', targetLanguage: 'en', mode: 'bilingual',
    });
    state.commitTranslation('later', { translatedText: 'later result', provider: 'other' });
    state.setProvider('another');
    const restored = state.navigateHistory('previous');
    expect(restored).toMatchObject({
      sourceText: 'source', translatedText: 'result', provider: 'chosen',
      requestedSourceLanguage: 'auto', requestedTargetLanguage: 'fa',
      sourceLanguage: 'fa', detectedSourceLanguage: 'fa', providerDetectedSourceLanguage: 'fa', targetLanguage: 'en', mode: 'bilingual',
    });
    expect(state.originalText).toBe('source');
    expect(state.provider).toBe('chosen');
  });
});
