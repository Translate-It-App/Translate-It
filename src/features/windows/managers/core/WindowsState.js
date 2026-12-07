// src/managers/content/windows/core/WindowsState.js

import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';

/**
 * Manages state for WindowsManager
 */
export class WindowsState {
  constructor(frameId) {
  this.logger = getScopedLogger(LOG_COMPONENTS.WINDOWS, 'WindowsState');
    this.frameId = frameId;
    this.isTopFrame = window === window.top;
    this.reset();
  }

  reset() {
    const submissions = [
      ...(this.translationHistory || []).map(({ canSubmitSelection }) => canSubmitSelection),
      this.activeSelectionSubmission?.canSubmitSelection,
      this.iconClickContext?.canSubmitSelection,
      ...(this._pendingSelectionSubmissions || []),
    ];
    this._pendingSelectionSubmissions = new Set();
    this.translationHistory = [];
    this.activeSelectionSubmission = null;
    this.iconClickContext = null;
    this._releaseUnownedSelectionSubmissions(submissions);
    // Visibility states
    this.isVisible = false;
    this.isIconMode = false;
    this.pendingTranslationWindow = false;
    this.isPinned = false;
    this.dockMode = 'none'; // 'none', 'left', 'right'

    // Translation states
    this.isTranslationCancelled = false;
    this.originalText = null;

    // Drag states
    this.isDragging = false;
    this.dragOffset = { x: 0, y: 0 };

    // Cross-frame states
    this.isInIframe = window !== window.top;
    this._relayRequested = false;
    this._broadcastEnabled = false;
    this._relayEnabled = false;

    // Context states
    this.iconClickContext = null;
    this.requestingFrameId = null;
    this.mainDocumentWindowId = null;
    this.activeWindowId = null;
    this.initialLoadingWindowId = null;
    this.isProcessing = false;
    this.provider = null;
    this.windowLanguagePair = null;
    this.translationHistory = [];
    this.historyIndex = -1;
    this.activeSelectionSubmission = null;
    this.translationGeneration = (this.translationGeneration || 0) + 1;

    // Click tracking
    this._lastClickWasInsideWindow = false;

    this.logger.debug('WindowsState reset', { frameId: this.frameId });
  }

  // Visibility management
  setVisible(visible) {
    const wasVisible = this.isVisible;
    this.isVisible = visible;
    if (wasVisible !== visible) {
      this.logger.debug('Visibility changed', { from: wasVisible, to: visible });
    }
  }

  setIconMode(iconMode) {
    const wasIconMode = this.isIconMode;
    this.isIconMode = iconMode;
    if (wasIconMode !== iconMode) {
      this.logger.debug('Icon mode changed', { from: wasIconMode, to: iconMode });
    }
  }

  setPendingTranslationWindow(pending) {
    this.pendingTranslationWindow = pending;
    this.logger.debug('Pending translation window', { pending });
  }

  setPinned(pinned) {
    this.isPinned = pinned;
    this.logger.debug('Window pinned state changed', { pinned });
  }

  setDockMode(mode) {
    this.dockMode = mode;
    this.logger.debug('Window dock mode changed', { mode });
  }

  // Translation management
  setOriginalText(text) {
    this.originalText = text;
  }
  
  setProvider(provider) {
    this.provider = provider;
  }

  setWindowLanguagePair(pair) {
    this.windowLanguagePair = pair ? {
      sourceLanguage: pair.sourceLanguage || 'auto',
      targetLanguage: pair.targetLanguage || 'fa',
    } : null;
  }

  clearTranslationHistory() {
    const submissions = [
      ...this.translationHistory.map(({ canSubmitSelection }) => canSubmitSelection),
      this.activeSelectionSubmission?.canSubmitSelection,
      ...this._pendingSelectionSubmissions,
    ];
    this.translationHistory = [];
    this.historyIndex = -1;
    this.provider = null;
    this.activeSelectionSubmission = null;
    this._pendingSelectionSubmissions.clear();
    this._releaseUnownedSelectionSubmissions(submissions);
  }

  setActiveSelectionSubmission(windowId, text, canSubmitSelection) {
    const previous = this.activeSelectionSubmission?.canSubmitSelection;
    this._pendingSelectionSubmissions ||= new Set();
    const restoringPrevious = typeof canSubmitSelection === 'function' &&
      this._pendingSelectionSubmissions.delete(canSubmitSelection);
    this.activeSelectionSubmission =
      typeof canSubmitSelection === 'function' ? { windowId, text, canSubmitSelection } : null;
    if (restoringPrevious) {
      this._releaseUnownedSelectionSubmissions([previous]);
    } else if (typeof canSubmitSelection === 'function') {
      if (previous) this._pendingSelectionSubmissions.add(previous);
    } else {
      this._releaseUnownedSelectionSubmissions([previous]);
    }
  }

  _releaseUnownedSelectionSubmissions(submissions) {
    const retained = new Set([
      ...(this.translationHistory || []).map(({ canSubmitSelection }) => canSubmitSelection),
      this.activeSelectionSubmission?.canSubmitSelection,
      this.iconClickContext?.canSubmitSelection,
      ...(this._pendingSelectionSubmissions || []),
    ]);
    new Set(submissions).forEach((submission) => {
      if (!retained.has(submission)) submission?.release?.();
    });
  }

