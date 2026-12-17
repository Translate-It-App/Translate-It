import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  loadFeature: vi.fn(),
  translateFieldViaSmartHandler: vi.fn(),
  sendMessage: vi.fn(),
  settingsGet: vi.fn(),
  settingsOnChange: vi.fn(),
  settingsCallbacks: new Map(),
  settingValues: new Map(),
  storageChangeListener: null,
  pageEventBusOn: vi.fn(),
  pageEventBusEmit: vi.fn(),
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    init: vi.fn(),
    operation: vi.fn(),
  })),
}));

vi.mock('@/core/memory/ResourceTracker.js', () => ({
  default: class ResourceTracker {
    constructor() {
      this.resources = [];
    }

    addEventListener(target, event, handler, options) {
      target.addEventListener(event, handler, options || undefined);
      this.resources.push({ target, event, handler, options });
    }

    trackResource() {}

    cleanup() {
      for (const { target, event, handler, options } of this.resources.splice(0)) {
        target.removeEventListener(event, handler, options || undefined);
      }
    }

    destroy() {
      this.cleanup();
    }
  },
}));

vi.mock('@/shared/managers/SettingsManager.js', () => ({
  settingsManager: {
    initialize: vi.fn().mockResolvedValue(undefined),
    refreshSettings: vi.fn().mockResolvedValue(undefined),
    get: (...args) => mocks.settingsGet(...args),
    onChange: (...args) => mocks.settingsOnChange(...args),
    isExtensionEnabled: vi.fn(() => true),
  },
}));

vi.mock('@/features/exclusion/utils/exclusion-utils.js', () => ({
  checkUrlExclusionAsync: vi.fn(() => Promise.resolve(false)),
  getPageUrlForExclusion: (url) => url,
}));

vi.mock('@/shared/storage/core/StorageCore.js', () => ({
  storageManager: {
    on: vi.fn((event, listener) => {
      mocks.storageChangeListener = listener;
    }),
    off: vi.fn(),
  },
}));

vi.mock('@/core/PageEventBus.js', () => ({
  pageEventBus: {
    on: mocks.pageEventBusOn,
    emit: mocks.pageEventBusEmit,
  },
}));

vi.mock('@/core/content-scripts/chunks/lazy-features.js', () => ({
  loadFeature: (...args) => mocks.loadFeature(...args),
}));

vi.mock('@/handlers/smartTranslationIntegration.js', () => ({
  translateFieldViaSmartHandler: (...args) => mocks.translateFieldViaSmartHandler(...args),
}));

vi.mock('@/shared/messaging/core/UnifiedMessaging.js', () => ({
  sendMessage: (...args) => mocks.sendMessage(...args),
}));

vi.mock('@/shared/messaging/core/MessageActions.js', () => ({
  MessageActions: {
    TRANSLATE: 'TRANSLATE',
    CANCEL_TRANSLATION: 'CANCEL_TRANSLATION',
  },
}));

vi.mock('@/shared/messaging/core/MessagingCore.js', () => ({
  MessageFormat: {
    create: vi.fn((action, data, context) => ({ action, data, context })),
  },
  MessagingContexts: { CONTENT: 'content' },
}));

vi.mock('@/shared/config/config.js', () => ({
  CONFIG: { TEXT_FIELD_SHORTCUT: 'Ctrl+Shift+?' },
  TranslationMode: { Field: 'field' },
  getEffectiveProviderAsync: vi.fn(() => Promise.resolve('provider')),
}));

vi.mock('@/utils/UtilsFactory.js', () => ({
  utilsFactory: {
    getBrowserUtils: vi.fn(() => Promise.resolve({
      detectPlatform: vi.fn(() => 'WINDOWS'),
    })),
    getUIUtils: vi.fn(() => Promise.resolve({
      isUrlExcluded: () => false,
      isUrlExcluded_TEXT_FIELDS_ICON: () => false,
    })),
  },
}));

vi.mock('@/core/managers/core/NotificationManager.js', () => ({
  default: class NotificationManager {},
}));

vi.mock('@/shared/error-management/ErrorHandler.js', () => ({
  ErrorHandler: {
    getInstance: vi.fn(() => ({ handle: vi.fn() })),
  },
}));

vi.mock('@/shared/constants/detection.js', () => ({
  INPUT_TYPES: {
    ALL_TEXT_FIELDS: ['text', 'search', 'tel', 'url', 'email', 'password', 'number'],
    DOUBLE_CLICK_ICON_ELIGIBLE: ['text', 'search'],
  },
}));

