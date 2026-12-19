import { afterEach, describe, expect, it, vi } from 'vitest';

const settingsStoreInstances = vi.hoisted(() => []);
const settingsLoaders = vi.hoisted(() => []);

vi.mock('@/features/settings/stores/settings.js', async () => {
  const { reactive } = await import('vue');
  return {
    useSettingsStore: () => {
      const store = reactive({
        isDarkTheme: false,
        isInitialized: false,
        loadSettings: vi.fn(() => settingsLoaders.shift()?.(store) ?? Promise.resolve()),
        cleanupStoreResources: vi.fn(),
      });
      settingsStoreInstances.push(store);
      return store;
    },
  };
});

vi.mock('@/features/text-field-interaction/components/TextFieldIcon.vue', async () => {
  const { h } = await import('vue');
  return {
    default: {
      props: ['id'],
      setup: props => () => h('button', { 'data-test-icon': props.id }),
    },
  };
});

vi.mock('@/shared/vue/vue-utils.js', () => ({
  setupTrustedTypesCompatibility: vi.fn(),
}));

vi.mock('@/utils/UtilsFactory.js', () => ({
  utilsFactory: {
    getI18nUtils: vi.fn().mockResolvedValue({ i18nPlugin: { install() {} } }),
  },
}));

vi.mock('@/assets/styles/content-app-global.scss?inline', () => ({ default: '' }));
vi.mock('./lazy-styles.js', () => ({ sharedStyles: {} }));
vi.mock('@/core/extensionContext.js', () => ({
  default: { isValidSync: vi.fn().mockReturnValue(true) },
}));

