import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import DashboardView from './DashboardView.vue';
import InputView from './InputView.vue';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';

const mocks = vi.hoisted(() => {
  const pageEventBus = {
    emit: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
  };

  if (typeof window !== 'undefined') {
    window.pageEventBus = pageEventBus;
  }

  return {
    pageEventBus,
  mobileStore: null,
  settingsStore: null,
  sendMessage: vi.fn(),
  sendRegularMessage: vi.fn(),
  inputSendMessage: vi.fn(),
  inputCreateMessage: vi.fn(),
  ttsIsPlaying: false,
  ttsStop: vi.fn(),
  loggerError: vi.fn(),
  handleError: vi.fn(),
  extensionContextManager: {
    isContextError: vi.fn(() => false),
    isPermanentContextInvalidation: vi.fn(() => false),
    handleContextError: vi.fn(),
  },
  };
});

vi.mock('@/store/modules/mobile.js', () => ({
  useMobileStore: () => mocks.mobileStore,
}));

vi.mock('@/features/settings/stores/settings.js', () => ({
  useSettingsStore: () => mocks.settingsStore,
}));

vi.mock('@/composables/shared/useUnifiedI18n.js', () => ({
  useUnifiedI18n: () => ({ t: (_key, fallback) => fallback || _key }),
}));

vi.mock('@/composables/shared/useErrorHandler.js', () => ({
  useErrorHandler: () => ({
    handleError: mocks.handleError,
    getErrorForDisplay: vi.fn().mockResolvedValue({ message: 'error' }),
  }),
}));

vi.mock('@/composables/shared/useLanguageDefaults.js', async () => {
  const { ref } = await import('vue');
  return {
    useLanguageDefaults: () => ({
      savedSourceLanguage: ref('auto'),
      savedTargetLanguage: ref('en'),
      isReady: ref(false),
      setSourceLanguageAsDefault: vi.fn(),
      setTargetLanguageAsDefault: vi.fn(),
    }),
  };
});

vi.mock('@/shared/messaging/composables/useMessaging.js', () => ({
  useMessaging: () => ({
    sendMessage: mocks.inputSendMessage,
    createMessage: mocks.inputCreateMessage,
  }),
}));

vi.mock('@/shared/messaging/core/UnifiedMessaging.js', () => ({
  sendMessage: mocks.sendMessage,
  sendRegularMessage: mocks.sendRegularMessage,
}));

vi.mock('@/core/PageEventBus.js', () => ({
  WINDOWS_MANAGER_EVENTS: { OPEN_SETTINGS: 'open-options-page' },
  pageEventBus: mocks.pageEventBus,
}));

vi.mock('@/features/text-selection/events/SelectionEvents.js', () => ({
  SELECTION_EVENTS: {
    GLOBAL_SELECTION_CHANGE: 'global-selection-change',
    GLOBAL_SELECTION_CLEAR: 'global-selection-clear',
  },
}));

vi.mock('@/shared/constants/mobile.js', () => ({
  MOBILE_CONSTANTS: {
    VIEWS: {
      PAGE_TRANSLATION: 'page-translation',
      INPUT: 'input',
      HISTORY: 'history',
      DASHBOARD: 'dashboard',
    },
    SHEET_STATE: {
      FULL: 'full',
    },
  },
}));

vi.mock('@/shared/config/config.js', () => ({
  CONFIG: { TRANSLATION_API: 'edge' },
  TranslationMode: {
    Page: 'page',
    Select_Element: 'select-element',
    Mobile_Translate: 'mobile',
    Dictionary_Translation: 'dictionary',
  },
}));

vi.mock('@/features/tts/composables/useTTSSmart.js', () => ({
  useTTSSmart: () => ({
    isPlaying: { get value() { return mocks.ttsIsPlaying } },
    isLoading: { value: false },
    ttsState: { value: 'idle' },
    stop: mocks.ttsStop,
    speak: vi.fn(),
  }),
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: mocks.loggerError,
  }),
}));

