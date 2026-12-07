import ResourceTracker from '@/core/memory/ResourceTracker.js';
import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { ErrorHandler } from '@/shared/error-management/ErrorHandler.js';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';
import { captureSelectionSensitivity, findTextField, getDeepActiveElement, getEventOrigin, isExtensionShadowUiEvent, isSensitiveTextField, isSensitiveTextSelection, isTextFieldIconEligible } from '@/utils/dom/textFieldSelection.js';
import { getTextSelectionWindowRelay } from '@/features/windows/managers/crossframe/TextSelectionWindowRelay.js';
import { IFRAME_CONFIG, POSITION_CONFIG, ConfigUtils } from '../config/TextFieldConfig.js';
import IframePositionCalculator from '../utils/IframePositionCalculator.js';
import { pageEventBus } from '@/core/PageEventBus.js';
import { SELECTION_EVENTS } from '@/features/text-selection/events/SelectionEvents.js';
import { 
  SelectionTranslationMode,
  getActiveSelectionIconOnTextfieldsAsync,
  getExtensionEnabledAsync,
  getTranslateOnTextSelectionAsync
} from '@/shared/config/config.js';
import { settingsManager } from '@/shared/managers/SettingsManager.js';
import '@/features/windows/managers/core/WindowsConfig.js';

const logger = getScopedLogger(LOG_COMPONENTS.TEXT_FIELD_INTERACTION, 'TextFieldDoubleClickHandler');

/**
 * Text Field Double Click Handler
 *
 * Handles double-click events specifically for text fields and editable elements.
 * This handler is optimized for iframe support and provides accurate position calculation
 * across different browsing contexts.
 *
 * Features:
 * - Double-click detection in text fields with 500ms window
 * - Professional editor support (Google Docs, Zoho Writer, etc.)
 * - Cross-origin iframe position calculation with multiple fallback strategies
 * - Integration with WindowsManager for UI display
 * - Smart mouse tracking for accurate positioning
 * - Configurable timeouts and offsets
 *
 * Architecture:
 * - Uses IframePositionCalculator for all position calculations
 * - Leverages centralized configuration from TextFieldConfig.js
 * - Implements ResourceTracker for proper memory management
 * - Supports both same-origin and cross-origin iframes
 */
export class TextFieldDoubleClickHandler extends ResourceTracker {
  constructor(options = {}) {
    super('text-field-double-click-handler');

    this.isActive = false;
    this.featureManager = options.featureManager;

    // Mark this instance as critical to prevent cleanup during memory management
    this.trackResource('text-field-double-click-handler-critical', () => {
      // This is the core text field double click handler - should not be cleaned up
      logger.debug('Critical TextFieldDoubleClickHandler cleanup skipped');
    }, { isCritical: true });

    // Double-click state management
    this.doubleClickProcessing = false;
    this.lastDoubleClickTime = 0;
    this.doubleClickWindow = POSITION_CONFIG.DOUBLE_CLICK_WINDOW;

    // Initialize iframe position calculator
    this.positionCalculator = new IframePositionCalculator({
      logger,
      config: POSITION_CONFIG,
    });

    // Bind methods
    this.handleDoubleClick = this.handleDoubleClick.bind(this);
    this.handleTextInputStart = this.handleTextInputStart.bind(this);
    this.handleTextInput = this.handleTextInput.bind(this);
    this.handleInteractionStart = this.handleInteractionStart.bind(this);

    // Store last clicked element for position estimation
    this.lastClickedElement = null;

    // Initialize typing detection state
    this.typingDetection = {
      isActive: false,
      startTime: 0,
      gracePeriod: 800,
      detectedTextField: null,
      originalSelection: null,
      lastTypingTime: 0,
      timeout: null
    };

    // Track typing listeners for cleanup
    this._typingListeners = new Map(); // iconId -> {textField, handlers}
  }

