import ResourceTracker from '@/core/memory/ResourceTracker.js';
import { TextFieldIconManager } from '../managers/TextFieldIconManager.js';
import { TextFieldDoubleClickHandler } from './TextFieldDoubleClickHandler.js';
import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { ErrorHandler } from '@/shared/error-management/ErrorHandler.js';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';
import ElementDetectionService from '@/shared/services/ElementDetectionService.js';
import { getDeepActiveElement, getEventOrigin, getOpenShadowRoots, findTextField, isExtensionShadowUiEvent, isTextFieldIconEligible } from '@/utils/dom/textFieldSelection.js';
import { state } from '@/shared/config/config.js';
import { UI_HOST_IDS } from '@/shared/constants/ui.js';

const logger = getScopedLogger(LOG_COMPONENTS.TEXT_FIELD_INTERACTION, 'TextFieldHandler');

/**
 * Unified Text Field Handler
 *
 * Combines both text field icon management (focus/blur) and double-click handling
 * for a complete text field interaction system.
 *
 * Features:
 * - Text field icon management (focus/blur events)
 * - Double-click text selection in text fields
 * - Professional editor support
 * - Platform-specific strategies
 */
export class TextFieldHandler extends ResourceTracker {
  constructor(options = {}) {
    super('text-field-handler');

    this.isActive = false;
    this.featureManager = options.featureManager;

    // Sub-handlers
    this.textFieldIconManager = null;
    this.doubleClickHandler = null;

    // Event handlers
    this.focusHandler = null;
    this.blurHandler = null;
    this.inputHandler = null;
    this.keydownHandler = null;

    // Element detection service
    this.elementDetection = ElementDetectionService;
    this.eventDisposers = [];
    this.shadowRootListeners = new Map();
    this.shadowRootObserver = null;
    this.handledEvents = new WeakSet();
    this.pendingTimers = new Set();
    this.inputPositionTimer = null;
    this.focusGeneration = 0;
  }

  async activate() {
    if (this.isActive) {
      logger.debug('TextFieldHandler already active');
      return true;
    }

    try {
      logger.debug('Activating TextFieldHandler');
      const activationRevision = this.featureManager?._getFeatureRevision?.('textFieldIcon');

      // Iframes load their UI only for this feature; wait until its event
      // consumer is mounted before the icon manager can emit registrations.
      if (window !== window.top) {
        const ensureTextFieldIconUI = window.translateItContentCore?.ensureTextFieldIconUI;
        if (typeof ensureTextFieldIconUI !== 'function' || !await ensureTextFieldIconUI.call(window.translateItContentCore)) {
          throw new Error('Iframe text-field icon UI did not become ready');
        }
        if (activationRevision !== undefined
            && this.featureManager?._getFeatureRevision?.('textFieldIcon') !== activationRevision) return false;
      }

      // Initialize text field icon manager
      this.textFieldIconManager = TextFieldIconManager.getInstance();
      await this.initializeIconManager();

      // Initialize double-click handler
      this.doubleClickHandler = new TextFieldDoubleClickHandler({
        featureManager: this.featureManager
      });
      await this.doubleClickHandler.activate();

      // Setup text field listeners (focus/blur/input)
      this.setupTextFieldListeners();

      // Note: TextFieldIconManager is already a ResourceTracker and handles its own cleanup
      // We just need to null our reference when we're deactivated

      // Note: TextFieldDoubleClickHandler is already a ResourceTracker and handles its own cleanup
      // We just need to null our reference when we're deactivated

      this.isActive = true;
      this.reconcileFocusedField();
      logger.info('TextFieldHandler activated successfully');
      return true;

    } catch (error) {
      this.isActive = false;
      this.clearPendingTimers();
      this.removeOwnedListeners();
      this.textFieldIconManager?.cancelPendingOperations?.();
      const handler = ErrorHandler.getInstance();
      handler.handle(error, {
        type: ErrorTypes.SERVICE,
        context: 'TextFieldHandler-activate',
        showToast: false
      });
      return false;
    }
  }

