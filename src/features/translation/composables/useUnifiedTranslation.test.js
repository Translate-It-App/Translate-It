import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import { getActivePinia, createPinia, setActivePinia, defineStore } from 'pinia';
import { useUnifiedTranslation } from './useUnifiedTranslation.js';

// --- Mocks ---

const sessionMocks = vi.hoisted(() => ({
  load: vi.fn(),
  save: vi.fn(),
  clear: vi.fn(),
}));

const contentIntegrationMocks = vi.hoisted(() => ({
  registerTranslation: vi.fn(),
  handleMessage: vi.fn(() => false),
}));

const popupInputMocks = vi.hoisted(() => ({
  onTtsClicked: vi.fn(),
}));

const browserI18nMocks = vi.hoisted(() => ({
  detectLanguage: vi.fn(),
}));

vi.mock("webextension-polyfill", () => ({
  default: {
    runtime: {
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
    i18n: {
      detectLanguage: browserI18nMocks.detectLanguage,
      getUILanguage: vi.fn(() => 'en-US'),
    },
  },
}));

vi.mock('@/features/translation/storage/TranslationUiSessionState.js', () => ({
  translationUiSessionState: sessionMocks,
}));

vi.mock('@/shared/messaging/core/ContentScriptIntegration.js', () => contentIntegrationMocks);

vi.mock("@/shared/logging/logger.js", () => ({
  getScopedLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  })),
}));

// Create real stores for the test to ensure reactivity
const useSettingsStore = defineStore('settings', {
  state: () => ({
    settings: {
      ENABLE_DICTIONARY: true,
      TRANSLATION_API: "google_v2",
    }
  })
});

const useTranslationStore = defineStore('translation', {
  state: () => ({
    uiTargetLanguage: "fa",
    currentTranslation: null,
  })
});

vi.mock("@/features/settings/stores/settings.js", () => ({
  useSettingsStore: () => useSettingsStore()
}));

vi.mock("@/features/translation/stores/translation.js", () => ({
  useTranslationStore: () => useTranslationStore()
}));

vi.mock("@/composables/core/useBrowserAPI.js", () => ({
  useBrowserAPI: vi.fn(() => ({
    onMessage: {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    },
  })),
}));

vi.mock("@/shared/messaging/core/UnifiedMessaging.js", () => ({
  sendMessage: vi.fn(),
}));

const mockErrorManager = {
  errorMessage: ref(""),
  errorType: ref(null),
  hasError: ref(false),
  canRetry: ref(false),
  canOpenSettings: ref(false),
  handleError: vi.fn(),
  clearError: vi.fn(),
  getRetryCallback: vi.fn(),
  getSettingsCallback: vi.fn(),
};

vi.mock("@/features/translation/composables/useTranslationError.js", () => ({
  useTranslationError: vi.fn(() => mockErrorManager),
}));

vi.mock("@/utils/messaging/messageId.js", () => ({
  generateMessageId: vi.fn(() => "test-msg-id"),
}));

vi.mock("@/shared/config/config.js", () => ({
  CONFIG: {
    TRANSLATION_API: "edge",
    POPUP_MAX_CHARS: 5000,
    SIDEPANEL_MAX_CHARS: 10000,
    SELECTION_MAX_CHARS: 5000,
    SELECT_ELEMENT_MAX_CHARS: 300000,
  },
  getSourceLanguageAsync: vi.fn().mockResolvedValue("auto"),
  getTargetLanguageAsync: vi.fn().mockResolvedValue("en"),
  getPopupMaxCharsAsync: vi.fn().mockResolvedValue(5000),
  getSidepanelMaxCharsAsync: vi.fn().mockResolvedValue(10000),
  getSourceLanguage: vi.fn().mockReturnValue("auto"),
  getTargetLanguage: vi.fn().mockReturnValue("en"),
  getLanguageDetectionPreferencesAsync: vi.fn().mockResolvedValue({ 'latin-script': 'none' }),
  TranslationMode: {
    Popup_Translate: "popup_translate",
    Sidepanel_Translate: "sidepanel_translate",
    Dictionary_Translation: "dictionary_translation",
  },
}));

vi.mock("@/shared/config/constants.js", () => ({
  AUTO_DETECT_VALUE: "auto",
  DEFAULT_TARGET_LANGUAGE: "fa",
}));

vi.mock("@/utils/UtilsFactory.js", () => ({
  utilsFactory: {
    getI18nUtils: vi.fn().mockResolvedValue({
      findLanguageCode: vi.fn((lang) => Promise.resolve(lang)),
    }),
  },
}));

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key) => key }),
}));

vi.mock('@/composables/shared/useFont.js', () => ({
  useFont: () => ({ fontStyles: {}, cssVariables: {} }),
}));

vi.mock('@/components/shared/TTSButton.vue', () => ({
  default: {
    props: ['language', 'text'],
    setup(props) {
      return () => {
        return h('button', {
          'data-testid': 'source-tts',
          onClick: () => popupInputMocks.onTtsClicked(props.language),
        });
      };
    },
  },
}));

vi.mock('@/features/text-actions/components/CopyButton.vue', () => ({ default: { template: '<span />' } }));
vi.mock('@/features/text-actions/components/PasteButton.vue', () => ({ default: { template: '<span />' } }));

function withSetup(composable, render = () => null) {
  let result;
  const app = createApp({
    setup() {
      result = composable();
      return () => render(result);
    },
  });
  app.use(getActivePinia());
  const host = document.createElement("div");
  app.mount(host);
  return [result, app, host];
}

