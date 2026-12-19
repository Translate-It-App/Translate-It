import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';
import { pageEventBus } from '@/core/PageEventBus.js';
import TextFieldIconApp from './TextFieldIconApp.vue';
import { ContentScriptCore } from '@/core/content-scripts/ContentScriptCore.js';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';

const messaging = vi.hoisted(() => ({ listener: null, listeners: new Set(), sendMessage: vi.fn() }));
vi.mock('webextension-polyfill', () => ({
  default: { runtime: { onMessage: { addListener: listener => { messaging.listener = listener; } }, sendMessage: messaging.sendMessage } },
}));

vi.mock('@/features/settings/stores/settings.js', async () => {
  const { reactive } = await import('vue');
  const settingsStore = reactive({
    isDarkTheme: false,
    isInitialized: false,
    loadSettings: vi.fn(),
    cleanupStoreResources: vi.fn(),
  });
  return {
    useSettingsStore: () => settingsStore,
    __settingsStore: settingsStore,
  };
});

vi.mock('@/composables/core/useResourceTracker.js', async () => {
  const { onBeforeUnmount } = await import('vue');
  return {
    useResourceTracker: () => {
      const trackedRuntimeListeners = [];
      onBeforeUnmount(() => {
        trackedRuntimeListeners.forEach(listener => messaging.listeners.delete(listener));
        messaging.listener = [...messaging.listeners].at(-1) ?? null;
      });
      return {
        addEventListener: (bus, event, callback) => {
          if (event === 'addListener') {
            messaging.listeners.add(callback);
            trackedRuntimeListeners.push(callback);
            messaging.listener = callback;
          } else bus.on(event, callback);
        },
      };
    },
  };
});

vi.mock('@/store/modules/mobile.js', () => ({
  useMobileStore: () => ({ isFullscreen: false }),
}));

vi.mock('@/composables/shared/useUnifiedI18n.js', () => ({
  useUnifiedI18n: () => ({ t: key => key }),
}));

import { __settingsStore as settingsStore } from '@/features/settings/stores/settings.js';