  async deactivate() {
    if (!this.isActive) {
      logger.debug('TextFieldHandler not active');
      return true;
    }

    try {
      logger.debug('Deactivating TextFieldHandler');

      this.isActive = false;
      this.focusGeneration++;
      this.clearPendingTimers();
      this.removeOwnedListeners();
      this.textFieldIconManager?.cancelPendingOperations?.();

      // For singleton TextFieldIconManager, we don't destroy it but just clear our reference
      // The singleton will be destroyed when the feature is globally disabled
      this.textFieldIconManager = null;

      if (this.doubleClickHandler && typeof this.doubleClickHandler.deactivate === 'function') {
        await this.doubleClickHandler.deactivate();
      }
      this.doubleClickHandler = null;

      // ResourceTracker will handle cleanup
      this.cleanup();

      logger.info('TextFieldHandler deactivated successfully');
      return true;

    } catch (error) {
      logger.error('Error deactivating TextFieldHandler:', error);
      try {
        this.isActive = false;
        this.clearPendingTimers();
        this.removeOwnedListeners();
        this.textFieldIconManager?.cancelPendingOperations?.();
        this.textFieldIconManager = null;
        this.doubleClickHandler = null;
        this.cleanup();
        this.isActive = false;
        return true;
      } catch (cleanupError) {
        logger.error('Critical: TextFieldHandler cleanup failed:', cleanupError);
        return false;
      }
    }
  }

  async initializeIconManager() {
    try {
      this.textFieldIconManager.initialize();
      logger.debug('TextFieldIconManager initialized');
    } catch (error) {
      logger.error('Failed to initialize TextFieldIconManager:', error);
      this.textFieldIconManager.initialize();
    }
  }

  setupTextFieldListeners() {
    try {
      this.focusHandler = (event) => this.handleDOMEvent(event, 'focusin');
      this.blurHandler = (event) => this.handleDOMEvent(event, 'focusout');
      this.inputHandler = (event) => this.handleDOMEvent(event, 'input');
      this.keydownHandler = (event) => this.handleDOMEvent(event, 'keydown');
      this.addOwnedListener(document, 'focusin', this.focusHandler, true);
      this.addOwnedListener(document, 'focusout', this.blurHandler, true);
      this.addOwnedListener(document, 'input', this.inputHandler, true);
      this.addOwnedListener(document, 'keydown', this.keydownHandler, true);
      this.addOwnedListener(window, 'resize', () => {
        if (this.textFieldIconManager) {
          this.textFieldIconManager.forceUpdateAllPositions();
        }
      }, false);

      logger.debug('Text field listeners setup complete');

    } catch (error) {
      logger.error('Failed to setup text field listeners:', error);
    }
  }

  addOwnedListener(target, type, handler, capture) {
    target.addEventListener(type, handler, capture);
    this.eventDisposers.push(() => target.removeEventListener(type, handler, capture));
  }

  observeOpenRoots(event) {
    for (const root of getOpenShadowRoots(event)) {
      if (this.shadowRootListeners.has(root)) continue;
      const listeners = [
        ['focusin', this.focusHandler],
        ['focusout', this.blurHandler],
        ['input', this.inputHandler],
        ['keydown', this.keydownHandler]
      ];
      const disposers = listeners.map(([type, handler]) => {
        root.addEventListener(type, handler, true);
        return () => root.removeEventListener(type, handler, true);
      });
      this.shadowRootListeners.set(root, disposers);
      const dispose = () => {
        for (const dispose of disposers) dispose();
        this.shadowRootListeners.delete(root);
      };
      this.shadowRootListeners.get(root).dispose = dispose;
      this.eventDisposers.push(dispose);
      if (!this.shadowRootObserver) {
        this.shadowRootObserver = new MutationObserver(() => {
          for (const [knownRoot, ownedDisposers] of this.shadowRootListeners) {
            if (!knownRoot.host.isConnected) {
              ownedDisposers.dispose();
              const index = this.eventDisposers.indexOf(ownedDisposers.dispose);
              if (index !== -1) this.eventDisposers.splice(index, 1);
            }
          }
          if (!this.shadowRootListeners.size) {
            this.shadowRootObserver.disconnect();
            this.shadowRootObserver = null;
          }
        });
        this.shadowRootObserver.observe(document, { childList: true, subtree: true });
      }
      this.shadowRootObserver.observe(root, { childList: true, subtree: true });
    }
  }

