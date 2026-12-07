import { getScopedLogger } from "@/shared/logging/logger.js";
import { LOG_COMPONENTS } from "@/shared/logging/logConstants.js";
import { WindowsConfig } from "../core/WindowsConfig.js";
import { WindowsManagerEvents } from "@/core/PageEventBus.js";
import settingsManager from "@/shared/managers/SettingsManager.js";
import {
  SelectionTranslationMode,
  TranslationMode,
} from "@/shared/config/config.js";
import ExtensionContextManager from "@/core/extensionContext.js";
import { deviceDetector } from "@/utils/browser/compatibility.js";
import ExclusionChecker from "@/features/exclusion/core/ExclusionChecker.js";
import { MOBILE_CONSTANTS } from "@/shared/constants/mobile.js";
import { getSelectionWindowErrorPresentation } from "./SelectionWindowErrorPresenter.js";

const ON_CLICK_DISPLAY_DELAY = 100;

/**
 * Handles UI display logic for translation windows and icons
 */
export class DisplayManager {
  constructor(facade, dependencies) {
    this.facade = facade;
    this.logger = getScopedLogger(LOG_COMPONENTS.WINDOWS, "DisplayManager");

    // Inject dependencies from facade
    this.state = dependencies.state;
    this.crossFrameManager = dependencies.crossFrameManager;
    this.translationHandler = dependencies.translationHandler;
    this.errorHandler = dependencies.errorHandler;
    this.clickManager = dependencies.clickManager;
    this.themeManager = dependencies.themeManager;
    this._outsideClickActivationTimer = null;
    this._pendingOnClickDisplay = null;
    this._pendingOnClickSelection = null;
    this._showRequestVersion = 0;
    this._latestShowRequestTimestamp = 0;
  }

  _clearOutsideClickActivationTimer() {
    if (this._outsideClickActivationTimer === null) return;

    clearTimeout(this._outsideClickActivationTimer);
    this._outsideClickActivationTimer = null;
  }

  _scheduleOutsideClickActivation() {
    this._clearOutsideClickActivationTimer();
    this._outsideClickActivationTimer = setTimeout(() => {
      this._outsideClickActivationTimer = null;

      if (
        this.state.hasActiveElements &&
        !this.state.pendingTranslationWindow
      ) {
        this.clickManager.addOutsideClickListener();

        if (this.crossFrameManager && this.crossFrameManager.isTopFrame) {
          this.crossFrameManager.messageRouter._broadcastToAllIframes({
            type: "translateit-activate-click-listeners",
            frameId: this.crossFrameManager.frameId,
            timestamp: Date.now(),
          });
        }
      }
    }, WindowsConfig.TIMEOUTS.OUTSIDE_CLICK_DELAY);
  }

  cleanup() {
    this._clearOutsideClickActivationTimer();
    this.invalidatePendingShows();
  }

  invalidatePendingShows(beforeTimestamp) {
    if (beforeTimestamp !== undefined &&
        (!Number.isFinite(beforeTimestamp) || beforeTimestamp < 0 || beforeTimestamp > Date.now() ||
         this._latestShowRequestTimestamp > beforeTimestamp)) {
      return { valid: false, cancelledPendingDisplay: false, requestVersion: this._showRequestVersion, canRestore: false };
    }

    this._showRequestVersion += 1;
    const cancelledPendingDisplay = this._pendingOnClickDisplay !== null;
    this._cancelPendingOnClickDisplay();
    const isUiVisible = this.state.isVisible || this.state.isIconMode;
    return {
      valid: true,
      cancelledPendingDisplay,
      requestVersion: this._showRequestVersion,
      canRestore: cancelledPendingDisplay && !isUiVisible,
    };
  }

  isCurrentShowRequest(requestVersion) {
    return requestVersion === this._showRequestVersion;
  }

  _releaseUnownedSelectionSubmission(guard) {
    if (guard && this._pendingOnClickSelection?.guard === guard) return;
    if (guard) this.state._releaseUnownedSelectionSubmissions?.([guard]);
  }

  _cancelPendingOnClickDisplay(preserveGuard = null) {
    if (this._pendingOnClickDisplay !== null) {
      clearTimeout(this._pendingOnClickDisplay);
      this._pendingOnClickDisplay = null;
    }
    const pending = this._pendingOnClickSelection;
    this._pendingOnClickSelection = null;
    if (pending?.guard && pending.guard !== preserveGuard) {
      this._releaseUnownedSelectionSubmission(pending.guard);
    }
  }