import interactionCoordinator from './InteractionCoordinator.js';
import { ShortcutHandler } from '@/features/shortcuts/handlers/ShortcutHandler.js';
import { shortcutManager } from '@/core/managers/content/shortcuts/ShortcutManager.js';
import { FieldShortcutManager } from '@/features/text-field-interaction/managers/FieldShortcutManager.js';
import { FeatureManager } from '@/core/managers/content/FeatureManager.js';

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

function configureSettings() {
  mocks.settingsCallbacks.clear();
  mocks.settingValues.clear();
  mocks.settingsOnChange.mockImplementation((key, callback) => {
    const callbacks = mocks.settingsCallbacks.get(key) || new Set();
    callbacks.add(callback);
    mocks.settingsCallbacks.set(key, callbacks);
    return () => callbacks.delete(callback);
  });
  mocks.settingsGet.mockImplementation((key, fallback) => {
    if (mocks.settingValues.has(key)) return mocks.settingValues.get(key);
    if (key === 'EXTENSION_ENABLED') return true;
    if (key === 'ENABLE_SHORTCUT_FOR_TEXT_FIELDS') return true;
    if (key === 'TEXT_FIELD_SHORTCUT') return 'Ctrl+Shift+?';
    if (key === 'SOURCE_LANGUAGE') return 'auto';
    if (key === 'TARGET_LANGUAGE') return 'fa';
    return fallback;
  });
}

function changeSetting(key, value) {
  mocks.settingValues.set(key, value);
  for (const callback of mocks.settingsCallbacks.get(key) || []) callback(value, undefined, key);
}

async function changeSettingAndWait(key, value) {
  mocks.settingValues.set(key, value);
  await Promise.all(Array.from(mocks.settingsCallbacks.get(key) || [], callback => (
    callback(value, undefined, key)
  )));
}

function createEvent(key = '?', modifiers = {}) {
  return new KeyboardEvent('keydown', {
    key,
    code: ['/', '?'].includes(key) ? 'Slash' : `Key${key.toUpperCase()}`,
    ctrlKey: modifiers.ctrlKey ?? key === '?',
    altKey: modifiers.altKey ?? false,
    shiftKey: modifiers.shiftKey ?? key === '?',
    metaKey: modifiers.metaKey ?? false,
    repeat: modifiers.repeat ?? false,
    bubbles: true,
    cancelable: true,
  });
}

function dispatchFieldEvent(target, event) {
  target.dispatchEvent(event);
}

