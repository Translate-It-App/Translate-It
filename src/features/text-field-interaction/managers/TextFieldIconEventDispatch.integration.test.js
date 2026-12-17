import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h } from 'vue';

const mockStore = {
  activeIcons: [],
  isIconActive: false,
  iconCount: 0,
  addIcon: vi.fn(),
  removeIcon: vi.fn(),
  clearAllIcons: vi.fn(),
  markIconClicked: vi.fn(),
  getIcon: vi.fn(),
  hasIcon: vi.fn(),
  getInfo: vi.fn(() => ({})),
};

const { mockTranslateFieldViaSmartHandler } = vi.hoisted(() => ({
  mockTranslateFieldViaSmartHandler: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    init: vi.fn(),
  })),
}));

vi.mock('@/core/memory/ResourceTracker.js', () => ({
  default: class ResourceTracker {
    constructor() {
      this.resources = [];
    }

    addEventListener(target, event, handler, options) {
      if (typeof target.addEventListener === 'function') {
        target.addEventListener(event, handler, options);
        this.resources.push({ target, event, handler, options });
        return;
      }

      const unsubscribe = target.on(event, handler);
      this.resources.push({ unsubscribe });
    }

    trackResource() {}

    cleanup() {
      for (const resource of this.resources.splice(0)) {
        if (resource.unsubscribe) {
          resource.unsubscribe();
        } else {
          const { target, event, handler, options } = resource;
          target.removeEventListener(event, handler, options);
        }
      }
    }

    destroy() {
      this.cleanup();
    }
  },
}));

vi.mock('@/shared/config/config.js', () => ({
  state: {
    preventTextFieldIconCreation: false,
    activeTranslateIcon: null,
  },
}));

vi.mock('@/core/extensionContext.js', () => ({
  ExtensionContextManager: {
    isValidSync: vi.fn(() => true),
    isContextError: vi.fn(() => false),
  },
  default: {
    isValidSync: vi.fn(() => true),
    isContextError: vi.fn(() => false),
  },
}));

vi.mock('@/utils/UtilsFactory.js', () => ({
  utilsFactory: {
    getI18nUtils: vi.fn(async () => {
      const { createI18n } = await import('vue-i18n');
      return { i18nPlugin: createI18n({ legacy: false, locale: 'en', messages: { en: {} } }) };
    }),
    getBrowserUtils: vi.fn(async () => ({
      detectSite: () => 'default',
      Site: { Youtube: 'youtube' },
    })),
  },
}));

vi.mock('../utils/PositionCalculator.js', () => ({
  PositionCalculator: {
    calculateOptimalPosition: vi.fn(() => ({
      top: 10,
      left: 10,
      placement: 'top-right',
    })),
  },
}));

vi.mock('../config/positioning.js', () => ({
  textFieldIconConfig: {
    detection: { authKeywords: [] },
    positioning: { defaultPositioningMode: 'absolute' },
    attachment: { resizeObserver: { enabled: false }, intersectionObserver: { enabled: false } },
  },
}));

vi.mock('@/features/exclusion/core/ExclusionChecker.js', () => ({
  ExclusionChecker: { getInstance: vi.fn(() => ({
    initialize: vi.fn().mockResolvedValue(undefined),
    isFeatureAllowed: vi.fn(() => Promise.resolve(true)),
  })) },
}));

vi.mock('@/shared/services/ElementDetectionService.js', () => ({
  default: {},
}));

vi.mock('@/shared/managers/SettingsManager.js', () => ({
  settingsManager: {
    get: vi.fn((key, fallback) => (
      key === 'EXTENSION_ENABLED' || key === 'TRANSLATE_ON_TEXT_FIELDS' ? true : fallback
    )),
    isExtensionEnabled: vi.fn(() => true),
    onChange: vi.fn(() => vi.fn()),
  },
}));

vi.mock('@/handlers/smartTranslationIntegration.js', () => ({
  translateFieldViaSmartHandler: mockTranslateFieldViaSmartHandler,
}));

vi.mock('@/handlers/smart-translation/translationErrorOwnership.js', () => ({
  isFieldTranslationRequestError: vi.fn(() => false),
}));

vi.mock('../utils/FieldTranslationErrorPresenter.js', () => ({
  getFieldTranslationErrorPresentation: vi.fn(),
}));

