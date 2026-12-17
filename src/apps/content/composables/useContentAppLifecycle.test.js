import { describe, it, expect, vi, beforeEach } from 'vitest';
import { defineComponent, nextTick, reactive, ref } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import { useContentAppLifecycle } from './useContentAppLifecycle.js';

const { applyThemeMock, selectManagerState } = vi.hoisted(() => ({
  applyThemeMock: vi.fn(),
  selectManagerState: { instance: null },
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
  ToastIntegration: {
    createSingleton: vi.fn(() => ({
      initialize: vi.fn(),
      shutdown: vi.fn(),
    })),
  },
}));

vi.mock('@/core/managers/core/NotificationManager.js', () => ({
  default: vi.fn(),
}));

vi.mock('@/features/element-selection/SelectElementNotificationManager.js', () => ({
  getSelectElementNotificationManager: vi.fn((notificationManager, owner) => {
    const manager = selectManagerState.instance || (selectManagerState.instance = {
      cleanup: vi.fn(),
      owners: new Set(),
    });
    if (owner) manager.owners.add(owner);
    return Promise.resolve(manager);
  }),
  SelectElementNotificationManager: {
    get instance() { return selectManagerState.instance; },
    set instance(value) { selectManagerState.instance = value; },
    clearInstance: vi.fn(expected => {
      if (selectManagerState.instance === expected) selectManagerState.instance = null;
    }),
    releaseInstance: vi.fn(async (expected, owner) => {
      expected?.owners?.delete(owner);
      if (expected?.owners?.size) return false;
      await expected?.cleanup?.();
      if (selectManagerState.instance === expected) selectManagerState.instance = null;
      return true;
    }),
  },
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

describe('useContentAppLifecycle', () => {
  let mainHost;

  beforeEach(() => {
    vi.clearAllMocks();
    selectManagerState.instance = null;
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

    const Harness = defineComponent({
      setup() {
        useContentAppLifecycle({
          settingsStore,
          tracker,
          updateToastRTL: vi.fn().mockResolvedValue(undefined),
          onNavigationCleanup: vi.fn(),
        });

        return () => null;
      },
    });

    mount(Harness);
    await flushPromises();
    await nextTick();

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
  });

  it('does not install general listeners after unmount during async initialization', async () => {
    const { getSelectElementNotificationManager } = await import('@/features/element-selection/SelectElementNotificationManager.js');
    let resolveManager;
    const lateManager = { cleanup: vi.fn() };
    getSelectElementNotificationManager.mockImplementationOnce(
      () => new Promise(resolve => { resolveManager = resolve; })
    );
    const tracker = { addEventListener: vi.fn() };
    const settingsStore = {
      isInitialized: true,
      settings: {},
      isDarkTheme: false,
    };
    const Harness = defineComponent({
      setup() {
        useContentAppLifecycle({
          settingsStore,
          tracker,
          updateToastRTL: vi.fn().mockResolvedValue(undefined),
          onNavigationCleanup: vi.fn(),
        });
        return () => null;
      },
    });

    const wrapper = mount(Harness);
    await vi.waitFor(() => expect(resolveManager).toBeDefined());
    wrapper.unmount();
    resolveManager(lateManager);
    await flushPromises();

    expect(tracker.addEventListener).not.toHaveBeenCalled();
    expect(lateManager.cleanup).toHaveBeenCalledOnce();
  });

  it('does not initialize integrations when settings resolve after unmount', async () => {
    const { ToastIntegration } = await import('@/shared/toast/ToastIntegration.js');
    let resolveSettings;
    const settingsStore = {
      isInitialized: false,
      settings: {},
      isDarkTheme: false,
      loadSettings: vi.fn(() => new Promise(resolve => { resolveSettings = resolve; })),
    };
    const tracker = { addEventListener: vi.fn() };
    const Harness = defineComponent({
      setup() {
        useContentAppLifecycle({ settingsStore, tracker });
        return () => null;
      },
    });

    const wrapper = mount(Harness);
    await Promise.resolve();
    wrapper.unmount();
    settingsStore.isInitialized = true;
    resolveSettings();
    await flushPromises();

    expect(ToastIntegration.createSingleton).not.toHaveBeenCalled();
    expect(tracker.addEventListener).not.toHaveBeenCalled();
  });

  it('does not clean a singleton manager transferred to a newer mount', async () => {
    const { getSelectElementNotificationManager } = await import('@/features/element-selection/SelectElementNotificationManager.js');
    let resolveOldManager;
    const manager = { cleanup: vi.fn() };
    getSelectElementNotificationManager
      .mockImplementationOnce((_notificationManager, owner) => new Promise(resolve => {
        resolveOldManager = instance => {
          instance.owners.add(owner);
          resolve(instance);
        };
      }))
      .mockImplementationOnce((_notificationManager, owner) => {
        manager.owners.add(owner);
        return Promise.resolve(manager);
      });
    manager.owners = new Set();
    const settingsStore = { isInitialized: true, settings: {}, isDarkTheme: false };
    const firstTracker = { addEventListener: vi.fn() };
    const Harness = tracker => defineComponent({
      setup() {
        useContentAppLifecycle({ settingsStore, tracker });
        return () => null;
      },
    });

    const first = mount(Harness(firstTracker));
    await vi.waitFor(() => expect(resolveOldManager).toBeDefined());
    first.unmount();
    const secondTracker = { addEventListener: vi.fn() };
    const second = mount(Harness(secondTracker));
    await flushPromises();
    resolveOldManager(manager);
    await flushPromises();

    expect(manager.cleanup).not.toHaveBeenCalled();
    expect(secondTracker.addEventListener).toHaveBeenCalled();
    second.unmount();
  });

  it('retires a late manager when the newer mount unmounts before acquiring it', async () => {
    const { getSelectElementNotificationManager, SelectElementNotificationManager } =
      await import('@/features/element-selection/SelectElementNotificationManager.js');
    let resolveOldManager;
    const manager = { cleanup: vi.fn(), owners: new Set() };
    getSelectElementNotificationManager.mockImplementationOnce((_notificationManager, owner) =>
      new Promise(resolve => {
        resolveOldManager = instance => {
          instance.owners.add(owner);
          resolve(instance);
        };
      })
    );
    const store = { isInitialized: true, settings: {}, isDarkTheme: false };
    const Harness = (settingsStore, tracker) => defineComponent({
      setup() {
        useContentAppLifecycle({ settingsStore, tracker });
        return () => null;
      },
    });
    const trackerA = { addEventListener: vi.fn() };
    const mountA = mount(Harness(store, trackerA));
    await vi.waitFor(() => expect(resolveOldManager).toBeDefined());
    mountA.unmount();

    let resolveSettingsB;
    const settingsB = {
      isInitialized: false,
      settings: {},
      isDarkTheme: false,
      loadSettings: vi.fn(() => new Promise(resolve => { resolveSettingsB = resolve; })),
    };
    const mountB = mount(Harness(settingsB, { addEventListener: vi.fn() }));
    await Promise.resolve();
    mountB.unmount();

    resolveOldManager(manager);
    await flushPromises();
    resolveSettingsB?.();
    await flushPromises();

    expect(manager.cleanup).toHaveBeenCalledOnce();
    expect(SelectElementNotificationManager.instance).toBeNull();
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
