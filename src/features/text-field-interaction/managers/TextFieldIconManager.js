/**
 * TextFieldIconManager - Manages text field icon creation and lifecycle
 * Manages visual icons that appear near focused text fields for quick translation access
 */

import { getScopedLogger } from "@/shared/logging/logger.js";
import { LOG_COMPONENTS } from "@/shared/logging/logConstants.js";
import { utilsFactory } from '@/utils/UtilsFactory.js';
import { state } from "@/shared/config/config.js";
import { pageEventBus } from '@/core/PageEventBus.js';
import { ExtensionContextManager } from "@/core/extensionContext.js";
import ResourceTracker from '@/core/memory/ResourceTracker.js';
import { PositionCalculator } from '../utils/PositionCalculator.js';
import { ElementAttachment } from '../utils/ElementAttachment.js';
import { textFieldIconConfig } from '../config/positioning.js';
import { ExclusionChecker } from '@/features/exclusion/core/ExclusionChecker.js';
import { captureFieldTranslationSource } from '../utils/framework/framework-compat/fieldSourceSnapshot.js';
import { getDeepActiveElement, findTextField, isTextFieldIconEligible } from '@/utils/dom/textFieldSelection.js';


import ElementDetectionService from '@/shared/services/ElementDetectionService.js';
import { settingsManager } from '@/shared/managers/SettingsManager.js';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';
import { isCancellationError } from '@/shared/error-management/ErrorMatcher.js';
import { getFieldTranslationErrorPresentation } from '../utils/FieldTranslationErrorPresenter.js';
import { isFieldTranslationRequestError } from '@/handlers/smart-translation/translationErrorOwnership.js';

// Singleton instance for TextFieldIconManager
let textFieldIconManagerInstance = null;

export class TextFieldIconManager extends ResourceTracker {
  constructor(options = {}) {
    super('text-field-icon-manager')

    // Initialize logger first
    this.logger = getScopedLogger(LOG_COMPONENTS.TEXT_FIELD_INTERACTION, 'TextFieldIconManager');

    // Enforce singleton pattern
    if (textFieldIconManagerInstance) {
      this.logger.debug('TextFieldIconManager singleton already exists, returning existing instance');
      return textFieldIconManagerInstance;
    }

    this.notifier = options.notifier;
    this.strategies = options.strategies;
    this.initialized = false;
    this.loggedInit = false; // Flag to prevent duplicate logging
    this._settingsListenersSetup = false; // Flag to prevent duplicate listeners

    // Mark this instance as critical to prevent cleanup during memory management
    this.trackResource('text-field-icon-manager-critical', () => {
      // This is the core text field icon manager - should not be cleaned up
      this.logger.debug('Critical TextFieldIconManager cleanup skipped');
    }, { isCritical: true });

    // Track active icons and their attachments
    this.activeIcons = new Map();
    this.iconAttachments = new Map();
    this.cleanupTimeouts = new Map();
    this._operationSequence = 0;
    this._pendingOperations = new Map();
    this._iconUIMounts = new Map();

    // Element detection service
    this.elementDetection = ElementDetectionService;

    // Only log once during first initialization
    if (!this.loggedInit) {
      this.logger.init('TextFieldIconManager initialized');
      this.loggedInit = true;
    }

    // Store singleton instance
    textFieldIconManagerInstance = this;
    this.logger.debug('TextFieldIconManager singleton created');

    // Register click listener IMMEDIATELY in constructor as well
    this.addEventListener(pageEventBus, 'text-field-icon-clicked', (detail) => {
      this.logger.info('Received text-field-icon-clicked event via pageEventBus:', detail);
      this.executeTranslationFromEvent(detail);
    });
    this.addEventListener(pageEventBus, 'text-field-icon-focus-changed', (detail) => {
      this.handleIconFocusChange(detail);
    });
  }

  /**
   * Internal helper to execute translation from an event detail
   */
  executeTranslationFromEvent(detail) {
    if (!detail || !detail.id) return;

    // Find the element associated with this icon ID
    const iconData = Array.from(this.activeIcons.values()).find(icon => icon.id === detail.id);
    if (iconData && this._isFieldCurrentlyEligible(iconData.targetElement)) {
      this.logger.debug('Triggering translation for element:', iconData.targetElement.tagName);

      this.executeTranslation(iconData);
    }
  }