  async activate() {
    if (this.isActive) {
      logger.debug('TextFieldDoubleClickHandler already active');
      return true;
    }

    try {
      logger.debug('Activating TextFieldDoubleClickHandler');

      // Setup double-click listeners
      this.setupDoubleClickListeners();
      this.addEventListener(document, 'pointerdown', this.handleInteractionStart, { capture: true, critical: true });
      this.addEventListener(document, 'focusin', this.handleInteractionStart, { capture: true, critical: true });

      // Setup typing detection listeners for text replacement scenarios
      this.setupTypingDetectionListeners();

      // Setup postMessage listener for iframe requests
      this.setupPostMessageListener();

      // Setup mouse tracking for iframe position conversion
      this.positionCalculator.setupMouseTracking();

      this.isActive = true;
      logger.info('TextFieldDoubleClickHandler activated successfully');
      return true;

    } catch (error) {
      this._removeInteractionListeners();
      this.cleanup();
      const handler = ErrorHandler.getInstance();
      handler.handle(error, {
        type: ErrorTypes.SERVICE,
        context: 'TextFieldDoubleClickHandler-activate',
        showToast: false
      });
      return false;
    }
  }

  async deactivate() {
    this._removeInteractionListeners();
    if (!this.isActive) {
      logger.debug('TextFieldDoubleClickHandler not active');
      return true;
    }

    try {
      logger.debug('Deactivating TextFieldDoubleClickHandler');

      // Clear any processing flags
      this.doubleClickProcessing = false;
      this.pendingDoubleClickOwner = null;

      // Clean up typing detection
      this.cleanupTypingDetection();

      // Clean up typing listeners
      this._cleanupAllTypingListeners();

      // Manually cleanup postMessage listener
      if (this.postMessageHandler) {
        window.removeEventListener('message', this.postMessageHandler);
        this.postMessageHandler = null;
      }

      // Cleanup position calculator
      this.positionCalculator.cleanup();

      // ResourceTracker handles the remaining event listener cleanup.
      this.cleanup();

      this.isActive = false;
      logger.info('TextFieldDoubleClickHandler deactivated successfully');
      return true;

    } catch (error) {
      logger.error('Error deactivating TextFieldDoubleClickHandler:', error);
      try {
        if (this.postMessageHandler) {
          window.removeEventListener('message', this.postMessageHandler);
          this.postMessageHandler = null;
        }
        this.positionCalculator.cleanup();
        this.cleanup();
        this.isActive = false;
        return true;
      } catch (cleanupError) {
        logger.error('Critical: TextFieldDoubleClickHandler cleanup failed:', cleanupError);
        return false;
      }
    }
  }

  _removeInteractionListeners() {
    document.removeEventListener('pointerdown', this.handleInteractionStart, { capture: true });
    document.removeEventListener('focusin', this.handleInteractionStart, { capture: true });
  }

  setupDoubleClickListeners() {
    try {
      // Use capture phase to catch events before they're prevented
      this.addEventListener(document, 'dblclick', this.handleDoubleClick, {
        capture: true,
        critical: true
      });

      logger.debug('Text field double-click listeners setup complete');

    } catch (error) {
      logger.error('Failed to setup double-click listeners:', error);
    }
  }

  /**
   * Setup typing detection listeners for text replacement scenarios
   */
  setupTypingDetectionListeners() {
    try {
      // Listen for text input events (typing) on text fields
      this.addEventListener(document, 'input', this.handleTextInput, {
        capture: true,
        critical: true
      });

      // Listen for keydown events to detect typing start
      this.addEventListener(document, 'keydown', this.handleTextInputStart, {
        capture: true,
        critical: true
      });

      logger.debug('Text field typing detection listeners setup complete');

    } catch (error) {
      logger.error('Failed to setup typing detection listeners:', error);
    }
  }

  /**
   * Clean up typing detection
   */
  cleanupTypingDetection() {
    if (this.typingDetection.timeout) {
      clearTimeout(this.typingDetection.timeout);
      this.typingDetection.timeout = null;
    }

    this.typingDetection.isActive = false;
    this.typingDetection.detectedTextField = null;
    this.typingDetection.originalSelection = null;

    logger.debug('Text field typing detection cleaned up');
  }