  commitTranslation(sourceText, result, metadata = {}) {
    const previousActiveSubmission = this.activeSelectionSubmission?.canSubmitSelection;
    const pendingSubmissions = [...(this._pendingSelectionSubmissions || [])];
    this._pendingSelectionSubmissions?.clear();
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      sourceText,
      translatedText: result.translatedText,
      provider: result.provider || null,
      sourceLanguage: result.sourceLanguage || 'auto',
      requestedSourceLanguage: result.requestedSourceLanguage || metadata.requestedSourceLanguage || 'auto',
      requestedTargetLanguage: result.requestedTargetLanguage || metadata.targetLanguage || result.targetLanguage || 'auto',
      detectedSourceLanguage: result.providerDetectedSourceLanguage || result.sourceLanguage || null,
      providerDetectedSourceLanguage: result.providerDetectedSourceLanguage || null,
      targetLanguage: result.targetLanguage || 'auto',
      mode: result.mode || metadata.mode || null,
      canSubmitSelection: metadata.canSubmitSelection || null,
    };
    const current = this.translationHistory[this.historyIndex];
    if (current && ['sourceText', 'translatedText', 'provider', 'sourceLanguage', 'requestedSourceLanguage', 'requestedTargetLanguage', 'detectedSourceLanguage', 'providerDetectedSourceLanguage', 'targetLanguage', 'mode']
      .every(key => current[key] === entry[key])) {
      const previous = current.canSubmitSelection;
      current.canSubmitSelection = entry.canSubmitSelection;
      this._releaseUnownedSelectionSubmissions([previous, previousActiveSubmission, ...pendingSubmissions]);
      return current;
    }
    const prunedSubmissions = this.translationHistory
      .slice(this.historyIndex + 1)
      .map(({ canSubmitSelection }) => canSubmitSelection);
    this.translationHistory = this.translationHistory.slice(0, this.historyIndex + 1);
    this.translationHistory.push(entry);
    this.historyIndex = this.translationHistory.length - 1;
    this.originalText = sourceText;
    this.provider = entry.provider;
    this._releaseUnownedSelectionSubmissions([
      ...prunedSubmissions,
      previousActiveSubmission,
      ...pendingSubmissions,
    ]);
    return entry;
  }

  navigateHistory(direction) {
    const next = this.historyIndex + (direction === 'previous' ? -1 : 1);
    if (next < 0 || next >= this.translationHistory.length) return null;
    this.historyIndex = next;
    const entry = this.translationHistory[next];
    this.originalText = entry.sourceText;
    this.provider = entry.provider;
    return entry;
  }

  setTranslationCancelled(cancelled) {
    this.isTranslationCancelled = cancelled;
    if (cancelled) {
      this.logger.debug('Translation cancelled');
    }
  }

  // Drag management
  startDragging(dragOffset) {
    this.isDragging = true;
    this.dragOffset = { ...dragOffset };
    this.logger.debug('Started dragging', { dragOffset });
  }

  stopDragging() {
    this.isDragging = false;
    this.dragOffset = { x: 0, y: 0 };
    this.logger.debug('Stopped dragging');
  }

  // Context management
  setIconClickContext(context) {
    const previous = this.iconClickContext?.canSubmitSelection;
    this.iconClickContext = context;
    this._releaseUnownedSelectionSubmissions([previous]);
  }

  clearIconClickContext() {
    const previous = this.iconClickContext?.canSubmitSelection;
    this.iconClickContext = null;
    this._releaseUnownedSelectionSubmissions([previous]);
  }

  setRequestingFrameId(frameId) {
    this.requestingFrameId = frameId;
  }

  setActiveWindowId(id) {
    this.activeWindowId = id;
    this.logger.debug('Active window ID set', { id });
  }

  setInitialLoadingWindow(id) {
    this.initialLoadingWindowId = id;
  }

  clearInitialLoadingWindow(id) {
    if (this.initialLoadingWindowId !== id) return false;
    this.initialLoadingWindowId = null;
    return true;
  }

  isInitialLoadingWindow(id = this.activeWindowId) {
    return id != null && this.initialLoadingWindowId === id;
  }

  setProcessing(isProcessing) {
    this.isProcessing = isProcessing;
    this.logger.debug('Processing state changed', { isProcessing });
  }

  // Cross-frame state management
  setBroadcastEnabled(enabled) {
    this._broadcastEnabled = enabled;
  }

  setRelayEnabled(enabled) {
    this._relayEnabled = enabled;
  }

  setRelayRequested(requested) {
    this._relayRequested = requested;
  }

  // Getters for read-only access
  get canShowWindow() {
    return !this.isTranslationCancelled && !this.pendingTranslationWindow;
  }

  get hasActiveElements() {
    return this.isVisible || this.isIconMode;
  }

  get shouldPreventDismissal() {
    return this.pendingTranslationWindow;
  }

  // State validation
  validateState() {
    const issues = [];
    
    if (this.isVisible && this.isIconMode) {
      issues.push('Cannot be both visible and in icon mode');
    }
    
    if (this.isDragging && !this.isVisible) {
      issues.push('Cannot be dragging when not visible');
    }
    
    if (this.pendingTranslationWindow && !this.originalText) {
      issues.push('Pending translation without original text');
    }
    
    if (issues.length > 0) {
      this.logger.warn('State validation issues found', { issues, state: this.getSnapshot() });
    }
    
    return issues.length === 0;
  }

  // Debug helpers
  getSnapshot() {
    return {
      frameId: this.frameId,
      isVisible: this.isVisible,
      isIconMode: this.isIconMode,
      pendingTranslationWindow: this.pendingTranslationWindow,
      isTranslationCancelled: this.isTranslationCancelled,
      hasOriginalText: !!this.originalText,
      isDragging: this.isDragging,
      isTopFrame: this.isTopFrame,
      hasIconClickContext: !!this.iconClickContext,
      _broadcastEnabled: this._broadcastEnabled,
      _relayEnabled: this._relayEnabled,
      _relayRequested: this._relayRequested
    };
  }

  logCurrentState(context = '') {
    this.logger.debug(`Current state${context ? ` (${context})` : ''}`, this.getSnapshot());
  }
}
