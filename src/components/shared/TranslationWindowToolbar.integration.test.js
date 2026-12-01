import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { reactive, ref } from 'vue';
import TranslationWindowToolbar from './TranslationWindowToolbar.vue';

const state = vi.hoisted(() => ({ store: null }));
const allLanguages = ref([
  { code: 'en', name: 'English' },
  { code: 'fa', name: 'Persian' },
  { code: 'en-GB', name: 'English (UK)' },
]);

vi.mock('@/composables/shared/useLanguages.js', () => ({
  useLanguages: () => ({ allLanguages, isLoaded: ref(true), loadLanguages: vi.fn() }),
}));
vi.mock('@/composables/shared/useErrorHandler.js', () => ({
  useErrorHandler: () => ({ handleError: vi.fn() }),
}));
vi.mock('@/composables/shared/useUnifiedI18n.js', () => ({
  useUnifiedI18n: () => ({ t: (key, fallback) => ({
    source_language_label: 'Source Language',
    target_language_label: 'Target Language',
    popup_translate_button_text: 'Translate',
  }[key] || fallback || key) }),
}));
vi.mock('@/features/translation/composables/useTranslationModes.js', () => ({
  useSelectElementTranslation: () => ({ isSelectModeActive: ref(false), deactivateSelectMode: vi.fn() }),
}));
vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('@/shared/config/languageConstants.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, PROVIDER_SUPPORTED_LANGUAGES: { google: ['en', 'fa'] } };
});
vi.mock('@/features/translation/providers/ProviderManifest.js', () => ({
  findProviderById: (id) => id === 'google' ? { features: ['autoDetect'] } : id === 'deepl' ? { features: ['autoDetect'] } : null,
}));
vi.mock('@/features/settings/stores/settings.js', () => ({ useSettingsStore: () => state.store }));
vi.mock('@/shared/config/config.js', () => ({ CONFIG: { TARGET_LANGUAGE: 'en' } }));
vi.mock('@/utils/UtilsFactory.js', () => ({
  utilsFactory: { getI18nUtils: vi.fn().mockResolvedValue({ getLanguageCodeForTTS: async value => value }) },
}));
vi.mock('webextension-polyfill', () => ({
  default: { runtime: { getURL: path => path } },
}));
vi.mock('@/components/shared/ProviderSelector.vue', () => ({
  default: {
    name: 'ProviderSelector',
    props: ['modelValue'],
    template: '<button class="provider-choice" @click="$emit(\'update:modelValue\', \'google\')">Google</button>',
  },
}));
vi.mock('@/components/shared/TTSButton.vue', () => ({
  default: { name: 'TTSButton', template: '<div />' },
}));
vi.mock('@/components/shared/MaskIcon.vue', () => ({
  default: { name: 'MaskIcon', template: '<span />' },
}));

describe('TranslationWindowToolbar language selection integration', () => {
  beforeEach(() => {
    state.store = reactive({
      settings: { DEEPL_API_KEY: 'test-key', DEEPL_API_TIER: 'free' },
      deepLLanguageCapabilities: { status: 'idle', identity: null, catalog: null, fetchedAt: null },
      refreshDeepLLanguageCapabilities: vi.fn(),
    });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps an unsupported target across a DeepL-to-Google switch and only submits a valid replacement', async () => {
    const wrapper = mount(TranslationWindowToolbar, {
      attachTo: document.body,
      props: {
        provider: 'deepl',
        languageSelectionEnabled: true,
        guardUnsupportedLanguagePair: true,
        requestedSourceLanguage: 'auto',
        requestedTargetLanguage: 'en-GB',
        sourceLanguage: 'auto',
        targetLanguage: 'en-GB',
      },
    });
    await wrapper.get('[data-testid="translation-window-language-pair"]').trigger('click');
    expect(wrapper.text()).toContain('Language support could not be verified.');

    await wrapper.get('.provider-choice').trigger('click');
    await wrapper.setProps({ provider: 'google' });
    await wrapper.vm.$nextTick();
    await wrapper.get('[data-testid="translation-window-language-pair"]').trigger('click');
    const target = wrapper.get('[role="dialog"] select[aria-label="Target Language"]');
    expect(target.element.value).toBe('en-GB');
    expect(target.find('option[value="en-GB"]').text()).toContain('Unsupported');
    const translate = wrapper.get('[data-testid="translation-window-language-translate"]');
    expect(translate.attributes('disabled')).toBeDefined();
    await translate.trigger('click');
    expect(wrapper.emitted('language-pair-submit')).toBeUndefined();

    await target.setValue('fa');
    expect(translate.attributes('disabled')).toBeUndefined();
    await translate.trigger('click');
    expect(wrapper.emitted('language-pair-submit')).toEqual([[
      { sourceLanguage: 'auto', targetLanguage: 'fa' },
    ]]);
    wrapper.unmount();
  });
});
