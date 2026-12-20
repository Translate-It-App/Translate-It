import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { defineComponent, nextTick, reactive, ref } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import { useContentAppLifecycle } from './useContentAppLifecycle.js';

const { applyThemeMock } = vi.hoisted(() => ({
  applyThemeMock: vi.fn(),
}));

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      onMessage: {},
      sendMessage: vi.fn(),
    },
  },
}));

vi.mock('@/utils/ui/theme.js', () => ({
  applyTheme: (...args) => applyThemeMock(...args),
}));

vi.mock('@/shared/toast/ToastIntegration.js', () => ({
  ToastIntegration: (() => {
    const integration = {
      initialize: vi.fn(),
      shutdown: vi.fn(),
    };
    return { createSingleton: vi.fn(() => integration), integration };
  })(),
}));

vi.mock('@/core/managers/core/NotificationManager.js', () => ({
  default: vi.fn(),
}));

vi.mock('@/features/element-selection/SelectElementNotificationManager.js', () => ({
  getSelectElementNotificationManager: vi.fn().mockResolvedValue({
    release: vi.fn(),
  }),
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: vi.fn(() => ({
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  })),
}));

vi.mock('@/apps/content/ContentApp.vue', () => ({
  default: {
    name: 'ContentApp',
    render: () => null,
  },
}));

const createLifecycleHarness = options => defineComponent({
  setup() {
    useContentAppLifecycle(options);
    return () => null;
  },
});

