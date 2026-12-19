import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';
import { pageEventBus } from '@/core/PageEventBus.js';
import TextFieldIconApp from './TextFieldIconApp.vue';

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

vi.mock('@/composables/core/useResourceTracker.js', () => ({
  useResourceTracker: () => ({
    addEventListener: (bus, event, callback) => bus.on(event, callback),
  }),
}));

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
});