  setupPostMessageListener() {
    try {
      // Listen for postMessage from iframes
      this.postMessageHandler = (event) => {
        const messageType = event.data?.type;

        // Only handle messages from same origin or trusted origins
        if (messageType === IFRAME_CONFIG.MESSAGE_TYPES.SHOW_TRANSLATION_ICON) {
          logger.info('TextFieldDoubleClickHandler: Received showTranslationIcon message from iframe', {
            frameId: event.data.frameId,
            text: event.data.text?.substring(0, 30) + '...',
            origin: event.origin
          });

          // Process the iframe request using our own showTranslationUI
          this.showTranslationUI(event.data.text, event.data.position);
        }

        // Handle iframe position calculation requests (only in main document)
        if (messageType === IFRAME_CONFIG.MESSAGE_TYPES.CALCULATE_IFRAME_POSITION && window === window.top) {
          this.positionCalculator.handleIframePositionRequest(event);
        }

        // Handle position calculation responses (only in iframes)
        if (messageType === IFRAME_CONFIG.MESSAGE_TYPES.IFRAME_POSITION_CALCULATED && window !== window.top) {
          this.positionCalculator.handlePositionCalculationResponse(event);
        }
      };

      window.addEventListener('message', this.postMessageHandler);
      this.trackResource('postMessageHandler', () => {
        window.removeEventListener('message', this.postMessageHandler);
      });

      logger.debug('TextFieldDoubleClickHandler: PostMessage listener setup complete');

    } catch (error) {
      logger.error('Failed to setup postMessage listener:', error);
    }
  }

  
  /**
   * Handle double-click events on text fields
   */
  async handleDoubleClick(event) {
    logger.info('TextFieldDoubleClickHandler: Double-click event received');

    if (!this.isActive) {
      logger.info('TextFieldDoubleClickHandler: Handler is not active');
      return;
    }
    const target = getEventOrigin(event);
    if (isExtensionShadowUiEvent(event, target)) return;
    const actualTextField = findTextField(target);
    if (!isTextFieldIconEligible(target)) return;
    const isTextField = !!actualTextField;
    const fieldWasConnected = !!actualTextField?.isConnected;
    const coordinates = { clientX: event.clientX, clientY: event.clientY };

    logger.debug('Double-click detected', {
      target: target?.tagName,
      timestamp: Date.now(),
      isTextField: isTextField,
      targetInfo: {
        tagName: target?.tagName,
        contentEditable: target?.contentEditable,
        parentTagName: target?.parentElement?.tagName,
        parentContentEditable: target?.parentElement?.contentEditable
      }
    });

    // Only handle text fields and editable elements
    if (!actualTextField) {
      logger.debug('Double-click ignored - not a text field');
      return;
    }

    const owner = {
      selection: this.captureFieldSelection(actualTextField)
    };
    this.pendingDoubleClickOwner = owner;
    this.doubleClickProcessing = false;

    // Check if text field icons are enabled
    if (!(await this.isTextFieldIconsEnabled())) {
      if (this.pendingDoubleClickOwner === owner) this.pendingDoubleClickOwner = null;
      logger.debug('Double-click ignored - text field icons disabled');
      return;
    }
    if (!this.isDoubleClickOwnerValid(owner, actualTextField, fieldWasConnected)) {
      if (this.pendingDoubleClickOwner === owner) this.pendingDoubleClickOwner = null;
      return;
    }

    // NEW: Prevent creating new icons during active typing
    if (window.translateItTextFieldTypingActive) {
      this.pendingDoubleClickOwner = null;
      logger.debug('Double-click ignored - user is actively typing in text field');
      return;
    }

    // Mark processing start
    this.lastDoubleClickTime = Date.now();
    this.doubleClickProcessing = true;

    // Process the double-click with delay for text selection
    setTimeout(async () => {
      try {
        await this.processTextFieldDoubleClick(actualTextField, target, coordinates, fieldWasConnected, owner);
      } catch (error) {
        logger.error('Error processing text field double-click:', error);
      } finally {
        if (this.pendingDoubleClickOwner === owner) {
          this.doubleClickProcessing = false;
          this.pendingDoubleClickOwner = null;
        }
      }
    }, 150); // Give time for text selection to occur
  }

  handleInteractionStart(event) {
    if (isExtensionShadowUiEvent(event, getEventOrigin(event))) return;
    this.pendingDoubleClickOwner = null;
    this.doubleClickProcessing = false;
  }