describe('useContentAppLifecycle', () => {
  let mainHost;

  beforeEach(() => {
    vi.clearAllMocks();
    window.pageEventBus = {
      on: vi.fn(),
      off: vi.fn(),
      emit: vi.fn(),
      once: vi.fn()
    };
    
    // Create the dummy host element that the code expects to find
    mainHost = document.createElement('div');
    mainHost.id = 'translate-it-host-main';
    document.body.appendChild(mainHost);
  });

  afterEach(async () => {
    try {
      const { cleanupVueApp } = await import('@/core/content-scripts/chunks/lazy-vue-app.js');
      cleanupVueApp();
    } catch {
      // Ignore cleanup error if lazy-vue-app cannot be imported/parsed
    }

    if (mainHost) {
      mainHost.remove();
      mainHost = null;
    }
  });

  it('syncs content theme from runtime updates and store-driven theme changes', async () => {
    const settingsStore = reactive({
      isInitialized: true,
      settings: {
        THEME: 'light',
      },
      isDarkTheme: ref(false),
      loadSettings: vi.fn().mockResolvedValue(undefined),
      updateSettingLocally: vi.fn((key, value) => {
        settingsStore.settings[key] = value;
      }),
    });
    const updateSettingSpy = vi.spyOn(settingsStore, 'updateSettingLocally');

    const tracker = {
      addEventListener: vi.fn((target, eventName, handler) => {
        if (eventName === 'addListener') {
          tracker.runtimeListener = handler;
        }
      }),
    };

    const Harness = createLifecycleHarness({
      settingsStore,
      tracker,
      updateToastRTL: vi.fn().mockResolvedValue(undefined),
      onNavigationCleanup: vi.fn(),
    });

    const wrapper = mount(Harness);
    await flushPromises();
    await nextTick();

    const { getSelectElementNotificationManager } = await import('@/features/element-selection/SelectElementNotificationManager.js');
    expect(getSelectElementNotificationManager).toHaveBeenCalledOnce();
    expect(tracker.runtimeListener).toBeTypeOf('function');

    tracker.runtimeListener({
      action: 'THEME_CHANGED',
      payload: { theme: 'dark' },
    });

    expect(updateSettingSpy).toHaveBeenCalledWith('THEME', 'dark');
    expect(applyThemeMock).toHaveBeenCalledWith('dark', mainHost);
    expect(settingsStore.settings.THEME).toBe('dark');

    applyThemeMock.mockClear();
    settingsStore.isDarkTheme = true;
    await flushPromises();
    await nextTick();

    expect(applyThemeMock).toHaveBeenCalledWith('dark', mainHost);

    applyThemeMock.mockClear();
    settingsStore.isDarkTheme = false;
    await flushPromises();
    await nextTick();

    expect(applyThemeMock).toHaveBeenCalledWith('light', mainHost);
    wrapper.unmount();
    await flushPromises();
  });

  it('skips only Select Element notification manager initialization in iframes', async () => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    Object.defineProperty(window, 'top', { configurable: true, value: {} });

    const settingsStore = reactive({
      isInitialized: true,
      settings: {},
      isDarkTheme: ref(false),
      loadSettings: vi.fn(),
      updateSettingLocally: vi.fn(),
    });
    const tracker = { addEventListener: vi.fn() };
    const updateToastRTL = vi.fn().mockResolvedValue(undefined);
    const Harness = createLifecycleHarness({ settingsStore, tracker, updateToastRTL });

    let wrapper;
    try {
      wrapper = mount(Harness);
      await flushPromises();
      const { getSelectElementNotificationManager } = await import('@/features/element-selection/SelectElementNotificationManager.js');
      const { ToastIntegration } = await import('@/shared/toast/ToastIntegration.js');

      expect(getSelectElementNotificationManager).not.toHaveBeenCalled();
      expect(tracker.addEventListener).toHaveBeenCalled();
      expect(updateToastRTL).toHaveBeenCalledOnce();
      expect(ToastIntegration.createSingleton).toHaveBeenCalledOnce();
      expect(ToastIntegration.createSingleton.mock.results[0].value.initialize).toHaveBeenCalledOnce();
    } finally {
      wrapper?.unmount();
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
    }
  });

  it('does not initialize services or register listeners when an iframe unmounts during settings load', async () => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    let resolveSettings;
    const settingsStore = reactive({
      isInitialized: false,
      settings: {},
      isDarkTheme: ref(false),
      loadSettings: vi.fn(() => new Promise(resolve => { resolveSettings = resolve; })),
      updateSettingLocally: vi.fn(),
    });
    const tracker = { addEventListener: vi.fn() };
    const updateToastRTL = vi.fn();
    const Harness = createLifecycleHarness({ settingsStore, tracker, updateToastRTL });

    let wrapper;
    try {
      wrapper = mount(Harness);
      await nextTick();
      expect(settingsStore.loadSettings).toHaveBeenCalledOnce();
      wrapper.unmount();
      wrapper = null;
      resolveSettings();
      await flushPromises();

      const { getSelectElementNotificationManager } = await import('@/features/element-selection/SelectElementNotificationManager.js');
      const { ToastIntegration } = await import('@/shared/toast/ToastIntegration.js');
      expect(ToastIntegration.createSingleton).not.toHaveBeenCalled();
      expect(getSelectElementNotificationManager).not.toHaveBeenCalled();
      expect(updateToastRTL).not.toHaveBeenCalled();
      expect(tracker.addEventListener).not.toHaveBeenCalled();
    } finally {
      wrapper?.unmount();
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
    }
  });

  it('does not let an older unmount shut down the replacement mount ToastIntegration', async () => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    const createSettingsStore = () => reactive({
      isInitialized: true,
      settings: {},
      isDarkTheme: ref(false),
      loadSettings: vi.fn(),
      updateSettingLocally: vi.fn(),
    });
    let resolveOlderRTL;
    const olderTracker = { addEventListener: vi.fn() };
    const replacementTracker = { addEventListener: vi.fn() };
    const olderHarness = createLifecycleHarness({
      settingsStore: createSettingsStore(),
      tracker: olderTracker,
      updateToastRTL: vi.fn(() => new Promise(resolve => { resolveOlderRTL = resolve; })),
    });
    const replacementHarness = createLifecycleHarness({
      settingsStore: createSettingsStore(),
      tracker: replacementTracker,
      updateToastRTL: vi.fn().mockResolvedValue(undefined),
    });

    let older;
    let replacement;
    try {
      older = mount(olderHarness);
      await nextTick();
      expect(olderTracker.addEventListener).not.toHaveBeenCalled();

      replacement = mount(replacementHarness);
      await flushPromises();

      const { ToastIntegration } = await import('@/shared/toast/ToastIntegration.js');
      const integration = ToastIntegration.integration;
      expect(replacementTracker.addEventListener).toHaveBeenCalled();

      resolveOlderRTL();
      await flushPromises();
      expect(olderTracker.addEventListener).not.toHaveBeenCalled();

      older.unmount();
      older = null;
      await flushPromises();
      expect(integration.shutdown).not.toHaveBeenCalled();

      replacement.unmount();
      replacement = null;
      await flushPromises();
      expect(integration.shutdown).toHaveBeenCalledOnce();
    } finally {
      older?.unmount();
      replacement?.unmount();
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
    }
  });

  it('releases the pending notification owner if unmounted during setup', async () => {
    const { getSelectElementNotificationManager } = await import('@/features/element-selection/SelectElementNotificationManager.js');
    let finish;
    const release = vi.fn();
    getSelectElementNotificationManager.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const wrapper = mount(createLifecycleHarness({
      settingsStore: reactive({ isInitialized: true, settings: {} }),
      tracker: { addEventListener: vi.fn() },
    }));
    await flushPromises();
    const [owner] = getSelectElementNotificationManager.mock.calls[0];
    wrapper.unmount();
    finish({ release });
    await flushPromises();
    expect(release).toHaveBeenCalledExactlyOnceWith(owner);
  });

  it('shuts down and reinitializes ToastIntegration across a normal remount', async () => {
    const settingsStore = reactive({
      isInitialized: true,
      settings: {},
      isDarkTheme: ref(false),
      loadSettings: vi.fn(),
      updateSettingLocally: vi.fn(),
    });
    const tracker = { addEventListener: vi.fn() };
    const Harness = createLifecycleHarness({
      settingsStore,
      tracker,
      updateToastRTL: vi.fn().mockResolvedValue(undefined),
    });

    const firstMount = mount(Harness);
    await flushPromises();
    firstMount.unmount();
    await flushPromises();

    const secondMount = mount(Harness);
    await flushPromises();
    const { ToastIntegration } = await import('@/shared/toast/ToastIntegration.js');
    expect(ToastIntegration.createSingleton).toHaveBeenCalledTimes(2);
    expect(ToastIntegration.integration.initialize).toHaveBeenCalledTimes(2);

    secondMount.unmount();
    await flushPromises();
    expect(ToastIntegration.integration.shutdown).toHaveBeenCalledTimes(2);
    const { getSelectElementNotificationManager } = await import('@/features/element-selection/SelectElementNotificationManager.js');
    const { release } = await getSelectElementNotificationManager.mock.results[0].value;
    expect(release.mock.calls).toEqual(getSelectElementNotificationManager.mock.calls);
  });
});