vi.mock('@/features/exclusion/core/ExclusionChecker.js', () => ({
  default: {
    getInstance: () => ({
      getFeatureStatus: vi.fn().mockResolvedValue({
        initialized: true,
        features: {
          pageTranslation: { allowed: true },
          selectElement: { allowed: true },
          screenCapture: { allowed: true },
        },
      }),
    }),
  },
}));

vi.mock('@/core/extensionContext.js', () => ({
  default: mocks.extensionContextManager,
}));

describe('DashboardView page command transport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.extensionContextManager.isContextError.mockReturnValue(false);
    mocks.extensionContextManager.isPermanentContextInvalidation.mockReturnValue(false);
    mocks.sendRegularMessage.mockResolvedValue({ success: true });
    mocks.ttsIsPlaying = false;
    mocks.ttsStop.mockReset();
    mocks.loggerError.mockReset();
    mocks.mobileStore = reactive({
      hasElementTranslations: false,
      pageTranslationData: {
        isTranslating: false,
        isAutoTranslating: false,
        isTranslated: false,
      },
      navigate: vi.fn(),
      closeSheet: vi.fn(),
      resetSelectionData: vi.fn(),
      selectionData: {
        text: '',
        translation: '',
        sourceLang: 'auto',
        targetLang: 'en',
        mode: null,
        error: '',
      },
      saveInputRecoveryDraft: vi.fn((text) => {
        mocks.mobileStore.recoveryDraft = text;
      }),
      recoveryDraft: null,
      takeInputRecoveryDraft: vi.fn(() => null),
      updateSelectionData: vi.fn((data) => {
        mocks.mobileStore.selectionData = { ...mocks.mobileStore.selectionData, ...data };
      }),
    });
    mocks.settingsStore = reactive({
      isDarkTheme: false,
      settings: {
        MODE_PROVIDERS: { page: 'google', 'select-element': 'edge' },
        TRANSLATION_API: 'google',
        MOBILE_PAGE_TRANSLATION_AUTO_CLOSE: false,
      },
    });
  });

  it('sends PAGE_TRANSLATE through runtime without emitting command bus event', async () => {
    const wrapper = mount(DashboardView);

    await wrapper.get('.ti-m-action-btn').trigger('click');

    expect(mocks.sendRegularMessage).toHaveBeenCalledWith({
      action: MessageActions.PAGE_TRANSLATE,
      data: { provider: 'google' },
    }, { returnFailureResponse: true });
    expect(mocks.pageEventBus.emit).not.toHaveBeenCalledWith(
      MessageActions.PAGE_TRANSLATE,
      expect.anything(),
    );
  });

  it('restores a saved input draft through normal Dashboard input navigation', async () => {
    mocks.mobileStore.takeInputRecoveryDraft.mockReturnValueOnce('unsaved draft');
    mocks.mobileStore.resetSelectionData.mockImplementation(() => {
      mocks.mobileStore.selectionData = { text: '' };
    });

    const wrapper = mount(DashboardView);
    await wrapper.get('.ti-m-icon-manual-input').trigger('click');

    expect(mocks.mobileStore.takeInputRecoveryDraft).toHaveBeenCalledOnce();
    expect(mocks.mobileStore.resetSelectionData).toHaveBeenCalledOnce();
    expect(mocks.mobileStore.selectionData.text).toBe('unsaved draft');
    expect(mocks.mobileStore.navigate).toHaveBeenCalledWith('input');
  });

  it('recovers a permanent-invalidated Input draft through Dashboard into rendered InputView', async () => {
    mocks.mobileStore.recoveryDraft = null;
    mocks.mobileStore.saveInputRecoveryDraft.mockImplementation((text) => {
      mocks.mobileStore.recoveryDraft = text;
    });
    mocks.mobileStore.takeInputRecoveryDraft.mockImplementation(() => {
      const draft = mocks.mobileStore.recoveryDraft;
      mocks.mobileStore.recoveryDraft = null;
      return draft;
    });
    mocks.mobileStore.resetSelectionData.mockImplementation(() => {
      mocks.mobileStore.selectionData = { text: '' };
    });
    mocks.extensionContextManager.isContextError.mockReturnValue(true);
    mocks.extensionContextManager.isPermanentContextInvalidation.mockReturnValue(true);
    mocks.inputCreateMessage.mockImplementation((action, payload) => ({ action, payload }));
    mocks.inputSendMessage.mockResolvedValueOnce({
      success: false,
      error: 'Extension context invalidated',
      isContextInvalidated: true,
    });

    const input = mount(InputView, {
      global: {
        stubs: ['LanguageSelector', 'ProviderSelector', 'TranslationDisplay'],
      },
    });
    await input.get('textarea').setValue('unsaved recovery draft');
    await input.get('.ti-m-translate-main-btn').trigger('click');
    await flushPromises();

    expect(mocks.mobileStore.saveInputRecoveryDraft).toHaveBeenCalledWith('unsaved recovery draft');
    expect(mocks.mobileStore.closeSheet).toHaveBeenCalled();

    const dashboard = mount(DashboardView);
    await dashboard.get('.ti-m-icon-manual-input').trigger('click');

    expect(mocks.mobileStore.selectionData.text).toBe('unsaved recovery draft');
    const recoveredInput = mount(InputView, {
      global: {
        stubs: ['LanguageSelector', 'ProviderSelector', 'TranslationDisplay'],
      },
    });
    expect(recoveredInput.get('textarea').element.value).toBe('unsaved recovery draft');
  });

  it('notifies when a PAGE_TRANSLATE request is rejected by its response', async () => {
    mocks.sendRegularMessage.mockResolvedValue({
      success: false,
      errorDetails: { type: 'EXTENSION_CONTEXT_INVALIDATED', message: 'Extension context invalidated' },
    });
    mocks.extensionContextManager.isContextError.mockReturnValue(true);
    const wrapper = mount(DashboardView);

    await wrapper.get('.ti-m-action-btn').trigger('click');
    await flushPromises();

    expect(mocks.extensionContextManager.handleContextError).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'EXTENSION_CONTEXT_INVALIDATED' }),
      'mobile-dashboard:page-translation',
      { notifyUser: true },
    );
    expect(mocks.handleError).not.toHaveBeenCalled();
  });

  it('notifies when Select Element dispatch rejects', async () => {
    const failure = new Error('Extension context invalidated');
    mocks.extensionContextManager.isContextError.mockReturnValue(true);
    mocks.sendMessage.mockRejectedValue(failure);
    const wrapper = mount(DashboardView);

    await wrapper.findAll('.ti-m-action-btn')[1].trigger('click');
    await flushPromises();

    expect(mocks.extensionContextManager.handleContextError).toHaveBeenCalledWith(
      failure,
      'mobile-dashboard:select-element',
      { notifyUser: true },
    );
    expect(mocks.handleError).not.toHaveBeenCalled();
  });

  it('notifies a page action context error and closes the sheet once', async () => {
    const failure = new Error('Extension context invalidated');
    mocks.extensionContextManager.isContextError.mockReturnValue(true);
    mocks.mobileStore.navigate.mockImplementationOnce(() => { throw failure; });
    const wrapper = mount(DashboardView);

    await wrapper.get('.ti-m-action-btn').trigger('click');
    await flushPromises();

    expect(mocks.mobileStore.closeSheet).toHaveBeenCalledTimes(1);
    expect(mocks.extensionContextManager.handleContextError).toHaveBeenCalledWith(
      failure,
      'mobile-dashboard:translate-page',
      { notifyUser: true },
    );
  });

  it('reports ordinary errors while stopping TTS', async () => {
    mocks.ttsIsPlaying = true;
    const failure = new Error('TTS stop failed');
    mocks.ttsStop.mockRejectedValue(failure);
    const wrapper = mount(DashboardView);

    await wrapper.get('.ti-m-icon-tts').trigger('click');
    await flushPromises();

    expect(mocks.extensionContextManager.handleContextError).not.toHaveBeenCalled();
    expect(mocks.loggerError).toHaveBeenCalledWith('TTS handler failed:', failure);
  });

  it('uses CONFIG when the mode and global providers are absent', async () => {
    delete mocks.settingsStore.settings.MODE_PROVIDERS;
    delete mocks.settingsStore.settings.TRANSLATION_API;
    const wrapper = mount(DashboardView);

    await wrapper.get('.ti-m-action-btn').trigger('click');

    expect(mocks.sendRegularMessage).toHaveBeenCalledWith({
      action: MessageActions.PAGE_TRANSLATE,
      data: { provider: 'edge' },
    }, { returnFailureResponse: true });
  });

  it('resolves and dispatches the mode-specific provider for Select Element', async () => {
    const wrapper = mount(DashboardView);
    const selectButton = wrapper.findAll('.ti-m-action-btn')[1];

    await selectButton.trigger('click');

    expect(mocks.sendMessage).toHaveBeenCalledWith({
      action: MessageActions.ACTIVATE_SELECT_ELEMENT_MODE,
      data: { provider: 'edge' },
    }, { returnFailureResponse: true });
  });

  it.each([
    ['is refused', () => mocks.sendMessage.mockResolvedValueOnce({ success: false, isRestrictedPage: true })],
    ['gets no reply', () => mocks.sendMessage.mockRejectedValueOnce(new Error('Operation timed out'))],
  ])('shows one safe error when Select Element activation %s', async (_reason, fail) => {
    fail();
    const wrapper = mount(DashboardView);

    await wrapper.findAll('.ti-m-action-btn')[1].trigger('click');
    await flushPromises();

    expect(mocks.mobileStore.closeSheet).toHaveBeenCalledOnce();
    expect(mocks.handleError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: 'Could not activate Select Element mode.',
        type: 'SELECT_ELEMENT',
      }),
      'mobile-dashboard:select-element',
      { showToast: true },
    );
  });

  it.each([
    ['succeeds', { success: true, activated: true }],
    ['is superseded', { success: false, superseded: true }],
  ])('shows no error when Select Element activation %s', async (_reason, response) => {
    mocks.sendMessage.mockResolvedValueOnce(response);
    const wrapper = mount(DashboardView);

    await wrapper.findAll('.ti-m-action-btn')[1].trigger('click');
    await flushPromises();

    expect(mocks.handleError).not.toHaveBeenCalled();
  });

  it('rejects an unsupported mode provider using shared validation', async () => {
    mocks.settingsStore.settings.MODE_PROVIDERS.page = 'vajehyab';
    const wrapper = mount(DashboardView);

    expect(wrapper.findAll('.ti-m-action-btn')[0].classes()).toContain('is-disabled');
    await wrapper.findAll('.ti-m-action-btn')[0].trigger('click');

    expect(mocks.sendRegularMessage).not.toHaveBeenCalled();
    expect(mocks.handleError).toHaveBeenCalledWith(
      'This provider does not support page/element translation',
      'mobile-dashboard:bulk-check',
      expect.objectContaining({ type: 'VALIDATION' }),
    );
  });

  it('opens existing page controls when provider validation becomes invalid during translation', async () => {
    mocks.mobileStore.pageTranslationData.isTranslating = true;
    const wrapper = mount(DashboardView);
    const pageButton = wrapper.findAll('.ti-m-action-btn')[0];

    mocks.settingsStore.settings.MODE_PROVIDERS.page = 'vajehyab';
    await wrapper.vm.$nextTick();
    expect(pageButton.classes()).not.toContain('is-disabled');
    await pageButton.trigger('click');

    expect(mocks.mobileStore.navigate).toHaveBeenCalledWith('page-translation');
    expect(mocks.sendRegularMessage).not.toHaveBeenCalled();
    expect(mocks.handleError).not.toHaveBeenCalled();
  });

  it('uses the missing-key configuration error instead of the unsupported-capability error', async () => {
    mocks.settingsStore.settings.MODE_PROVIDERS.page = 'gemini';
    const wrapper = mount(DashboardView);

    await wrapper.findAll('.ti-m-action-btn')[0].trigger('click');

    expect(mocks.sendRegularMessage).not.toHaveBeenCalled();
    expect(mocks.handleError).toHaveBeenCalledWith(
      'ERRORS_API_KEY_MISSING',
      'mobile-dashboard:bulk-check',
      expect.objectContaining({ type: 'API_KEY_MISSING' }),
    );
  });
});