vi.mock('../stores/textFieldInteraction.js', () => ({
  useTextFieldInteractionStore: vi.fn(() => mockStore),
}));

vi.mock('@/composables/core/useResourceTracker.js', () => ({
  useResourceTracker: vi.fn(() => {
    const disposers = [];
    return {
      addEventListener: (target, event, handler) => {
        const unsubscribe = target.on(event, handler);
        if (unsubscribe) disposers.push(unsubscribe);
      },
      trackResource: vi.fn(),
      cleanup: () => disposers.splice(0).forEach(dispose => dispose()),
    };
  }),
}));

vi.mock('@/composables/shared/useUnifiedI18n.js', () => ({
  useUnifiedI18n: () => ({ t: key => key }),
}));

vi.mock('@/store/modules/mobile.js', () => ({
  useMobileStore: () => ({ isFullscreen: false }),
}));

vi.mock('@/features/settings/stores/settings.js', () => ({
  useSettingsStore: () => ({ isInitialized: true, isDarkTheme: false, settings: {} }),
}));

vi.mock('@/apps/content/composables/useContentAppLocalization.js', () => ({
  useContentAppLocalization: () => ({ toastRTL: false, updateToastRTL: vi.fn() }),
}));

vi.mock('@/apps/content/composables/useContentAppUIState.js', async () => {
  const { ref } = await import('vue');
  return {
    useContentAppUIState: () => ({
      isTopFrame: false, shouldShowGlobalUI: ref(false), isSelectModeActive: ref(false),
      isScreenCaptureActive: ref(false), isFullscreen: ref(false), isExtensionEnabled: ref(true),
      showDesktopFab: ref(false), showMobileFab: ref(false), isMobileUI: ref(false),
    }),
  };
});

vi.mock('@/apps/content/composables/useContentAppNotifications.js', () => ({
  useContentAppNotifications: vi.fn(),
}));

vi.mock('@/apps/content/composables/useContentAppPageTranslation.js', () => ({
  useContentAppPageTranslation: vi.fn(),
}));

vi.mock('@/apps/content/composables/useContentAppLifecycle.js', () => ({
  useContentAppLifecycle: vi.fn(),
}));

vi.mock('@/apps/content/composables/useDesktopFabVisibility.js', async () => {
  const { ref } = await import('vue');
  return {
    useDesktopFabVisibility: () => ({
      isReady: ref(false), isDismissed: ref(false), dismiss: vi.fn(), setChildPresence: vi.fn(),
      getStatus: vi.fn(), setOverride: vi.fn(),
    }),
  };
});

vi.mock('@/features/windows/composables/useWindowsManager.js', async () => {
  const { ref } = await import('vue');
  return {
    useWindowsManager: () => ({
      translationWindows: ref([]), translationIcons: ref([]),
      onTranslationIconClick: vi.fn(), onTranslationWindowClose: vi.fn(),
      onTranslationWindowSpeak: vi.fn(), onTranslationIconClose: vi.fn(),
      setupEventListeners: vi.fn(), cleanupEventListeners: vi.fn(),
    }),
  };
});

import { pageEventBus } from '@/core/PageEventBus.js';
import { useContentAppTextFieldIcons } from '@/apps/content/composables/useContentAppTextFieldIcons.js';
import { useTextFieldIcon } from '../composables/useTextFieldIcon.js';
import { TextFieldIconManager } from './TextFieldIconManager.js';
import TextFieldIcon from '../components/TextFieldIcon.vue';
import { TextFieldHandler } from '../handlers/TextFieldHandler.js';