  async executeTranslation(iconData) {
    try {
      const element = iconData?.targetElement;
      if (!this._isFieldCurrentlyEligible(element)) return;

      const { translateFieldViaSmartHandler } = await import('@/handlers/smartTranslationIntegration.js');

      if (!await this.isEditableElement(element) || !this._isFieldCurrentlyEligible(element)) return;

      // Request-time selection defines the source; no selection preserves full-field behavior.
      const snapshot = captureFieldTranslationSource(element);
      if (snapshot.sensitive) return;

      await translateFieldViaSmartHandler({
        text: snapshot.text,
        target: element,
        selectionRange: snapshot.selectionRange,
        sourceSnapshot: snapshot.sourceSnapshot,
      });
      
      this.cleanupElement(element);
    } catch (error) {
      this.logger.error('Failed to execute translation:', error);

      const isSilentFailure = isCancellationError(error)
        || error?.type === ErrorTypes.CONTEXT
        || error?.type === ErrorTypes.EXTENSION_CONTEXT_INVALIDATED
        || ExtensionContextManager.isContextError(error);

      if (isSilentFailure) return;
      
      const { ErrorHandler } = await import('@/shared/error-management/ErrorHandler.js');
      const errorHandler = ErrorHandler.getInstance();
      if (isFieldTranslationRequestError(error)) {
        const presentation = await getFieldTranslationErrorPresentation(error);
        if (!presentation) return;

        errorHandler.handle(presentation.displayError, {
          context: 'text-field-icon-execution',
          showToast: true,
          type: presentation.canonicalType || presentation.displayError.type,
        }).catch(() => {});
        return;
      }

      errorHandler.handle(error, {
        context: 'text-field-icon-execution',
        showToast: true
      }).catch(() => {});
    }
  }

  // Static method to get singleton instance
  static getInstance(options = {}) {
    if (!textFieldIconManagerInstance) {
      textFieldIconManagerInstance = new TextFieldIconManager(options);
    }
    return textFieldIconManagerInstance;
  }

  // Method to reset singleton (for testing or cleanup)
  static resetInstance() {
    if (textFieldIconManagerInstance) {
      textFieldIconManagerInstance.destroy();
      textFieldIconManagerInstance = null;
    }
  }

  initialize(dependencies = {}) {
    if (this.initialized) {
      this.logger.debug('Already initialized, skipping dependency update');
      return;
    }

    // Update dependencies if provided
    if (dependencies.notifier) this.notifier = dependencies.notifier;
    if (dependencies.strategies) this.strategies = dependencies.strategies;
    if (dependencies.featureManager) this.featureManager = dependencies.featureManager;

    this.initialized = true;
    this.logger.debug('Initialized with dependencies');

    // Setup settings listeners (only once)
    this.setupSettingsListeners();

    // Listen for WindowsManager icon events to prevent conflicts
    this.addEventListener(pageEventBus, 'windows-manager-show-icon', () => {
      this.logger.debug('WindowsManager icon shown, preventing TextFieldIcon creation');
      this._windowsManagerIconActive = true;
      // Clean up any existing TextFieldIcon when WindowsManager shows an icon
      this.cleanup();
    });

    this.addEventListener(pageEventBus, 'windows-manager-dismiss-icon', () => {
      this.logger.debug('WindowsManager icon dismissed, allowing TextFieldIcon creation');
      this._windowsManagerIconActive = false;
    });
  }

  /**
   * Setup settings change listeners (only once)
   */
  setupSettingsListeners() {
    // Only setup listeners once
    if (this._settingsListenersSetup) {
      this.logger.debug('Settings listeners already setup, skipping');
      return;
    }

    // FeatureManager owns activation; both settings can dismiss the current icon.
    this._settingsListeners = ['TRANSLATE_ON_TEXT_SELECTION', 'TRANSLATE_ON_TEXT_FIELDS'].map((key) =>
      settingsManager.onChange(key, (newValue) => {
        this.logger.debug(`${key} changed:`, newValue);
        if (!newValue) {
          this.cleanup();
        }
      }, 'text-field-icon-manager')
    );

    this._settingsListenersSetup = true;
    this.logger.debug('Settings listeners setup complete');
  }