  /**
   * Determine if we should use Mobile UI based on device detection and user preference
   */
  shouldUseMobileUI() {
    const mode = settingsManager.get(
      "MOBILE_UI_MODE",
      MOBILE_CONSTANTS.UI_MODE.AUTO,
    );
    if (mode === MOBILE_CONSTANTS.UI_MODE.MOBILE) return true;
    if (mode === MOBILE_CONSTANTS.UI_MODE.DESKTOP) return false;
    return deviceDetector.shouldEnableMobileUI();
  }

  /**
   * Show translation window or icon for selected text
   */
  async show(selectedText, position, options = {}, toolbarPosition = null) {
    const restore = options.pendingDisplayRestore;
    const isRecovery = restore !== undefined;
    if (isRecovery && (!restore || restore.canRestore !== true ||
        !Number.isInteger(restore.requestVersion) || restore.requestVersion !== this._showRequestVersion ||
        !Number.isInteger(restore.selectionInteractionId) ||
        restore.selectionInteractionId !== options.selectionInteractionId ||
        this.state.isVisible || this.state.isIconMode)) return;

    this._latestShowRequestTimestamp = Date.now();
    const requestVersion = ++this._showRequestVersion;
    this._cancelPendingOnClickDisplay(options.canSubmitSelection);
    if (!ExtensionContextManager.isValidSync()) {
      this.logger.debug("Extension context invalid, aborting show()");
      if (options.immediate === true || options.mode === TranslationMode.ScreenCapture) {
        ExtensionContextManager.handleContextError(
          new Error("Extension context invalidated"),
          "windows-selection-display",
          { notifyUser: true },
        );
      }
      return;
    }

    const hasFragmentPosition = Number.isFinite(toolbarPosition?.x) &&
      Number.isFinite(toolbarPosition?.y);
    if (!selectedText || (!position && !(position === null && hasFragmentPosition))) {
      this.logger.debug("Aborting show(): Missing text or position");
      return;
    }

    if (this.state.isProcessing) {
      return;
    }

    this.logger.info("DisplayManager.show() called", {
      text: selectedText ? selectedText.substring(0, 30) + "..." : "null",
      position,
      options,
    });

    // 1. Check for structural permissions
    const exclusionChecker = ExclusionChecker.getInstance();
    const isAllowed = await exclusionChecker.isFeatureAllowed("windowsManager");
    if (requestVersion !== this._showRequestVersion) return;
    if (isRecovery && (this.state.isVisible || this.state.isIconMode)) return;
    if (!isAllowed) {
      this.logger.debug("WindowsManager not allowed: Permission check failed");
      return;
    }

    const isExplicitAction =
      options.immediate === true ||
      options.mode === TranslationMode.ScreenCapture;

    const selectionTranslationMode =
      options.immediate || isExplicitAction ?
        SelectionTranslationMode.IMMEDIATE
      : settingsManager.get(
          "selectionTranslationMode",
          SelectionTranslationMode.ON_CLICK,
        );

    // Fragment-only geometry can place the icon, but cannot anchor a window.
    if (!position && (selectionTranslationMode !== SelectionTranslationMode.ON_CLICK || options.immediate)) {
      this.logger.debug("Aborting show(): Fragment position is only valid for on-click icons");
      return;
    }

    // 2. Check for interaction conditions
    if (
      selectionTranslationMode === SelectionTranslationMode.IMMEDIATE &&
      !options.immediate &&
      !isExplicitAction
    ) {
      const requireCtrl = settingsManager.get(
        "REQUIRE_CTRL_FOR_TEXT_SELECTION",
        false,
      );
      if (requireCtrl && options.ctrlPressed !== true) {
        this.logger.debug("Ctrl requirement not met for immediate translation");
        return;
      }
    }

    if (this._shouldSkipShow(selectedText, options)) {
      this.logger.debug("Skipping show() - same text already visible");
      return;
    }

    // Mobile specific
    if (this.shouldUseMobileUI()) {
      if (selectionTranslationMode === SelectionTranslationMode.IMMEDIATE) {
        this.logger.info(
          "Mobile + Immediate mode: showing mobile sheet immediately",
        );
        await this._showMobileSheet(selectedText, options);
        return;
      }

      if (selectionTranslationMode === SelectionTranslationMode.ON_FAB_CLICK) {
        this.logger.info("Mobile + onFabClick mode: preparing data for FAB");
        this.state.setOriginalText(selectedText);
        this.clickManager.addOutsideClickListener();
      }
    }

    const isTextSelectionEnabled = settingsManager.get(
      "TRANSLATE_ON_TEXT_SELECTION",
      true,
    );
    const isOnClickMode =
      selectionTranslationMode === SelectionTranslationMode.ON_CLICK;
    const isOnFabClickMode =
      selectionTranslationMode === SelectionTranslationMode.ON_FAB_CLICK;

    if (!isTextSelectionEnabled && !isExplicitAction) {
      this.logger.debug(
        "TRANSLATE_ON_TEXT_SELECTION is disabled, preserving for external modules",
      );
      this.state.setOriginalText(selectedText);
      await this.facade.dismiss(false, true, requestVersion);
      return;
    }

    const preserveSelection =
      this.facade._isIconToWindowTransition ||
      isOnClickMode ||
      isOnFabClickMode;

    // Support for updating existing window if pinned or docked
    if (
      this.state.isVisible &&
      !this.state.isIconMode &&
      (this.state.isPinned || this.state.dockMode !== "none")
    ) {
      if (!position) return;
      this.logger.info("Updating existing pinned/docked window");

      if (
        this.translationHandler &&
        typeof this.translationHandler.cancelAllTranslations === "function"
      ) {
        this.translationHandler.cancelAllTranslations();
      }
      this.state.setTranslationCancelled(false);

      await this._updateExistingWindow(selectedText, options);
      return;
    }

    const isKnownNonClickInteraction = [
      "regular-drag",
      "shift-click",
      "keyboard-selection",
      "post-drag-selection",
    ].includes(options.displayInteraction);
    if (isOnClickMode && !isKnownNonClickInteraction) {
      const pendingSelection = {
        guard: options.canSubmitSelection,
      };
      this._pendingOnClickSelection = pendingSelection;
      this._pendingOnClickDisplay = setTimeout(() => {
        this._pendingOnClickDisplay = null;
        this._commitShow(selectedText, position, options, toolbarPosition, selectionTranslationMode, preserveSelection, requestVersion)
          .catch((error) => this.logger.error("Delayed display commit failed", error))
          .finally(() => {
            if (this._pendingOnClickSelection === pendingSelection) {
              this._pendingOnClickSelection = null;
            }
            this._releaseUnownedSelectionSubmission(pendingSelection.guard);
          });
      }, ON_CLICK_DISPLAY_DELAY);
      return;
    }

    await this._commitShow(selectedText, position, options, toolbarPosition, selectionTranslationMode, preserveSelection, requestVersion);
  }

