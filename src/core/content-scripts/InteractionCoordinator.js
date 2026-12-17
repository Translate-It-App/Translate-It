import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { settingsManager } from '@/shared/managers/SettingsManager.js';
import { pageEventBus } from '@/core/PageEventBus.js';
import { ExclusionChecker } from '@/features/exclusion/core/ExclusionChecker.js';
import { checkUrlExclusionAsync } from '@/features/exclusion/utils/exclusion-utils.js';
import { shortcutManager } from '@/core/managers/content/shortcuts/ShortcutManager.js';
import { matchesShortcutEvent, parseShortcut } from '@/core/managers/content/shortcuts/shortcutKeys.js';
import {
  findTextField,
  getDeepActiveElement,
  getEventOrigin,
  getOpenShadowRoots,
  isSensitiveTextSelection,
  isExtensionShadowUiEvent,
  isTextFieldIconEligible
} from '@/utils/dom/textFieldSelection.js';
import { captureFieldTranslationSource } from '@/features/text-field-interaction/utils/framework/framework-compat/fieldSourceSnapshot.js';
import { TEXT_FIELD_SHORTCUT } from '@/shared/constants/core.js';
import { UI_HOST_IDS } from '@/shared/constants/ui.js';

const logger = getScopedLogger(LOG_COMPONENTS.CONTENT, 'InteractionCoordinator');
const SHORTCUT_EVENT_CONTEXT = Symbol.for('translate-it.shortcut-event-context');

class InteractionCoordinator {
  constructor() {
    this.activeListeners = new Map();
    this.textFieldShadowRoots = new Map();
    this.textFieldShadowRootObserver = null;
    this.handledTextFieldFocusEvents = new WeakSet();
    this.isInitialized = false;
    this.exclusionChecker = ExclusionChecker.getInstance();
    
    this.isTopFrame = window === window.top;
    this.revertMightBeNeeded = false;
    
    this.handlers = {
      textSelection: this._handleTextSelection.bind(this),
      shortcut: this._handleKeyboardInteraction.bind(this),
      textFieldIcon: this._handleTextFieldFocus.bind(this),
      selectElement: this._handleContextMenu.bind(this),
      scroll: this._handleScroll.bind(this)
    };
  }

  async initialize() {
    if (this.isInitialized) return;

    try {
      // Setup settings change listeners
      const sync = () => this.sync();
      const featureSettings = [
        'EXTENSION_ENABLED', 'TRANSLATE_ON_TEXT_SELECTION', 'SHOW_DESKTOP_FAB',
        'TRANSLATE_WITH_SELECT_ELEMENT', 'ENABLE_SHORTCUT_FOR_TEXT_FIELDS', 'EXCLUDED_SITES'
      ];

      featureSettings.forEach(setting => {
        settingsManager.onChange(setting, sync, 'interaction-coordinator');
      });

      this._setupInternalTriggers();
      await this.sync();
      this.isInitialized = true;
      logger.debug('InteractionCoordinator initialized');
    } catch (error) {
      logger.error('Failed to initialize InteractionCoordinator:', error);
    }
  }

  _setupInternalTriggers() {
    const enableAndSync = (reason) => {
      if (!this.revertMightBeNeeded) {
        this.revertMightBeNeeded = true;
        logger.debug(`${reason} detected, enabling ESC monitoring`);
        this.sync();
      }
    };

    pageEventBus.on('select-mode-activated', () => enableAndSync('Select mode'));
    pageEventBus.on('ELEMENT_TRANSLATIONS_AVAILABLE', () => enableAndSync('Translations'));
  }