  removeOwnedListeners() {
    this.shadowRootObserver?.disconnect();
    this.shadowRootObserver = null;
    for (const dispose of this.eventDisposers.splice(0).reverse()) dispose();
    this.shadowRootListeners.clear();
  }

  schedule(callback, delay) {
    const timer = setTimeout(() => {
      this.pendingTimers.delete(timer);
      callback();
    }, delay);
    this.pendingTimers.add(timer);
    return timer;
  }

  clearPendingTimers() {
    for (const timer of this.pendingTimers) clearTimeout(timer);
    this.pendingTimers.clear();
    this.inputPositionTimer = null;
  }

  clearInputPositionTimer() {
    if (this.inputPositionTimer === null) return;
    clearTimeout(this.inputPositionTimer);
    this.pendingTimers.delete(this.inputPositionTimer);
    this.inputPositionTimer = null;
  }

  debounceInputPositionUpdate(callback, delay) {
    this.clearInputPositionTimer();
    this.inputPositionTimer = this.schedule(() => {
      this.inputPositionTimer = null;
      callback();
    }, delay);
  }

  isExtensionUiElement(element) {
    for (let node = element; node; node = node.parentNode || node.host) {
      if (node.id === UI_HOST_IDS.MAIN || node.id === UI_HOST_IDS.IFRAME ||
          node.classList?.contains('AIWritingCompanion-translation-icon-extension')) return true;
    }
    return false;
  }

  isTranslationUiFocused(element) {
    return !!element && (state?.preventTextFieldIconCreation === true ||
      element === state?.activeTranslateIcon ||
      this.isExtensionUiElement(element) ||
      this.elementDetection.isUIElement(element));
  }

  observeElementRoots(element) {
    let node = element?.assignedSlot || element;
    let root = node?.getRootNode?.();
    while (root?.host && root.mode === 'open') {
      this.observeOpenRoots({ composedPath: () => [node, root, root.host] });
      node = root.host;
      root = node.getRootNode?.();
    }
  }

  fieldFromEvent(event) {
    const origin = getEventOrigin(event);
    return { origin, field: findTextField(origin) };
  }

  handleDOMEvent(event, type) {
    if (!this.isActive) return;
    const origin = getEventOrigin(event);
    if (isExtensionShadowUiEvent(event, origin)) return;
    this.observeOpenRoots(event);
    if (this.handledEvents.has(event)) return;
    this.handledEvents.add(event);

    const { field } = this.fieldFromEvent(event);
    if (type === 'focusin') {
      this.clearInputPositionTimer();
      this.focusGeneration++;
      if (field && isTextFieldIconEligible(origin)) this.scheduleFocus(field, this.focusGeneration);
    } else if (type === 'focusout') {
      this.clearInputPositionTimer();
      this.focusGeneration++;
      if (field) this.scheduleBlurCleanup(field);
    } else if (type === 'input' && field && isTextFieldIconEligible(origin)) {
      const generation = this.focusGeneration;
      this.debounceInputPositionUpdate(() => {
        if (this.isActive && this.focusGeneration === generation &&
            findTextField(getDeepActiveElement()) === field && isTextFieldIconEligible(field)) {
          this.textFieldIconManager?.forceUpdateAllPositions();
        }
      }, 200);
    } else if (type === 'keydown' && field && isTextFieldIconEligible(origin) &&
        event.key === 'Enter' && !event.ctrlKey && !event.shiftKey) {
      const generation = this.focusGeneration;
      this.schedule(() => {
        if (this.isActive && this.focusGeneration === generation &&
            findTextField(getDeepActiveElement()) === field &&
            isTextFieldIconEligible(field) &&
            this.isFieldEmpty(field)) {
          this.textFieldIconManager?.cleanupElement(field);
        }
      }, 150);
    }
  }