  async _commitShow(selectedText, position, options, toolbarPosition, selectionTranslationMode, preserveSelection, requestVersion) {
    if (requestVersion !== this._showRequestVersion) return;
    if (options.canSubmitSelection) {
      let canSubmit = false;
      try {
        canSubmit = await options.canSubmitSelection();
      } catch {
        canSubmit = false;
      }
      if (requestVersion !== this._showRequestVersion || !canSubmit) return;
    }
    if (!position && (selectionTranslationMode !== SelectionTranslationMode.ON_CLICK ||
        !Number.isFinite(toolbarPosition?.x) || !Number.isFinite(toolbarPosition?.y))) return;
    const continuationToken = options.selectionContinuationToken;
    const continuesVisibleIcon = !!(
      continuationToken && this.state.isIconMode && this.state.activeIconId && this.state.selectionContinuationToken &&
      continuationToken.originFrameId === this.state.selectionContinuationToken.originFrameId &&
      continuationToken.sequence === this.state.selectionContinuationToken.sequence
    );

    if (!this.facade._isIconToWindowTransition) {
      this.state.setProvider(null);
    }

    if (!continuesVisibleIcon) {
      await this.facade.dismiss(false, preserveSelection, requestVersion);
      if (requestVersion !== this._showRequestVersion) return;
    }
    this.facade._isIconToWindowTransition = false;

    if (!selectedText) return;

    this.state.setProcessing(true);

    try {
      if (
        selectionTranslationMode === SelectionTranslationMode.ON_FAB_CLICK &&
        !options.immediate
      ) {
        this.logger.info("onFabClick mode: selection handled by external UI");
        this.state.setOriginalText(selectedText);
        this.facade._addDismissListener();
      } else if (selectionTranslationMode === SelectionTranslationMode.ON_CLICK) {
        await this._showIcon(
          selectedText,
          continuesVisibleIcon ? null : toolbarPosition || position,
          position,
          continuationToken,
          options.canSubmitSelection,
        );
      } else {
        await this._showWindow(selectedText, position, options);
      }
    } finally {
      this.state.setProcessing(false);
    }
  }