  async sync() {
    const isEnabled = settingsManager.isExtensionEnabled() && !(await checkUrlExclusionAsync());

    // Define listener requirements dynamically
    const config = [
      { key: 'textSelection', type: 'mouseup', handler: this.handlers.textSelection, allowed: isEnabled && await this.exclusionChecker.isFeatureAllowed('textSelection') },
      { key: 'shortcut', type: 'keydown', handler: this.handlers.shortcut, allowed: isEnabled && (await this.exclusionChecker.isFeatureAllowed('shortcut') || this.revertMightBeNeeded) },
      { key: 'textFieldIcon', type: 'focusin', handler: this.handlers.textFieldIcon, allowed: isEnabled && await this.exclusionChecker.isFeatureAllowed('textFieldIcon') },
      { key: 'selectElement', type: 'contextmenu', handler: this.handlers.selectElement, allowed: isEnabled && await this.exclusionChecker.isFeatureAllowed('selectElement') },
      { key: 'scroll', type: 'scroll', handler: this.handlers.scroll, allowed: isEnabled }
    ];

    config.forEach(item => this._manageListener(item.key, item.type, item.handler, item.allowed));
    pageEventBus.emit('sync-interaction-listeners');
  }

  _manageListener(key, eventType, handler, shouldBeActive) {
    const isActive = this.activeListeners.has(key);
    if (shouldBeActive && !isActive) {
      document.addEventListener(eventType, handler, { passive: eventType !== 'keydown' });
      this.activeListeners.set(key, { eventType, handler });
      logger.info(`Attached ${eventType} listener for ${key}`);
      if (key === 'textFieldIcon') void this._syncFocusedTextField();
    } else if (!shouldBeActive && isActive) {
      document.removeEventListener(eventType, handler);
      this.activeListeners.delete(key);
      logger.info(`Detached ${eventType} listener for ${key}`);
    }
    if (key === 'textFieldIcon' && !shouldBeActive) this._removeTextFieldShadowRootListeners();
  }

  _addTextFieldShadowRootListener(root) {
    if (this.textFieldShadowRoots.has(root)) return;
    const handler = (event) => this._handleTextFieldFocus(event);
    root.addEventListener('focusin', handler);
    this.textFieldShadowRoots.set(root, handler);
    if (!this.textFieldShadowRootObserver) {
      this.textFieldShadowRootObserver = new MutationObserver(() => {
        for (const [knownRoot, knownHandler] of this.textFieldShadowRoots) {
          if (!knownRoot.host.isConnected) {
            knownRoot.removeEventListener('focusin', knownHandler);
            this.textFieldShadowRoots.delete(knownRoot);
          }
        }
        if (!this.textFieldShadowRoots.size) {
          this.textFieldShadowRootObserver.disconnect();
          this.textFieldShadowRootObserver = null;
        }
      });
      this.textFieldShadowRootObserver.observe(document, { childList: true, subtree: true });
    }
    this.textFieldShadowRootObserver.observe(root, { childList: true, subtree: true });
  }

  _removeTextFieldShadowRootListeners() {
    this.textFieldShadowRootObserver?.disconnect();
    this.textFieldShadowRootObserver = null;
    for (const [root, handler] of this.textFieldShadowRoots) {
      root.removeEventListener('focusin', handler);
    }
    this.textFieldShadowRoots.clear();
  }

  // --- Event Handlers ---

  async _loadShortcutFeature(isEscape) {
    const { loadFeature } = await import('./chunks/lazy-features.js');
    await loadFeature('shortcut', isEscape);
  }

  async _handleTextSelection() {
    const selection = window.getSelection();
    if (isSensitiveTextSelection(selection, getDeepActiveElement())) return;
    if (selection?.toString().trim()) {
      const { loadFeature } = await import('./chunks/lazy-features.js');
      
      // Load UI and Selection logic
      if (this.isTopFrame) await loadFeature('windowsManager');
      await loadFeature('textSelection');
      
      // If in iframe, notify top frame (handled within selectionManager usually, but kept for safety)
      if (!this.isTopFrame) {
        window.top.postMessage({ type: 'TRANSLATE_IT_TEXT_SELECTION_DETECTED', source: 'translate-it-iframe' }, '*');
      }
    }
  }