describe('iframe Text Field Icon UI readiness integration', () => {
  let cleanupVueApp;
  let parentFrame;
  let nestedFrame;
  let originalGlobals;

  async function setupIframe() {
    originalGlobals = {
      window,
      document,
      CustomEvent,
      MutationObserver,
      requestAnimationFrame,
      cancelAnimationFrame,
    };
    parentFrame = document.body.appendChild(document.createElement('iframe'));
    nestedFrame = parentFrame.contentDocument.body.appendChild(
      parentFrame.contentDocument.createElement('iframe'),
    );
    const nestedWindow = nestedFrame.contentWindow;
    const nestedDocument = nestedFrame.contentDocument;
    vi.stubGlobal('window', nestedWindow);
    vi.stubGlobal('document', nestedDocument);
    vi.stubGlobal('CustomEvent', nestedWindow.CustomEvent);
    vi.stubGlobal('MutationObserver', nestedWindow.MutationObserver);
    vi.stubGlobal('requestAnimationFrame', nestedWindow.requestAnimationFrame.bind(nestedWindow));
    vi.stubGlobal('cancelAnimationFrame', nestedWindow.cancelAnimationFrame.bind(nestedWindow));
    vi.resetModules();

    const [{ pageEventBus }, lazyVueApp] = await Promise.all([
      import('@/core/PageEventBus.js'),
      import('./lazy-vue-app.js'),
    ]);
    cleanupVueApp = lazyVueApp.cleanupVueApp;
    return { nestedDocument, pageEventBus, lazyVueApp };
  }

  afterEach(() => {
    cleanupVueApp?.();
    cleanupVueApp = null;
    settingsStoreInstances.length = 0;
    settingsLoaders.length = 0;
    if (originalGlobals) {
      vi.stubGlobal('window', originalGlobals.window);
      vi.stubGlobal('document', originalGlobals.document);
      vi.stubGlobal('CustomEvent', originalGlobals.CustomEvent);
      vi.stubGlobal('MutationObserver', originalGlobals.MutationObserver);
      vi.stubGlobal('requestAnimationFrame', originalGlobals.requestAnimationFrame);
      vi.stubGlobal('cancelAnimationFrame', originalGlobals.cancelAnimationFrame);
    }
    parentFrame?.remove();
    parentFrame = null;
    nestedFrame = null;
    originalGlobals = null;
    vi.unstubAllGlobals();
  });

  it('captures the first icon in a nested frame and ignores its child frame', async () => {
    const { nestedDocument, pageEventBus } = await setupIframe();
    const childFrame = nestedDocument.body.appendChild(nestedDocument.createElement('iframe'));
    const childDocument = childFrame.contentDocument;

    const { IFrameContentScriptCore } = await import('../IFrameContentScriptCore.js');
    expect(pageEventBus.ownerDocument).toBe(nestedDocument);
    const core = IFrameContentScriptCore();
    expect(await core.ensureTextFieldIconUI()).toBe(true);

    const target = nestedDocument.body.appendChild(nestedDocument.createElement('textarea'));
    const nestedTarget = childDocument.body.appendChild(childDocument.createElement('textarea'));
    pageEventBus.emit('add-field-icon', {
      id: 'first-nested-frame-icon',
      targetElement: target,
      position: { top: 10, left: 20 },
    });
    pageEventBus.emit('add-field-icon', {
      id: 'child-frame-icon',
      targetElement: nestedTarget,
      position: { top: 30, left: 40 },
    });
    await (await import('vue')).nextTick();

    const host = nestedDocument.getElementById('translate-it-host-iframe');
    expect(host).not.toBeNull();
    expect(host.shadowRoot.querySelector('[data-test-icon="first-nested-frame-icon"]')).not.toBeNull();
    expect(host.shadowRoot.querySelector('[data-test-icon="child-frame-icon"]')).toBeNull();
    expect(host.shadowRoot.querySelectorAll('[data-test-icon]')).toHaveLength(1);
  });

  it('reports icon-listener readiness while settings initialization is pending', async () => {
    let resolveSettings;
    settingsLoaders.push(() => new Promise(resolve => { resolveSettings = resolve; }));
    const { nestedDocument, pageEventBus, lazyVueApp } = await setupIframe();
    const initialListenerCount = pageEventBus.wrappedCallbacks.get('add-field-icon')?.size || 0;

    await expect(lazyVueApp.loadTextFieldIconUI()).resolves.toBe(true);
    const settingsStore = settingsStoreInstances[0];
    expect(pageEventBus.wrappedCallbacks.get('add-field-icon')?.size).toBe(initialListenerCount + 1);
    expect(settingsStore.isInitialized).toBe(false);
    const target = nestedDocument.body.appendChild(nestedDocument.createElement('textarea'));
    pageEventBus.emit('add-field-icon', {
      id: 'ready-before-settings',
      targetElement: target,
      position: { top: 10, left: 20 },
    });
    await (await import('vue')).nextTick();
    expect(nestedDocument.getElementById('translate-it-host-iframe')
      .shadowRoot.querySelector('[data-test-icon="ready-before-settings"]')).not.toBeNull();

    lazyVueApp.cleanupVueApp();
    resolveSettings();
    await settingsStore.loadSettings.mock.results[0].value;
    await Promise.resolve();
    expect(settingsStore.cleanupStoreResources).toHaveBeenCalledOnce();
    expect(pageEventBus.wrappedCallbacks.get('add-field-icon')?.size || 0).toBe(initialListenerCount);
  });

  it('keeps icon listeners available after settings initialization fails and retries cleanly', async () => {
    let rejectSettings;
    settingsLoaders.push(() => new Promise((_, reject) => { rejectSettings = reject; }));
    const { nestedDocument, pageEventBus, lazyVueApp } = await setupIframe();
    const initialListenerCount = pageEventBus.wrappedCallbacks.get('add-field-icon')?.size || 0;

    await expect(lazyVueApp.loadTextFieldIconUI()).resolves.toBe(true);
    expect(pageEventBus.wrappedCallbacks.get('add-field-icon')?.size).toBe(initialListenerCount + 1);
    const failedStore = settingsStoreInstances[0];
    const failedInitialization = failedStore.loadSettings.mock.results[0].value;
    rejectSettings(new Error('settings load failed'));
    await expect(failedInitialization).rejects.toThrow('settings load failed');

    const target = nestedDocument.body.appendChild(nestedDocument.createElement('textarea'));
    pageEventBus.emit('add-field-icon', {
      id: 'icon-after-settings-failure',
      targetElement: target,
      position: { top: 10, left: 20 },
    });
    await (await import('vue')).nextTick();
    expect(nestedDocument.getElementById('translate-it-host-iframe')
      .shadowRoot.querySelector('[data-test-icon="icon-after-settings-failure"]')).not.toBeNull();

    lazyVueApp.cleanupVueApp();
    await Promise.resolve();
    expect(failedStore.cleanupStoreResources).toHaveBeenCalledOnce();
    expect(pageEventBus.wrappedCallbacks.get('add-field-icon')?.size || 0).toBe(initialListenerCount);
    settingsLoaders.push(() => Promise.resolve());
    await expect(lazyVueApp.loadTextFieldIconUI()).resolves.toBe(true);
    expect(settingsStoreInstances).toHaveLength(2);
    expect(pageEventBus.wrappedCallbacks.get('add-field-icon')?.size).toBe(initialListenerCount + 1);
    expect(nestedDocument.getElementById('translate-it-host-iframe')).not.toBeNull();
  });

  it('unmounts and removes the iframe app during pending settings initialization, then retries', async () => {
    let resolvePendingSettings;
    settingsLoaders.push(() => new Promise(resolve => { resolvePendingSettings = resolve; }));
    const { nestedDocument, pageEventBus, lazyVueApp } = await setupIframe();
    const initialListenerCount = pageEventBus.wrappedCallbacks.get('add-field-icon')?.size || 0;

    await expect(lazyVueApp.loadTextFieldIconUI()).resolves.toBe(true);
    const pendingStore = settingsStoreInstances[0];
    expect(pageEventBus.wrappedCallbacks.get('add-field-icon')?.size).toBe(initialListenerCount + 1);
    const pendingInitialization = pendingStore.loadSettings.mock.results[0].value;
    lazyVueApp.cleanupVueApp();
    expect(nestedDocument.getElementById('translate-it-host-iframe')).toBeNull();
    expect(pendingStore.cleanupStoreResources).not.toHaveBeenCalled();
    expect(pageEventBus.wrappedCallbacks.get('add-field-icon')?.size || 0).toBe(initialListenerCount);

    resolvePendingSettings();
    await pendingInitialization;
    await Promise.resolve();
    expect(pendingStore.cleanupStoreResources).toHaveBeenCalledOnce();

    settingsLoaders.push(() => Promise.resolve());
    await expect(lazyVueApp.loadTextFieldIconUI()).resolves.toBe(true);
    expect(pageEventBus.wrappedCallbacks.get('add-field-icon')?.size).toBe(initialListenerCount + 1);
    const target = nestedDocument.body.appendChild(nestedDocument.createElement('textarea'));
    pageEventBus.emit('add-field-icon', {
      id: 'retried-icon',
      targetElement: target,
      position: { top: 30, left: 40 },
    });
    await (await import('vue')).nextTick();
    const host = nestedDocument.getElementById('translate-it-host-iframe');
    expect(host).not.toBeNull();
    expect(host.shadowRoot.querySelectorAll('[data-test-icon]')).toHaveLength(1);
    expect(host.shadowRoot.querySelector('[data-test-icon="retried-icon"]')).not.toBeNull();
  });
});