  /**
   * Check if element should show text field icon using new field detection system
   * @param {Element} element - Element to check
   * @returns {boolean} Whether element should show text field icon
   */
  async isEditableElement(element) {
    if (!element || !isTextFieldIconEligible(element)) return false;

    // Use the local TextFieldDetector
    try {
      // Import the local detector
      const { textFieldDetector } = await import('../utils/TextFieldDetector.js');

      const detection = await textFieldDetector.detect(element);
      // TextFieldDetector result - logged at TRACE level for detailed debugging
      // this.logger.trace('TextFieldDetector result:', {
      //   tagName: element.tagName,
      //   fieldType: detection.fieldType,
      //   shouldShowTextFieldIcon: detection.shouldShowTextFieldIcon
      // });
      return detection.shouldShowTextFieldIcon;
    } catch (error) {
      this.logger.debug('Error in field detection, using fallback:', error);
      return this._basicFieldDetection(element);
    }
  }

  _isFieldCurrentlyEligible(element) {
    return !!element && isTextFieldIconEligible(element);
  }

  /**
   * Basic field detection fallback
   * @param {Element} element - Element to check
   * @returns {boolean} Whether element is editable
   */
  _basicFieldDetection(element) {
    if (!element) return false;
    
    // Check for contenteditable elements
    if (element.isContentEditable ||
        element.contentEditable === 'true' ||
        element.contentEditable === 'plaintext-only' ||
        element.getAttribute?.('contenteditable') === 'plaintext-only' ||
        (element.closest && element.closest('[contenteditable="true"]'))) {
      return true;
    }
    
    // Check for textarea elements
    if (element.tagName === "TEXTAREA") {
      return true;
    }
    
    // Check for input elements, but only text-based types
    if (element.tagName === "INPUT") {
      const inputType = (element.type || '').toLowerCase();
      
      // List of text-based input types that should show the translation icon
      const textInputTypes = [
        'text',
        'search',
        'textarea'
      ];
      
      // If no type specified, default to text
      const effectiveType = inputType || 'text';
      
      // Check if it's a text-based type
      if (!textInputTypes.includes(effectiveType)) {
        return false;
      }
      
      // Additional filtering: Exclude authentication-related fields
      const name = (element.name || '').toLowerCase();
      const placeholder = (element.placeholder || '').toLowerCase();
      const id = (element.id || '').toLowerCase();
      const autocomplete = (element.autocomplete || '').toLowerCase();
      
      // List of authentication-related keywords to exclude (from config)
      const authKeywords = textFieldIconConfig.detection.authKeywords;
      
      // Check if any authentication keyword is present in element attributes
      const hasAuthKeyword = authKeywords.some(keyword => 
        name.includes(keyword) || 
        placeholder.includes(keyword) || 
        id.includes(keyword) ||
        autocomplete.includes(keyword)
      );
      
      if (hasAuthKeyword) {
        return false;
      }
      
      return true;
    }
    
    return false;
  }