  async _handleKeyboardInteraction(event) {
    const configuredShortcut = parseShortcut(settingsManager.get('TEXT_FIELD_SHORTCUT', TEXT_FIELD_SHORTCUT));
    const isMainShortcut = matchesShortcutEvent(event, configuredShortcut);
    const isEscape = event.key === 'Escape' || event.code === 'Escape';

    if (!isMainShortcut && !(isEscape && this.revertMightBeNeeded)) return;

    let composedPath = null;
    try {
      composedPath = typeof event?.composedPath === 'function' ? event.composedPath() : null;
    } catch {
      // The event target remains available when the browser cannot expose its path.
    }
    const origin = getEventOrigin(event, composedPath || []);
    const eventContext = {
      origin,
      hasUsablePath: Array.isArray(composedPath) && composedPath.length > 0,
      originatedInExtensionUi: isExtensionShadowUiEvent(event, origin),
    };
    const shortcutManagerWasInitialized = shortcutManager.initialized;
    const coldActivation = isMainShortcut && !isEscape && !shortcutManagerWasInitialized;
    if (coldActivation) eventContext.coldActivation = true;
    if (coldActivation &&
        settingsManager.isExtensionEnabled() &&
        settingsManager.get('ENABLE_SHORTCUT_FOR_TEXT_FIELDS', false) &&
        !eventContext.originatedInExtensionUi) {
      const target = findTextField(origin);
      if (isTextFieldIconEligible(origin) && target) {
        eventContext.target = target;
        eventContext.snapshot = captureFieldTranslationSource(target);
      }
    }
    Object.defineProperty(event, SHORTCUT_EVENT_CONTEXT, {
      value: eventContext,
      configurable: true,
    });

    // ShortcutManager owns dispatch once initialized. First lazy activation
    // happens after this event has propagated, so delegate only that event once.
    await this._loadShortcutFeature(isEscape);
    if (!shortcutManagerWasInitialized && shortcutManager.initialized) {
      shortcutManager.handleKeyboardEvent(event);
    }
  }

  async _handleTextFieldFocus(event) {
    if (this.handledTextFieldFocusEvents.has(event)) return;
    this.handledTextFieldFocusEvents.add(event);

    const origin = getEventOrigin(event);
    if (isExtensionShadowUiEvent(event, origin)) return;
    for (const root of getOpenShadowRoots(event)) this._addTextFieldShadowRootListener(root);

    const field = findTextField(origin);
    const isEligibleInput = origin?.tagName === 'INPUT'
      ? isTextFieldIconEligible(origin)
      : isTextFieldIconEligible(origin) || isTextFieldIconEligible(field);
    if (isEligibleInput) {
      const { loadFeature } = await import('./chunks/lazy-features.js');
      await loadFeature('textFieldIcon');
    }
  }

  async _syncFocusedTextField() {
    const activeElement = getDeepActiveElement();
    let root = activeElement?.getRootNode?.();
    const shadowRoots = [];
    while (root?.host) {
      if (root.host.id === UI_HOST_IDS.MAIN || root.host.id === UI_HOST_IDS.IFRAME) return;
      if (root.mode === 'open') shadowRoots.push(root);
      root = root.host.getRootNode?.();
    }
    for (const shadowRoot of shadowRoots) this._addTextFieldShadowRootListener(shadowRoot);

    const field = findTextField(activeElement);
    const isEligibleInput = activeElement?.tagName === 'INPUT'
      ? isTextFieldIconEligible(activeElement)
      : isTextFieldIconEligible(activeElement) || isTextFieldIconEligible(field);
    if (!isEligibleInput) return;

    try {
      const { loadFeature } = await import('./chunks/lazy-features.js');
      await loadFeature('textFieldIcon');
    } catch (error) {
      logger.error('Failed to activate text field icon for the focused field:', error);
    }
  }

  async _handleContextMenu() {
    if (await this.exclusionChecker.isFeatureAllowed('selectElement')) {
      const { loadFeature } = await import('./chunks/lazy-features.js');
      await loadFeature('selectElement');
    }
  }

  _handleScroll() {}

  cleanup() {
    for (const { eventType, handler } of this.activeListeners.values()) {
      document.removeEventListener(eventType, handler);
    }
    this.activeListeners.clear();
    this._removeTextFieldShadowRootListeners();
    this.handledTextFieldFocusEvents = new WeakSet();
    this.isInitialized = false;
  }
}

export const interactionCoordinator = new InteractionCoordinator();
export default interactionCoordinator;
