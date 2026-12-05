import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import PopupApp from './PopupApp.vue'

let mockSettingsStore
let mockUnifiedTranslation
let mockLanguageDefaults
const useUnifiedTranslationMock = vi.hoisted(() => vi.fn())
const popupSendMessage = vi.hoisted(() => vi.fn())
const tabsQuery = vi.hoisted(() => vi.fn())
const translationViewFocus = vi.hoisted(() => vi.fn())
const popupTrackedEventListeners = vi.hoisted(() => [])
const popupTrackedTimeouts = vi.hoisted(() => [])
const liveDubbingViewLifecycle = vi.hoisted(() => ({
  mounts: 0,
  unmounts: 0,
  stopCalls: 0,
  resolveStatusOnMount: true
}))
const popupLogger = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn()
}))

vi.mock('@/features/settings/stores/settings.js', () => ({
  useSettingsStore: () => mockSettingsStore
}))

vi.mock('@/features/translation/composables/useUnifiedTranslation.js', () => ({
  useUnifiedTranslation: (...args) => {
    useUnifiedTranslationMock(...args)
    return mockUnifiedTranslation
  }
}))

vi.mock('@/features/settings/composables/useLanguageDefaults.js', () => ({
  useLanguageDefaults: () => mockLanguageDefaults
}))

vi.mock('@/shared/messaging/composables/useMessaging.js', () => ({
  useMessaging: () => ({
    sendMessage: popupSendMessage
  })
}))

vi.mock('@/composables/shared/useErrorHandler.js', () => ({
  useErrorHandler: () => ({
    handleError: vi.fn().mockResolvedValue(undefined)
  })
}))

vi.mock('@/composables/shared/useUnifiedI18n.js', () => ({
  useUnifiedI18n: () => ({
    t: (key, fallback) => fallback || key
  })
}))

vi.mock('@/features/tts/core/TTSGlobalManager.js', () => ({
  useTTSGlobal: () => ({
    register: vi.fn(),
    unregister: vi.fn()
  })
}))

vi.mock('@/composables/core/useResourceTracker.js', async () => {
  const { onBeforeUnmount } = await import('vue')
  return {
    useResourceTracker: () => {
      const resources = []
      onBeforeUnmount(() => resources.forEach(cleanup => cleanup()))
      return {
        trackTimeout: vi.fn((callback, delay) => {
          popupTrackedTimeouts.push({ callback, delay })
          return popupTrackedTimeouts.length
        }),
        clearTimer: vi.fn(),
        trackResource: vi.fn((_id, cleanup) => resources.push(cleanup)),
        addEventListener: vi.fn((target, type, listener) => {
          target.addEventListener(type, listener)
          popupTrackedEventListeners.push([target, type, listener])
        })
      }
    }
  }
})

vi.mock('@/composables/shared/useFont.js', () => ({
  useGlobalFont: () => ({
    applyGlobalCSSVariables: vi.fn()
  })
}))

vi.mock('@/utils/UtilsFactory.js', () => ({
  utilsFactory: {
    getUIUtils: vi.fn().mockResolvedValue({
      applyTheme: vi.fn().mockResolvedValue(undefined)
    })
  }
}))

vi.mock('@/composables/shared/useLanguages.js', () => ({
  preloadLanguages: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('@/components/base/LoadingSpinner.vue', () => ({
  default: {
    name: 'LoadingSpinner',
    template: '<div class="loading-spinner-stub" />'
  }
}))

vi.mock('@/components/popup/PopupHeader.vue', () => ({
  default: {
    name: 'PopupHeader',
    props: ['targetLanguage', 'provider'],
    template: '<div class="popup-header-stub"><slot /></div>'
  }
}))

vi.mock('@/components/popup/PopupViewSwitcher.vue', () => ({
  default: {
    name: 'PopupViewSwitcher',
    props: ['modelValue', 'showLiveDubbing'],
    emits: ['update:modelValue'],
    template: `
      <div class="view-switcher-stub">
        <button class="switch-to-translate" role="tab" @click="$emit('update:modelValue', 'translate')">Translate</button>
        <button v-if="showLiveDubbing" class="switch-to-live-dubbing" role="tab" @click="$emit('update:modelValue', 'live-dubbing')">Live Dubbing</button>
      </div>
    `
  }
}))

vi.mock('@/components/popup/TranslationView.vue', () => ({
  default: {
    name: 'TranslationView',
    props: [
      'sourceLanguage',
      'targetLanguage',
      'currentProvider',
      'translation',
      'liveDubbingBusy',
      'isReady',
      'sourceIsSavedDefault',
      'targetIsSavedDefault',
      'showClearButton',
      'sourceDefaultTitle',
      'targetDefaultTitle',
      'lastKeyword'
    ],
    emits: [
      'translate',
      'cancel',
      'clear',
      'set-default-source',
      'set-default-target',
      'can-translate-change',
      'update:sourceLanguage',
      'update:targetLanguage',
      'update:currentProvider'
    ],
    methods: {
      focusSourceInput: translationViewFocus
    },
    template: '<button class="ti-btn-min-clear translation-view-stub" :disabled="!showClearButton" @click="$emit(\'clear\')" />'
  }
}))

vi.mock('@/components/popup/LiveDubbingView.vue', () => ({
  default: {
    name: 'LiveDubbingView',
    props: ['targetLanguage', 'targetLanguagePending', 'providerId'],
    emits: ['busy-change', 'status-settled', 'update:targetLanguage'],
    mounted() {
      liveDubbingViewLifecycle.mounts += 1
      if (liveDubbingViewLifecycle.resolveStatusOnMount) {
        this.$emit('status-settled', 'idle')
      }
    },
    unmounted() {
      liveDubbingViewLifecycle.unmounts += 1
    },
    methods: {
      stop() {
        liveDubbingViewLifecycle.stopCalls += 1
      }
    },
    template: '<div class="live-dubbing-view-stub" />'
  }
}))

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      getURL: vi.fn((path) => path)
    },
    tabs: {
      query: tabsQuery
    }
  }
}))

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => popupLogger
}))

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0))
const getViewPanel = (wrapper, view) => wrapper.find(`.popup-view-panel--${view}`)
const expectActiveView = (wrapper, activeView) => {
  const inactiveView = activeView === 'translate' ? 'live-dubbing' : 'translate'

  expect(getViewPanel(wrapper, activeView).classes()).toContain('is-active')
  expect(getViewPanel(wrapper, inactiveView).classes()).toContain('is-inactive')
}
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((promiseResolve, promiseReject) => {
    resolve = promiseResolve
    reject = promiseReject
  })
  return { promise, resolve, reject }
}