describe('Container styling and theme isolation', () => {
  it('verify injected host element has correct inline styles before insertion', async () => {
    const { loadVueApp } = await import('@/core/content-scripts/chunks/lazy-vue-app.js');
    
    // Clean up any existing host to force creation
    const existing = document.getElementById('translate-it-host-main');
    if (existing) existing.remove();
    
    const mockCore = {
      vueLoaded: false,
      dispatchEvent: vi.fn()
    };
    
    await loadVueApp(mockCore);
    
    const insertedHost = document.getElementById('translate-it-host-main');
    expect(insertedHost).not.toBeNull();
    
    // Check that inline styles match the non-intrusive flow layout
    expect(insertedHost.style.position).toBe('fixed');
    expect(insertedHost.style.width).toBe('0px');
    expect(insertedHost.style.height).toBe('0px');
    expect(insertedHost.style.overflow).toBe('visible');
    expect(insertedHost.style.top).toBe('0px');
    expect(insertedHost.style.left).toBe('0px');
    expect(insertedHost.style.zIndex).toBe('2147483647');
    expect(insertedHost.style.margin).toBe('0px');
    expect(insertedHost.style.padding).toBe('0px');
    expect(['', 'none', 'medium', 'medium none']).toContain(insertedHost.style.border); // empty/none/medium depending on JSDOM/HappyDOM
    expect(insertedHost.style.pointerEvents).toBe('none');
    
    // Clean up
    if (insertedHost) insertedHost.remove();
  });
});