  isDoubleClickOwnerValid(owner, textField, fieldWasConnected) {
    if (!this.isActive || this.pendingDoubleClickOwner !== owner ||
        (fieldWasConnected && !textField.isConnected) ||
        !isTextFieldIconEligible(textField)) return false;

    const activeElement = getDeepActiveElement();
    const selection = window.getSelection();
    if (isSensitiveTextSelection(selection, textField)) return false;
    if (textField.tagName === 'INPUT' || textField.tagName === 'TEXTAREA') {
      if (activeElement !== textField) return false;
      const { start, end, text } = owner.selection || {};
      if (start !== null && start !== undefined &&
          (textField.selectionStart !== start || textField.selectionEnd !== end ||
           textField.value.slice(start, end) !== text)) return false;
      if (!this.isSelectionOwnedByField(selection, textField)) return false;
    } else {
      const focusedField = findTextField(activeElement);
      // A nested editable can share an editing host, but not across a non-editable boundary.
      let field = textField;
      while (field && field !== focusedField) field = findTextField(field.parentElement);
      if (!field) return false;
      const snapshot = owner.selection;
      if (snapshot && selection && (selection.anchorNode !== snapshot.anchorNode ||
          selection.anchorOffset !== snapshot.anchorOffset || selection.focusNode !== snapshot.focusNode ||
          selection.focusOffset !== snapshot.focusOffset || selection.toString() !== snapshot.text)) return false;
      if (!this.isSelectionOwnedByField(selection, textField)) return false;
    }
    return true;
  }

  captureFieldSelection(textField) {
    if (isSensitiveTextField(textField)) return null;
    if (textField.tagName === 'INPUT' || textField.tagName === 'TEXTAREA') {
      const { selectionStart: start, selectionEnd: end, value } = textField;
      return start !== null && end !== null && start !== end
        ? { start, end, text: value.slice(start, end) }
        : null;
    }
    const selection = window.getSelection();
    if (isSensitiveTextSelection(selection, textField)) return null;
    return selection?.anchorNode && selection.toString().trim()
      ? {
          anchorNode: selection.anchorNode,
          anchorOffset: selection.anchorOffset,
          focusNode: selection.focusNode,
          focusOffset: selection.focusOffset,
          text: selection.toString()
        }
      : null;
  }

  isSelectionOwnedByField(selection, textField) {
    if (!selection || selection.isCollapsed === true || !selection.toString().trim()) return true;
    const isNative = textField.tagName === 'INPUT' || textField.tagName === 'TEXTAREA';
    const withinField = (node) => {
      for (let current = node; current; current = current.parentNode || current.host) {
        if (current === textField) return true;
      }
      return false;
    };

    try {
      const range = selection.rangeCount ? selection.getRangeAt?.(0) : null;
      const start = range?.startContainer ?? selection.anchorNode;
      const end = range?.endContainer ?? selection.focusNode;
      if (!start && !end && isNative) return true;

      const shadowRoots = [];
      for (let root = textField.getRootNode(); root.host; root = root.host.getRootNode()) shadowRoots.push(root);
      const composedRanges = shadowRoots.length ? selection.getComposedRanges?.({ shadowRoots }) : null;
      if (composedRanges?.length) {
        return composedRanges.every(({ startContainer, endContainer }) =>
          withinField(startContainer) && withinField(endContainer));
      }
      if (withinField(start) && withinField(end)) return true;
      if (!shadowRoots.length) return false;
      // Without composed ranges, only native offsets can confirm an opaque host selection.
      const isFieldBoundary = (node) => withinField(node) || shadowRoots.some(root => root.host === node);
      return isNative && isFieldBoundary(start) && isFieldBoundary(end);
    } catch {
      return isNative;
    }
  }