describe('PopupApp', () => {
  beforeEach(() => {
    popupTrackedEventListeners.splice(0).forEach(([target, type, listener]) => {
      target.removeEventListener(type, listener)
    })
    popupTrackedTimeouts.splice(0)
    vi.stubGlobal('__BROWSER__', 'chrome')
    liveDubbingViewLifecycle.mounts = 0
    liveDubbingViewLifecycle.unmounts = 0
    liveDubbingViewLifecycle.stopCalls = 0
    liveDubbingViewLifecycle.resolveStatusOnMount = true
    mockUnifiedTranslation = {
      sourceLanguage: ref('fr'),
      targetLanguage: ref('de'),
      sourceText: ref('hello'),
      translatedText: ref('bonjour'),
      clearTranslation: vi.fn().mockResolvedValue(undefined),
      initializeSessionState: vi.fn().mockResolvedValue(undefined),
      triggerTranslation: vi.fn().mockResolvedValue(true),
      lastTranslation: ref({ source: 'hello' })
    }
    useUnifiedTranslationMock.mockClear()
    tabsQuery.mockReset().mockResolvedValue([{ id: 7 }])
    popupSendMessage.mockReset().mockResolvedValue({
      success: true,
      data: { selectedText: '', hasSelection: false, tabId: 7 }
    })
    translationViewFocus.mockClear()
    popupLogger.debug.mockClear()
    popupLogger.info.mockClear()
    popupLogger.warn.mockClear()
    popupLogger.error.mockClear()

    mockLanguageDefaults = {
      savedSourceLanguage: ref('fr'),
      savedTargetLanguage: ref('en'),
      isReady: ref(true),
      setSourceLanguageAsDefault: vi.fn().mockResolvedValue(true),
      setTargetLanguageAsDefault: vi.fn().mockResolvedValue(true)
    }

    mockSettingsStore = {
      settings: {
        TRANSLATION_API: 'google',
        TARGET_LANGUAGE: 'de',
        LIVE_DUBBING_PROVIDER: 'openai',
        LIVE_DUBBING_TARGET_LANGUAGE: 'fr',
        THEME: 'auto'
      },
      loadSettings: vi.fn().mockResolvedValue(undefined),
      updateSettingLocally: vi.fn((key, value) => {
        mockSettingsStore.settings[key] = value
      }),
      updateSettingAndPersist: vi.fn().mockResolvedValue(undefined),
      isInitialized: true
    }
  })

  it('passes default action props to TranslationView', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    const view = wrapper.findComponent({ name: 'TranslationView' })

    expect(view.exists()).toBe(true)
    expect(view.props('isReady')).toBe(true)
    expect(view.props('sourceIsSavedDefault')).toBe(true)
    expect(view.props('targetIsSavedDefault')).toBe(false)
    expect(view.props('showClearButton')).toBe(true)
  })

  it('updates clear-button visibility from text and saved language defaults', async () => {
    mockUnifiedTranslation.sourceText.value = ''
    mockUnifiedTranslation.translatedText.value = ''
    mockUnifiedTranslation.sourceLanguage.value = mockLanguageDefaults.savedSourceLanguage.value
    mockUnifiedTranslation.targetLanguage.value = mockLanguageDefaults.savedTargetLanguage.value

    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()
    const view = wrapper.findComponent({ name: 'TranslationView' })

    expect(view.props('showClearButton')).toBe(false)
    mockUnifiedTranslation.sourceText.value = ' '
    await wrapper.vm.$nextTick()
    expect(view.props('showClearButton')).toBe(true)

    mockUnifiedTranslation.sourceText.value = ''
    mockUnifiedTranslation.translatedText.value = 'translated'
    await wrapper.vm.$nextTick()
    expect(view.props('showClearButton')).toBe(true)

    mockUnifiedTranslation.translatedText.value = ''
    mockUnifiedTranslation.sourceLanguage.value = 'de'
    await wrapper.vm.$nextTick()
    expect(view.props('showClearButton')).toBe(true)

    mockUnifiedTranslation.sourceLanguage.value = mockLanguageDefaults.savedSourceLanguage.value
    mockUnifiedTranslation.targetLanguage.value = 'fr'
    await wrapper.vm.$nextTick()
    expect(view.props('showClearButton')).toBe(true)

    mockUnifiedTranslation.targetLanguage.value = mockLanguageDefaults.savedTargetLanguage.value
    await wrapper.vm.$nextTick()
    expect(view.props('showClearButton')).toBe(false)
  })

  it('treats canonical Chinese language codes as the saved defaults after clear', async () => {
    mockLanguageDefaults.savedSourceLanguage.value = 'zh'
    mockLanguageDefaults.savedTargetLanguage.value = 'zh'
    mockUnifiedTranslation.sourceLanguage.value = 'en'
    mockUnifiedTranslation.targetLanguage.value = 'en'
    mockUnifiedTranslation.sourceText.value = ''
    mockUnifiedTranslation.translatedText.value = ''
    mockUnifiedTranslation.clearTranslation.mockImplementation(async () => {
      mockUnifiedTranslation.sourceLanguage.value = 'zh-cn'
      mockUnifiedTranslation.targetLanguage.value = 'zh-cn'
    })

    const wrapper = mount(PopupApp)
    try {
      await flushPromises()
      await flushPromises()
      const button = wrapper.get('.ti-btn-min-clear')
      expect(button.attributes('disabled')).toBeUndefined()
      await button.trigger('click')
      await flushPromises()

      const view = wrapper.findComponent({ name: 'TranslationView' })
      expect(view.props('sourceIsSavedDefault')).toBe(true)
      expect(view.props('targetIsSavedDefault')).toBe(true)
      expect(view.props('showClearButton')).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('creates one popup translation owner and passes it to TranslationView', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    expect(useUnifiedTranslationMock).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent({ name: 'TranslationView' }).props('translation')).toBe(mockUnifiedTranslation)
    const options = useUnifiedTranslationMock.mock.calls[0][1]
    expect(options.provider.value).toBe('google')
    expect(options.isExplicitProvider.value).toBe(false)

    wrapper.findComponent({ name: 'TranslationView' }).vm.$emit('update:currentProvider', 'edge')
    await wrapper.vm.$nextTick()
    expect(options.provider.value).toBe('edge')
    expect(options.isExplicitProvider.value).toBe(true)
  })

  it('waits for a successful clear before focusing source and dispatches clear-storage once', async () => {
    const pendingClear = deferred()
    const delayedDuplicate = deferred()
    mockUnifiedTranslation.clearTranslation = vi.fn(() => (
      mockUnifiedTranslation.clearTranslation.mock.calls.length === 1
        ? pendingClear.promise
        : delayedDuplicate.promise.then(() => {
          mockUnifiedTranslation.sourceText.value = ''
        })
    ))
    let wrapper = mount(PopupApp, { attachTo: document.body })
    const clearStorage = vi.fn()
    const formClearListener = (event) => {
      if (event.detail?.source === 'popup-clear-button') return
      mockUnifiedTranslation.clearTranslation()
    }
    try {
      await flushPromises()
      await flushPromises()
      document.addEventListener('clear-storage', clearStorage)
      document.addEventListener('clear-storage', formClearListener)
      const clearButton = wrapper.get('.ti-btn-min-clear')
      clearButton.element.focus()
      expect(document.activeElement).toBe(clearButton.element)
      await clearButton.trigger('keydown', { key: 'Enter' })
      await clearButton.trigger('click') // browsers synthesize this click for Enter activation
      expect(mockUnifiedTranslation.clearTranslation).toHaveBeenCalledTimes(1)
      expect(translationViewFocus).not.toHaveBeenCalled()
      expect(clearStorage).not.toHaveBeenCalled()

      pendingClear.resolve()
      await flushPromises()
      expect(translationViewFocus).toHaveBeenCalledTimes(1)
      expect(clearStorage).toHaveBeenCalledTimes(1)
      expect(clearStorage.mock.calls[0][0].detail).toEqual({ source: 'popup-clear-button' })
      expect(mockUnifiedTranslation.clearTranslation).toHaveBeenCalledTimes(1)

      mockUnifiedTranslation.sourceText.value = 'typed after clear focus'
      delayedDuplicate.resolve()
      await flushPromises()
      expect(mockUnifiedTranslation.sourceText.value).toBe('typed after clear focus')
    } finally {
      document.removeEventListener('clear-storage', clearStorage)
      document.removeEventListener('clear-storage', formClearListener)
      wrapper.unmount()
    }
  })

  it('continues handling separately dispatched unmarked clear-storage events', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()
    const clearStorage = vi.fn()
    const formClearListener = (event) => {
      if (event.detail?.source === 'popup-clear-button') return
      mockUnifiedTranslation.clearTranslation()
    }
    document.addEventListener('clear-storage', clearStorage)
    document.addEventListener('clear-storage', formClearListener)

    try {
      mockUnifiedTranslation.clearTranslation.mockClear()
      document.dispatchEvent(new CustomEvent('clear-storage'))
      await flushPromises()
      expect(clearStorage).toHaveBeenCalledTimes(1)
      expect(clearStorage.mock.calls[0][0].detail).toBeNull()
      expect(mockUnifiedTranslation.clearTranslation).toHaveBeenCalledTimes(2)
    } finally {
      document.removeEventListener('clear-storage', clearStorage)
      document.removeEventListener('clear-storage', formClearListener)
      wrapper.unmount()
    }
  })

  it('propagates clear rejection without focusing or dispatching clear-storage', async () => {
    const pendingClear = deferred()
    const errorHandler = vi.fn()
    mockUnifiedTranslation.clearTranslation.mockReturnValue(pendingClear.promise)
    const wrapper = mount(PopupApp, { attachTo: document.body, global: { config: { errorHandler } } })
    const clearStorage = vi.fn()

    try {
      await flushPromises()
      await flushPromises()
      const clearButton = wrapper.get('.ti-btn-min-clear')
      clearButton.element.focus()
      expect(document.activeElement).toBe(clearButton.element)
      document.addEventListener('clear-storage', clearStorage)
      await clearButton.trigger('click')
      const error = new Error('clear failed')
      pendingClear.reject(error)
      await flushPromises()

      expect(errorHandler).toHaveBeenCalledWith(error, expect.anything(), expect.anything())
      expect(translationViewFocus).not.toHaveBeenCalled()
      expect(clearStorage).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('clear-storage', clearStorage)
      wrapper.unmount()
    }
  })

  it('focuses after a successful clear blurs its now-disabled action to body', async () => {
    const pendingClear = deferred()
    mockUnifiedTranslation.clearTranslation.mockImplementation(() => {
      mockUnifiedTranslation.sourceText.value = ''
      mockUnifiedTranslation.translatedText.value = ''
      mockUnifiedTranslation.sourceLanguage.value = mockLanguageDefaults.savedSourceLanguage.value
      mockUnifiedTranslation.targetLanguage.value = mockLanguageDefaults.savedTargetLanguage.value
      return pendingClear.promise
    })
    const wrapper = mount(PopupApp, { attachTo: document.body })
    try {
      await flushPromises()
      await flushPromises()
      const clearButton = wrapper.get('.ti-btn-min-clear')
      clearButton.element.focus()
      expect(document.activeElement).toBe(clearButton.element)
      await clearButton.trigger('click')
      await wrapper.vm.$nextTick()

      expect(clearButton.attributes('disabled')).toBeDefined()
      // jsdom does not blur a button when disabled; focus body to model that browser behavior.
      document.body.setAttribute('tabindex', '-1')
      document.body.focus()
      expect(document.activeElement).toBe(document.body)
      pendingClear.resolve()
      await flushPromises()

      expect(translationViewFocus).toHaveBeenCalledTimes(1)
    } finally {
      document.body.removeAttribute('tabindex')
      wrapper.unmount()
    }
  })

  it('does not focus if focus changes while clear is pending', async () => {
    const pendingClear = deferred()
    mockUnifiedTranslation.clearTranslation.mockReturnValue(pendingClear.promise)
    const wrapper = mount(PopupApp, { attachTo: document.body })
    const otherInput = document.createElement('input')
    try {
      await flushPromises()
      await flushPromises()
      const clearButton = wrapper.get('.ti-btn-min-clear')
      clearButton.element.focus()
      expect(document.activeElement).toBe(clearButton.element)
      await clearButton.trigger('click')

      document.body.append(otherInput)
      otherInput.focus()
      pendingClear.resolve()
      await flushPromises()

      expect(document.activeElement).toBe(otherInput)
      expect(translationViewFocus).not.toHaveBeenCalled()
    } finally {
      otherInput.remove()
      wrapper.unmount()
    }
  })

  it('does not focus after unmount or while the Translation view is inactive', async () => {
    const pendingClear = deferred()
    mockUnifiedTranslation.clearTranslation.mockReturnValue(pendingClear.promise)
    let wrapper = mount(PopupApp, { attachTo: document.body })
    let inactiveWrapper
    try {
      await flushPromises()
      await flushPromises()
      const clearButton = wrapper.get('.ti-btn-min-clear')
      clearButton.element.focus()
      expect(document.activeElement).toBe(clearButton.element)
      await clearButton.trigger('click')
      wrapper.unmount()
      wrapper = null
      pendingClear.resolve()
      await flushPromises()
      expect(translationViewFocus).not.toHaveBeenCalled()

      mockUnifiedTranslation.clearTranslation.mockResolvedValue(undefined)
      inactiveWrapper = mount(PopupApp, { attachTo: document.body })
      await flushPromises()
      await flushPromises()
      inactiveWrapper.get('.switch-to-live-dubbing').element.click()
      await inactiveWrapper.vm.$nextTick()
      const inactiveClear = inactiveWrapper.get('.ti-btn-min-clear')
      inactiveClear.element.focus()
      expect(document.activeElement).toBe(inactiveClear.element)
      await inactiveClear.trigger('click')
      await flushPromises()
      expect(translationViewFocus).not.toHaveBeenCalled()
    } finally {
      wrapper?.unmount()
      inactiveWrapper?.unmount()
    }
  })

  it('persists current source and target when stars are clicked', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    const view = wrapper.findComponent({ name: 'TranslationView' })

    view.vm.$emit('set-default-source')
    view.vm.$emit('set-default-target')
    await flushPromises()

    expect(mockLanguageDefaults.setSourceLanguageAsDefault).toHaveBeenCalledWith('fr')
    expect(mockLanguageDefaults.setTargetLanguageAsDefault).toHaveBeenCalledWith('de')
  })

  it('does not persist language defaults when dropdowns change', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    const view = wrapper.findComponent({ name: 'TranslationView' })
    view.vm.$emit('update:sourceLanguage', 'de')
    view.vm.$emit('update:targetLanguage', 'fr')
    await flushPromises()

    expect(view.props('sourceLanguage')).toBe('de')
    expect(view.props('targetLanguage')).toBe('fr')
    expect(mockSettingsStore.updateSettingAndPersist).not.toHaveBeenCalledWith(
      'SOURCE_LANGUAGE',
      expect.anything()
    )
    expect(mockSettingsStore.updateSettingAndPersist).not.toHaveBeenCalledWith(
      'TARGET_LANGUAGE',
      expect.anything()
    )
  })

  it('passes the normalized live dubbing provider without affecting translation provider', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    expect(wrapper.findComponent({ name: 'LiveDubbingView' }).props('providerId')).toBe('openai')
    expect(wrapper.findComponent({ name: 'TranslationView' }).props('currentProvider')).toBe('google')
  })

  it('restores the persisted live dubbing target independently', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    expect(wrapper.findComponent({ name: 'LiveDubbingView' }).props('targetLanguage')).toBe('fr')
    expect(wrapper.findComponent({ name: 'TranslationView' }).props('targetLanguage')).toBe('de')
  })

  it('uses the independent Live Dubbing default when no value is persisted', async () => {
    mockSettingsStore.settings.LIVE_DUBBING_TARGET_LANGUAGE = undefined
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    expect(wrapper.findComponent({ name: 'LiveDubbingView' }).props('targetLanguage')).toBe('en')
    expect(wrapper.findComponent({ name: 'TranslationView' }).props('targetLanguage')).toBe('de')
  })

  it('keeps target-language changes isolated between Translation and Live Dubbing', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    const translationView = wrapper.findComponent({ name: 'TranslationView' })
    const liveDubbingView = wrapper.findComponent({ name: 'LiveDubbingView' })

    translationView.vm.$emit('update:targetLanguage', 'ja')
    await flushPromises()
    expect(translationView.props('targetLanguage')).toBe('ja')
    expect(liveDubbingView.props('targetLanguage')).toBe('fr')
    expect(mockSettingsStore.updateSettingAndPersist).not.toHaveBeenCalledWith(
      'LIVE_DUBBING_TARGET_LANGUAGE',
      expect.anything()
    )

    liveDubbingView.vm.$emit('update:targetLanguage', 'es')
    await flushPromises()
    expect(liveDubbingView.props('targetLanguage')).toBe('es')
    expect(translationView.props('targetLanguage')).toBe('ja')
    expect(mockSettingsStore.updateSettingAndPersist).toHaveBeenCalledWith(
      'LIVE_DUBBING_TARGET_LANGUAGE',
      'es'
    )
    expect(mockSettingsStore.updateSettingAndPersist).not.toHaveBeenCalledWith(
      'TARGET_LANGUAGE',
      expect.anything()
    )
  })

  it('rolls back only the Live Dubbing target when its persistence fails', async () => {
    mockSettingsStore.updateSettingAndPersist = vi.fn().mockRejectedValue(new Error('storage failed'))
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    const liveDubbingView = wrapper.findComponent({ name: 'LiveDubbingView' })
    liveDubbingView.vm.$emit('update:targetLanguage', 'es')
    await flushPromises()

    expect(liveDubbingView.props('targetLanguage')).toBe('fr')
    expect(wrapper.findComponent({ name: 'TranslationView' }).props('targetLanguage')).toBe('de')
    expect(liveDubbingView.props('targetLanguagePending')).toBe(false)
    expect(liveDubbingView.vm).toBe(wrapper.findComponent({ name: 'LiveDubbingView' }).vm)
    expect(liveDubbingViewLifecycle.mounts).toBe(1)
    expect(mockSettingsStore.settings.TARGET_LANGUAGE).toBe('de')
    expect(mockSettingsStore.updateSettingLocally).toHaveBeenCalledWith(
      'LIVE_DUBBING_TARGET_LANGUAGE',
      'fr'
    )
  })

  it('ignores a second Live Dubbing target change while the first write is pending', async () => {
    const writes = []
    mockSettingsStore.updateSettingAndPersist = vi.fn((key, value) => {
      const pending = deferred()
      writes.push({ key, value, ...pending })
      return pending.promise
    })
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()
    const liveDubbingView = wrapper.findComponent({ name: 'LiveDubbingView' })

    liveDubbingView.vm.$emit('update:targetLanguage', 'es')
    await flushPromises()
    expect(liveDubbingView.props('targetLanguagePending')).toBe(true)
    expect(writes).toHaveLength(1)

    liveDubbingView.vm.$emit('update:targetLanguage', 'ja')
    await flushPromises()
    expect(writes).toHaveLength(1)
    expect(liveDubbingView.props('targetLanguage')).toBe('es')

    writes[0].resolve()
    await flushPromises()
    expect(liveDubbingView.props('targetLanguagePending')).toBe(false)
  })

  it('forwards the independent Live Dubbing target to its start view', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    expect(wrapper.findComponent({ name: 'LiveDubbingView' }).props('targetLanguage')).toBe('fr')
  })

  it('falls back to Gemini for an unknown live dubbing provider', async () => {
    mockSettingsStore.settings.LIVE_DUBBING_PROVIDER = 'unsupported'
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    expect(wrapper.findComponent({ name: 'LiveDubbingView' }).props('providerId')).toBe('gemini')
  })

  it('shows the translate view by default and hides live dubbing', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    expect(getViewPanel(wrapper, 'translate').classes()).toContain('is-active')
    expect(getViewPanel(wrapper, 'live-dubbing').classes()).toContain('is-inactive')
    expect(wrapper.findComponent({ name: 'PopupViewSwitcher' }).exists()).toBe(true)
  })

  it('restores a persisted live dubbing view after settings load', async () => {
    mockSettingsStore.settings.POPUP_ACTIVE_VIEW = 'live-dubbing'
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    expect(wrapper.findComponent({ name: 'PopupViewSwitcher' }).props('modelValue'))
      .toBe('live-dubbing')
    expect(getViewPanel(wrapper, 'translate').classes()).toContain('is-inactive')
    expect(getViewPanel(wrapper, 'live-dubbing').classes()).toContain('is-active')
  })

  it('normalizes an invalid persisted view to translate', async () => {
    mockSettingsStore.settings.POPUP_ACTIVE_VIEW = 'invalid-view'
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    expect(wrapper.findComponent({ name: 'PopupViewSwitcher' }).props('modelValue'))
      .toBe('translate')
    expect(getViewPanel(wrapper, 'translate').classes()).toContain('is-active')
  })

  it('falls back to translate when persisted live dubbing is unsupported', async () => {
    vi.stubGlobal('__BROWSER__', 'firefox')
    mockSettingsStore.settings.POPUP_ACTIVE_VIEW = 'live-dubbing'
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    expect(wrapper.findComponent({ name: 'PopupViewSwitcher' }).exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'LiveDubbingView' }).exists()).toBe(false)
    expect(getViewPanel(wrapper, 'translate').classes()).toContain('is-active')
  })

  it('renders only after settings resolve so restoring the view does not flicker', async () => {
    let resolveSettings
    mockSettingsStore.settings.POPUP_ACTIVE_VIEW = 'live-dubbing'
    mockSettingsStore.loadSettings = vi.fn(() => new Promise((resolve) => {
      resolveSettings = resolve
    }))
    const wrapper = mount(PopupApp)

    await flushPromises()
    expect(wrapper.findComponent({ name: 'PopupViewSwitcher' }).exists()).toBe(false)
    expect(wrapper.find('.loading-container').exists()).toBe(true)

    resolveSettings()
    await flushPromises()
    await flushPromises()

    expect(getViewPanel(wrapper, 'live-dubbing').classes()).toContain('is-active')
  })

  it('updates the active view immediately and persists the supported switch', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    await wrapper.find('.switch-to-live-dubbing').trigger('click')

    expect(getViewPanel(wrapper, 'live-dubbing').classes()).toContain('is-active')
    await flushPromises()
    expect(mockSettingsStore.updateSettingAndPersist)
      .toHaveBeenCalledWith('POPUP_ACTIVE_VIEW', 'live-dubbing')
  })

  it('skips duplicate and invalid active-view updates', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()
    const switcher = wrapper.findComponent({ name: 'PopupViewSwitcher' })

    switcher.vm.$emit('update:modelValue', 'translate')
    switcher.vm.$emit('update:modelValue', 'invalid-view')
    switcher.vm.$emit('update:modelValue', 'live-dubbing')
    switcher.vm.$emit('update:modelValue', 'live-dubbing')
    await flushPromises()

    expect(mockSettingsStore.updateSettingAndPersist).toHaveBeenCalledTimes(1)
    expect(mockSettingsStore.updateSettingAndPersist)
      .toHaveBeenCalledWith('POPUP_ACTIVE_VIEW', 'live-dubbing')
  })

  it('keeps the immediate view when active-view persistence fails', async () => {
    mockSettingsStore.updateSettingAndPersist = vi.fn().mockRejectedValue(new Error('storage failed'))
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    await wrapper.find('.switch-to-live-dubbing').trigger('click')
    expect(getViewPanel(wrapper, 'live-dubbing').classes()).toContain('is-active')

    await flushPromises()
    expect(popupLogger.warn).toHaveBeenCalledWith(
      '[PopupApp] Failed to persist active view:',
      expect.any(Error)
    )
    expect(getViewPanel(wrapper, 'live-dubbing').classes()).toContain('is-active')
  })

  it('serializes rapid active-view writes in selection order', async () => {
    const writes = []
    mockSettingsStore.updateSettingAndPersist = vi.fn((key, value) => {
      const pending = deferred()
      writes.push({ key, value, ...pending })
      return pending.promise
    })
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    await wrapper.find('.switch-to-live-dubbing').trigger('click')
    await flushPromises()
    expect(writes.map(({ value }) => value)).toEqual(['live-dubbing'])

    await wrapper.find('.switch-to-translate').trigger('click')
    await flushPromises()
    expect(writes.map(({ value }) => value)).toEqual(['live-dubbing'])

    writes[0].resolve()
    await flushPromises()
    expect(writes.map(({ value }) => value)).toEqual(['live-dubbing', 'translate'])

    writes[1].resolve()
    await flushPromises()
    expect(mockSettingsStore.updateSettingAndPersist).toHaveBeenNthCalledWith(
      1,
      'POPUP_ACTIVE_VIEW',
      'live-dubbing'
    )
    expect(mockSettingsStore.updateSettingAndPersist).toHaveBeenLastCalledWith(
      'POPUP_ACTIVE_VIEW',
      'translate'
    )
  })

  it('logs an earlier write failure and continues with later active-view writes', async () => {
    const writes = []
    mockSettingsStore.updateSettingAndPersist = vi.fn((key, value) => {
      const pending = deferred()
      writes.push({ key, value, ...pending })
      return pending.promise
    })
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    await wrapper.find('.switch-to-live-dubbing').trigger('click')
    await flushPromises()
    await wrapper.find('.switch-to-translate').trigger('click')
    await flushPromises()
    expect(writes).toHaveLength(1)

    writes[0].reject(new Error('storage failed'))
    await flushPromises()
    expect(writes.map(({ value }) => value)).toEqual(['live-dubbing', 'translate'])

    writes[1].resolve()
    await flushPromises()
    expect(popupLogger.warn).toHaveBeenCalledWith(
      '[PopupApp] Failed to persist active view:',
      expect.any(Error)
    )
    expect(mockSettingsStore.updateSettingAndPersist).toHaveBeenLastCalledWith(
      'POPUP_ACTIVE_VIEW',
      'translate'
    )
  })

  it('passes the last translation keyword to TranslationView', async () => {
    mockUnifiedTranslation.lastTranslation = ref({ source: 'hello-world' })
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    expect(wrapper.findComponent({ name: 'TranslationView' }).props('lastKeyword')).toBe('hello-world')
  })

  it('passes an empty keyword when there is no last translation', async () => {
    mockUnifiedTranslation.lastTranslation = ref(null)
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    expect(wrapper.findComponent({ name: 'TranslationView' }).props('lastKeyword')).toBe('')
  })

  it('switching to live dubbing hides the translation view', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    await wrapper.find('.switch-to-live-dubbing').trigger('click')

    expect(getViewPanel(wrapper, 'translate').classes()).toContain('is-inactive')
    expect(getViewPanel(wrapper, 'live-dubbing').classes()).toContain('is-active')
  })

  it('switching back restores the translation view', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    await wrapper.find('.switch-to-live-dubbing').trigger('click')
    await wrapper.find('.switch-to-translate').trigger('click')

    expect(getViewPanel(wrapper, 'translate').classes()).toContain('is-active')
    expect(getViewPanel(wrapper, 'live-dubbing').classes()).toContain('is-inactive')
  })

  it('keeps both view panels mounted and disables interaction for the inactive panel', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    const translationView = wrapper.findComponent({ name: 'TranslationView' })
    const liveDubbingView = wrapper.findComponent({ name: 'LiveDubbingView' })
    const initialTranslationRef = wrapper.vm.$refs.translationFormRef

    expect(translationView.exists()).toBe(true)
    expect(liveDubbingView.exists()).toBe(true)
    expect(getViewPanel(wrapper, 'live-dubbing').attributes('inert')).toBe('')
    expect(getViewPanel(wrapper, 'live-dubbing').attributes('aria-hidden')).toBe('true')

    await wrapper.find('.switch-to-live-dubbing').trigger('click')
    expectActiveView(wrapper, 'live-dubbing')
    expect(getViewPanel(wrapper, 'translate').attributes('inert')).toBe('')
    expect(getViewPanel(wrapper, 'translate').attributes('aria-hidden')).toBe('true')
    expect(getViewPanel(wrapper, 'live-dubbing').attributes('inert')).toBeUndefined()
    expect(wrapper.findComponent({ name: 'TranslationView' }).vm).toBe(translationView.vm)
    expect(wrapper.findComponent({ name: 'LiveDubbingView' }).vm).toBe(liveDubbingView.vm)

    await wrapper.find('.switch-to-translate').trigger('click')
    expectActiveView(wrapper, 'translate')
    expect(wrapper.vm.$refs.translationFormRef).toBe(initialTranslationRef)
  })

  it('preserves TranslationView props and ref after multiple switches', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()
    const translationView = wrapper.findComponent({ name: 'TranslationView' })
    const translationRef = wrapper.vm.$refs.translationFormRef

    await wrapper.find('.switch-to-live-dubbing').trigger('click')
    await wrapper.find('.switch-to-translate').trigger('click')
    await wrapper.find('.switch-to-live-dubbing').trigger('click')
    await wrapper.find('.switch-to-translate').trigger('click')

    expect(wrapper.vm.$refs.translationFormRef).toBe(translationRef)
    expect(wrapper.findComponent({ name: 'TranslationView' }).vm).toBe(translationView.vm)
    expect(translationView.props('translation')).toBe(mockUnifiedTranslation)
    expect(translationView.props('sourceLanguage')).toBe('fr')
    expect(translationView.props('targetLanguage')).toBe('de')
  })

  it('ends on the latest active view after rapid repeated switching', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    await wrapper.find('.switch-to-live-dubbing').trigger('click')
    await wrapper.find('.switch-to-translate').trigger('click')
    await wrapper.find('.switch-to-live-dubbing').trigger('click')
    await wrapper.find('.switch-to-translate').trigger('click')

    expectActiveView(wrapper, 'translate')
    expect(wrapper.findComponent({ name: 'TranslationView' }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'LiveDubbingView' }).exists()).toBe(true)
  })

  it('hides live dubbing entirely when unsupported', async () => {
    vi.stubGlobal('__BROWSER__', 'firefox')
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    expect(wrapper.find('.switch-to-live-dubbing').exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'PopupViewSwitcher' }).exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'LiveDubbingView' }).exists()).toBe(false)
    expect(getViewPanel(wrapper, 'translate').classes()).toContain('is-active')
  })

  it('keeps header actions independent from the active view', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    const header = wrapper.findComponent({ name: 'PopupHeader' })
    expect(header.exists()).toBe(true)
    expect(header.props('targetLanguage')).toBe('de')
    expect(header.props('provider')).toBe('google')

    await wrapper.find('.switch-to-live-dubbing').trigger('click')

    const headerAfterSwitch = wrapper.findComponent({ name: 'PopupHeader' })
    expect(headerAfterSwitch.exists()).toBe(true)
    expect(headerAfterSwitch.props('targetLanguage')).toBe('de')
    expect(headerAfterSwitch.props('provider')).toBe('google')
  })

  it('does not stop live dubbing when switching views', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    await wrapper.find('.switch-to-live-dubbing').trigger('click')
    await wrapper.find('.switch-to-translate').trigger('click')

    expect(liveDubbingViewLifecycle.stopCalls).toBe(0)
  })

  it('keeps the live dubbing view mounted across view switches', async () => {
    const wrapper = mount(PopupApp)
    await flushPromises()
    await flushPromises()

    expect(liveDubbingViewLifecycle.mounts).toBe(1)

    await wrapper.find('.switch-to-live-dubbing').trigger('click')
    await wrapper.find('.switch-to-translate').trigger('click')

    expect(liveDubbingViewLifecycle.mounts).toBe(1)
    expect(liveDubbingViewLifecycle.unmounts).toBe(0)
  })

  describe('active tab selection', () => {
    const selectionResponse = (selectedText) => ({
      success: true,
      data: { selectedText, hasSelection: selectedText.length > 0, tabId: 7 }
    })

    it('uses the selected page text as the source and translates it after restoring the session', async () => {
      const order = []
      mockUnifiedTranslation.initializeSessionState.mockImplementation(async () => {
        order.push('restore')
      })
      popupSendMessage.mockImplementation(async (message) => {
        order.push(message.action)
        return selectionResponse('Guten Morgen')
      })

      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()

      expect(tabsQuery).toHaveBeenCalledWith({ active: true, currentWindow: true })
      expect(popupSendMessage).toHaveBeenCalledWith({ action: 'getSelectedText', data: { tabId: 7 } }, { timeout: 2000 })
      expect(order).toEqual(['restore', 'getSelectedText'])
      expect(mockUnifiedTranslation.sourceText.value).toBe('Guten Morgen')
      expect(mockUnifiedTranslation.triggerTranslation).toHaveBeenCalledExactlyOnceWith('fr', 'de', 'google')
      expect(wrapper.findComponent({ name: 'TranslationView' }).exists()).toBe(true)
    })

    it('keeps the restored popup state when the page has no selection', async () => {
      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()

      expect(popupSendMessage).toHaveBeenCalledWith({ action: 'getSelectedText', data: { tabId: 7 } }, { timeout: 2000 })
      expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
      expect(mockUnifiedTranslation.translatedText.value).toBe('bonjour')
      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
      expect(wrapper.findComponent({ name: 'TranslationView' }).exists()).toBe(true)
    })

    it('keeps the restored popup state when the selection cannot be read', async () => {
      popupSendMessage.mockRejectedValue(new Error('Content script not available'))

      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()

      expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
      expect(wrapper.find('.error-container').exists()).toBe(false)
      expect(wrapper.findComponent({ name: 'TranslationView' }).exists()).toBe(true)
    })

    it('keeps the restored popup state when the selection lookup times out', async () => {
      popupSendMessage.mockRejectedValue(new Error('Message timed out'))

      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()

      expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
      expect(mockUnifiedTranslation.translatedText.value).toBe('bonjour')
      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
      expect(wrapper.find('.error-container').exists()).toBe(false)
      wrapper.unmount()
    })

    it('does not ask for a selection when there is no active tab', async () => {
      tabsQuery.mockResolvedValue([])
      const removeEventListener = vi.spyOn(document, 'removeEventListener')

      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()

      expect(popupSendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'getSelectedText' }))
      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
      for (const type of ['pointerdown', 'keydown', 'input', 'click']) {
        expect(removeEventListener).toHaveBeenCalledWith(type, expect.any(Function), true)
      }
      wrapper.unmount()
      removeEventListener.mockRestore()
    })

    it('retries initialization without duplicating selection pickup', async () => {
      mockSettingsStore.loadSettings = vi.fn()
        .mockRejectedValueOnce(new Error('settings unavailable'))
        .mockResolvedValue(undefined)
      popupSendMessage.mockResolvedValue(selectionResponse('Guten Morgen'))
      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()

      expect(wrapper.find('.error-container').exists()).toBe(true)
      expect(popupSendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'getSelectedText' }))

      await wrapper.find('.retry-button').trigger('click')
      popupTrackedTimeouts.findLast(({ delay }) => delay === 100).callback()
      await flushPromises()
      await flushPromises()
      await flushPromises()

      expect(wrapper.find('.error-container').exists()).toBe(false)
      expect(popupSendMessage).toHaveBeenCalledTimes(1)
      expect(popupSendMessage).toHaveBeenCalledWith(
        { action: 'getSelectedText', data: { tabId: 7 } },
        { timeout: 2000 }
      )
      expect(mockUnifiedTranslation.triggerTranslation)
        .toHaveBeenCalledExactlyOnceWith('fr', 'de', 'google')
      wrapper.unmount()
    })

    it.each([
      ['with its restored translation', 'bonjour'],
      ['without a translation yet', '']
    ])('translates the selection with the current languages and provider when the restored draft is the same text, %s', async (_label, restoredTranslation) => {
      // The restored translation may come from other languages or another provider.
      mockUnifiedTranslation.translatedText.value = restoredTranslation
      mockSettingsStore.settings.TRANSLATION_API = 'deepl'
      popupSendMessage.mockResolvedValue(selectionResponse('hello'))

      mount(PopupApp)
      await flushPromises()
      await flushPromises()

      expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
      expect(mockUnifiedTranslation.triggerTranslation).toHaveBeenCalledExactlyOnceWith('fr', 'de', 'deepl')
    })

    it('shows and translates a selection when the saved view is Live Dubbing, without changing the saved view', async () => {
      mockSettingsStore.settings.POPUP_ACTIVE_VIEW = 'live-dubbing'
      popupSendMessage.mockResolvedValue(selectionResponse('Guten Morgen'))

      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()

      expectActiveView(wrapper, 'translate')
      expect(mockUnifiedTranslation.sourceText.value).toBe('Guten Morgen')
      expect(mockUnifiedTranslation.triggerTranslation).toHaveBeenCalledExactlyOnceWith('fr', 'de', 'google')
      expect(mockSettingsStore.updateSettingAndPersist)
        .not.toHaveBeenCalledWith('POPUP_ACTIVE_VIEW', expect.anything())
    })

    it('keeps the saved Live Dubbing view when the page has no selection', async () => {
      mockSettingsStore.settings.POPUP_ACTIVE_VIEW = 'live-dubbing'

      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()

      expect(popupSendMessage).toHaveBeenCalledWith({ action: 'getSelectedText', data: { tabId: 7 } }, { timeout: 2000 })
      expectActiveView(wrapper, 'live-dubbing')
      expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
    })

    it('shows the popup while the selection lookup is still pending, then keeps it unchanged when the reply is empty', async () => {
      const reply = deferred()
      popupSendMessage.mockReturnValue(reply.promise)

      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()

      expect(popupSendMessage).toHaveBeenCalledWith({ action: 'getSelectedText', data: { tabId: 7 } }, { timeout: 2000 })
      expect(wrapper.find('.loading-spinner-stub').exists()).toBe(false)
      expect(wrapper.findComponent({ name: 'TranslationView' }).exists()).toBe(true)

      reply.resolve(selectionResponse(''))
      await flushPromises()

      expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
    })

    it('ignores a selection that arrives after the user edited the source', async () => {
      const reply = deferred()
      popupSendMessage.mockReturnValue(reply.promise)

      mount(PopupApp)
      await flushPromises()
      await flushPromises()

      mockUnifiedTranslation.sourceText.value = 'typed by the user'
      reply.resolve(selectionResponse('Guten Morgen'))
      await flushPromises()

      expect(mockUnifiedTranslation.sourceText.value).toBe('typed by the user')
      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
    })

    it('waits for the initial Live Dubbing status before applying the selection', async () => {
      mockSettingsStore.settings.POPUP_ACTIVE_VIEW = 'live-dubbing'
      liveDubbingViewLifecycle.resolveStatusOnMount = false
      const reply = deferred()
      popupSendMessage.mockReturnValue(reply.promise)

      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()

      reply.resolve(selectionResponse('Guten Morgen'))
      await flushPromises()

      expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
      expectActiveView(wrapper, 'live-dubbing')

      wrapper.findComponent({ name: 'LiveDubbingView' }).vm.$emit('busy-change', true)
      wrapper.findComponent({ name: 'LiveDubbingView' }).vm.$emit('status-settled', 'busy')
      await flushPromises()

      expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
      expectActiveView(wrapper, 'live-dubbing')
      wrapper.unmount()
    })

    it('automatically applies the selection when the initial Live Dubbing status is idle or unavailable', async () => {
      liveDubbingViewLifecycle.resolveStatusOnMount = false
      const reply = deferred()
      popupSendMessage.mockReturnValue(reply.promise)

      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()
      reply.resolve(selectionResponse('Guten Morgen'))
      await flushPromises()

      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
      wrapper.findComponent({ name: 'LiveDubbingView' }).vm.$emit('status-settled', 'unavailable')
      await flushPromises()

      expect(mockUnifiedTranslation.sourceText.value).toBe('Guten Morgen')
      expect(mockUnifiedTranslation.triggerTranslation).toHaveBeenCalledExactlyOnceWith('fr', 'de', 'google')
      wrapper.unmount()
    })

    it('does not treat a superseded Live Dubbing status read as idle', async () => {
      liveDubbingViewLifecycle.resolveStatusOnMount = false
      const reply = deferred()
      popupSendMessage.mockReturnValue(reply.promise)
      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()

      reply.resolve(selectionResponse('Guten Morgen'))
      await flushPromises()
      wrapper.findComponent({ name: 'LiveDubbingView' }).vm.$emit('status-settled', 'superseded')
      await flushPromises()

      expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
      wrapper.unmount()
    })

    it('preserves busy-change state when the status read is superseded', async () => {
      liveDubbingViewLifecycle.resolveStatusOnMount = false
      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()
      const liveDubbingView = wrapper.findComponent({ name: 'LiveDubbingView' })

      liveDubbingView.vm.$emit('busy-change', true)
      await wrapper.vm.$nextTick()
      liveDubbingView.vm.$emit('status-settled', 'superseded')
      await wrapper.vm.$nextTick()

      expect(wrapper.findComponent({ name: 'TranslationView' }).props('liveDubbingBusy')).toBe(true)
      wrapper.unmount()
    })

    it('abandons automatic translation when Live Dubbing status does not settle promptly', async () => {
      liveDubbingViewLifecycle.resolveStatusOnMount = false
      const reply = deferred()
      popupSendMessage.mockReturnValue(reply.promise)
      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()

      reply.resolve(selectionResponse('Guten Morgen'))
      await flushPromises()
      const timeout = popupTrackedTimeouts.findLast(({ delay }) => delay === 1000)
      expect(timeout).toBeDefined()
      timeout.callback()
      await flushPromises()

      expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
      wrapper.unmount()
    })

    it('keeps the stale-response guard active while waiting for Live Dubbing status', async () => {
      liveDubbingViewLifecycle.resolveStatusOnMount = false
      const reply = deferred()
      popupSendMessage.mockReturnValue(reply.promise)
      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()

      reply.resolve(selectionResponse('Guten Morgen'))
      await flushPromises()
      document.dispatchEvent(new Event('keydown', { bubbles: true }))
      mockUnifiedTranslation.sourceText.value = 'typed then undone'
      mockUnifiedTranslation.sourceText.value = 'hello'
      wrapper.findComponent({ name: 'LiveDubbingView' }).vm.$emit('status-settled', 'idle')
      await flushPromises()

      expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
      wrapper.unmount()
    })

    it('cleans up selection listeners and ignores a response after unmount', async () => {
      liveDubbingViewLifecycle.resolveStatusOnMount = false
      const reply = deferred()
      popupSendMessage.mockReturnValue(reply.promise)
      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()
      const removeEventListener = vi.spyOn(document, 'removeEventListener')

      wrapper.unmount()

      for (const type of ['pointerdown', 'keydown', 'input', 'click']) {
        expect(removeEventListener).toHaveBeenCalledWith(type, expect.any(Function), true)
      }
      reply.resolve(selectionResponse('Guten Morgen'))
      await flushPromises()

      expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
      expect(popupTrackedTimeouts.some(({ delay }) => delay === 1000)).toBe(false)
      removeEventListener.mockRestore()
    })

    it('does not start selection pickup when unmounted during session initialization', async () => {
      const sessionInitialization = deferred()
      mockUnifiedTranslation.initializeSessionState.mockReturnValue(sessionInitialization.promise)
      const wrapper = mount(PopupApp)
      await flushPromises()
      await flushPromises()

      expect(mockUnifiedTranslation.initializeSessionState).toHaveBeenCalledOnce()
      wrapper.unmount()
      sessionInitialization.resolve()
      await flushPromises()

      expect(tabsQuery).not.toHaveBeenCalled()
      expect(popupSendMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: 'getSelectedText' }),
        expect.anything()
      )
    })

    describe('when the user uses the popup before the reply, even if its state ends where it started', () => {
      const userInput = (type, target = document.body) => {
        target.dispatchEvent(new Event(type, { bubbles: true }))
      }
      const openWithHeldReply = async (savedView = 'translate') => {
        mockSettingsStore.settings.POPUP_ACTIVE_VIEW = savedView
        const reply = deferred()
        popupSendMessage.mockReturnValue(reply.promise)
        const wrapper = mount(PopupApp, { attachTo: document.body })
        await flushPromises()
        await flushPromises()
        return { reply, wrapper }
      }
      const answerWithSelection = async (reply) => {
        reply.resolve(selectionResponse('Guten Morgen'))
        await flushPromises()
      }

      it('keeps the draft after the user edits it and undoes the edit', async () => {
        const { reply, wrapper } = await openWithHeldReply()

        userInput('keydown')
        mockUnifiedTranslation.sourceText.value = 'hello!'
        userInput('input')
        mockUnifiedTranslation.sourceText.value = 'hello'
        await answerWithSelection(reply)

        expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
        expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
        wrapper.unmount()
      })

      it('does not start a translation after the user cancels a manual one', async () => {
        const { reply, wrapper } = await openWithHeldReply()
        const view = wrapper.findComponent({ name: 'TranslationView' })

        userInput('pointerdown', view.element)
        view.vm.$emit('translate')
        userInput('pointerdown', view.element)
        view.vm.$emit('cancel')
        await answerWithSelection(reply)

        expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
        expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
        wrapper.unmount()
      })

      it('keeps the view the user chose after switching away and back', async () => {
        const { reply, wrapper } = await openWithHeldReply('live-dubbing')

        userInput('pointerdown', wrapper.find('.switch-to-translate').element)
        await wrapper.find('.switch-to-translate').trigger('click')
        userInput('pointerdown', wrapper.find('.switch-to-live-dubbing').element)
        await wrapper.find('.switch-to-live-dubbing').trigger('click')
        await answerWithSelection(reply)

        expectActiveView(wrapper, 'live-dubbing')
        expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
        wrapper.unmount()
      })

      it('stays on Live Dubbing after the user changes its target language', async () => {
        const { reply, wrapper } = await openWithHeldReply('live-dubbing')

        userInput('pointerdown', wrapper.find('.live-dubbing-view-stub').element)
        wrapper.findComponent({ name: 'LiveDubbingView' }).vm.$emit('update:targetLanguage', 'es')
        await flushPromises()
        await answerWithSelection(reply)

        expectActiveView(wrapper, 'live-dubbing')
        expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
        expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
        wrapper.unmount()
      })

      it('keeps the view the user chose after switching away and back with clicks alone', async () => {
        const { reply, wrapper } = await openWithHeldReply('live-dubbing')

        await wrapper.find('.switch-to-translate').trigger('click')
        await wrapper.find('.switch-to-live-dubbing').trigger('click')
        await answerWithSelection(reply)

        expectActiveView(wrapper, 'live-dubbing')
        expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
        wrapper.unmount()
      })

      it('does not start a translation after the user starts and cancels one with clicks alone', async () => {
        const { reply, wrapper } = await openWithHeldReply()
        const view = wrapper.findComponent({ name: 'TranslationView' })

        // Stands in for the view's Translate and Cancel buttons, activated without a pointer or key event.
        userInput('click', view.element)
        view.vm.$emit('translate')
        userInput('click', view.element)
        view.vm.$emit('cancel')
        await answerWithSelection(reply)

        expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
        expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
        wrapper.unmount()
      })

      it('still applies the selection when nothing was touched', async () => {
        const { reply, wrapper } = await openWithHeldReply()

        await answerWithSelection(reply)

        expect(mockUnifiedTranslation.sourceText.value).toBe('Guten Morgen')
        expect(mockUnifiedTranslation.triggerTranslation).toHaveBeenCalledExactlyOnceWith('fr', 'de', 'google')
        wrapper.unmount()
      })
    })

    it('ignores a selection that arrives while a translation is already running', async () => {
      const reply = deferred()
      popupSendMessage.mockReturnValue(reply.promise)
      mockUnifiedTranslation.isTranslating = ref(false)

      mount(PopupApp)
      await flushPromises()
      await flushPromises()

      mockUnifiedTranslation.isTranslating.value = true
      reply.resolve(selectionResponse('Guten Morgen'))
      await flushPromises()

      expect(mockUnifiedTranslation.sourceText.value).toBe('hello')
      expect(mockUnifiedTranslation.triggerTranslation).not.toHaveBeenCalled()
    })
  })
})