  /**
   * Update existing visible window with new translation
   */
  async _updateExistingWindow(selectedText, options = {}) {
    if (!selectedText) return;

    const windowId = this.state.activeWindowId;
    if (!windowId) {
      this.logger.warn("Cannot update existing window: activeWindowId is null");
      return;
    }

    const isInitialLoadingWindow = this.state.isInitialLoadingWindow?.(windowId) === true;
    const previousOriginalText = this.state.originalText;
    const previousSelectionSubmission = this.state.activeSelectionSubmission;
    const previousProvider = this.state.provider;
    const previousLanguagePair = this.state.windowLanguagePair;
    const previousHistoryEntry = this.state.translationHistory?.[this.state.historyIndex];
    const previousCommittedEntry = previousHistoryEntry?.sourceText === previousOriginalText
      ? previousHistoryEntry
      : null;
    this.state.setActiveSelectionSubmission?.(
      windowId,
      selectedText,
      options.canSubmitSelection,
    );

    this.logger.info("Updating existing window with new text", {
      windowId,
      textLength: selectedText.length,
    });

    this.state.setOriginalText(selectedText);
    const requestedSourceLanguage = options.sourceLanguage || "auto";
    const requestedTargetLanguage = options.targetLanguage || settingsManager.get("TARGET_LANGUAGE", "fa");
    this.state.setWindowLanguagePair?.({
      sourceLanguage: requestedSourceLanguage,
      targetLanguage: requestedTargetLanguage,
    });
    this.state.setProcessing(true);

    WindowsManagerEvents.updateWindow(windowId, {
      isLoading: true,
      isError: false,
      initialTranslatedText: "",
      sourceLanguage: requestedSourceLanguage,
      requestedSourceLanguage,
      targetLanguage: requestedTargetLanguage,
      requestedTargetLanguage,
      detectedSourceLanguage: null,
      providerDetectedSourceLanguage: null,
      selectedText,
    });

    try {
      const translationResult = await this.facade._startTranslationProcess(
        selectedText,
        windowId,
        options,
      );

      if (translationResult?.sourceBlocked &&
          (!this.facade._isCurrentTranslation ||
           this.facade._isCurrentTranslation(translationResult._requestId))) {
        this.state.setOriginalText(previousOriginalText);
        this.state.setActiveSelectionSubmission?.(
          previousSelectionSubmission?.windowId,
          previousSelectionSubmission?.text,
          previousSelectionSubmission?.canSubmitSelection,
        );
        this.state.setProvider(previousProvider);
        this.state.setWindowLanguagePair?.(previousLanguagePair);
        if (!previousCommittedEntry) {
          await this.facade.dismiss(false, false, null, true);
          return;
        }
        WindowsManagerEvents.updateWindow(windowId, {
          isLoading: false,
          isStreaming: false,
          ...(previousOriginalText ? { selectedText: previousOriginalText } : {}),
          initialTranslatedText: previousCommittedEntry.translatedText,
          sourceLanguage: previousCommittedEntry.sourceLanguage,
          requestedSourceLanguage: previousCommittedEntry.requestedSourceLanguage,
          detectedSourceLanguage: previousCommittedEntry.detectedSourceLanguage,
          providerDetectedSourceLanguage: previousCommittedEntry.providerDetectedSourceLanguage,
          targetLanguage: previousCommittedEntry.targetLanguage,
          requestedTargetLanguage: previousCommittedEntry.requestedTargetLanguage || previousCommittedEntry.targetLanguage,
          provider: previousCommittedEntry.provider,
          mode: previousCommittedEntry.mode,
          ...this.facade._historyUpdate(previousCommittedEntry),
        });
        return;
      }
      if (!translationResult || this.state.isTranslationCancelled || (this.facade._isCurrentTranslation && !this.facade._isCurrentTranslation(translationResult._requestId))) {
        this.logger.info("Existing window translation cancelled or null");
        return;
      }

      WindowsManagerEvents.updateWindow(windowId, {
        ...(isInitialLoadingWindow ? { initialSize: "normal" } : {}),
        isLoading: false,
        isStreaming: false,
        isError: false,
        initialTranslatedText: translationResult.translatedText,
        sourceLanguage: translationResult.sourceLanguage || "auto",
        requestedSourceLanguage: translationResult.requestedSourceLanguage || "auto",
        detectedSourceLanguage: translationResult.providerDetectedSourceLanguage || translationResult.sourceLanguage,
        providerDetectedSourceLanguage: translationResult.providerDetectedSourceLanguage || null,
        targetLanguage: translationResult.targetLanguage,
        requestedTargetLanguage: translationResult.requestedTargetLanguage || translationResult.targetLanguage,
        provider: translationResult.provider,
        mode: translationResult.mode,
        ...this.facade._historyUpdate(this.state.translationHistory[this.state.historyIndex]),
      });
      if (isInitialLoadingWindow) this.state.clearInitialLoadingWindow?.(windowId);

      this.state.setProvider(translationResult.provider);
    } catch (error) {
      if (this.state.isTranslationCancelled) {
        this.logger.debug("Ignoring error in cancelled translation");
        return;
      }
      if (this.facade._isCurrentTranslation && !this.facade._isCurrentTranslation(error._requestId)) return;
      if (ExtensionContextManager.isContextError(error)) {
        ExtensionContextManager.handleContextError(error, "windows-translation", { notifyUser: true });
      }

      this.logger.debug(
        "Update existing window translation failed:",
        error.message,
      );

      const presentation = await getSelectionWindowErrorPresentation(
        error,
        "windows-translation",
        this.errorHandler,
      );
      if (!presentation || (this.facade._isCurrentTranslation && !this.facade._isCurrentTranslation(error._requestId))) return;

      const { errorInfo } = presentation;
      const fallbackProvider = this.translationHandler.getEffectiveProvider(
        selectedText,
        { provider: this.state.provider },
      );

      WindowsManagerEvents.updateWindow(windowId, {
        ...(isInitialLoadingWindow ? { initialSize: "normal" } : {}),
        isLoading: false,
        isStreaming: false,
        isError: true,
        errorType: errorInfo.type,
        canRetry: errorInfo.canRetry,
        needsSettings: errorInfo.needsSettings,
        initialTranslatedText: errorInfo.message,
        provider: fallbackProvider,
        sourceLanguage: requestedSourceLanguage,
        requestedSourceLanguage,
        targetLanguage: requestedTargetLanguage,
        requestedTargetLanguage,
        detectedSourceLanguage: null,
        providerDetectedSourceLanguage: null,
      });
      if (isInitialLoadingWindow) this.state.clearInitialLoadingWindow?.(windowId);
    } finally {
      this.state.setProcessing(false);
    }
  }

