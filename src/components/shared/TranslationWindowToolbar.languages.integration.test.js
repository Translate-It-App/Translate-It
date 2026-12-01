import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { reactive, ref } from 'vue';
import TranslationWindowToolbar from './TranslationWindowToolbar.vue';

const state = vi.hoisted(() => ({ store: null, getFullLanguageList: vi.fn() }));

vi.mock('@/composables/shared/useErrorHandler.js', () => ({
  useErrorHandler: () => ({ handleError: vi.fn() }),
}));
vi.mock('@/composables/shared/useUnifiedI18n.js', () => ({
  useUnifiedI18n: () => ({ t: (key, fallback) => ({
    source_language_label: 'Source Language',
    target_language_label: 'Target Language',
  }[key] || fallback || key) }),
}));
vi.mock('@/features/translation/composables/useTranslationModes.js', () => ({
  useSelectElementTranslation: () => ({ isSelectModeActive: ref(false), deactivateSelectMode: vi.fn() }),
}));
vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), init: vi.fn() }),
}));
vi.mock('@/shared/config/languageConstants.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, PROVIDER_SUPPORTED_LANGUAGES: { google: ['en', 'fa'] } };
});
vi.mock('@/features/translation/providers/ProviderManifest.js', () => ({
  findProviderById: (id) => id === 'google' ? { features: ['autoDetect'] } : null,
}));
vi.mock('@/features/settings/stores/settings.js', () => ({ useSettingsStore: () => state.store }));
vi.mock('@/shared/config/config.js', () => ({ CONFIG: { TARGET_LANGUAGE: 'en' } }));
vi.mock('@/utils/UtilsFactory.js', () => ({
  utilsFactory: {
    getI18nUtils: vi.fn(async () => ({
      getFullLanguageList: state.getFullLanguageList,
      getLanguageCodeForTTS: async value => value,
    })),
  },
}));
vi.mock('webextension-polyfill', () => ({
  default: { runtime: { getURL: path => path } },
}));
vi.mock('@/components/shared/ProviderSelector.vue', () => ({
  default: { name: 'ProviderSelector', template: '<button />' },
}));
vi.mock('@/components/shared/TTSButton.vue', () => ({
  default: { name: 'TTSButton', template: '<div />' },
}));
vi.mock('@/components/shared/MaskIcon.vue', () => ({
  default: { name: 'MaskIcon', template: '<span />' },
}));

describe('TranslationWindowToolbar language loading', () => {
  beforeEach(() => {
    state.store = reactive({
      settings: {},
      deepLLanguageCapabilities: { status: 'idle', identity: null, catalog: null, fetchedAt: null },
      refreshDeepLLanguageCapabilities: vi.fn(),
    });
    state.getFullLanguageList.mockReset();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows loaded languages when the popover is closed and reopened during loading', async () => {
    let resolveLanguages;
    const loadedLanguages = [{ code: 'en', name: 'English' }, { code: 'fa', name: 'Persian' }];
    state.getFullLanguageList.mockReturnValue(new Promise(resolve => {
      resolveLanguages = resolve;
    }));
    const wrapper = mount(TranslationWindowToolbar, {
      attachTo: document.body,
      props: {
        provider: 'google',
        languageSelectionEnabled: true,
        guardUnsupportedLanguagePair: true,
        sourceLanguage: 'auto',
        targetLanguage: 'en',
        requestedSourceLanguage: 'auto',
        requestedTargetLanguage: 'en',
        showProviderSelector: false,
        showPinButton: false,
        showCopyButton: false,
        showTTSButton: false,
        showOriginalButton: false,
        showCloseButton: false,
      },
    });

    const trigger = wrapper.get('[data-testid="translation-window-language-pair"]');
    await trigger.trigger('click');
    await wrapper.vm.$nextTick();
    await trigger.trigger('click');
    await trigger.trigger('click');
    await wrapper.vm.$nextTick();

    const translate = wrapper.get('[data-testid="translation-window-language-translate"]');
    expect(translate.element.disabled).toBe(true);
    resolveLanguages(loadedLanguages);
    await vi.waitFor(() => {
      expect(wrapper.get('[role="dialog"] select[aria-label="Source Language"]')
        .findAll('option').map(option => option.text()))
        .toContain('Persian');
    });
    expect(wrapper.get('[role="dialog"] select[aria-label="Target Language"]')
      .findAll('option').map(option => option.text())).toContain('English');
    expect(translate.element.disabled).toBe(false);
    wrapper.unmount();
  });
});