  scheduleFocus(field, generation) {
    this.schedule(async () => {
      if (!this.isActive || this.focusGeneration !== generation ||
          findTextField(getDeepActiveElement()) !== field || !isTextFieldIconEligible(field) ||
          !this.textFieldIconManager) return;
      try {
        await this.textFieldIconManager.processEditableElement(field);
      } catch (error) {
        const handler = ErrorHandler.getInstance();
        await handler.handle(error, {
          context: 'TextFieldHandler-focus',
          showToast: false,
          showInUI: false
        });
      }
    }, 100);
  }

  scheduleBlurCleanup(field) {
    Promise.resolve().then(() => {
      const activeElement = getDeepActiveElement();
      const activeField = findTextField(activeElement);
      if (activeField === field || this.isTranslationUiFocused(activeElement)) return;
      if (this.isActive) this.textFieldIconManager?.cleanupElement(field);
    });
  }

  reconcileFocusedField() {
    const activeElement = getDeepActiveElement();
    if (!activeElement || this.isExtensionUiElement(activeElement) ||
        !isTextFieldIconEligible(activeElement)) return;
    this.observeElementRoots(activeElement);
    this.scheduleFocus(findTextField(activeElement), this.focusGeneration);
  }

  /**
   * Check if element is editable (shared with double-click handler)
   */
  isEditableElement(element) {
    return isTextFieldIconEligible(element);
  }

  /**
   * Check if editable field is empty (after potential submission)
   * @param {HTMLElement} element - DOM element to check
   * @returns {boolean} Whether field is empty
   */
  isFieldEmpty(element) {
    if (!element) return true;

    if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
      const value = element.value || '';
      return value.trim() === '';
    }

    if (element.isContentEditable === true ||
        ['true', 'plaintext-only'].includes((element.contentEditable || '').toLowerCase())) {
      const textContent = element.textContent || '';
      return textContent.trim() === '';
    }

    return true;
  }

  // Public API methods
  getTextFieldIconManager() {
    return this.textFieldIconManager;
  }

  getDoubleClickHandler() {
    return this.doubleClickHandler;
  }

  hasActiveIcons() {
    return this.textFieldIconManager?.activeIcons?.size > 0 || false;
  }

  getActiveIconsCount() {
    return this.textFieldIconManager?.activeIcons?.size || 0;
  }

  getManager() {
    return this.textFieldIconManager;
  }

  cleanupAllIcons() {
    if (this.textFieldIconManager) {
      this.textFieldIconManager.cleanup();
    }
  }

  async addIconToCurrentField() {
    if (!this.isActive || !this.textFieldIconManager) return false;

    const activeElement = getDeepActiveElement();
    if (this.isEditableElement(activeElement)) {
      const field = findTextField(activeElement);
      if (this.textFieldIconManager) {
        await this.textFieldIconManager.processEditableElement(field);
        return true;
      }
    }

    return false;
  }

  getStatus() {
    return {
      handlerActive: this.isActive,
      activeIcons: this.getActiveIconsCount(),
      iconManagerAvailable: !!this.textFieldIconManager,
      doubleClickHandlerActive: this.doubleClickHandler?.isActive || false,
      currentFocusIsEditable: this.isEditableElement(getDeepActiveElement()),
      doubleClickStatus: this.doubleClickHandler?.getStatus() || null
    };
  }
}

export default TextFieldHandler;