  /**
   * Handle text input start (keydown) - detect typing intent
   */
  handleTextInputStart(event) {
    const key = event?.key;
    if (!this.isActive || !key || ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock'].includes(key)) return;

    const target = getEventOrigin(event);
    if (isExtensionShadowUiEvent(event, target)) return;
    const field = findTextField(target);
    if (isSensitiveTextField(field)) {
      this._clearFieldTypingState();
      return;
    }
    if (!this.pendingDoubleClickOwner && !this.doubleClickProcessing) return;

    const wasProcessing = this.doubleClickProcessing;
    this.pendingDoubleClickOwner = null;
    this.doubleClickProcessing = false;

    // Preserve the existing typing grace period while invalidating any old selection owner.
    if (wasProcessing && this.isTextField(target) &&
        (key.length === 1 || key === 'Backspace' || key === 'Delete')) {
      const timeSinceDoubleClick = Date.now() - this.lastDoubleClickTime;

      logger.debug('Text input start detected in text field after double-click', {
        target: target.tagName,
        key,
        timeSinceDoubleClick
      });

      // Ignore key presses too soon after double-click (likely incidental).
      if (timeSinceDoubleClick < 100) return;

      this._startTypingGracePeriod(target);
      logger.debug('Cancelled double-click processing due to typing start');
    }
  }

  /**
   * Handle text input events - detect ongoing typing
   */
  handleTextInput(event) {
    if (!this.isActive) return;
    const target = getEventOrigin(event);
    if (isExtensionShadowUiEvent(event, target)) return;

    // Check if this is a text field with active typing detection
    const field = findTextField(target);
    if (isSensitiveTextField(field)) {
      this._clearFieldTypingState();
      return;
    }
    if (this.isTextField(target) && this.typingDetection.isActive) {
      this.typingDetection.lastTypingTime = Date.now();

      logger.debug('Ongoing typing detected in text field', {
        target: target.tagName,
        timeSinceGraceStart: Date.now() - this.typingDetection.startTime
      });

      // Set global flag to prevent translation UI interference
      window.translateItTextFieldTypingActive = true;
      window.translateItTextFieldTypingElement = target;
      window.translateItTextFieldTypingTimestamp = this.typingDetection.startTime;

      // Extend the typing detection period
      this._extendTypingDetection();
    }
  }

  /**
   * Start typing grace period to allow text replacement
   */
  _startTypingGracePeriod(textField) {
    if (isSensitiveTextField(textField)) {
      this._clearFieldTypingState();
      return;
    }
    // Clean up any existing typing detection
    this.cleanupTypingDetection();

    // Get current selection for reference
    const selection = window.getSelection();
    if (isSensitiveTextSelection(selection, textField)) {
      this._clearFieldTypingState();
      return;
    }
    const selectedText = selection ? selection.toString().trim() : '';

    this.typingDetection = {
      isActive: true,
      startTime: Date.now(),
      gracePeriod: 800,
      detectedTextField: textField,
      originalSelection: selectedText,
      lastTypingTime: Date.now(),
      timeout: setTimeout(() => {
        this._endTypingGracePeriod();
      }, this.typingDetection.gracePeriod)
    };

    // Set global flags for cross-component communication
    window.translateItTextFieldTypingActive = true;
    window.translateItTextFieldTypingElement = textField;
    window.translateItTextFieldTypingStartTime = this.typingDetection.startTime;
    window.translateItTextFieldTypingTimestamp = this.typingDetection.startTime;

    logger.debug('Text field typing grace period started', {
      textField: textField.tagName,
      originalSelection: selectedText.substring(0, 30),
      gracePeriod: this.typingDetection.gracePeriod
    });
  }

  _clearFieldTypingState() {
    this.pendingDoubleClickOwner = null;
    this.doubleClickProcessing = false;
    this.cleanupTypingDetection();
    window.translateItTextFieldTypingActive = false;
    window.translateItTextFieldTypingElement = null;
    window.translateItTextFieldTypingStartTime = null;
    window.translateItTextFieldTypingTimestamp = null;
  }

  /**
   * Extend typing detection period
   */
  _extendTypingDetection() {
    // Clear existing timeout
    if (this.typingDetection.timeout) {
      clearTimeout(this.typingDetection.timeout);
    }

    // Extend the grace period
    const extendedGracePeriod = 1200; // Longer period for ongoing typing
    this.typingDetection.timeout = setTimeout(() => {
      this._endTypingGracePeriod();
    }, extendedGracePeriod);

    logger.debug('Text field typing detection extended', {
      extendedGracePeriod,
      timeActive: Date.now() - this.typingDetection.startTime
    });
  }

  /**
   * End typing grace period
   */
  _endTypingGracePeriod() {
    logger.debug('Text field typing grace period ended', {
      duration: Date.now() - this.typingDetection.startTime,
      textField: this.typingDetection.detectedTextField?.tagName
    });

    // Notify global coordinator to clear state
    pageEventBus.emit(SELECTION_EVENTS.GLOBAL_SELECTION_CLEAR, {
      reason: 'text_field_typing_end'
    });

    // Clean up typing detection
    this.cleanupTypingDetection();

    // Clear global flags
    window.translateItTextFieldTypingActive = false;
    window.translateItTextFieldTypingElement = null;
    window.translateItTextFieldTypingStartTime = null;
    window.translateItTextFieldTypingTimestamp = null;

    // Also clear double-click processing flag if it's still active
    if (this.doubleClickProcessing) {
      this.doubleClickProcessing = false;
      logger.debug('Cleared double-click processing flag after typing period');
    }
  }

  /**
   * Check if the target is a text field or editable element
   */
  isTextField(element) {
    return !!findTextField(element);
  }

  /**
   * Process text field double-click
   */
  async processTextFieldDoubleClick(actualTextField, target, coordinates, fieldWasConnected, owner) {
    logger.info('TextFieldDoubleClickHandler: Processing text field double-click');

    try {
      if (!this.isDoubleClickOwnerValid(owner, actualTextField, fieldWasConnected)) return;
      owner.selection ??= this.captureFieldSelection(actualTextField);
      const isSourceSensitive = captureSelectionSensitivity(window.getSelection(), actualTextField);
      if (isSourceSensitive?.()) return;

      this.lastClickedElement = target;

      // Get selected text
      const selectedText = await this.getSelectedTextFromField(actualTextField);

      if (isSourceSensitive?.() ||
          !this.isDoubleClickOwnerValid(owner, actualTextField, fieldWasConnected)) return;
      if (!selectedText || !selectedText.trim()) {
        logger.debug('No text selected in text field');
        return;
      }

      // NEW: Additional check - don't create icon if typing has already started
      if (window.translateItTextFieldTypingActive) {
        logger.debug('Double-click processing cancelled - typing already active');
        return;
      }

      logger.debug('Processing text field selection', {
        textLength: selectedText.length,
        clickedElement: target?.tagName,
        actualTextField: actualTextField.tagName
      });

      // Calculate position using the actual text field element
      const position = this.calculateTextFieldPosition(coordinates, actualTextField);

      if (!position) {
        logger.warn('Could not calculate position for text field');
        return;
      }

      // Show translation UI
      if (!this.isDoubleClickOwnerValid(owner, actualTextField, fieldWasConnected)) return;
      await this.showTranslationUI(selectedText, position, actualTextField, isSourceSensitive);
    } catch (error) {
      logger.error('Error processing text field double-click:', error);
    }
  }

  /**
   * Get selected text from text field
   */
  async getSelectedTextFromField(element) {
    try {
      if (isSensitiveTextField(element)) return null;
      // For regular input/textarea elements
      if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
        const start = element.selectionStart;
        const end = element.selectionEnd;
        if (start !== end && start !== null && end !== null) {
          return element.value.substring(start, end);
        }
        return null;
      }

      // For contenteditable and professional editors
      const selection = window.getSelection();
      if (isSensitiveTextSelection(selection, element)) return null;
      const selectedText = selection?.toString().trim();
      if (selectedText) return selectedText;

      // Fallback: use site-specific detection
      return await this.detectTextUsingSiteHandler(element);

    } catch (error) {
      logger.debug('Error getting selected text from field:', error);
      return null;
    }
  }