  /**
   * Check if text field icon creation should be processed
   * @param {Element} element - Target element
   * @returns {boolean|null} Whether to process (null = skip silently)
   */
  async shouldProcessTextField(element) {
    // Context validation: Ensure the extension context is valid BEFORE any settings calls
    if (!ExtensionContextManager.isValidSync()) {
      // Skipping icon creation - Extension context is invalid (logged at TRACE level)
      // this.logger.trace('Skipping icon creation: Extension context is invalid.');
      return null;
    }

    // Get settings from SettingsManager
    const isExtensionEnabled = settingsManager.get('EXTENSION_ENABLED', false);
    const isTextFieldFeatureEnabled = settingsManager.get('TRANSLATE_ON_TEXT_FIELDS', false);

    // Basic validation
    if (!isExtensionEnabled) {
      // Skipping icon creation - Extension is disabled (logged at TRACE level)
      // this.logger.trace('Skipping icon creation: Extension is disabled.');
      return null;
    }

    // Protocol check
    // Local files are supported and should follow the same text-field flow as regular web pages.
    if (typeof window === 'undefined' || !["http:", "https:", "file:"].includes(window.location.protocol)) {
      // Skipping icon creation - Invalid protocol or no window (logged at TRACE level)
      // this.logger.trace('Skipping icon creation: Invalid protocol or no window.');
      return null;
    }

    // Exclusion check for text field icons
    const exclusionChecker = ExclusionChecker.getInstance();
    const isFeatureAllowed = await exclusionChecker.isFeatureAllowed('textFieldIcon');
    if (!isFeatureAllowed) {
      // Skipping icon creation - Site excluded for text field icons (logged at TRACE level)
      // this.logger.trace('Skipping icon creation: Site excluded for text field icons.');
      return false;
    }

    // Feature flag check
    if (!isTextFieldFeatureEnabled) {
      // Skipping icon creation - TRANSLATE_ON_TEXT_FIELDS feature is disabled (logged at TRACE level)
      // this.logger.trace('Skipping icon creation: TRANSLATE_ON_TEXT_FIELDS feature is disabled.');
      return false;
    }

    // Check if we should prevent text field icon creation
    if (state && state.preventTextFieldIconCreation === true) {
      return false;
    }

    // Check if WindowsManager currently has an active icon
    if (this._windowsManagerIconActive) {
      // Fail-safe: Check if an actual WindowsManager icon exists in the DOM
      // This prevents the flag from getting stuck if a dismiss event was missed
      // We specifically look for IDs starting with 'translation-icon-' or the fixed 'translate-it-icon' ID
      const hasWindowsManagerIcon = !!document.querySelector('[id^="translation-icon-"], #translate-it-icon');
      
      if (!hasWindowsManagerIcon) {
        this.logger.debug('WindowsManager icon flag was stuck, resetting it');
        this._windowsManagerIconActive = false;
      } else {
        this.logger.debug('Skipping icon creation: WindowsManager icon is currently active');
        return false;
      }
    }

    // Check if another icon is already active
    if (state.activeTranslateIcon) {
      // Additional check: Verify if the active icon is a WindowsManager icon
      // WindowsManager icons have IDs starting with 'translation-icon-'
      const activeIcon = state.activeTranslateIcon;
      const isWindowsManagerIcon = activeIcon && (
        activeIcon.id?.startsWith('translation-icon-') ||
        activeIcon.classList?.contains('translation-icon') ||
        activeIcon.getAttribute?.('data-translate-icon')
      );

      if (isWindowsManagerIcon) {
        this.logger.debug('Skipping icon creation: WindowsManager icon is active');
        return false;
      }

      this.logger.debug('Another icon is active, skipping TextFieldIcon creation');
      return false;
    }

    // Element validation
    if (!await this.isEditableElement(element)) {
      // Skipping icon creation - Element is not editable (logged at TRACE level)
      // this.logger.trace('Skipping icon creation: Element is not editable.');
      return false;
    }

    // Platform-specific filtering
    if (!await this.applyPlatformFiltering(element)) {
      // Skipping icon creation - Platform filtering rules applied (logged at TRACE level)
      // this.logger.trace('Skipping icon creation: Platform filtering rules applied.');
      return false;
    }

    return true;
  }  /**
   * Apply platform-specific filtering for special fields
   * @param {Element} element - Target element
   * @returns {boolean} Whether element should be processed (false = skip)
   */
  async applyPlatformFiltering(element) {
    // Get browser utils from factory
    const { detectSite, Site } = await utilsFactory.getBrowserUtils();

    // YouTube platform-specific handling
    if (detectSite() === Site.Youtube) {
      const youtubeStrategy = this.strategies?.["youtube"];

      // Skip processing for recognized special fields on YouTube (search query, etc.)
      // This is a temporary implementation - may need more robust handling in the future
      if (youtubeStrategy?.isYoutube_ExtraField?.(element)) {
        this.logger.debug('Skipping YouTube special field:', element);
        return false;
      }
    }

    // Future: Add other platform-specific filters here
    // if (detectPlatform() === Platform.Twitter) { ... }
    // if (detectPlatform() === Platform.WhatsApp) { ... }

    return true;
  }