describe("useUnifiedTranslation", () => {
  let translationStore;

  beforeEach(() => {
    setActivePinia(createPinia());
    translationStore = useTranslationStore();
    vi.useFakeTimers();
    vi.clearAllMocks();
    sessionMocks.load.mockResolvedValue(null);
    sessionMocks.save.mockResolvedValue(true);
    sessionMocks.clear.mockResolvedValue(true);
    contentIntegrationMocks.handleMessage.mockReturnValue(false);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("should initialize with default values", async () => {
    const [composable] = withSetup(() => useUnifiedTranslation("popup"));
    await nextTick();
    await vi.runAllTimersAsync();
    expect(composable.sourceText.value).toBe("");
    expect(composable.translatedText.value).toBe("");
  });

  it("should trigger translation and handle success", async () => {
    const [composable] = withSetup(() => useUnifiedTranslation("popup"));
    const { sendMessage } = await import("@/shared/messaging/core/UnifiedMessaging.js");
    
    sendMessage.mockResolvedValue({
      success: true,
      translatedText: "سلام دنیا",
      sourceLanguage: "en",
      targetLanguage: "fa",
    });

    composable.sourceText.value = "Hello world";
    const resultPromise = composable.triggerTranslation();
    expect(composable.isTranslating.value).toBe(true);
    
    await resultPromise;
    expect(composable.translatedText.value).toBe("سلام دنیا");
    expect(composable.isTranslating.value).toBe(false);
  });

  it('keeps rejected Chinese detection out of Popup metadata, label, and source TTS handoff', async () => {
    const { default: TranslationInputField } = await import('@/components/shared/TranslationInputField.vue');
    const { sendMessage } = await import('@/shared/messaging/core/UnifiedMessaging.js');
    const { LanguageDetectionService } = await import('@/shared/services/LanguageDetectionService.js');
    browserI18nMocks.detectLanguage.mockResolvedValueOnce({
      isReliable: false,
      languages: [{ language: 'zh', percentage: 100 }],
    });
    sendMessage.mockImplementationOnce(async (request) => {
      const detectedLanguage = await LanguageDetectionService.detect(request.data.text);
      return {
        success: true,
        translatedText: 'پلی‌ورایت',
        originalText: request.data.text,
        sourceLanguage: detectedLanguage || request.data.sourceLanguage,
        targetLanguage: request.data.targetLanguage,
        provider: 'google_v2',
      };
    });

    const [composable, app, host] = withSetup(
      () => useUnifiedTranslation('popup'),
      (state) => h(TranslationInputField, {
        modelValue: state.sourceText.value,
        language: state.actualSourceLanguage.value,
        detectedSourceLanguage: state.actualSourceLanguage.value,
        displaySourceLanguage: state.displaySourceLanguage.value,
        lastTranslation: state.lastTranslation.value,
        'onUpdate:modelValue': (value) => { state.sourceText.value = value; },
      }),
    );

    composable.sourceText.value = 'playwright';
    await composable.triggerTranslation(null, 'fa');
    await nextTick();

    expect(browserI18nMocks.detectLanguage).toHaveBeenCalledWith('playwright');
    expect(sendMessage.mock.calls[0][0].data.sourceLanguage).toBe('auto');
    expect(sendMessage.mock.calls[0][0].data.targetLanguage).toBe('fa');
    expect(composable.sourceLanguage.value).toBe('auto');
    expect(composable.actualSourceLanguage.value).toBe('auto');
    expect(composable.translatedText.value).toBe('پلی‌ورایت');
    expect(composable.lastTranslation.value).toMatchObject({
      source: 'playwright',
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
    });
    expect(host.querySelector('.ti-language-label')?.textContent).toBe('auto_detect');
    host.querySelector('[data-testid="source-tts"]').click();
    expect(popupInputMocks.onTtsClicked).toHaveBeenCalledOnce();
    expect(popupInputMocks.onTtsClicked).toHaveBeenCalledWith('auto');

    app.unmount();
  });

  it('displays provider metadata while keeping source TTS on the effective language', async () => {
    const { default: TranslationInputField } = await import('@/components/shared/TranslationInputField.vue');
    const [composable, app, host] = withSetup(
      () => useUnifiedTranslation('popup'),
      (state) => h(TranslationInputField, {
        modelValue: state.sourceText.value,
        language: state.actualSourceLanguage.value,
        detectedSourceLanguage: state.actualSourceLanguage.value,
        displaySourceLanguage: state.displaySourceLanguage.value,
        lastTranslation: state.lastTranslation.value,
        'onUpdate:modelValue': (value) => { state.sourceText.value = value; },
      }),
    );
    composable.sourceText.value = 'provider-detected source';
    await nextTick();
    composable.actualSourceLanguage.value = 'auto';
    composable.providerDetectedSourceLanguage.value = 'fr';
    await nextTick();

    expect(host.querySelector('.ti-language-label')?.textContent).toBe('French');
    host.querySelector('[data-testid="source-tts"]').click();
    expect(popupInputMocks.onTtsClicked).toHaveBeenCalledWith('auto');

    app.unmount();
  });

  it('selects the source display language without changing effective language semantics', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    expect(composable.displaySourceLanguage.value).toBe('auto');

    composable.actualSourceLanguage.value = 'de';
    expect(composable.displaySourceLanguage.value).toBe('de');
    composable.actualSourceLanguage.value = 'zh';
    expect(composable.displaySourceLanguage.value).toBe('zh-cn');
    composable.actualSourceLanguage.value = 'not-in-catalog';
    expect(composable.displaySourceLanguage.value).toBe('auto');
    composable.actualSourceLanguage.value = 'constructor';
    expect(composable.displaySourceLanguage.value).toBe('auto');
    composable.actualSourceLanguage.value = { language: 'en' };
    expect(composable.displaySourceLanguage.value).toBe('auto');

    composable.providerDetectedSourceLanguage.value = 'fr';
    expect(composable.displaySourceLanguage.value).toBe('fr');

    composable.sourceLanguage.value = 'ja';
    expect(composable.displaySourceLanguage.value).toBe('ja');
    expect(composable.actualSourceLanguage.value).toEqual({ language: 'en' });
  });

  it('clears stale detected and effective display languages when draft source changes', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    composable.sourceText.value = 'first draft';
    await nextTick();
    composable.actualSourceLanguage.value = 'de';
    composable.providerDetectedSourceLanguage.value = 'fr';
    expect(composable.displaySourceLanguage.value).toBe('fr');

    composable.sourceText.value = 'changed draft';
    await nextTick();
    expect(composable.providerDetectedSourceLanguage.value).toBeNull();
    expect(composable.actualSourceLanguage.value).toBe('auto');
    expect(composable.displaySourceLanguage.value).toBe('auto');

    composable.sourceLanguage.value = 'ja';
    await nextTick();
    composable.actualSourceLanguage.value = 'de';
    composable.providerDetectedSourceLanguage.value = 'fr';
    composable.sourceText.value = 'another draft';
    await nextTick();
    expect(composable.actualSourceLanguage.value).toBe('ja');
    expect(composable.displaySourceLanguage.value).toBe('ja');
  });

  it('retains detected and effective languages on an external translation-store sync', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    translationStore.currentTranslation = {
      sourceText: 'external source',
      translatedText: 'external translation',
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
      providerDetectedSourceLanguage: 'fr',
      provider: 'google_v2',
      mode: 'popup-translate',
      timestamp: 42,
    };

    await vi.waitFor(() => {
      expect(composable.sourceText.value).toBe('external source');
      expect(composable.providerDetectedSourceLanguage.value).toBe('fr');
    });

    expect(composable.actualSourceLanguage.value).toBe('auto');
    expect(composable.displaySourceLanguage.value).toBe('fr');
    expect(composable.lastTranslation.value.providerDetectedSourceLanguage).toBe('fr');
  });

  it('clears metadata only for explicit source changes and preserves invalidation through restoration', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    await composable.initializeSessionState();
    const { sendMessage } = await import('@/shared/messaging/core/UnifiedMessaging.js');
    sendMessage.mockResolvedValue({
      success: true,
      originalText: 'completed source',
      translatedText: 'translation',
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
      providerDetectedSourceLanguage: 'fr',
      provider: 'google_v2',
      timestamp: 42,
    });
    composable.sourceText.value = 'completed source';
    await composable.triggerTranslation();
    expect(translationStore.currentTranslation.providerDetectedSourceLanguage).toBe('fr');

    composable.sourceLanguage.value = 'ja';
    await nextTick();
    expect(composable.providerDetectedSourceLanguage.value).toBeNull();
    expect(translationStore.currentTranslation.providerDetectedSourceLanguage).toBeNull();
    expect(sessionMocks.save).toHaveBeenLastCalledWith('popup', expect.objectContaining({
      completedTranslation: expect.objectContaining({ providerDetectedSourceLanguage: null }),
    }));

    const [restored] = withSetup(() => useUnifiedTranslation('popup'));
    sessionMocks.load.mockResolvedValue(sessionMocks.save.mock.calls.at(-1)[1]);
    await restored.initializeSessionState();
    expect(restored.providerDetectedSourceLanguage.value).toBeNull();
    expect(restored.actualSourceLanguage.value).toBe('ja');
  });

  it('ignores an old request ID while a newer same-source request is active and persists current metadata', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    await composable.initializeSessionState();
    const { sendMessage } = await import('@/shared/messaging/core/UnifiedMessaging.js');
    const { generateMessageId } = await import('@/utils/messaging/messageId.js');
    generateMessageId.mockReturnValueOnce('request-one').mockReturnValueOnce('request-two');
    let resolveSecondResponse;
    sendMessage
      .mockResolvedValueOnce({
        success: true,
        originalText: 'request source',
        translatedText: 'first translation',
        sourceLanguage: 'auto',
        targetLanguage: 'fa',
        providerDetectedSourceLanguage: 'fr',
        provider: 'google_v2',
        timestamp: 41,
      })
      .mockReturnValueOnce(new Promise((resolve) => { resolveSecondResponse = resolve; }));

    composable.sourceText.value = 'request source';
    await composable.triggerTranslation();
    const oldCallbacks = contentIntegrationMocks.registerTranslation.mock.calls[0][1];

    const currentRequest = composable.triggerTranslation();
    await vi.waitFor(() => expect(contentIntegrationMocks.registerTranslation).toHaveBeenCalledTimes(2));
    const currentCallbacks = contentIntegrationMocks.registerTranslation.mock.calls[1][1];

    oldCallbacks.onStreamEnd({ success: true, providerDetectedSourceLanguage: 'de' });
    expect(composable.providerDetectedSourceLanguage.value).toBeNull();
    expect(translationStore.currentTranslation.providerDetectedSourceLanguage).toBe('fr');

    currentCallbacks.onStreamEnd({ success: true, providerDetectedSourceLanguage: 'ja' });
    expect(composable.providerDetectedSourceLanguage.value).toBeNull();
    expect(translationStore.currentTranslation.providerDetectedSourceLanguage).toBe('fr');

    resolveSecondResponse({
      success: true,
      originalText: 'request source',
      translatedText: 'second translation',
      sourceLanguage: 'auto',
      targetLanguage: 'fa',
      providerDetectedSourceLanguage: 'ja',
      provider: 'google_v2',
      timestamp: 42,
    });
    await currentRequest;
    expect(translationStore.currentTranslation.providerDetectedSourceLanguage).toBe('ja');
    expect(sessionMocks.save).toHaveBeenLastCalledWith('popup', expect.objectContaining({
      completedTranslation: expect.objectContaining({ providerDetectedSourceLanguage: 'ja' }),
    }));
  });

  it('keeps stream metadata request-scoped until the matching result is accepted', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    translationStore.currentTranslation = {
      sourceText: 'same source', translatedText: 'previous result', sourceLanguage: 'auto',
      requestedSourceLanguage: 'auto', targetLanguage: 'fa', providerDetectedSourceLanguage: 'de',
      provider: 'google_v2', timestamp: 10,
    };
    await nextTick();
    const { sendMessage } = await import('@/shared/messaging/core/UnifiedMessaging.js');
    let resolveResult;
    sendMessage.mockReturnValue(new Promise(resolve => { resolveResult = resolve; }));
    const request = composable.triggerTranslation();
    await vi.waitFor(() => expect(contentIntegrationMocks.registerTranslation).toHaveBeenCalledOnce());
    const callbacks = contentIntegrationMocks.registerTranslation.mock.calls[0][1];
    callbacks.onStreamEnd({ success: true, providerDetectedSourceLanguage: 'fr' });
    expect(translationStore.currentTranslation.providerDetectedSourceLanguage).toBe('de');

    resolveResult({
      success: true, originalText: 'same source', translatedText: 'new result',
      sourceLanguage: 'en', targetLanguage: 'fa',
    });
    await request;
    expect(translationStore.currentTranslation.providerDetectedSourceLanguage).toBe('fr');
  });

  it('does not restore stream metadata after source selection invalidates an AUTO request', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    await composable.initializeSessionState();
    translationStore.currentTranslation = {
      sourceText: 'same source', translatedText: 'previous result', sourceLanguage: 'auto',
      requestedSourceLanguage: 'auto', targetLanguage: 'fa', providerDetectedSourceLanguage: 'de',
      provider: 'google_v2', timestamp: 10,
    };
    await vi.waitFor(() => expect(composable.sourceText.value).toBe('same source'));

    const { sendMessage } = await import('@/shared/messaging/core/UnifiedMessaging.js');
    let resolveResult;
    sendMessage.mockReturnValue(new Promise(resolve => { resolveResult = resolve; }));
    const request = composable.triggerTranslation();
    await vi.waitFor(() => expect(contentIntegrationMocks.registerTranslation).toHaveBeenCalledOnce());
    const callbacks = contentIntegrationMocks.registerTranslation.mock.calls[0][1];
    callbacks.onStreamEnd({ success: true, providerDetectedSourceLanguage: 'fr' });

    composable.sourceLanguage.value = 'ja';
    await nextTick();
    expect(composable.providerDetectedSourceLanguage.value).toBeNull();
    expect(translationStore.currentTranslation.providerDetectedSourceLanguage).toBeNull();

    resolveResult({
      success: true, originalText: 'same source', translatedText: 'new result',
      sourceLanguage: 'en', targetLanguage: 'fa',
    });
    await request;

    expect(composable.sourceLanguage.value).toBe('ja');
    expect(composable.actualSourceLanguage.value).toBe('en');
    expect(composable.providerDetectedSourceLanguage.value).toBeNull();
    expect(translationStore.currentTranslation).toMatchObject({
      translatedText: 'new result',
      providerDetectedSourceLanguage: null,
      requestedSourceLanguage: 'auto',
    });
    expect(sessionMocks.save).toHaveBeenLastCalledWith('popup', expect.objectContaining({
      sourceLanguage: 'ja',
      completedTranslation: expect.objectContaining({ providerDetectedSourceLanguage: null }),
    }));
  });

  it('does not clear valid metadata on programmatic store synchronization', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    translationStore.currentTranslation = {
      sourceText: 'synced source', translatedText: 'translation', sourceLanguage: 'en',
      requestedSourceLanguage: 'auto', targetLanguage: 'fa', providerDetectedSourceLanguage: 'fr',
      provider: 'google_v2', timestamp: 42,
    };
    await vi.waitFor(() => expect(composable.sourceText.value).toBe('synced source'));
    expect(composable.sourceLanguage.value).toBe('auto');
    expect(composable.actualSourceLanguage.value).toBe('en');
    expect(composable.providerDetectedSourceLanguage.value).toBe('fr');
    expect(composable.displaySourceLanguage.value).toBe('fr');
  });

  it('restores source selection from sourceLanguage for legacy store history', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    translationStore.currentTranslation = {
      sourceText: 'legacy source', translatedText: 'translation', sourceLanguage: 'fr',
      targetLanguage: 'fa', provider: 'google_v2', timestamp: 43,
    };

    await vi.waitFor(() => expect(composable.sourceText.value).toBe('legacy source'));
    expect(composable.sourceLanguage.value).toBe('fr');
    expect(composable.actualSourceLanguage.value).toBe('fr');
  });

  it('ignores streaming metadata when the active request source changes', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    const { sendMessage } = await import('@/shared/messaging/core/UnifiedMessaging.js');
    let resolveResponse;
    sendMessage.mockReturnValue(new Promise((resolve) => { resolveResponse = resolve; }));
    composable.sourceText.value = 'request source';
    const request = composable.triggerTranslation();
    await vi.waitFor(() => expect(contentIntegrationMocks.registerTranslation).toHaveBeenCalledOnce());
    const callbacks = contentIntegrationMocks.registerTranslation.mock.calls[0][1];

    composable.sourceText.value = 'changed source';
    await nextTick();
    callbacks.onStreamEnd({ success: true, providerDetectedSourceLanguage: 'fr' });
    expect(composable.providerDetectedSourceLanguage.value).toBeNull();

    resolveResponse({ success: true, translatedText: 'translation' });
    await request;
  });

  it('does not restore metadata or effective language from a stale translation result', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    const { sendMessage } = await import('@/shared/messaging/core/UnifiedMessaging.js');
    let resolveResponse;
    sendMessage.mockReturnValue(new Promise((resolve) => { resolveResponse = resolve; }));

    composable.sourceText.value = 'request source';
    const request = composable.triggerTranslation();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    composable.sourceText.value = 'new draft';
    await nextTick();

    resolveResponse({
      success: true,
      translatedText: 'stale translation',
      sourceLanguage: 'de',
      targetLanguage: 'fa',
      providerDetectedSourceLanguage: 'fr',
    });
    await request;
    await nextTick();

    expect(composable.sourceText.value).toBe('new draft');
    expect(composable.providerDetectedSourceLanguage.value).toBeNull();
    expect(composable.actualSourceLanguage.value).toBe('auto');
    expect(composable.displaySourceLanguage.value).toBe('auto');
    expect(composable.isTranslating.value).toBe(false);
  });

  it("should handle translation error", async () => {
    const [composable] = withSetup(() => useUnifiedTranslation("popup"));
    const { sendMessage } = await import("@/shared/messaging/core/UnifiedMessaging.js");
    sendMessage.mockRejectedValue(new Error("Network error"));

    composable.sourceText.value = "Error test";
    await composable.triggerTranslation();

    expect(composable.isTranslating.value).toBe(false);
    expect(mockErrorManager.handleError).toHaveBeenCalled();
  });

  it("should prefer canonical errorDetails over raw error for direct failures", async () => {
    const [composable] = withSetup(() => useUnifiedTranslation("popup"));
    const { sendMessage } = await import("@/shared/messaging/core/UnifiedMessaging.js");

    sendMessage.mockResolvedValue({
      success: false,
      error: "RAW PROVIDER BODY",
      errorDetails: {
        message: "provider diagnostic",
        type: "MODEL_NOT_FOUND",
        statusCode: 404,
        providerName: "Provider",
      },
    });

    composable.sourceText.value = "Hello world";
    await composable.triggerTranslation();

    expect(mockErrorManager.handleError).toHaveBeenCalledTimes(1);
    const handled = mockErrorManager.handleError.mock.calls[0][0];
    expect(handled).toBeInstanceOf(Error);
    expect(handled.type).toBe("MODEL_NOT_FOUND");
    expect(handled.statusCode).toBe(404);
    expect(handled.providerName).toBe("Provider");
    expect(handled.message).not.toContain("RAW PROVIDER BODY");
    expect(composable.isTranslating.value).toBe(false);
  });

  it("should handle failures with only valid errorDetails present", async () => {
    const [composable] = withSetup(() => useUnifiedTranslation("popup"));
    const { sendMessage } = await import("@/shared/messaging/core/UnifiedMessaging.js");

    sendMessage.mockResolvedValue({
      success: false,
      errorDetails: {
        message: "provider diagnostic",
        type: "NETWORK_ERROR",
      },
    });

    composable.sourceText.value = "Hello world";
    await composable.triggerTranslation();

    expect(mockErrorManager.handleError).toHaveBeenCalledTimes(1);
    expect(mockErrorManager.handleError.mock.calls[0][0].type).toBe("NETWORK_ERROR");
    expect(composable.isTranslating.value).toBe(false);
  });

  it("should preserve structured cancellation identity", async () => {
    const [composable] = withSetup(() => useUnifiedTranslation("popup"));
    const { sendMessage } = await import("@/shared/messaging/core/UnifiedMessaging.js");

    sendMessage.mockResolvedValue({
      success: false,
      error: "Operation cancelled",
      errorDetails: {
        message: "Operation cancelled",
        type: "USER_CANCELLED",
      },
    });

    composable.sourceText.value = "Hello world";
    await composable.triggerTranslation();

    expect(mockErrorManager.handleError).toHaveBeenCalledTimes(1);
    const handled = mockErrorManager.handleError.mock.calls[0][0];
    expect(handled.type).toBe("USER_CANCELLED");
    expect(handled.message).toContain("cancelled");
  });

  it("should preserve structured context-invalidation identity", async () => {
    const [composable] = withSetup(() => useUnifiedTranslation("popup"));
    const { sendMessage } = await import("@/shared/messaging/core/UnifiedMessaging.js");

    sendMessage.mockResolvedValue({
      success: false,
      error: "Extension context invalidated: Receiving end does not exist",
      errorDetails: {
        message: "Extension context invalidated: Receiving end does not exist",
        type: "EXTENSION_CONTEXT_INVALIDATED",
      },
    });

    composable.sourceText.value = "Hello world";
    await composable.triggerTranslation();

    expect(mockErrorManager.handleError).toHaveBeenCalledTimes(1);
    const handled = mockErrorManager.handleError.mock.calls[0][0];
    expect(handled.type).toBe("EXTENSION_CONTEXT_INVALIDATED");
    expect(handled.message.toLowerCase()).toContain("extension context invalidated");
  });

  it("should preserve structured timeout identity", async () => {
    const [composable] = withSetup(() => useUnifiedTranslation("popup"));
    const { sendMessage } = await import("@/shared/messaging/core/UnifiedMessaging.js");

    sendMessage.mockResolvedValue({
      success: false,
      error: "Timed out",
      errorDetails: {
        message: "Timed out",
        type: "TRANSLATION_TIMEOUT",
      },
    });

    composable.sourceText.value = "Hello world";
    await composable.triggerTranslation();

    expect(mockErrorManager.handleError).toHaveBeenCalledTimes(1);
    expect(mockErrorManager.handleError.mock.calls[0][0].type).toBe("TRANSLATION_TIMEOUT");
  });

  it("should route legacy error-only failures through canonical handling", async () => {
    const [composable] = withSetup(() => useUnifiedTranslation("popup"));
    const { sendMessage } = await import("@/shared/messaging/core/UnifiedMessaging.js");

    sendMessage.mockResolvedValue({
      success: false,
      error: "legacy raw message",
    });

    composable.sourceText.value = "Hello world";
    await composable.triggerTranslation();

    expect(mockErrorManager.handleError).toHaveBeenCalledTimes(1);
    const handled = mockErrorManager.handleError.mock.calls[0][0];
    expect(handled).toBeInstanceOf(Error);
    expect(handled.message).toBe("legacy raw message");
    expect(handled.type).toBe("UNKNOWN");
  });

  it("should not let malformed errorDetails override a valid fallback error", async () => {
    const [composable] = withSetup(() => useUnifiedTranslation("popup"));
    const { sendMessage } = await import("@/shared/messaging/core/UnifiedMessaging.js");

    sendMessage.mockResolvedValue({
      success: false,
      error: "safer fallback",
      errorDetails: "not-an-object",
    });

    composable.sourceText.value = "Hello world";
    await composable.triggerTranslation();

    expect(mockErrorManager.handleError).toHaveBeenCalledTimes(1);
    expect(mockErrorManager.handleError.mock.calls[0][0].message).toBe("safer fallback");
  });

  it("should fall back to a safe generic error for unusable failure payloads", async () => {
    const [composable] = withSetup(() => useUnifiedTranslation("popup"));
    const { sendMessage } = await import("@/shared/messaging/core/UnifiedMessaging.js");

    sendMessage.mockResolvedValue({
      success: false,
      errorDetails: { statusCode: 500 },
    });

    composable.sourceText.value = "Hello world";
    await composable.triggerTranslation();

    expect(mockErrorManager.handleError).toHaveBeenCalledTimes(1);
    expect(mockErrorManager.handleError.mock.calls[0][0].message).toBe("Translation failed");
  });

  it("should clear translation", async () => {
    const [composable] = withSetup(() => useUnifiedTranslation("popup"));
    await composable.initializeSessionState();
    composable.sourceText.value = "Some text";
    composable.translatedText.value = "Some translation";
    await composable.clearTranslation();
    expect(composable.sourceText.value).toBe("");
    expect(composable.translatedText.value).toBe("");
    expect(sessionMocks.clear).toHaveBeenCalledWith('popup', expect.any(Number));
  });

  it('restores a context-local draft and provider', async () => {
    const provider = ref('default');
    sessionMocks.load.mockResolvedValue({
      draftSource: 'Popup draft',
      sourceLanguage: 'de',
      targetLanguage: 'fr',
      provider: 'deepl',
      revision: 4,
      completedTranslation: null,
    });
    const [composable] = withSetup(() => useUnifiedTranslation('popup', { provider }));

    await composable.initializeSessionState();

    expect(composable.sourceText.value).toBe('Popup draft');
    expect(composable.translatedText.value).toBe('');
    expect(composable.sourceLanguage.value).toBe('auto');
    expect(composable.targetLanguage.value).toBe('en');
    expect(provider.value).toBe('deepl');
  });

  it('restores same-as-default manual selection and marks ordinary requests non-explicit', async () => {
    const provider = ref('google_v2');
    const isExplicitProvider = ref(false);
    sessionMocks.load.mockResolvedValue({
      draftSource: 'hello',
      provider: 'google_v2',
      isExplicitProvider: true,
      revision: 1,
      completedTranslation: null,
    });
    const [composable] = withSetup(() => useUnifiedTranslation('popup', { provider, isExplicitProvider }));
    const { sendMessage } = await import('@/shared/messaging/core/UnifiedMessaging.js');
    sendMessage.mockResolvedValue({
      success: true,
      translatedText: 'bonjour',
      sourceLanguage: 'en',
      targetLanguage: 'fr',
    });

    await composable.initializeSessionState();
    expect(isExplicitProvider.value).toBe(true);
    await composable.triggerTranslation();
    expect(sendMessage.mock.calls[0][0].data).toMatchObject({
      provider: 'google_v2',
      isExplicitProvider: true,
    });

    const [automatic] = withSetup(() => useUnifiedTranslation('popup'));
    automatic.sourceText.value = 'hello';
    await automatic.triggerTranslation();
    expect(sendMessage.mock.calls[1][0].data.isExplicitProvider).toBe(false);
  });

  it('persists and restores manual intent when the selected provider is unchanged', async () => {
    const provider = ref('google_v2');
    const isExplicitProvider = ref(false);
    sessionMocks.load.mockResolvedValue({
      draftSource: 'hello',
      provider: 'google_v2',
      isExplicitProvider: false,
      revision: 1,
      completedTranslation: null,
    });
    const [composable] = withSetup(() => useUnifiedTranslation('popup', { provider, isExplicitProvider }));
    await composable.initializeSessionState();

    isExplicitProvider.value = true;
    await nextTick();
    await Promise.resolve();

    const snapshot = sessionMocks.save.mock.lastCall[1];
    expect(snapshot).toMatchObject({
      provider: 'google_v2',
      isExplicitProvider: true,
    });

    sessionMocks.load.mockResolvedValue(snapshot);
    const restoredProvider = ref('google_v2');
    const restoredExplicitProvider = ref(false);
    const [restored] = withSetup(() => useUnifiedTranslation('popup', {
      provider: restoredProvider,
      isExplicitProvider: restoredExplicitProvider,
    }));
    await restored.initializeSessionState();
    expect(restoredExplicitProvider.value).toBe(true);
  });

  it('restores inherited provider intent using the current global provider', async () => {
    const provider = ref('google_v2');
    const isExplicitProvider = ref(false);
    sessionMocks.load.mockResolvedValue({
      draftSource: 'hello',
      provider: 'google_v2',
      isExplicitProvider: false,
      revision: 1,
      completedTranslation: null,
    });
    const [composable] = withSetup(() => useUnifiedTranslation('sidepanel', { provider, isExplicitProvider }));
    useSettingsStore().settings.TRANSLATION_API = 'edge';

    await composable.initializeSessionState();

    expect(provider.value).toBe('edge');
    expect(isExplicitProvider.value).toBe(false);
  });

  it('restores sidepanel session languages from its snapshot', async () => {
    sessionMocks.load.mockResolvedValue({
      draftSource: 'Sidepanel draft',
      sourceLanguage: 'de',
      targetLanguage: 'fr',
      revision: 4,
      completedTranslation: null,
    });
    const [composable] = withSetup(() => useUnifiedTranslation('sidepanel'));

    await composable.initializeSessionState();

    expect(composable.sourceText.value).toBe('Sidepanel draft');
    expect(composable.sourceLanguage.value).toBe('de');
    expect(composable.targetLanguage.value).toBe('fr');
    expect(composable.actualSourceLanguage.value).toBe('de');
  });

  it('keeps the effective source language when restoring a completed sidepanel translation', async () => {
    sessionMocks.load.mockResolvedValue({
      draftSource: 'Completed draft',
      sourceLanguage: 'auto',
      targetLanguage: 'fr',
      revision: 4,
      completedTranslation: {
        source: 'Completed draft',
        displayTranslatedText: 'Bonjour',
        translationTarget: 'Bonjour',
        sourceLanguage: 'en',
        targetLanguage: 'fr',
        actualSourceLanguage: 'en',
        actualTargetLanguage: 'fr',
        timestamp: 5,
      },
    });
    const [composable] = withSetup(() => useUnifiedTranslation('sidepanel'));

    await composable.initializeSessionState();

    expect(composable.sourceLanguage.value).toBe('auto');
    expect(composable.actualSourceLanguage.value).toBe('en');
  });

  it('prefers the complete response text when stream batches are missing', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    await composable.initializeSessionState();
    const { sendMessage } = await import('@/shared/messaging/core/UnifiedMessaging.js');
    let resolveResponse;
    sendMessage.mockReturnValue(new Promise(resolve => { resolveResponse = resolve; }));
    composable.sourceText.value = 'streamed source';
    const request = composable.triggerTranslation();
    await vi.waitFor(() => expect(contentIntegrationMocks.registerTranslation).toHaveBeenCalledOnce());
    const callbacks = contentIntegrationMocks.registerTranslation.mock.calls[0][1];
    callbacks.onStreamUpdate({ data: 'partial', batchIndex: 0 });
    callbacks.onStreamEnd({
      success: true,
      sourceLanguage: 'en',
      targetLanguage: 'fa',
      providerDetectedSourceLanguage: 'fr',
    });
    resolveResponse({
      success: true,
      type: 'stream_end',
      updateCount: 2,
      translatedText: 'الترجمة الكاملة',
      sourceLanguage: 'en',
      targetLanguage: 'fa',
      data: {
        success: true,
        sourceLanguage: 'en',
        targetLanguage: 'fa',
        providerDetectedSourceLanguage: 'fr',
      },
    });

    await request;

    expect(composable.translatedText.value).toBe('الترجمة الكاملة');
    expect(composable.actualSourceLanguage.value).toBe('en');
    expect(composable.actualTargetLanguage.value).toBe('fa');
    expect(composable.providerDetectedSourceLanguage.value).toBe('fr');
    expect(sessionMocks.save).toHaveBeenLastCalledWith('popup', expect.objectContaining({
      completedTranslation: expect.objectContaining({
        displayTranslatedText: 'الترجمة الكاملة',
        sourceLanguage: 'en',
        targetLanguage: 'fa',
        actualSourceLanguage: 'en',
        actualTargetLanguage: 'fa',
        providerDetectedSourceLanguage: 'fr',
      }),
    }));
  });

  it('fails through the translation error path when the final stream batch is missing', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    await composable.initializeSessionState();
    const { sendMessage } = await import('@/shared/messaging/core/UnifiedMessaging.js');
    let resolveResponse;
    sendMessage.mockReturnValue(new Promise(resolve => { resolveResponse = resolve; }));
    composable.sourceText.value = 'incomplete stream';
    const request = composable.triggerTranslation();
    await vi.waitFor(() => expect(contentIntegrationMocks.registerTranslation).toHaveBeenCalledOnce());
    const callbacks = contentIntegrationMocks.registerTranslation.mock.calls[0][1];
    callbacks.onStreamUpdate({ data: 'partial', batchIndex: 0 });
    callbacks.onStreamEnd({ success: true });
    resolveResponse({
      success: true,
      type: 'stream_end',
      updateCount: 2,
      data: { success: true },
    });

    await expect(request).resolves.toBe(false);

    expect(composable.lastTranslation.value).toBeNull();
    expect(mockErrorManager.handleError).toHaveBeenCalledWith('Unexpected response format');
    expect(sessionMocks.save).toHaveBeenLastCalledWith('popup', expect.objectContaining({
      completedTranslation: null,
    }));
  });

  it('does not save an empty successful stream completion as a translation', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    await composable.initializeSessionState();
    const { sendMessage } = await import('@/shared/messaging/core/UnifiedMessaging.js');
    let resolveResponse;
    sendMessage.mockReturnValue(new Promise(resolve => { resolveResponse = resolve; }));
    composable.sourceText.value = 'empty stream';
    const request = composable.triggerTranslation();
    await vi.waitFor(() => expect(contentIntegrationMocks.registerTranslation).toHaveBeenCalledOnce());
    const callbacks = contentIntegrationMocks.registerTranslation.mock.calls[0][1];
    callbacks.onStreamEnd({ success: true });
    resolveResponse({
      success: true,
      type: 'stream_end',
      updateCount: 0,
      data: { success: true },
    });

    await expect(request).resolves.toBe(false);

    expect(composable.lastTranslation.value).toBeNull();
    expect(mockErrorManager.handleError).toHaveBeenCalledWith('Unexpected response format');
    expect(sessionMocks.save).toHaveBeenLastCalledWith('popup', expect.objectContaining({
      completedTranslation: null,
    }));
  });

  it('restores a completed translation only when it matches saved draft source', async () => {
    sessionMocks.load.mockResolvedValue({
      draftSource: 'Hello',
      sourceLanguage: 'de',
      targetLanguage: 'fr',
      revision: 2,
      completedTranslation: {
        source: 'Hello',
        displayTranslatedText: 'سلام',
        translationTarget: 'سلام',
        sourceLanguage: 'en',
        providerDetectedSourceLanguage: 'fr',
        targetLanguage: 'fa',
        provider: 'google_v2',
        actualSourceLanguage: 'en',
        actualTargetLanguage: 'fa',
        timestamp: 1,
      },
    });
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));

    await composable.initializeSessionState();

    expect(composable.sourceText.value).toBe('Hello');
    expect(composable.translatedText.value).toBe('سلام');
    expect(composable.lastTranslation.value).toMatchObject({ source: 'Hello', target: 'سلام' });
    expect(composable.sourceLanguage.value).toBe('auto');
    expect(composable.targetLanguage.value).toBe('en');
    expect(composable.lastTranslation.value).toMatchObject({
      sourceLanguage: 'en',
      providerDetectedSourceLanguage: 'fr',
      targetLanguage: 'fa',
    });
    expect(composable.providerDetectedSourceLanguage.value).toBe('fr');
    expect(composable.displaySourceLanguage.value).toBe('fr');
  });

  it('persists draft-only after source edit following a restored result', async () => {
    sessionMocks.load.mockResolvedValue({
      draftSource: 'Hello',
      revision: 2,
      completedTranslation: {
        source: 'Hello',
        displayTranslatedText: 'سلام',
        translationTarget: 'سلام',
        sourceLanguage: 'en',
        targetLanguage: 'fa',
        timestamp: 1,
      },
    });
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    await composable.initializeSessionState();

    composable.sourceText.value = 'Hello again';
    await nextTick();

    expect(sessionMocks.save).toHaveBeenLastCalledWith('popup', expect.objectContaining({
      draftSource: 'Hello again',
      completedTranslation: null,
    }));
  });

  it('clears only its session snapshot when source becomes empty', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('sidepanel'));
    await composable.initializeSessionState();
    composable.sourceText.value = 'draft';
    await nextTick();
    composable.sourceText.value = '';
    await nextTick();

    expect(sessionMocks.clear).toHaveBeenCalledWith('sidepanel', expect.any(Number));
    expect(sessionMocks.clear).not.toHaveBeenCalledWith('popup', expect.any(Number));
  });

  it('persists and restores same-language display text without rewriting canonical target', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    await composable.initializeSessionState();
    const { sendMessage } = await import("@/shared/messaging/core/UnifiedMessaging.js");
    sendMessage.mockResolvedValue({
      success: true,
      translatedText: null,
      originalText: 'Hello',
      sourceLanguage: 'en',
      targetLanguage: 'en',
    });
    composable.sourceText.value = 'Hello';

    await composable.triggerTranslation();

    expect(composable.translatedText.value).toBe('Hello');
    const snapshot = sessionMocks.save.mock.lastCall[1];
    expect(snapshot.completedTranslation).toMatchObject({
      source: 'Hello',
      displayTranslatedText: 'Hello',
      translationTarget: null,
    });
    expect(snapshot.completedTranslation).not.toHaveProperty('sameLanguage');

    setActivePinia(createPinia());
    sessionMocks.load.mockResolvedValue(snapshot);
    const [restored] = withSetup(() => useUnifiedTranslation('popup'));
    await restored.initializeSessionState();

    expect(restored.translatedText.value).toBe('Hello');
    expect(restored.lastTranslation.value.target).toBeNull();
  });

  it('persists and restores a reversed Popup translation pair', async () => {
    sessionMocks.load.mockResolvedValue({
      draftSource: 'Hello',
      revision: 2,
      completedTranslation: {
        source: 'Hello',
        displayTranslatedText: 'سلام',
        translationTarget: 'سلام',
        sourceLanguage: 'en',
        targetLanguage: 'fa',
        provider: 'google_v2',
        actualSourceLanguage: 'en',
        actualTargetLanguage: 'fa',
        timestamp: 1,
      },
    });
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    await composable.initializeSessionState();

    composable.revertTranslation();
    await nextTick();

    const snapshot = sessionMocks.save.mock.lastCall[1];
    expect(snapshot.completedTranslation).toMatchObject({
      source: 'سلام',
      displayTranslatedText: 'Hello',
      translationTarget: 'Hello',
    });

    setActivePinia(createPinia());
    sessionMocks.load.mockResolvedValue(snapshot);
    const [restored] = withSetup(() => useUnifiedTranslation('popup'));
    await restored.initializeSessionState();

    expect(restored.sourceText.value).toBe('سلام');
    expect(restored.translatedText.value).toBe('Hello');
  });

  it('invalidates a same-source revert on the next real source edit', async () => {
    sessionMocks.load.mockResolvedValue({
      draftSource: 'OpenAI',
      revision: 2,
      completedTranslation: {
        source: 'OpenAI',
        displayTranslatedText: 'OpenAI',
        translationTarget: 'OpenAI',
        sourceLanguage: 'en',
        targetLanguage: 'en',
        provider: 'google_v2',
        actualSourceLanguage: 'en',
        actualTargetLanguage: 'en',
        timestamp: 1,
      },
    });
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    await composable.initializeSessionState();

    composable.revertTranslation();
    expect(composable.sourceText.value).toBe('OpenAI');

    composable.sourceText.value = 'OpenAI test';
    await nextTick();

    expect(composable.lastTranslation.value).toBeNull();
    expect(sessionMocks.save).toHaveBeenLastCalledWith('popup', expect.objectContaining({
      draftSource: 'OpenAI test',
      completedTranslation: null,
    }));
  });

  it('persists draft-only while streaming and after cancellation or failure', async () => {
    let resolveRequest;
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    await composable.initializeSessionState();
    const { sendMessage } = await import("@/shared/messaging/core/UnifiedMessaging.js");
    sendMessage
      .mockImplementationOnce(() => new Promise(resolve => { resolveRequest = resolve; }))
      .mockResolvedValueOnce(undefined);
    composable.sourceText.value = 'draft';

    const request = composable.triggerTranslation();
    await nextTick();
    contentIntegrationMocks.registerTranslation.mock.calls[0][1].onStreamUpdate({ data: 'partial' });

    expect(sessionMocks.save).toHaveBeenLastCalledWith('popup', expect.objectContaining({
      draftSource: 'draft',
      completedTranslation: null,
    }));

    await composable.cancelTranslation();
    await nextTick();
    expect(sessionMocks.save).toHaveBeenLastCalledWith('popup', expect.objectContaining({
      draftSource: 'draft',
      completedTranslation: null,
    }));

    resolveRequest({ success: false, error: 'failed' });
    await request;

    expect(sessionMocks.save).toHaveBeenLastCalledWith('popup', expect.objectContaining({
      draftSource: 'draft',
      completedTranslation: null,
    }));
  });

  it('ignores a cancelled same-source request completing after its replacement starts', async () => {
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    await composable.initializeSessionState();
    const { sendMessage } = await import('@/shared/messaging/core/UnifiedMessaging.js');
    const { generateMessageId } = await import('@/utils/messaging/messageId.js');
    generateMessageId.mockReturnValueOnce('cancelled-request').mockReturnValueOnce('replacement-request');
    let resolveCancelled;
    let resolveReplacement;
    sendMessage.mockImplementation((request) => {
      if (request.action === 'CANCEL_TRANSLATION') return Promise.resolve(undefined);
      return new Promise((resolve) => {
        if (request.messageId === 'cancelled-request') resolveCancelled = resolve;
        else resolveReplacement = resolve;
      });
    });

    composable.sourceText.value = 'same source';
    const cancelledRequest = composable.triggerTranslation();
    await vi.waitFor(() => expect(resolveCancelled).toBeTypeOf('function'));
    const cancelledCallbacks = contentIntegrationMocks.registerTranslation.mock.calls[0][1];
    cancelledCallbacks.onStreamEnd({ success: true, providerDetectedSourceLanguage: 'de' });

    await composable.cancelTranslation();
    const replacementRequest = composable.triggerTranslation();
    await vi.waitFor(() => expect(resolveReplacement).toBeTypeOf('function'));

    resolveCancelled({
      success: true, originalText: 'same source', translatedText: 'stale translation',
      sourceLanguage: 'de', targetLanguage: 'fa', providerDetectedSourceLanguage: 'de',
    });
    await cancelledRequest;
    expect(composable.isTranslating.value).toBe(true);
    expect(composable.translatedText.value).toBe('');
    expect(composable.providerDetectedSourceLanguage.value).toBeNull();

    resolveReplacement({
      success: true, originalText: 'same source', translatedText: 'current translation',
      sourceLanguage: 'en', targetLanguage: 'fa', providerDetectedSourceLanguage: 'fr',
    });
    await replacementRequest;
    expect(composable.isTranslating.value).toBe(false);
    expect(composable.translatedText.value).toBe('current translation');
    expect(translationStore.currentTranslation.providerDetectedSourceLanguage).toBe('fr');
  });

  it('does not let an older completion overwrite a newer draft snapshot', async () => {
    let resolveRequest;
    const [composable] = withSetup(() => useUnifiedTranslation('popup'));
    await composable.initializeSessionState();
    const { sendMessage } = await import("@/shared/messaging/core/UnifiedMessaging.js");
    sendMessage.mockImplementation(() => new Promise(resolve => { resolveRequest = resolve; }));
    composable.sourceText.value = 'old draft';

    const request = composable.triggerTranslation();
    composable.sourceText.value = 'new draft';
    await nextTick();
    resolveRequest({
      success: true,
      translatedText: 'old result',
      originalText: 'old draft',
      sourceLanguage: 'en',
      targetLanguage: 'fa',
    });
    await request;

    expect(composable.sourceText.value).toBe('new draft');
    expect(sessionMocks.save).toHaveBeenLastCalledWith('popup', expect.objectContaining({
      draftSource: 'new draft',
      completedTranslation: null,
    }));
  });

  it("should update when translationStore.currentTranslation changes", async () => {
    const [composable] = withSetup(() => useUnifiedTranslation("popup"));
    
    const newTranslation = {
      sourceText: "Store source",
      translatedText: "Store translation",
      sourceLanguage: "en",
      targetLanguage: "fa"
    };

    translationStore.currentTranslation = newTranslation;
    
    // Use a loop to wait for the value to change, as it's async
    let attempts = 0;
    while (composable.sourceText.value === "" && attempts < 10) {
      await nextTick();
      await vi.runAllTimersAsync();
      attempts++;
    }

    expect(composable.sourceText.value).toBe("Store source");
    expect(composable.translatedText.value).toBe("Store translation");
  });

  it("should handle minimum loading duration in sidepanel", async () => {
    const [composable] = withSetup(() => useUnifiedTranslation("sidepanel"));
    const { sendMessage } = await import("@/shared/messaging/core/UnifiedMessaging.js");
    
    sendMessage.mockResolvedValue({ success: true, translatedText: "Result" });
    composable.sourceText.value = "Sidepanel test";

    const triggerPromise = composable.triggerTranslation();
    
    vi.advanceTimersByTime(50);
    expect(composable.isTranslating.value).toBe(true);
    
    vi.advanceTimersByTime(100);
    await triggerPromise;
    expect(composable.isTranslating.value).toBe(false);
  });
});