  /**
   * Detect text using site-specific handlers (simplified version)
   */
  async detectTextUsingSiteHandler() {
    try {
      const hostname = window.location.hostname;

      // Google Docs specific
      if (hostname.includes('docs.google.com')) {
        // Simple fallback for Google Docs
        const selection = window.getSelection();
        return selection ? selection.toString().trim() : null;
      }

      // Other professional editors - use standard selection
      const selection = window.getSelection();
      return selection ? selection.toString().trim() : null;

    } catch (error) {
      logger.debug('Site handler detection failed:', error);
      return null;
    }
  }

  /**
   * Calculate position for text field translation UI
   *
   * Aligns with the canonical iframe coordinate contract (see SelectionManager):
   * - Top frame: viewport + top-page scroll → document-relative, _isViewportRelative: false.
   * - iframe: viewport-relative (NO iframe scroll added), _isViewportRelative: true.
   * For iframe producers, EventCoordinator adds iframe.getBoundingClientRect().left/top,
   * so the position lands correctly in the top frame's viewport.
   *
   * @param {Event} event - Double-click event containing client coordinates
   * @param {Element|null} actualTextField - The actual text field element (may differ from event.target)
   * @returns {Object|null} Position object with x, y coordinates or null if calculation fails
   */
  calculateTextFieldPosition(event, actualTextField = null) {
    try {
      // Use actual text field element if provided, otherwise use event target
      const element = actualTextField || event.target;

      let baseX, baseY;
      let isFromMouseEvent = false;

      // Priority 1: Use double-click mouse position (most accurate for text fields)
      if (event.clientX && event.clientY) {
        baseX = event.clientX;
        baseY = event.clientY;
        isFromMouseEvent = true;
      } else {
        // Priority 2: Fallback to element-based position
        const rect = element.getBoundingClientRect();
        baseX = rect.left + rect.width / 2;
        baseY = rect.bottom;
        isFromMouseEvent = false;
      }

      // Convert viewport coordinates according to the canonical contract:
      // Top frame converts to document-relative (viewport + top-page scroll);
      // iframe stays viewport-relative because the main frame adds the iframe offset.
      const isTopFrame = window === window.top;
      const adjustedX = isTopFrame ? baseX + window.scrollX : baseX;
      const adjustedY = isTopFrame ? baseY + window.scrollY : baseY;

      // Calculate position with icon offset
      const iconSize = 32; // Same as WindowsConfig
      const iconOffset = 10; // Small offset below cursor/element

      let finalX, finalY;

      if (isFromMouseEvent) {
        // Center icon horizontally on cursor, place slightly below cursor
        finalX = adjustedX - (iconSize / 2);
        finalY = adjustedY + iconOffset;
      } else {
        // Center icon on element bottom edge
        finalX = adjustedX - (iconSize / 2);
        finalY = adjustedY + iconOffset;
      }

      const position = {
        x: finalX,
        y: finalY,
        isFromMouseEvent,
        strategy: isTopFrame ? 'document-relative-with-scroll' : 'viewport-relative',
        isInIframe: !isTopFrame,
        // Canonical flag consumed by usePositioning; must be false in top frame
        // (document-relative) and true in iframes (viewport-relative).
        _isViewportRelative: !isTopFrame
      };

      logger.debug('Calculated text field position', {
        element: element.tagName,
        baseCoords: { x: baseX, y: baseY },
        scrollOffset: { x: window.scrollX, y: window.scrollY },
        isTopFrame,
        calculatedPosition: position,
        isInIframe: !isTopFrame,
        documentSize: {
          width: document.documentElement.scrollWidth,
          height: document.documentElement.scrollHeight
        }
      });

      return position;

    } catch (error) {
      logger.error('Error calculating text field position:', error);
      return null;
    }
  }

  
  /**
   * Check if text field icons are enabled in settings
   */
  async isTextFieldIconsEnabled() {
    try {
      const activeSelectionIconEnabled = await getActiveSelectionIconOnTextfieldsAsync();
      const extensionEnabled = await getExtensionEnabledAsync();
      const translateOnTextSelection = await getTranslateOnTextSelectionAsync();

      // Only enable if all parent settings are also enabled
      return activeSelectionIconEnabled && extensionEnabled && translateOnTextSelection;
    } catch (error) {
      logger.warn('Error checking text field icons setting:', error);
      return false; // Default to disabled if can't check
    }
  }