  /**
   * Show mobile-specific bottom sheet
   */
  async _showMobileSheet(selectedText, options = {}) {
    if (!selectedText) return;

    this.logger.info("Creating mobile translation sheet", {
      textLength: selectedText.length,
      options,
    });

    this.state.setOriginalText(selectedText);
    this.state.setTranslationCancelled(false);
    this.state.setVisible(true);

    WindowsManagerEvents.showMobileSheet({
      text: selectedText,
      view: MOBILE_CONSTANTS.VIEWS.SELECTION,
      state: MOBILE_CONSTANTS.SHEET_STATE.PEEK,
      isLoading: true,
      mode: options.mode || null,
    });

    try {
      const translationResult = await this.facade._startTranslationProcess(
        selectedText,
        null,
        options,
      );

      if (translationResult?.sourceBlocked &&
          (!this.facade._isCurrentTranslation ||
            this.facade._isCurrentTranslation(translationResult._requestId))) {
        WindowsManagerEvents.showMobileSheet({ isOpen: false, resetSelectionData: true });
        this.state.setVisible(false);
        return;
      }
      if (!translationResult || (this.facade._isCurrentTranslation && !this.facade._isCurrentTranslation(translationResult._requestId))) {
        this.logger.info("Mobile translation cancelled");
        return;
      }

      WindowsManagerEvents.showMobileSheet({
        text: selectedText,
        translation: translationResult.translatedText,
        sourceLanguage: translationResult.sourceLanguage || "auto",
        requestedSourceLanguage: translationResult.requestedSourceLanguage || "auto",
        targetLanguage: translationResult.targetLanguage,
        requestedTargetLanguage: translationResult.requestedTargetLanguage || translationResult.targetLanguage,
        isLoading: false,
        mode: options.mode || null,
      });
    } catch (error) {
      if (this.facade._isCurrentTranslation && !this.facade._isCurrentTranslation(error._requestId)) return;
      if (ExtensionContextManager.isContextError(error)) {
        ExtensionContextManager.handleContextError(error, "mobile-translation", { notifyUser: true });
      }
      this.logger.info(
        "Mobile translation failed (handled via UI):",
        error.message,
      );

      const presentation = await getSelectionWindowErrorPresentation(
        error,
        "mobile-translation",
        this.errorHandler,
      );
      if (!presentation || (this.facade._isCurrentTranslation && !this.facade._isCurrentTranslation(error._requestId))) return;

      const { errorInfo } = presentation;

      WindowsManagerEvents.showMobileSheet({
        text: selectedText,
        isLoading: false,
        isStreaming: false,
        isError: true,
        error: errorInfo.message,
        mode: options.mode || null,
      });
    }
  }