  /**
   * Process editable element for text field icon creation
   * @param {Element} element - Target element
   * @returns {Element|null} Created icon element or null
   */
  async processEditableElement(element, getCurrentUIMount) {
    // Enhanced null reference checks
    if (!element || !element.isConnected) {
      return null;
    }

    // Only the newest focused-field operation may commit an icon.
    const operation = ++this._operationSequence;
    this._pendingOperations.set(element, operation);

    // Check if processing should continue
    const shouldProcess = await this.shouldProcessTextField(element);
    if (shouldProcess !== true || !this._isCurrentOperation(element, operation) ||
        !await this.isEditableElement(element) || !this._isCurrentOperation(element, operation)) {
      if (this._pendingOperations.get(element) === operation) this._pendingOperations.delete(element);
      return null;
    }

    this.logger.debug('Processing editable element:', element.tagName);

    const existingIcon = this.activeIcons.get(element);
    const existingAttachment = existingIcon && this.iconAttachments.get(existingIcon.id);
    if (existingAttachment?.isAttached && existingAttachment.targetElement === element) {
      this._pendingOperations.delete(element);
      existingAttachment.forceUpdate();
      return { id: existingIcon.id, element, position: existingIcon.position };
    }

    // Generate a unique ID for the icon
    const iconId = `text-field-icon-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

    // Calculate optimal position using the new positioning system (with error handling)
    let optimalPosition;
    try {
      const positioningMode = textFieldIconConfig?.positioning?.defaultPositioningMode || 'smart';
      optimalPosition = PositionCalculator.calculateOptimalPosition(
        element,
        null, // Use default icon size
        {
          checkCollisions: true,
          positioningMode: positioningMode
        }
      );
    } catch (error) {
      this.logger.warn('Failed to calculate initial field icon position:', error);
      optimalPosition = null;
    }

    // Position calculation details - logged at TRACE level for detailed debugging
    // this.logger.trace('Calculated optimal position:', {
    //   placement: optimalPosition.placement,
    //   position: { top: optimalPosition.top, left: optimalPosition.left },
    //   isFallback: optimalPosition.isFallback
    // });

    if (!this._isCurrentOperation(element, operation) || !this._isFieldCurrentlyEligible(element)) {
      if (this._pendingOperations.get(element) === operation) this._pendingOperations.delete(element);
      return null;
    }
    const registeredMount = getCurrentUIMount ? await getCurrentUIMount() : null;
    if (!this._isCurrentOperation(element, operation) || !this._isFieldCurrentlyEligible(element)) {
      if (this._pendingOperations.get(element) === operation) this._pendingOperations.delete(element);
      return null;
    }
    this.cleanup();

    // Emit event to UI Host to add the icon with enhanced data (with error handling)
    try {
      const positioningMode = textFieldIconConfig?.positioning?.defaultPositioningMode || 'smart';
      pageEventBus.emit('add-field-icon', {
        id: iconId,
        position: optimalPosition || { top: 0, left: 0, placement: 'hidden' },
        visible: false,
        targetElement: element,
        attachmentMode: 'smart',
        positioningMode: positioningMode
      });
    } catch (error) {
      this.logger.error('Failed to emit add-field-icon event:', error);
      return null;
    }

    // Track the created icon with enhanced data
    this.trackIcon({ 
      id: iconId, 
      element, 
      position: optimalPosition,
      visible: false,
      created: Date.now(),
      operation
    }, element);
    if (registeredMount) this._iconUIMounts.set(iconId, registeredMount);

    // Create attachment for position management
    this.createIconAttachment(iconId, element, optimalPosition);

    // Add info log for successful icon creation - this is useful to track actual usage
    this.logger.info(`[TextField] Icon created for ${element.tagName}${element.type ? `(${element.type})` : ''}`);
    return { id: iconId, element, position: optimalPosition };
  }

  reregisterIconForUI(element, mount) {
    if (!element?.isConnected || !this._isFieldCurrentlyEligible(element)) return false;
    const icon = this.activeIcons.get(element);
    const attachment = icon && this.iconAttachments.get(icon.id);
    if (!attachment?.isAttached || attachment.targetElement !== element) return false;
    if (mount && this._iconUIMounts.get(icon.id) === mount) return false;
    try {
      pageEventBus.emit('add-field-icon', {
        id: icon.id,
        position: icon.position || { top: 0, left: 0, placement: 'hidden' },
        visible: icon.visible !== false,
        targetElement: element,
        attachmentMode: 'smart',
        positioningMode: textFieldIconConfig?.positioning?.defaultPositioningMode || 'smart'
      });
      if (mount) this._iconUIMounts.set(icon.id, mount);
      return true;
    } catch (error) {
      this.logger.error('Failed to re-register existing field icon:', error);
      return false;
    }
  }

  _isCurrentOperation(element, operation) {
    return this._pendingOperations.get(element) === operation &&
      operation === this._operationSequence &&
      element.isConnected &&
      findTextField(getDeepActiveElement()) === element;
  }

  cancelPendingOperations() {
    this._operationSequence += 1;
    this._pendingOperations.clear();
  }

  /**
   * Handle focus event on editable element
   * @param {Element} element - Focused element
   * @returns {Element|null} Created icon or null
   */
  handleEditableFocus(element) {
    // Enhanced null reference checks
    if (!element || !element.isConnected) {
      return null;
    }

    // Check if WindowsManager currently has an active icon
    if (this._windowsManagerIconActive) {
      // Fail-safe: Check if an actual WindowsManager icon exists in the DOM
      // This prevents the flag from getting stuck if a dismiss event was missed
      // We specifically look for IDs starting with 'translation-icon-' or the fixed 'translate-it-icon' ID
      const hasWindowsManagerIcon = !!document.querySelector('[id^="translation-icon-"], #translate-it-icon');
      
      if (!hasWindowsManagerIcon) {
        this.logger.debug('WindowsManager icon flag was stuck, resetting it');
        this._windowsManagerIconActive = false;
      } else {
        this.logger.debug('WindowsManager icon is active, skipping TextFieldIcon creation on focus');
        return null;
      }
    }

    if (state?.activeTranslateIcon) {
      // Check if the active icon is from WindowsManager
      const activeIcon = state.activeTranslateIcon;
      const isWindowsManagerIcon = activeIcon && (
        activeIcon.id?.startsWith('translation-icon-') ||
        activeIcon.classList?.contains('translation-icon') ||
        activeIcon.getAttribute?.('data-translate-icon')
      );

      if (isWindowsManagerIcon) {
        this.logger.debug('WindowsManager icon is active, skipping TextFieldIcon creation');
        return null;
      }

      this.logger.debug('Icon already active, skipping focus handling');
      return null;
    }

    if (!this.featureManager?.isOn("TEXT_FIELDS")) {
      return null;
    }

    // Handling editable focus - logged at TRACE level for detailed debugging
    // this.logger.trace('Handling editable focus for:', element.tagName);
    return this.processEditableElement(element);
  }

  /**
   * Handle blur event on editable element
   * @param {Element} element - Blurred element
   */
  handleEditableBlur(element) {
    // Enhanced null reference checks
    if (!element || !element.isConnected) {
      return;
    }

    // Handling editable blur - logged at TRACE level for detailed debugging
    // this.logger.trace('Handling editable blur for:', element.tagName);

    // Use microtask for immediate response while maintaining execution order
    Promise.resolve().then(() => {
      const deepActiveElement = getDeepActiveElement();
      const activeElement = deepActiveElement || document.activeElement;
      const activeField = findTextField(deepActiveElement);
      let focusNode = activeElement;
      const visited = new Set();
      let focusIsTranslationUI = false;
      while (focusNode && !visited.has(focusNode)) {
        visited.add(focusNode);
        if (focusNode.matches?.('[data-translate-ui], [data-translate-icon], .AIWritingCompanion-translation-icon-extension')) {
          focusIsTranslationUI = true;
          break;
        }
        focusNode = focusNode.assignedSlot || focusNode.parentElement || focusNode.getRootNode?.().host || null;
      }

      // Icon blur can restore focus to its original field; keep that attachment alive.
      if (activeField === element && this._isFieldCurrentlyEligible(element)) return;

      // A focus transition to another field must not remove that field's pending or active icon.
      if (activeField && activeField !== element) {
        this.cleanupElement(element);
        return;
      }

      // Don't cleanup if focus moved to a translation-related element
      if (activeElement?.isConnected) {
        // Check if focus moved to translate icon or its children (with null safety)
        const activeIcon = state?.activeTranslateIcon;
        if (activeElement === activeIcon || focusIsTranslationUI) {
          this.logger.debug('Focus moved to translate icon, keeping active');
          return;
        }

        // Check if WindowsManager is processing a translation operation
        if (state?.preventTextFieldIconCreation) {
          this.logger.debug('WindowsManager is processing translation, keeping icons active');
          return;
        }

        // Check if focus moved to any translation-related element
        if (focusIsTranslationUI || this.elementDetection?.isUIElement?.(activeElement)) {
          this.logger.debug('Focus moved to translation element, keeping active');
          return;
        }
      }

      // Cleanup if focus moved away from translation elements
      if (!activeElement?.isConnected || (!focusIsTranslationUI && !this.elementDetection?.isUIElement?.(activeElement))) {
        this.logger.debug('Cleaning up after blur');
        this.cleanupElement(element);
      }
    });
  }

  handleIconFocusChange(detail) {
    if (detail?.type !== 'blur' || !detail.id) return;
    const icon = [...this.activeIcons.values()].find(item => item.id === detail.id);
    if (icon?.targetElement) this.handleEditableBlur(icon.targetElement);
  }

  /**
   * Create attachment for icon to manage its lifecycle
   * @param {string} iconId - Icon ID
   * @param {Element} targetElement - Target element
   */
  createIconAttachment(iconId, targetElement, initialPosition = undefined) {
    // Enhanced null reference checks
    if (!iconId || !targetElement || !targetElement.isConnected) {
      this.logger.warn('Cannot create attachment: invalid parameters', { iconId, targetElement });
      return;
    }

    try {
      // Callback function to handle icon position updates
      const iconUpdateCallback = (updateData) => {
        this.handleIconUpdate(updateData);
      };

      const positioningMode = textFieldIconConfig?.positioning?.defaultPositioningMode || 'smart';
      const attachment = new ElementAttachment(iconId, targetElement, iconUpdateCallback, positioningMode, initialPosition);

      // Attach the icon to the element
      attachment.attach();

      // Store the attachment for later cleanup
      this.iconAttachments.set(iconId, attachment);

      this.logger.debug('Created attachment for icon:', iconId, {
        positioningMode: positioningMode
      });
    } catch (error) {
      this.logger.error('Failed to create attachment for icon:', iconId, error);
    }
  }

  /**
   * Handle icon position updates from ElementAttachment
   * @param {Object} updateData - Update data from attachment
   */
  handleIconUpdate(updateData) {
    const { iconId, position, visible } = updateData;

    const iconEntry = [...this.activeIcons.entries()].find(([, item]) => item.id === iconId);
    if (!iconEntry) return;
    const [targetElement, icon] = iconEntry;

    if (updateData.dismiss && updateData.reason === 'target-detached') {
      this.cleanupElement(targetElement);
      return;
    }

    // Emit position update events
    if (position) {
      const eligible = !!icon && this._isFieldCurrentlyEligible(icon.targetElement);
      const activeElement = getDeepActiveElement();
      const focusedField = eligible && findTextField(activeElement) === icon.targetElement;
      const translationUIFocused = activeElement?.id === iconId ||
        !!activeElement?.closest?.('.AIWritingCompanion-translation-icon-extension') ||
        !!this.elementDetection?.isUIElement?.(activeElement) ||
        !!state?.preventTextFieldIconCreation;
      const shouldShow = visible === false ? false : (eligible && (focusedField || (icon.visible && translationUIFocused)));
      if (icon) {
        icon.position = position;
        icon.visible = shouldShow;
      }
      pageEventBus.emit('update-field-icon-position', {
        id: iconId,
        position,
        visible: shouldShow
      });
    }

    // Also emit visibility changes if explicitly provided
    if (visible !== undefined && !position) {
      const activeElement = getDeepActiveElement();
      const focusedField = this._isFieldCurrentlyEligible(targetElement) &&
        findTextField(activeElement) === targetElement;
      if (visible && !focusedField) return;
      if (icon) icon.visible = visible;
      pageEventBus.emit('update-field-icon-visibility', {
        id: iconId,
        visible: visible
      });
    }
  }

  /**
   * Track created icon for lifecycle management
   * @param {Object} iconData - Icon data
   * @param {Element} targetElement - Target element the icon is for
   */
  trackIcon(iconData, targetElement) {
    this.activeIcons.set(targetElement, {
      id: iconData.id,
      created: iconData.created || Date.now(),
      position: iconData.position,
      visible: iconData.visible ?? true,
      operation: iconData.operation,
      targetElement
    });

    this.logger.debug('Tracking new icon', {
      targetTag: targetElement.tagName,
      iconId: iconData.id || 'no-id',
      placement: iconData.position?.placement,
      totalTracked: this.activeIcons.size
    });
  }

  /**
   * Cleanup all icons and attachments
   */
  cleanup() {
    this.logger.debug('Starting enhanced cleanup');
    this.cancelPendingOperations();

    // Clear all cleanup timeouts (ResourceTracker will handle this)
    this.cleanupTimeouts.clear();

    // Cleanup all attachments
    for (const [iconId, attachment] of this.iconAttachments.entries()) {
      this.logger.debug('Cleaning up attachment for icon:', iconId);
      attachment.detach();
    }
    this.iconAttachments.clear();

    // Emit event to UI Host to remove all icons
    pageEventBus.emit('remove-all-field-icons');

    // Clear tracked icons
    this.activeIcons.clear();
    this._iconUIMounts.clear();

    this.logger.debug('Enhanced cleanup completed');
  }

  /**
   * Cleanup all resources including settings listeners
   */
  destroy() {
    this.logger.debug('Destroying TextFieldIconManager');

    // Cleanup settings listeners
    if (this._settingsListeners) {
      this._settingsListeners.forEach(unsubscribe => unsubscribe());
      this._settingsListeners = null;
    }
    this._settingsListenersSetup = false;

    // Clean up all icons and attachments
    this.cleanup();

    // Release manager-lifetime listeners only when manager is destroyed
    super.cleanup();

    // Reset singleton instance
    if (textFieldIconManagerInstance === this) {
      textFieldIconManagerInstance = null;
    }

    this.logger.debug('TextFieldIconManager destroyed');
  }

  /**
   * Cleanup specific element's icon and attachment
   * @param {Element} element - Element to cleanup
   */
  cleanupElement(element) {
    // Enhanced null reference checks
    if (!element) {
      return;
    }

    this._pendingOperations.delete(element);
    // Clear any pending timeout for this element (ResourceTracker will handle this)
    this.cleanupTimeouts.delete(element);

    // Remove from tracking
    const iconData = this.activeIcons.get(element);
    if (iconData) {
      // Cleanup attachment first
      const attachment = this.iconAttachments.get(iconData.id);
      if (attachment) {
        this.logger.debug('Cleaning up attachment for element:', element.tagName);
        try {
          attachment.detach();
        } catch (error) {
          this.logger.warn('Failed to detach attachment:', error);
        }
        this.iconAttachments.delete(iconData.id);
      }

      // Emit event to UI Host to remove specific icon (with error handling)
      try {
        pageEventBus.emit('remove-field-icon', { id: iconData.id });
      } catch (error) {
        this.logger.warn('Failed to emit remove-field-icon event:', error);
      }

      this.activeIcons.delete(element);
      this._iconUIMounts.delete(iconData.id);
      this.logger.debug('Cleaned up element:', element.tagName);
    }
  }

  /**
   * Get information about tracked icons and attachments
   * @returns {Object} Icon information
   */
  getIconsInfo() {
    const icons = [];
    for (const [element, data] of this.activeIcons.entries()) {
      const attachment = this.iconAttachments.get(data.id);
      icons.push({
        id: data.id,
        targetTag: element.tagName,
        targetId: element.id || 'no-id',
        created: data.created,
        age: Date.now() - data.created,
        position: data.position,
        placement: data.position?.placement,
        iconConnected: true, // Always true as it's managed by Vue
        attachmentStatus: attachment ? attachment.getStatus() : null
      });
    }

    return {
      initialized: this.initialized,
      activeIconsCount: this.activeIcons.size,
      activeAttachmentsCount: this.iconAttachments.size,
      pendingTimeoutsCount: this.cleanupTimeouts.size,
      icons,
      dependencies: {
        translationHandler: !!this.translationHandler,
        notifier: !!this.notifier,
        strategies: !!this.strategies,
        featureManager: !!this.featureManager
      },
      positioningSystem: {
        positionCalculator: 'PositionCalculator',
        attachmentSystem: 'ElementAttachment',
        smartPositioning: true
      }
    };
  }

  /**
   * Force update all icon positions (useful after layout changes)
   */
  forceUpdateAllPositions() {
    this.logger.debug('Force updating all icon positions');
    
    for (const [, attachment] of this.iconAttachments.entries()) {
      attachment.forceUpdate();
    }
  }

  /**
   * Get debug information for positioning system
   * @param {Element} element - Optional specific element to debug
   * @returns {Object} Debug information
   */
  getPositioningDebugInfo(element = null) {
    if (element) {
      return PositionCalculator.getDebugInfo(element);
    }

    const debugInfo = {
      activeIcons: this.activeIcons.size,
      activeAttachments: this.iconAttachments.size,
      elements: []
    };

    for (const [targetElement, iconData] of this.activeIcons.entries()) {
      debugInfo.elements.push({
        iconId: iconData.id,
        elementDebug: PositionCalculator.getDebugInfo(targetElement),
        attachmentStatus: this.iconAttachments.get(iconData.id)?.getStatus()
      });
    }

    return debugInfo;
  }

  /**
   * Get manager description
   * @returns {string} Description
   */
  getDescription() {
    return 'Enhanced text field translate icon manager with smart positioning and attachment system';
  }
}