  /**
   * Show translation UI using the same pattern as TextSelection system
   */
  async showTranslationUI(selectedText, position, actualTextField = null,
    isSourceSensitive = captureSelectionSensitivity(null, actualTextField)) {
    if (isSourceSensitive?.()) return;
    const canSubmitSelection = isSourceSensitive ? () => !isSourceSensitive() : undefined;
    // 1. Emit global selection event (Coordinator Pattern)
    // This allows FAB or other modules to react to text field selections
    const selectionTranslationMode = settingsManager.get('selectionTranslationMode', SelectionTranslationMode.ON_CLICK);
    pageEventBus.emit(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, {
      text: selectedText,
      position: position,
      mode: selectionTranslationMode,
      options: {
        ctrlPressed: true, // Always treat as pressed for double-click in text fields
        shiftPressed: false,
        isTextField: true,
        ...(canSubmitSelection ? { canSubmitSelection } : {})
      },
      context: {
        isTextField: true,
        isIframe: window !== window.top
      }
    });

    // Only handle cross-frame relaying if we are in an iframe
    // because the local PageEventBus won't reach the main frame's WindowsManager.
    if (window !== window.top) {
      this.requestWindowCreationInMainFrame(selectedText, position, actualTextField, canSubmitSelection);
    }
  }