  /**
   * Check if we should skip showing (duplicate text)
   */
  _shouldSkipShow(selectedText, options = {}) {
    if (!selectedText) return true;

    const isAlreadyVisible = this.state.isVisible || this.state.isIconMode;

    if (isAlreadyVisible && this.state.originalText === selectedText &&
        !Number.isInteger(options.selectionInteractionId)) {
      return true;
    }

    const now = Date.now();
    const dismissGracePeriod = 500;

    if (
      this.facade._lastDismissedText === selectedText &&
      now - this.facade._lastDismissTime < dismissGracePeriod
    ) {
      this.logger.debug("Skipping show() - text was dismissed very recently");
      return true;
    }

    return false;
  }

  /**
   * Show translate icon
   */
  async _showIcon(selectedText, position, selectionPosition = position, selectionContinuationToken = null, canSubmitSelection = null) {
    if (!ExtensionContextManager.isValidSync()) {
      this.logger.debug("Extension context invalid, cannot create icon");
      return;
    }

    const sameContinuation = this.state.isIconMode === true && this.state.activeIconId &&
      selectionContinuationToken && this.state.selectionContinuationToken &&
      selectionContinuationToken.originFrameId === this.state.selectionContinuationToken.originFrameId &&
      selectionContinuationToken.sequence === this.state.selectionContinuationToken.sequence;
    if (!position && !sameContinuation) {
      this.logger.debug("Aborting _showIcon(): Missing position");
      return;
    }

    this.logger.debug("Creating translation icon", {
      textLength: selectedText.length,
      position: position ? {
        x: Math.round(position.x || 0),
        y: Math.round(position.y || 0),
      } : null,
    });

    const iconId = sameContinuation && this.state.activeIconId
      ? this.state.activeIconId
      : `translation-icon-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const positionToUse = position ? position.finalPosition || position : null;

    this.state.setIconMode(true);
    this.state.setOriginalText(selectedText);

    WindowsManagerEvents.showIcon({
      id: iconId,
      text: selectedText,
      ...(positionToUse ? { position: positionToUse } : {}),
      selectionPosition,
      ...(selectionContinuationToken ? { selectionContinuationToken } : {}),
      frameId: this.crossFrameManager.frameId,
    });

    this.state.activeIconId = iconId;
    this.state.selectionContinuationToken = selectionContinuationToken || null;

    this.state.setIconClickContext({
      text: selectedText,
      position: selectionPosition,
      iconId,
      ...(canSubmitSelection ? { canSubmitSelection } : {}),
    });

    this._clearOutsideClickActivationTimer();
    if (!this.facade._isIconToWindowTransition) {
      this._scheduleOutsideClickActivation();
    }

    this.logger.info("Translation icon created successfully", { iconId });
  }

  /**
   * Show translation window with two-phase loading
   */
  async _showWindow(selectedText, position, options = {}) {
    if (!ExtensionContextManager.isValidSync()) {
      this.logger.debug("Cannot show window: invalid context or empty text");
      if (options.notifyContextInvalidation === true) {
        ExtensionContextManager.handleContextError(
          new Error("Extension context invalidated"),
          "windows-icon-click",
          { notifyUser: true },
        );
      }
      return;
    }
    if (!selectedText) {
      this.logger.debug("Cannot show window: invalid context or empty text");
      return;
    }

    this.logger.info("Creating translation window", {
      textLength: selectedText.length,
      position,
      context: this.crossFrameManager.isTopFrame ? "main-frame" : "iframe",
      options,
    });

    const windowId = `translation-window-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

    this.state.clearTranslationHistory();
    this.state.setActiveSelectionSubmission?.(
      windowId,
      selectedText,
      options.canSubmitSelection,
    );
    const requestedSourceLanguage = options.sourceLanguage || "auto";
    const requestedTargetLanguage = options.targetLanguage || settingsManager.get("TARGET_LANGUAGE", "fa");
    this.state.setWindowLanguagePair?.({
      sourceLanguage: requestedSourceLanguage,
      targetLanguage: requestedTargetLanguage,
    });
    this.state.setInitialLoadingWindow?.(windowId);

    WindowsManagerEvents.showWindow({
      id: windowId,
      selectedText,
      position,
      mode: "window",
      initialSize: "small",
      isLoading: true,
      sourceLanguage: requestedSourceLanguage,
      requestedSourceLanguage,
      targetLanguage: requestedTargetLanguage,
      requestedTargetLanguage,
      detectedSourceLanguage: null,
      providerDetectedSourceLanguage: null,
      frameId: this.crossFrameManager.frameId,
      historyIndex: this.state.historyIndex,
      historyLength: this.state.translationHistory?.length || 0,
    });

    this.state.setActiveWindowId(windowId);
    this.state.setOriginalText(selectedText);
    this.state.setTranslationCancelled(false);
    this.state.setVisible(true);

    if (!this.facade._isIconToWindowTransition) {
      this.state.setIconMode(false);
    }

    this._clearOutsideClickActivationTimer();
    this._scheduleOutsideClickActivation();

    this.logger.info("Translation window created successfully", { windowId });

    try {
      const translationResult = await this.facade._startTranslationProcess(
        selectedText,
        windowId,
        options,
      );

      if (translationResult?.sourceBlocked && this.state.activeWindowId === windowId &&
          (!this.facade._isCurrentTranslation ||
            this.facade._isCurrentTranslation(translationResult._requestId))) {
        this.state.clearInitialLoadingWindow?.(windowId);
        this.state.setVisible(false);
        this.state.setActiveWindowId(null);
        this.state.setActiveSelectionSubmission?.(windowId, selectedText, null);
        WindowsManagerEvents.dismissWindow(windowId);
        return;
      }
      if (!translationResult || (this.facade._isCurrentTranslation && !this.facade._isCurrentTranslation(translationResult._requestId))) {
        this.logger.info("Translation cancelled by user");
        return;
      }

      WindowsManagerEvents.updateWindow(windowId, {
        initialSize: "normal",
        isLoading: false,
        isStreaming: false,
        initialTranslatedText: translationResult.translatedText,
        sourceLanguage: translationResult.sourceLanguage || "auto",
        requestedSourceLanguage: translationResult.requestedSourceLanguage || "auto",
        detectedSourceLanguage: translationResult.providerDetectedSourceLanguage || translationResult.sourceLanguage,
        providerDetectedSourceLanguage: translationResult.providerDetectedSourceLanguage || null,
        targetLanguage: translationResult.targetLanguage,
        requestedTargetLanguage: translationResult.requestedTargetLanguage || translationResult.targetLanguage,
        provider: translationResult.provider,
        mode: translationResult.mode,
        ...this.facade._historyUpdate(this.state.translationHistory[this.state.historyIndex]),
      });
      this.state.clearInitialLoadingWindow?.(windowId);

      this.state.setProvider(translationResult.provider);
      this.logger.info("Window updated with translation result", { windowId });
    } catch (error) {
      if (this.facade._isCurrentTranslation && !this.facade._isCurrentTranslation(error._requestId)) return;
      if (ExtensionContextManager.isContextError(error)) {
        ExtensionContextManager.handleContextError(error, "windows-translation", { notifyUser: true });
      }
      this.logger.debug("Translation process failed:", error.message);

      const presentation = await getSelectionWindowErrorPresentation(
        error,
        "windows-translation",
        this.errorHandler,
      );
      if (!presentation || (this.facade._isCurrentTranslation && !this.facade._isCurrentTranslation(error._requestId))) return;

      const { errorInfo } = presentation;
      const fallbackProvider = this.translationHandler.getEffectiveProvider(
        selectedText,
        { provider: this.state.provider },
      );

      WindowsManagerEvents.updateWindow(windowId, {
        initialSize: "normal",
        isLoading: false,
        isStreaming: false,
        isError: true,
        errorType: errorInfo.type,
        canRetry: errorInfo.canRetry,
        needsSettings: errorInfo.needsSettings,
        initialTranslatedText: errorInfo.message,
        provider: fallbackProvider,
        sourceLanguage: requestedSourceLanguage,
        requestedSourceLanguage,
        targetLanguage: requestedTargetLanguage,
        requestedTargetLanguage,
        detectedSourceLanguage: null,
        providerDetectedSourceLanguage: null,
      });
      this.state.clearInitialLoadingWindow?.(windowId);
    }
  }