describe('TextFieldIconManager event dispatch characterization', () => {
  let manager;
  let executeFromEvent;
  let executeTranslation;
  const apps = [];
  const targets = [];

  function withSetup(composable, render = () => null, mount = true) {
    let result;
    const app = createApp({
      setup() {
        result = composable();
        return render;
      },
    });
    apps.push(app);
    if (mount) {
      app.mount(document.createElement('div'));
      return result;
    }
    return target => app.mount(target);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockTranslateFieldViaSmartHandler.mockResolvedValue(undefined);
    TextFieldIconManager.resetInstance();
    manager = TextFieldIconManager.getInstance();
    executeFromEvent = vi.spyOn(manager, 'executeTranslationFromEvent');
    executeTranslation = vi.spyOn(manager, 'executeTranslation');
  });

  afterEach(() => {
    apps.splice(0).forEach(app => app.unmount());
    targets.splice(0).forEach(target => target.remove());
    executeFromEvent?.mockRestore();
    executeTranslation?.mockRestore();
    TextFieldIconManager.resetInstance();
  });

  function registerIcon(id) {
    const targetElement = document.createElement('textarea');
    targetElement.value = 'page content';
    document.body.appendChild(targetElement);
    targets.push(targetElement);
    manager.activeIcons.set(targetElement, { id, targetElement });
  }

  async function waitForTranslation() {
    await vi.waitFor(() => expect(executeTranslation).toHaveBeenCalledTimes(1));
    await executeTranslation.mock.results[0].value;
  }

  it('characterizes Vue text-field producer dispatch count', async () => {
    registerIcon('icon-vue');
    const icon = withSetup(() => useTextFieldIcon());
    icon.initialize(pageEventBus);

    icon.handleIconClick('icon-vue');
    await waitForTranslation();

    expect(executeFromEvent).toHaveBeenCalledTimes(1);
    expect(executeFromEvent).toHaveBeenNthCalledWith(1, { id: 'icon-vue' });
    expect(executeTranslation).toHaveBeenCalledTimes(1);
    expect(mockTranslateFieldViaSmartHandler).toHaveBeenCalledTimes(1);
  });

  it('characterizes ContentApp producer dispatch count', async () => {
    registerIcon('icon-content-app');
    const icon = withSetup(() => useContentAppTextFieldIcons({ addEventListener: vi.fn() }));

    icon.onIconClick('icon-content-app');
    await waitForTranslation();

    expect(executeFromEvent).toHaveBeenCalledTimes(1);
    expect(executeFromEvent).toHaveBeenNthCalledWith(1, { id: 'icon-content-app' });
    expect(executeTranslation).toHaveBeenCalledTimes(1);
    expect(mockTranslateFieldViaSmartHandler).toHaveBeenCalledTimes(1);
  });

  it('renders one top-frame icon when the Vue consumer becomes ready after cold activation', async () => {
    const core = new EventTarget();
    core.vueLoaded = false;
    window.translateItContentCore = core;
    window.pageEventBus = pageEventBus;
    const field = document.body.appendChild(document.createElement('textarea'));
    targets.push(field);
    field.focus();

    let icons;
    const mountConsumer = withSetup(() => {
      icons = useContentAppTextFieldIcons({
        addEventListener: (target, event, handler) => target.on(event, handler),
      });
      return icons;
    }, () => icons.activeIcons.value.map(icon => h(TextFieldIcon, {
      key: icon.id,
      id: icon.id,
      position: icon.position,
      visible: icon.visible,
      targetElement: icon.targetElement,
      attachmentMode: icon.attachmentMode,
      positioningMode: icon.positioningMode,
    })), false);
    const mount = document.body.appendChild(document.createElement('div'));

    const handler = new TextFieldHandler();
    const registrations = [];
    const stopListening = pageEventBus.on('add-field-icon', detail => registrations.push(detail));
    try {
      vi.useFakeTimers();
      expect(await handler.activate()).toBe(true);
      await vi.advanceTimersByTimeAsync(6100);
      expect(document.activeElement).toBe(field);
      expect(registrations).toHaveLength(0);

      mountConsumer(mount);
      core.vueLoaded = true;
      core.dispatchEvent(new Event('vue-loaded'));
      await vi.waitFor(() => expect(mount.querySelectorAll('.ti-field-icon')).toHaveLength(1));
      expect(registrations).toHaveLength(1);
      expect(registrations[0].targetElement).toBe(field);
      expect(mount.querySelectorAll('.ti-field-icon')).toHaveLength(1);
      expect(handler.textFieldIconManager.activeIcons.size).toBe(1);
    } finally {
      stopListening();
      await handler.deactivate();
      mount.remove();
      delete window.translateItContentCore;
      vi.useRealTimers();
    }
  });

  it('lazily mounts iframe UI and renders the first focused field icon through the real event bus', async () => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    const { IFrameContentScriptCore } = await import('@/core/content-scripts/IFrameContentScriptCore.js');
    const { cleanupVueApp } = await import('@/core/content-scripts/chunks/lazy-vue-app.js');
    const { interactionCoordinator } = await import('@/core/content-scripts/InteractionCoordinator.js');
    const { FeatureManager } = await import('@/core/managers/content/FeatureManager.js');
    const { UI_HOST_IDS } = await import('@/shared/constants/ui.js');
    const core = IFrameContentScriptCore();
    const ensureTextFieldIconUI = vi.spyOn(core, 'ensureTextFieldIconUI');
    const emittedFieldIcons = [];
    const stopListening = pageEventBus.on('add-field-icon', detail => emittedFieldIcons.push(detail));
    const field = document.body.appendChild(document.createElement('textarea'));
    window.translateItContentCore = core;
    const featureManager = FeatureManager.getInstance();
    await featureManager.initialize();

    try {
      expect(document.getElementById(UI_HOST_IDS.IFRAME)).toBeNull();
      await interactionCoordinator.initialize();
      field.focus();
      await vi.waitFor(() => expect(featureManager.isFeatureActive('textFieldIcon')).toBe(true));
      const handler = featureManager.getFeatureHandler('textFieldIcon');
      expect(document.activeElement).toBe(field);
      expect(window.pageEventBus).toBe(pageEventBus);
      expect(pageEventBus.wrappedCallbacks.get('add-field-icon')?.size).toBeGreaterThan(0);
      const host = document.getElementById(UI_HOST_IDS.IFRAME);
      expect(host).not.toBeNull();
      await vi.waitFor(() => expect(emittedFieldIcons).toHaveLength(1));
      expect(emittedFieldIcons[0].targetElement).toBe(field);
      expect(emittedFieldIcons[0].targetElement.isConnected).toBe(true);
      await vi.waitFor(() => expect(handler.textFieldIconManager.activeIcons.has(field)).toBe(true));
      await vi.waitFor(() => expect(host.shadowRoot.querySelector(`.ti-field-icon[data-id="${emittedFieldIcons[0].id}"]`)).not.toBeNull());
      const attachment = handler.textFieldIconManager.iconAttachments.get(emittedFieldIcons[0].id);
      expect(attachment.isAttached).toBe(true);
      expect(handler.textFieldIconManager.activeIcons.get(field).visible).toBe(true);
      expect(host.shadowRoot.querySelector(`.ti-field-icon[data-id="${emittedFieldIcons[0].id}"]`).isConnected).toBe(true);
      expect(host.shadowRoot.querySelectorAll('.ti-field-icon')).toHaveLength(1);
      expect(document.querySelectorAll(`#${UI_HOST_IDS.IFRAME}`)).toHaveLength(1);
      const iconListenerCount = pageEventBus.wrappedCallbacks.get('add-field-icon').size;
      const iconId = emittedFieldIcons[0].id;
      const originalAttachment = handler.textFieldIconManager.iconAttachments.get(iconId);
      field.blur();
      field.focus();
      await vi.waitFor(() => expect(document.activeElement).toBe(field));
      expect(ensureTextFieldIconUI).toHaveBeenCalled();
      expect(pageEventBus.wrappedCallbacks.get('add-field-icon').size).toBe(iconListenerCount);
      expect(host.shadowRoot.querySelectorAll('.ti-field-icon')).toHaveLength(1);
      expect(handler.isActive).toBe(true);
      expect(emittedFieldIcons).toHaveLength(1);
      expect(core.vueLoaded).toBe(false);

      let removedHost = host;
      let addIconCallbacks = new Set(pageEventBus.wrappedCallbacks.get('add-field-icon').keys());
      for (let recovery = 0; recovery < 2; recovery++) {
        removedHost.remove();
        field.blur();
        expect(handler.textFieldIconManager.activeIcons.get(field).id).toBe(iconId);
        expect(handler.textFieldIconManager.iconAttachments.get(iconId)).toBe(originalAttachment);
        field.focus();
        await vi.waitFor(() => {
          const currentHost = document.getElementById(UI_HOST_IDS.IFRAME);
          expect(currentHost).not.toBeNull();
          expect(currentHost).not.toBe(removedHost);
          expect(currentHost.shadowRoot.querySelector(`.ti-field-icon[data-id="${iconId}"]`)).not.toBeNull();
        });
        const recoveredHost = document.getElementById(UI_HOST_IDS.IFRAME);
        const recoveredAddIconCallbacks = new Set(pageEventBus.wrappedCallbacks.get('add-field-icon').keys());
        const renderedIcon = recoveredHost.shadowRoot.querySelector(`.ti-field-icon[data-id="${iconId}"]`);
        expect(renderedIcon.localName).toBe('button');
        expect(renderedIcon.isConnected).toBe(true);
        expect(renderedIcon.getAttribute('aria-hidden')).toBe('false');
        expect(handler.textFieldIconManager.activeIcons.get(field).visible).toBe(true);
        expect(handler.textFieldIconManager.iconAttachments.get(iconId)).toBe(originalAttachment);
        expect(originalAttachment.isAttached).toBe(true);
        expect(handler.textFieldIconManager.activeIcons.size).toBe(1);
        expect(handler.textFieldIconManager.iconAttachments.size).toBe(1);
        expect(recoveredHost.shadowRoot.querySelectorAll('.ti-field-icon')).toHaveLength(1);
        expect(pageEventBus.wrappedCallbacks.get('add-field-icon').size).toBe(iconListenerCount);
        expect([...recoveredAddIconCallbacks].filter(callback => !addIconCallbacks.has(callback))).toHaveLength(1);
        expect([...addIconCallbacks].filter(callback => !recoveredAddIconCallbacks.has(callback))).toHaveLength(1);
        addIconCallbacks = recoveredAddIconCallbacks;
        expect(handler.isActive).toBe(true);
        removedHost = recoveredHost;
      }
      expect(document.querySelectorAll(`#${UI_HOST_IDS.IFRAME}`)).toHaveLength(1);
    } finally {
      await featureManager.deactivateFeature('textFieldIcon');
      interactionCoordinator.cleanup();
      cleanupVueApp();
      field.remove();
      stopListening();
      delete window.translateItContentCore;
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
    }
  });

  it('does not admit a text-field handler invalidated while iframe UI prerequisites are pending', async () => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    const { IFrameContentScriptCore } = await import('@/core/content-scripts/IFrameContentScriptCore.js');
    const { cleanupVueApp } = await import('@/core/content-scripts/chunks/lazy-vue-app.js');
    const { interactionCoordinator } = await import('@/core/content-scripts/InteractionCoordinator.js');
    const { FeatureManager } = await import('@/core/managers/content/FeatureManager.js');
    const { utilsFactory } = await import('@/utils/UtilsFactory.js');
    const { UI_HOST_IDS } = await import('@/shared/constants/ui.js');
    const { isFeatureLoaded } = await import('@/core/content-scripts/chunks/lazy-features.js');
    const core = IFrameContentScriptCore();
    window.translateItContentCore = core;
    const emittedFieldIcons = [];
    const stopListening = pageEventBus.on('add-field-icon', detail => emittedFieldIcons.push(detail));
    const baselineIconListeners = pageEventBus.wrappedCallbacks.get('add-field-icon')?.size || 0;
    const featureManager = FeatureManager.getInstance();
    await featureManager.initialize();
    const requestActivation = featureManager.requestFeatureActivation.bind(featureManager);
    let activationPromise;
    const requestSpy = vi.spyOn(featureManager, 'requestFeatureActivation').mockImplementation((...args) => {
      activationPromise = requestActivation(...args);
      return activationPromise;
    });
    let resolveI18n;
    utilsFactory.getI18nUtils.mockImplementationOnce(() => new Promise(resolve => { resolveI18n = resolve; }));
    const field = document.body.appendChild(document.createElement('textarea'));

    try {
      await interactionCoordinator.initialize();
      field.focus();
      await vi.waitFor(() => expect(resolveI18n).toBeDefined());
      expect(activationPromise).toBeDefined();

      await featureManager.deactivateFeature('textFieldIcon');
      const { createI18n } = await import('vue-i18n');
      resolveI18n({ i18nPlugin: createI18n({ legacy: false, locale: 'en', messages: { en: {} } }) });
      await activationPromise;

      expect(featureManager.isFeatureActive('textFieldIcon')).toBe(false);
      expect(featureManager.getFeatureHandler('textFieldIcon')).toBeUndefined();
      expect(isFeatureLoaded('textFieldIcon')).toBe(false);
      expect(emittedFieldIcons).toHaveLength(0);
      expect(core.vueLoaded).toBe(false);
      expect(document.getElementById(UI_HOST_IDS.IFRAME)).toBeNull();
      expect(pageEventBus.wrappedCallbacks.get('add-field-icon')?.size || 0).toBe(baselineIconListeners);
    } finally {
      await featureManager.deactivateFeature('textFieldIcon');
      interactionCoordinator.cleanup();
      cleanupVueApp();
      requestSpy.mockRestore();
      field.remove();
      stopListening();
      delete window.translateItContentCore;
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
    }
  });

  it('fails the real scoped loader closed without a page bus and succeeds after restoration', async () => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    const previousBus = window.pageEventBus;
    const { IFrameContentScriptCore } = await import('@/core/content-scripts/IFrameContentScriptCore.js');
    const { UI_HOST_IDS } = await import('@/shared/constants/ui.js');
    const core = IFrameContentScriptCore();
    try {
      window.pageEventBus = null;
      await expect(core.ensureTextFieldIconUI()).resolves.toBe(false);
      expect(document.getElementById(UI_HOST_IDS.IFRAME)).toBeNull();
      expect(core.vueLoaded).toBe(false);

      window.pageEventBus = pageEventBus;
      await expect(core.ensureTextFieldIconUI()).resolves.toBe(true);
      expect(document.getElementById(UI_HOST_IDS.IFRAME)).not.toBeNull();
      expect(core.vueLoaded).toBe(false);
    } finally {
      const { cleanupVueApp } = await import('@/core/content-scripts/chunks/lazy-vue-app.js');
      cleanupVueApp();
      window.pageEventBus = previousBus;
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
    }
  });

  it('accepts only connected add-field-icon targets owned by this document', () => {
    const listeners = new Map();
    const icon = withSetup(() => useContentAppTextFieldIcons({
      addEventListener: (_target, event, handler) => listeners.set(event, handler),
    }));
    const addFieldIcon = listeners.get('add-field-icon');
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const shadowTarget = document.createElement('textarea');
    shadow.appendChild(shadowTarget);
    document.body.appendChild(host);
    const detachedTarget = document.createElement('textarea');
    const otherDocumentTarget = document.implementation.createHTMLDocument().createElement('textarea');

    addFieldIcon({ id: 'shadow', targetElement: shadowTarget });
    addFieldIcon({ id: 'detached', targetElement: detachedTarget });
    addFieldIcon({ id: 'other-document', targetElement: otherDocumentTarget });

    expect(icon.activeIcons.value.map(({ id }) => id)).toEqual(['shadow']);
    host.remove();
  });

  it('does not acknowledge an unusable bus or retain partial listeners after registration failure', () => {
    const previousBus = window.pageEventBus;
    const ready = vi.fn();
    const busCounts = ['add-field-icon', 'remove-field-icon', 'remove-all-field-icons']
      .map(event => pageEventBus.wrappedCallbacks.get(event)?.size || 0);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    window.pageEventBus = null;
    withSetup(() => useContentAppTextFieldIcons({ addEventListener: vi.fn() }, ready));
    expect(ready).not.toHaveBeenCalled();
    apps.pop()?.unmount();

    window.pageEventBus = pageEventBus;
    const tracker = {
      addEventListener(target, event, handler) {
        target.on(event, handler);
        if (event === 'remove-field-icon') throw new Error('listener registration failed');
      },
    };
    const failedMount = withSetup(() => useContentAppTextFieldIcons(tracker, ready));
    expect(failedMount).toBeDefined();
    expect(ready).not.toHaveBeenCalled();
    expect(['add-field-icon', 'remove-field-icon', 'remove-all-field-icons']
      .map(event => pageEventBus.wrappedCallbacks.get(event)?.size || 0)).toEqual(busCounts);

    apps.pop()?.unmount();
    window.pageEventBus = previousBus;
    consoleError.mockRestore();
  });

  it('characterizes direct window dispatch through PageEventBus listener', async () => {
    const detail = { id: 'icon-raw-window', source: 'external' };
    registerIcon(detail.id);

    window.dispatchEvent(new CustomEvent('text-field-icon-clicked', { detail }));
    await waitForTranslation();

    expect(executeFromEvent).toHaveBeenCalledTimes(1);
    expect(executeFromEvent).toHaveBeenNthCalledWith(1, detail);
    expect(executeTranslation).toHaveBeenCalledTimes(1);
    expect(mockTranslateFieldViaSmartHandler).toHaveBeenCalledTimes(1);
  });

  it('does not accumulate PageEventBus listeners across destroy and reinitialize', async () => {
    TextFieldIconManager.resetInstance();
    manager = TextFieldIconManager.getInstance();
    executeFromEvent = vi.spyOn(manager, 'executeTranslationFromEvent');
    executeTranslation = vi.spyOn(manager, 'executeTranslation');
    registerIcon('icon-reinitialized');

    pageEventBus.emit('text-field-icon-clicked', { id: 'icon-reinitialized' });
    await waitForTranslation();

    expect(executeFromEvent).toHaveBeenCalledTimes(1);
    expect(executeTranslation).toHaveBeenCalledTimes(1);
    expect(mockTranslateFieldViaSmartHandler).toHaveBeenCalledTimes(1);
  });

  it('keeps manager listeners during ordinary visual cleanup', async () => {
    manager.initialize();
    manager.cleanup();

    pageEventBus.emit('windows-manager-show-icon', {});
    expect(manager._windowsManagerIconActive).toBe(true);
    pageEventBus.emit('windows-manager-dismiss-icon', {});
    expect(manager._windowsManagerIconActive).toBe(false);

    registerIcon('icon-after-cleanup');
    pageEventBus.emit('text-field-icon-clicked', { id: 'icon-after-cleanup' });
    await waitForTranslation();

    expect(executeFromEvent).toHaveBeenCalledTimes(1);
    expect(executeTranslation).toHaveBeenCalledTimes(1);
    expect(mockTranslateFieldViaSmartHandler).toHaveBeenCalledTimes(1);
  });

  it('keeps command listener through processEditableElement cleanup', async () => {
    const targetElement = document.createElement('textarea');
    targetElement.value = 'hello';
    document.body.appendChild(targetElement);
    targetElement.focus();

    vi.spyOn(manager, 'shouldProcessTextField').mockResolvedValue(true);
    vi.spyOn(manager, 'applyPlatformFiltering').mockResolvedValue(true);

    const icon = await manager.processEditableElement(targetElement);
    expect(icon?.id).toBeDefined();

    pageEventBus.emit('text-field-icon-clicked', { id: icon.id });
    await waitForTranslation();

    expect(executeFromEvent).toHaveBeenCalledTimes(1);
    expect(executeTranslation).toHaveBeenCalledTimes(1);
    expect(mockTranslateFieldViaSmartHandler).toHaveBeenCalledTimes(1);

    targetElement.remove();
  });

  it('keeps command listener after blur cleanup and supports a later icon', async () => {
    const targetElement = document.createElement('textarea');
    document.body.appendChild(targetElement);

    manager.handleEditableBlur(targetElement);
    await Promise.resolve();

    registerIcon('icon-after-blur');
    pageEventBus.emit('text-field-icon-clicked', { id: 'icon-after-blur' });
    await waitForTranslation();

    expect(mockTranslateFieldViaSmartHandler).toHaveBeenCalledTimes(1);
    targetElement.remove();
  });

  it('removes manager command listener on destroy', async () => {
    registerIcon('icon-before-destroy');
    manager.destroy();

    pageEventBus.emit('text-field-icon-clicked', { id: 'icon-before-destroy' });
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(executeFromEvent).not.toHaveBeenCalled();
    expect(executeTranslation).not.toHaveBeenCalled();
    expect(mockTranslateFieldViaSmartHandler).not.toHaveBeenCalled();
  });

  it('removes old listener before singleton recreation', async () => {
    registerIcon('icon-recreated');
    const oldExecuteFromEvent = executeFromEvent;

    TextFieldIconManager.resetInstance();
    manager = TextFieldIconManager.getInstance();
    executeFromEvent = vi.spyOn(manager, 'executeTranslationFromEvent');
    executeTranslation = vi.spyOn(manager, 'executeTranslation');
    registerIcon('icon-recreated');

    pageEventBus.emit('text-field-icon-clicked', { id: 'icon-recreated' });
    await waitForTranslation();

    expect(oldExecuteFromEvent).not.toHaveBeenCalled();
    expect(executeFromEvent).toHaveBeenCalledTimes(1);
    expect(executeTranslation).toHaveBeenCalledTimes(1);
    expect(mockTranslateFieldViaSmartHandler).toHaveBeenCalledTimes(1);
  });
});