  /**
   * Request window creation in main frame
   */
  requestWindowCreationInMainFrame(selectedText, position, actualTextField = null,
    canSubmitSelection = actualTextField ? () => !isSensitiveTextField(actualTextField) : undefined) {
    if (isSensitiveTextField(actualTextField)) return;
    try {
      const message = {
        type: IFRAME_CONFIG.MESSAGE_TYPES.TEXT_SELECTION_WINDOW_REQUEST,
        frameId: ConfigUtils.generateFrameId(),
        selectedText: selectedText,
        position: position,
        timestamp: Date.now(),
        // Include text field info for typing detection
        textFieldInfo: actualTextField ? {
          tagName: actualTextField.tagName,
          id: actualTextField.id,
          className: actualTextField.className
        } : null
      };

      if (window.parent !== window &&
          getTextSelectionWindowRelay().postSelectionRequest(message, canSubmitSelection)) {
        logger.info('Text field translation window request sent to parent frame', {
          frameId: message.frameId,
          textLength: selectedText.length
        });
      }
    } catch (error) {
      logger.error('Failed to request window creation in main frame:', error);
    }
  }

  /**
   * Setup direct typing listener for text field icons
   */
  _setupTypingListenerForIcon(textField, iconId) {
    if (!textField || !iconId) return;

    // Create handler for first typing detection
    const handleFirstTyping = (event) => {
      if (event.target === textField) {
        this._dismissIconForTyping(iconId);
        this._cleanupTypingListener(iconId);
      }
    };

    // Store listener info for cleanup
    this._typingListeners.set(iconId, {
      textField: textField,
      handlers: [handleFirstTyping]
    });

    textField.addEventListener('input', handleFirstTyping);
    textField.addEventListener('keydown', handleFirstTyping);
  }

  /**
   * Dismiss icon when user starts typing
   */
  _dismissIconForTyping(iconId) {
    logger.debug('Dismissing text field icon due to typing', { iconId });
    
    // Notify global coordinator to clear selection state (Coordinator Pattern)
    // This will trigger dismissal in WindowsManager and state clear in FAB
    pageEventBus.emit(SELECTION_EVENTS.GLOBAL_SELECTION_CLEAR, {
      reason: 'text_field_typing',
      iconId
    });
  }

  /**
   * Clean up typing listener for a specific icon
   */
  _cleanupTypingListener(iconId) {
    const listenerInfo = this._typingListeners.get(iconId);
    if (listenerInfo) {
      const { textField, handlers } = listenerInfo;

      // Remove all handlers from the text field
      handlers.forEach(handler => {
        textField.removeEventListener('input', handler);
        textField.removeEventListener('keydown', handler);
      });

      // Remove from tracking
      this._typingListeners.delete(iconId);

      logger.debug('Cleaned up typing listener', { iconId });
    }
  }

  /**
   * Clean up all typing listeners
   */
  _cleanupAllTypingListeners() {
    for (const iconId of this._typingListeners.keys()) {
      this._cleanupTypingListener(iconId);
    }
    logger.debug('All typing listeners cleaned up');
  }

  // Public API methods
  getStatus() {
    return {
      handlerActive: this.isActive,
      doubleClickProcessing: this.doubleClickProcessing,
      lastDoubleClickTime: this.lastDoubleClickTime,
      timeSinceLastDoubleClick: this.lastDoubleClickTime ? Date.now() - this.lastDoubleClickTime : null,
      typingDetection: {
        isActive: this.typingDetection.isActive,
        startTime: this.typingDetection.startTime,
        gracePeriod: this.typingDetection.gracePeriod,
        timeSinceStart: this.typingDetection.isActive ? Date.now() - this.typingDetection.startTime : null,
        detectedTextField: this.typingDetection.detectedTextField?.tagName || null,
        originalSelection: this.typingDetection.originalSelection?.substring(0, 50) || null
      }
    };
  }

  /**
   * Check if typing detection is currently active
   */
  isTypingDetectionActive() {
    return this.typingDetection.isActive &&
           Date.now() - this.typingDetection.startTime < this.typingDetection.gracePeriod;
  }

  /**
   * Check if a specific element is the current typing target
   */
  isTypingTarget(element) {
    return this.typingDetection.isActive &&
           this.typingDetection.detectedTextField === element;
  }
}

export default TextFieldDoubleClickHandler;