describe('standalone iframe TextFieldIconApp theme lifecycle', () => {
  let wrapper;
  const previousPageEventBus = window.pageEventBus;

  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    pageEventBus.off('add-field-icon');
    pageEventBus.off('remove-field-icon');
    pageEventBus.off('remove-all-field-icons');
    pageEventBus.off('update-field-icon-position');
    pageEventBus.off('update-field-icon-visibility');
    window.pageEventBus = previousPageEventBus;
    settingsStore.isDarkTheme = false;
    settingsStore.isInitialized = false;
    settingsStore.loadSettings.mockReset();
    settingsStore.cleanupStoreResources.mockClear();
    messaging.listener = null;
    messaging.listeners.clear();
    messaging.sendMessage.mockReset().mockResolvedValue({ available: false });
    document.body.replaceChildren();
  });

  it('acknowledges icon listeners before settings initialization and cleans up afterward', async () => {
    let finishInitialization;
    settingsStore.loadSettings.mockImplementation(() => new Promise(resolve => {
      finishInitialization = () => {
        settingsStore.isInitialized = true;
        settingsStore.isDarkTheme = true;
        resolve();
      };
    }));
    window.pageEventBus = pageEventBus;
    const onTextFieldIconsReady = vi.fn();
    wrapper = mount(TextFieldIconApp, {
      attachTo: document.body,
      props: { onTextFieldIconsReady },
    });
    await nextTick();

    expect(settingsStore.loadSettings).toHaveBeenCalledOnce();
    expect(onTextFieldIconsReady).toHaveBeenCalledOnce();
    expect(onTextFieldIconsReady).toHaveBeenCalledExactlyOnceWith(true);
    expect(settingsStore.isInitialized).toBe(false);

    finishInitialization();
    await flushPromises();
    messaging.listener({
      action: 'TEXT_FIELD_ICON_SYSTEM_THEME',
      data: { type: 'update', prefersDark: true, revision: 1 },
    });
    pageEventBus.emit('add-field-icon', {
      id: 'iframe-icon',
      targetElement: document.body.appendChild(document.createElement('textarea')),
      position: { top: 10, left: 20, width: 28, height: 28, placement: 'top-right' },
    });
    await nextTick();
    expect(wrapper.find('button').classes()).toContain('dark');
    expect(wrapper.find('button').classes()).toContain('is-collapsed');

    wrapper.unmount();
    wrapper = null;
    await flushPromises();
    expect(settingsStore.cleanupStoreResources).toHaveBeenCalledOnce();
  });

  it('resolves Auto from the top-frame core before its Vue app has loaded', async () => {
    let changeListener;
    const mediaQuery = {
      matches: true,
      addEventListener: vi.fn((event, listener) => { changeListener = listener; }),
      removeEventListener: vi.fn(),
    };
    const previousMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue(mediaQuery);
    const core = ContentScriptCore();
    const handlers = new Map();
    core.messageHandler = { registerHandler: (action, handler) => handlers.set(action, handler) };
    await core.registerCoreHandlers();
    core.startSystemThemeObserver();
    messaging.sendMessage.mockImplementation(message => {
      if (message.data.type === 'request') {
        return handlers.get(MessageActions.TEXT_FIELD_ICON_SYSTEM_THEME)({
          ...message, data: { type: 'snapshot-request' },
        }).then(snapshot => ({ snapshot }));
      }
      messaging.listener({ action: message.action, data: { ...message.data, type: 'update' } });
      return Promise.resolve();
    });
    settingsStore.loadSettings.mockResolvedValue(true);

    wrapper = mount(TextFieldIconApp, {
      attachTo: document.body,
      props: { onTextFieldIconsReady: vi.fn() },
    });
    await flushPromises();
    pageEventBus.emit('add-field-icon', {
      id: 'auto-icon',
      targetElement: document.body.appendChild(document.createElement('textarea')),
      position: { top: 10, left: 20, width: 28, height: 28, placement: 'top-right' },
    });
    await nextTick();

    expect(core.vueLoaded).toBe(false);
    expect(wrapper.find('button').classes()).toContain('dark');
    await expect(handlers.get(MessageActions.TEXT_FIELD_ICON_SYSTEM_THEME)({
      data: { type: 'snapshot-request' },
    })).resolves.toMatchObject({ available: true, prefersDark: true, revision: 1 });

    changeListener({ matches: false });
    await flushPromises();
    core.cleanupSystemThemeObserver();
    expect(mediaQuery.removeEventListener).toHaveBeenCalledWith('change', changeListener);
    if (previousMatchMedia) window.matchMedia = previousMatchMedia;
    else delete window.matchMedia;
    wrapper.unmount();
    wrapper = null;
    await flushPromises();
  });

  it('cleans settings listeners after an iframe app is unmounted during initialization', async () => {
    let finishInitialization;
    settingsStore.loadSettings.mockImplementation(() => new Promise(resolve => {
      finishInitialization = resolve;
    }));
    window.pageEventBus = pageEventBus;
    wrapper = mount(TextFieldIconApp, {
      attachTo: document.body,
      props: { onTextFieldIconsReady: vi.fn() },
    });
    await nextTick();
    wrapper.unmount();
    wrapper = null;
    expect(settingsStore.cleanupStoreResources).not.toHaveBeenCalled();

    finishInitialization();
    await flushPromises();
    expect(settingsStore.cleanupStoreResources).toHaveBeenCalledOnce();
  });

  it('detaches the old theme listener and requests a fresh snapshot after remount', async () => {
    settingsStore.settings = { THEME: 'auto' };
    settingsStore.loadSettings.mockImplementation(async () => { settingsStore.isInitialized = true; });
    messaging.sendMessage
      .mockResolvedValueOnce({ snapshot: { available: true, prefersDark: false, revision: 1 } })
      .mockResolvedValueOnce({ snapshot: { available: true, prefersDark: true, revision: 1 } });
    window.pageEventBus = pageEventBus;

    wrapper = mount(TextFieldIconApp, {
      props: { onTextFieldIconsReady: vi.fn() },
    });
    await flushPromises();
    const firstListener = messaging.listener;
    expect(messaging.listeners).toContain(firstListener);
    expect(messaging.sendMessage).toHaveBeenCalledOnce();

    wrapper.unmount();
    wrapper = null;
    await flushPromises();
    expect(messaging.listeners).not.toContain(firstListener);
    expect(messaging.listener).toBeNull();

    wrapper = mount(TextFieldIconApp, {
      props: { onTextFieldIconsReady: vi.fn() },
    });
    await flushPromises();
    expect(messaging.listener).not.toBe(firstListener);
    expect(messaging.listeners).toContain(messaging.listener);
    expect(messaging.sendMessage).toHaveBeenCalledTimes(2);
    expect(messaging.sendMessage.mock.calls.map(([message]) => message.data.type))
      .toEqual(['request', 'request']);
  });

  it('uses top-frame snapshots and newer notifications for Auto without overriding explicit themes', async () => {
    settingsStore.settings = { THEME: 'auto' };
    settingsStore.loadSettings.mockImplementation(async () => { settingsStore.isInitialized = true; });
    messaging.sendMessage.mockResolvedValue({ snapshot: { available: true, prefersDark: false, revision: 2 } });
    window.pageEventBus = pageEventBus;
    wrapper = mount(TextFieldIconApp, {
      attachTo: document.body,
      props: { onTextFieldIconsReady: vi.fn() },
    });
    await flushPromises();
    pageEventBus.emit('add-field-icon', {
      id: 'iframe-icon',
      targetElement: document.body.appendChild(document.createElement('textarea')),
      position: { top: 10, left: 20, width: 28, height: 28, placement: 'top-right' },
    });
    await flushPromises();
    expect(wrapper.find('button').classes()).not.toContain('dark');

    messaging.listener({
      action: 'TEXT_FIELD_ICON_SYSTEM_THEME',
      data: { type: 'update', prefersDark: true, revision: 3 },
    });
    await nextTick();
    expect(wrapper.find('button').classes()).toContain('dark');

    messaging.listener({
      action: 'TEXT_FIELD_ICON_SYSTEM_THEME',
      data: { type: 'update', prefersDark: false, revision: 2 },
    });
    await nextTick();
    expect(wrapper.find('button').classes()).toContain('dark');

    settingsStore.settings = { THEME: 'light' };
    await nextTick();
    expect(wrapper.find('button').classes()).not.toContain('dark');
    settingsStore.settings = { THEME: 'dark' };
    settingsStore.isDarkTheme = true;
    await nextTick();
    expect(wrapper.find('button').classes()).toContain('dark');
    settingsStore.settings = { THEME: 'auto' };
    settingsStore.isDarkTheme = false;
    await nextTick();
    expect(wrapper.find('button').classes()).toContain('dark');
  });

  it('resolves an initial Dark system snapshot before rendering Auto icons', async () => {
    settingsStore.settings = { THEME: 'auto' };
    settingsStore.loadSettings.mockImplementation(async () => { settingsStore.isInitialized = true; });
    messaging.sendMessage.mockResolvedValue({
      snapshot: { available: true, prefersDark: true, revision: 1 },
    });
    window.pageEventBus = pageEventBus;
    wrapper = mount(TextFieldIconApp, {
      attachTo: document.body,
      props: { onTextFieldIconsReady: vi.fn() },
    });
    await flushPromises();
    pageEventBus.emit('add-field-icon', {
      id: 'iframe-icon',
      targetElement: document.body.appendChild(document.createElement('textarea')),
      position: { top: 10, left: 20, width: 28, height: 28, placement: 'top-right' },
    });
    await flushPromises();
    expect(wrapper.find('button').classes()).toContain('dark');
  });

  it('ignores an older snapshot that arrives after a newer preference update', async () => {
    let resolveSnapshot;
    settingsStore.settings = { THEME: 'auto' };
    settingsStore.loadSettings.mockImplementation(async () => { settingsStore.isInitialized = true; });
    messaging.sendMessage.mockReturnValue(new Promise(resolve => { resolveSnapshot = resolve; }));
    window.pageEventBus = pageEventBus;
    wrapper = mount(TextFieldIconApp, {
      attachTo: document.body,
      props: { onTextFieldIconsReady: vi.fn() },
    });
    pageEventBus.emit('add-field-icon', {
      id: 'iframe-icon',
      targetElement: document.body.appendChild(document.createElement('textarea')),
      position: { top: 10, left: 20, width: 28, height: 28, placement: 'top-right' },
    });
    messaging.listener({
      action: 'TEXT_FIELD_ICON_SYSTEM_THEME',
      data: { type: 'update', prefersDark: true, revision: 8 },
    });
    resolveSnapshot({ snapshot: { available: true, prefersDark: false, revision: 7 } });
    await flushPromises();
    expect(wrapper.find('button').classes()).toContain('dark');
  });
});