  /**
   * Create translation window - legacy/helper version
   */
  async _createTranslationWindow(selectedText, position) {
    try {
      this.state.setOriginalText(selectedText);
      this.state.setTranslationCancelled(false);
      this.state.setIconMode(false);
      this.state.setVisible(true);

      const windowId = `translation-window-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      this.state.setActiveWindowId(windowId);

      const theme = await this.themeManager.getCurrentTheme();

      WindowsManagerEvents.showWindow({
        id: windowId,
        selectedText: selectedText,
        initialTranslatedText: "",
        position: position,
        theme: theme,
        isLoading: true,
      });

      const result = await this.translationHandler.performTranslation(
        selectedText,
        { windowId },
      );
      if (this.state.isTranslationCancelled) return;

      this.state.setProvider(result.provider);

      WindowsManagerEvents.showWindow({
        id: windowId,
        selectedText: selectedText,
        initialTranslatedText: result.translatedText,
        position: position,
        theme: theme,
        isLoading: false,
        targetLanguage: result.targetLanguage || "auto",
        requestedTargetLanguage: result.requestedTargetLanguage || result.targetLanguage || "auto",
        provider: result.provider,
      });
    } catch (error) {
      if (
        this.state.isTranslationCancelled ||
        error.message === "Translation cancelled"
      ) {
        return;
      }
      await this._handleTranslationError(error, selectedText, position);
    }
  }

  /**
   * Handle translation error
   */
  async _handleTranslationError(error, selectedText, position) {
    const presentation = await getSelectionWindowErrorPresentation(
      error,
      "windows-manager-translate",
      this.errorHandler,
    );
    if (!presentation) return;

    const { displayError, errorInfo, canonicalType } = presentation;
    this.logger.info(
      `Translation error - Type: ${errorInfo.type}, Message: ${errorInfo.message}`,
    );

    const windowId = `translation-window-error-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    this.state.setActiveWindowId(windowId);

    const theme = (await this.themeManager.currentTheme) || "light";
    const fallbackProvider = this.translationHandler.getEffectiveProvider(
      selectedText,
      { provider: this.state.provider },
    );

    WindowsManagerEvents.showWindow({
      id: windowId,
      selectedText: selectedText,
      initialTranslatedText: errorInfo.message,
      position: position,
      theme: theme,
      isLoading: false,
      isStreaming: false,
      isError: true,
      errorType: errorInfo.type,
      canRetry: errorInfo.canRetry,
      needsSettings: errorInfo.needsSettings,
      provider: fallbackProvider,
    });

    await this.errorHandler.handle(displayError, {
      type: canonicalType || errorInfo.type,
      context: "windows-manager-translate",
      isSilent: true,
      showInUI: false,
    });
  }
}