describe('Ctrl+Shift+? dispatch characterization', () => {
  let coordinator;
  let handler;
  let featureManager;
  let executeSpy;
  let delegatedKeyboardSpy;
  let focusedFieldSyncSpy;
  let keyboardHandler;
  let pendingKeyboardEvents;
  let textarea;

  beforeEach(() => {
    vi.clearAllMocks();
    configureSettings();
    ShortcutHandler.enableGlobally();
    mocks.translateFieldViaSmartHandler.mockResolvedValue(undefined);
    mocks.sendMessage.mockResolvedValue({ success: true });
    mocks.loadFeature.mockImplementation(async (featureName) => (
      featureName === 'shortcut' ? handler : undefined
    ));

    textarea = document.createElement('textarea');
    textarea.value = 'hello';
    document.body.appendChild(textarea);
    textarea.focus();

    coordinator = interactionCoordinator;
    pendingKeyboardEvents = [];
    keyboardHandler = coordinator.handlers.shortcut;
    coordinator.handlers.shortcut = (...args) => {
      const pending = keyboardHandler(...args);
      pendingKeyboardEvents.push(pending);
      return pending;
    };
    const syncFocusedTextField = coordinator._syncFocusedTextField.bind(coordinator);
    focusedFieldSyncSpy = vi.spyOn(coordinator, '_syncFocusedTextField')
      .mockImplementation((...args) => syncFocusedTextField(...args));
    executeSpy = vi.spyOn(FieldShortcutManager.prototype, 'execute');
  });

  afterEach(async () => {
    coordinator?.cleanup();
    await Promise.all(focusedFieldSyncSpy?.mock.results.map(({ value }) => value) || []);
    await Promise.all(pendingKeyboardEvents || []);
    await FeatureManager.resetInstance();
    if (handler?.isActive) await handler.deactivate();
    ShortcutHandler.destroyInstance();
    if (shortcutManager.initialized) shortcutManager.cleanup();
    executeSpy?.mockRestore();
    delegatedKeyboardSpy?.mockRestore();
    focusedFieldSyncSpy?.mockRestore();
    if (coordinator && keyboardHandler) coordinator.handlers.shortcut = keyboardHandler;
    textarea?.remove();
  });

  async function waitForFocusedFieldReconciliation() {
    await vi.waitFor(() => expect(focusedFieldSyncSpy).toHaveBeenCalled());
    await Promise.all(focusedFieldSyncSpy.mock.results.map(({ value }) => value));
  }

  function mockLazyShortcutActivation() {
    mocks.loadFeature.mockImplementation(async (featureName) => {
      if (featureName !== 'shortcut') return undefined;
      handler = ShortcutHandler.getInstance({ featureManager: {} });
      await handler.activate();
      return handler;
    });
  }

  async function activateShortcutWiring() {
    handler = ShortcutHandler.getInstance({ featureManager: {} });
    await handler.activate();
    delegatedKeyboardSpy = vi.spyOn(handler, 'handleKeyboardEvent');
    mocks.shortcutHandler = handler;
    await coordinator.initialize();
  }

  it('dispatches one activated Ctrl+Shift+? through canonical ownership', async () => {
    await activateShortcutWiring();
    const event = createEvent();
    const preventDefault = vi.spyOn(event, 'preventDefault');
    const stopPropagation = vi.spyOn(event, 'stopPropagation');
    const stopImmediatePropagation = vi.spyOn(event, 'stopImmediatePropagation');

    dispatchFieldEvent(textarea, event);
    await nextTask();
    await nextTask();

    expect(mocks.translateFieldViaSmartHandler).toHaveBeenCalledTimes(1);
    expect(delegatedKeyboardSpy).not.toHaveBeenCalled();
    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
    expect(preventDefault).toHaveBeenCalled();
    expect(stopPropagation).toHaveBeenCalled();
    expect(stopImmediatePropagation).toHaveBeenCalled();
  });

  it('scales one canonical execution per separate Ctrl+Shift+? event', async () => {
    await activateShortcutWiring();

    dispatchFieldEvent(textarea, createEvent());
    await nextTask();
    await nextTask();
    dispatchFieldEvent(textarea, createEvent());
    await nextTask();
    await nextTask();

    expect(mocks.translateFieldViaSmartHandler).toHaveBeenCalledTimes(2);
    expect(executeSpy).toHaveBeenCalledTimes(2);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('does not start Field translation for unrelated keydown', async () => {
    await activateShortcutWiring();

    dispatchFieldEvent(textarea, createEvent('a'));
    await nextTask();
    await nextTask();

    expect(mocks.translateFieldViaSmartHandler).not.toHaveBeenCalled();
    expect(executeSpy).not.toHaveBeenCalled();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('keeps Double Escape available while text-field shortcuts are disabled', async () => {
    changeSetting('ENABLE_SHORTCUT_FOR_TEXT_FIELDS', false);
    await activateShortcutWiring();
    const revertExecute = vi.spyOn(shortcutManager.revertShortcut, 'execute').mockResolvedValue({ success: true });
    const firstEscape = createEvent('Escape');
    const secondEscape = createEvent('Escape');

    dispatchFieldEvent(textarea, createEvent());
    dispatchFieldEvent(textarea, firstEscape);
    await nextTask();
    dispatchFieldEvent(textarea, secondEscape);
    await nextTask();

    expect(mocks.translateFieldViaSmartHandler).not.toHaveBeenCalled();
    expect(revertExecute).toHaveBeenCalledTimes(1);
    expect(firstEscape.defaultPrevented).toBe(false);
    expect(secondEscape.defaultPrevented).toBe(false);
  });

  it('keeps Double Escape active after the FeatureManager processes a runtime text-field shortcut change', async () => {
    featureManager = FeatureManager.getInstance();
    mocks.loadFeature.mockImplementation((featureName, force) => (
      featureManager.requestFeatureActivation(featureName, force)
    ));
    handler = await featureManager.requestFeatureActivation('shortcut');
    await coordinator.initialize();
    await waitForFocusedFieldReconciliation();
    coordinator.revertMightBeNeeded = true;
    await coordinator.sync();

    expect(featureManager.isFeatureActive('shortcut')).toBe(true);
    expect(handler.isActive).toBe(true);

    await changeSettingAndWait('ENABLE_SHORTCUT_FOR_TEXT_FIELDS', false);
    await mocks.storageChangeListener({
      key: 'ENABLE_SHORTCUT_FOR_TEXT_FIELDS',
      newValue: false,
    });

    expect(featureManager.isFeatureActive('shortcut')).toBe(true);
    expect(handler.isActive).toBe(true);
    expect(shortcutManager.initialized).toBe(true);

    const revertExecute = vi.spyOn(shortcutManager.revertShortcut, 'execute').mockResolvedValue({ success: true });

    dispatchFieldEvent(textarea, createEvent('Escape'));
    await nextTask();
    dispatchFieldEvent(textarea, createEvent('Escape'));
    await nextTask();
    await vi.waitFor(() => expect(revertExecute).toHaveBeenCalledTimes(1));

    dispatchFieldEvent(textarea, createEvent());
    await nextTask();
    await nextTask();

    expect(revertExecute).toHaveBeenCalledTimes(1);
    expect(executeSpy).not.toHaveBeenCalled();
    expect(mocks.translateFieldViaSmartHandler).not.toHaveBeenCalled();
  });

  it('does not manually redispatch Escape after ShortcutManager is initialized', async () => {
    await activateShortcutWiring();
    const dispatchSpy = vi.spyOn(shortcutManager, 'handleKeyboardEvent');
    const event = createEvent('Escape');

    coordinator.revertMightBeNeeded = true;
    await coordinator._handleKeyboardInteraction(event);

    expect(dispatchSpy).not.toHaveBeenCalled();
    dispatchSpy.mockRestore();
  });

  it('delegates first lazy Escape once after ShortcutManager initializes', async () => {
    mockLazyShortcutActivation();
    await coordinator.initialize();
    await waitForFocusedFieldReconciliation();
    coordinator.revertMightBeNeeded = true;
    const dispatchSpy = vi.spyOn(shortcutManager, 'handleKeyboardEvent');

    await coordinator._handleKeyboardInteraction(createEvent('Escape'));

    expect(mocks.loadFeature).toHaveBeenCalledWith('shortcut', true);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    dispatchSpy.mockRestore();
  });

  it('characterizes first-event lazy activation separately', async () => {
    mockLazyShortcutActivation();
    await coordinator.initialize();
    await waitForFocusedFieldReconciliation();
    expect(mocks.loadFeature).not.toHaveBeenCalledWith('shortcut', expect.anything());

    dispatchFieldEvent(textarea, createEvent());
    await nextTask();
    await nextTask();

    expect(mocks.translateFieldViaSmartHandler).toHaveBeenCalledTimes(1);
    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.loadFeature).toHaveBeenCalledWith('shortcut', false);
  });

  it('uses a configured shortcut for first-event lazy activation', async () => {
    changeSetting('TEXT_FIELD_SHORTCUT', 'Alt+T');
    mockLazyShortcutActivation();
    await coordinator.initialize();
    await waitForFocusedFieldReconciliation();
    expect(mocks.loadFeature).not.toHaveBeenCalledWith('shortcut', expect.anything());

    dispatchFieldEvent(textarea, createEvent('t', { ctrlKey: false, altKey: true }));
    await nextTask();
    await nextTask();

    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(mocks.loadFeature.mock.calls.filter(([featureName]) => featureName === 'shortcut')).toHaveLength(1);
    expect(mocks.loadFeature).toHaveBeenCalledWith('textFieldIcon');
    expect(mocks.loadFeature).toHaveBeenCalledWith('shortcut', false);
    expect(mocks.translateFieldViaSmartHandler).toHaveBeenCalledTimes(1);
  });

  it('does not load shortcut feature for an unrelated key before lazy initialization', async () => {
    await coordinator.initialize();
    await waitForFocusedFieldReconciliation();

    dispatchFieldEvent(textarea, createEvent('a'));
    await nextTask();

    expect(mocks.loadFeature).toHaveBeenCalledWith('textFieldIcon');
    expect(mocks.loadFeature).not.toHaveBeenCalledWith('shortcut', expect.anything());
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('does not activate or execute a repeated configured shortcut while lazy', async () => {
    changeSetting('TEXT_FIELD_SHORTCUT', 'Alt+T');
    await coordinator.initialize();
    await waitForFocusedFieldReconciliation();

    dispatchFieldEvent(textarea, createEvent('t', { ctrlKey: false, altKey: true, repeat: true }));
    await nextTask();

    expect(mocks.loadFeature).toHaveBeenCalledWith('textFieldIcon');
    expect(mocks.loadFeature).not.toHaveBeenCalledWith('shortcut', expect.anything());
    expect(executeSpy).not.toHaveBeenCalled();
    expect(mocks.translateFieldViaSmartHandler).not.toHaveBeenCalled();
  });

  it('moves the registered shortcut when the setting changes', async () => {
    await activateShortcutWiring();
    const fieldShortcut = shortcutManager.shortcuts.get('Ctrl+Shift+?');
    changeSetting('TEXT_FIELD_SHORTCUT', 'Alt+T');

    expect(shortcutManager.shortcuts.has('Ctrl+Shift+?')).toBe(false);
    expect(shortcutManager.shortcuts.get('Alt+t')).toBe(fieldShortcut);
    expect(shortcutManager.shortcuts.has('escape')).toBe(true);
    expect(shortcutManager.shortcuts.has('a')).toBe(false);

    dispatchFieldEvent(textarea, createEvent());
    dispatchFieldEvent(textarea, createEvent('t', { ctrlKey: false, altKey: true, repeat: true }));
    dispatchFieldEvent(textarea, createEvent('t', { ctrlKey: false, altKey: true }));
    await nextTask();
    await nextTask();

    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(mocks.translateFieldViaSmartHandler).toHaveBeenCalledTimes(1);
    expect(mocks.loadFeature).toHaveBeenCalledTimes(1);
  });

  it('reconciles the latest setting after subscribing across initialization', async () => {
    const subscribe = mocks.settingsOnChange.getMockImplementation();
    let changedDuringFieldSubscription = false;
    mocks.settingsOnChange.mockImplementation((key, callback, ...args) => {
      const unsubscribe = subscribe(key, callback, ...args);
      if (key === 'TEXT_FIELD_SHORTCUT' && !changedDuringFieldSubscription) {
        changedDuringFieldSubscription = true;
        changeSetting(key, 'Alt+T');
      }
      return unsubscribe;
    });

    await activateShortcutWiring();
    const fieldShortcut = shortcutManager.ctrlSlashShortcut;

    expect(shortcutManager.shortcuts.has('Ctrl+Shift+?')).toBe(false);
    expect(shortcutManager.shortcuts.get('Alt+t')).toBe(fieldShortcut);

    dispatchFieldEvent(textarea, createEvent('t', { ctrlKey: false, altKey: true }));
    await nextTask();
    await nextTask();

    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(mocks.translateFieldViaSmartHandler).toHaveBeenCalledTimes(1);
  });

  it('keeps Escape reserved when configured as the field shortcut, then rebinds to a valid key', async () => {
    changeSetting('TEXT_FIELD_SHORTCUT', 'Escape');
    await activateShortcutWiring();
    const revertShortcut = shortcutManager.revertShortcut;
    const fieldShortcut = shortcutManager.ctrlSlashShortcut;

    expect(shortcutManager.shortcuts.get('escape')).toBe(revertShortcut);
    expect([...shortcutManager.shortcuts.values()]).not.toContain(fieldShortcut);

    changeSetting('TEXT_FIELD_SHORTCUT', 'Alt+T');

    expect(shortcutManager.shortcuts.get('escape')).toBe(revertShortcut);
    expect(shortcutManager.shortcuts.get('Alt+t')).toBe(fieldShortcut);

    changeSetting('TEXT_FIELD_SHORTCUT', 'Escape');

    expect(shortcutManager.shortcuts.get('escape')).toBe(revertShortcut);
    expect(shortcutManager.shortcuts.has('Alt+t')).toBe(false);

    changeSetting('TEXT_FIELD_SHORTCUT', 'Alt+T');

    expect(shortcutManager.shortcuts.get('escape')).toBe(revertShortcut);
    expect(shortcutManager.shortcuts.get('Alt+t')).toBe(fieldShortcut);
  });

  it('preserves an unrelated handler when the field shortcut collides with it', async () => {
    changeSetting('TEXT_FIELD_SHORTCUT', 'Alt+T');
    const unrelatedHandler = { shouldExecute: vi.fn(), execute: vi.fn() };
    shortcutManager.registerShortcut('Alt+T', unrelatedHandler);
    await activateShortcutWiring();
    const fieldShortcut = shortcutManager.ctrlSlashShortcut;

    expect(shortcutManager.shortcuts.get('Alt+t')).toBe(unrelatedHandler);
    expect([...shortcutManager.shortcuts.values()]).not.toContain(fieldShortcut);

    changeSetting('TEXT_FIELD_SHORTCUT', 'Cmd+T');

    expect(shortcutManager.shortcuts.get('Alt+t')).toBe(unrelatedHandler);
    expect(shortcutManager.shortcuts.get('Meta+t')).toBe(fieldShortcut);
  });

  it('matches Cmd independently from Ctrl and keeps exact complex modifiers', async () => {
    changeSetting('TEXT_FIELD_SHORTCUT', 'Cmd+Shift+T');
    await activateShortcutWiring();

    dispatchFieldEvent(textarea, createEvent('t', { ctrlKey: true, shiftKey: true }));
    dispatchFieldEvent(textarea, createEvent('t', { metaKey: true, shiftKey: true }));
    await nextTask();
    await nextTask();

    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(mocks.translateFieldViaSmartHandler).toHaveBeenCalledTimes(1);
  });
});
