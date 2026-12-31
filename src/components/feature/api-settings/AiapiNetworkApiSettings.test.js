import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, reactive } from 'vue'
import AiapiNetworkApiSettings from './AiapiNetworkApiSettings.vue'
import BaseInput from '@/components/base/BaseInput.vue'
import { ApiKeyManager } from '@/features/translation/providers/ApiKeyManager.js'

const mocks = vi.hoisted(() => ({
  settingsStore: null,
  fetchModels: vi.fn(),
  getCachedModels: vi.fn(() => null),
}))

const translations = {
  aiapi_network_models_missing_key: 'Add an API key to discover available models.',
  aiapi_network_models_loading: 'Loading model catalog…',
  aiapi_network_models_discovery_failed: 'Could not load AI API models.',
  aiapi_network_models_empty: 'No models were returned by AI API.',
  aiapi_network_model_not_listed: 'Saved model was not listed by AI API.',
  aiapi_network_saved_model_label: 'Saved model',
}

vi.mock('@/features/settings/stores/settings.js', () => ({ useSettingsStore: () => mocks.settingsStore }))
vi.mock('@/features/translation/providers/AiapiNetworkModelDiscovery.js', () => ({
  fetchAiapiNetworkModels: mocks.fetchModels,
  getCachedAiapiNetworkModels: mocks.getCachedModels,
}))
vi.mock('@/shared/config/config.js', () => ({
  CONFIG: {
    AIAPI_NETWORK_API_MODEL: 'curated/model-one',
    AIAPI_NETWORK_MODELS: [
      { value: 'curated/model-one', name: 'Curated One' },
      { value: 'curated/model-two', name: 'Curated Two' },
      { value: 'custom', name: 'Custom Model' },
    ],
  },
}))
vi.mock('@/composables/ui/useRTLSelect.js', () => ({ useRTLSelect: () => ({ rtlSelectStyle: {} }) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({
  t: (key, params) => typeof translations[key] === 'function'
    ? translations[key](params)
    : translations[key] || key,
}) }))
vi.mock('@/features/translation/providers/ApiKeyManager.js', () => ({ ApiKeyManager: {
  testKeysDirect: vi.fn(),
  parseKeys: value => value.split('\n').map(key => key.trim()).filter(Boolean),
} }))
vi.mock('@/features/translation/providers/ProviderConstants.js', () => ({ ProviderRegistryIds: { AIAPI_NETWORK: 'aiapi_network' } }))
vi.mock('@/features/settings/presentation/ProviderSettingsErrorPresenter.js', () => ({ presentProviderSettingsError: vi.fn() }))
vi.mock('./ApiKeyInput.vue', () => ({
  default: {
    props: ['modelValue'],
    emits: ['update:modelValue', 'test'],
    template: '<input data-test="api-key" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)">',
  },
}))
vi.mock('@/components/base/BaseInput.vue', () => ({
  default: {
    props: ['id', 'label', 'modelValue', 'placeholder', 'type', 'dir'],
    emits: ['update:modelValue'],
    template: '<div><label v-if="label" :for="id">{{ label }}</label><input :id="id" :type="type || \'text\'" :dir="dir" :placeholder="placeholder" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"></div>',
  },
}))
vi.mock('@/components/base/BaseSelect.vue', () => ({
  default: {
    props: ['modelValue', 'options'],
    emits: ['update:modelValue'],
    template: '<select v-bind="$attrs" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="option in options" :key="option.value" :value="option.value">{{ option.label }}</option></select>',
  },
}))
vi.mock('@/components/feature/api-settings/ModelCatalogPicker.vue', () => ({
  default: {
    name: 'ModelCatalogPicker',
    props: { models: Array, modelValue: String, showPricing: { type: Boolean, default: false } },
    emits: ['update:modelValue'],
    template: '<div data-test="model-catalog-picker"><button data-test="open-picker">Open</button><input aria-label="Search models"><select aria-label="Sort models"><option>API order</option><option>Name</option></select><button data-test="close-picker">Close</button><button v-for="model in models" :key="model.value" :data-value="model.value" :aria-checked="model.value === modelValue" @click="$emit(\'update:modelValue\', model.value)">{{ model.name }}</button></div>',
  },
}))

const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('AiapiNetworkApiSettings model catalog', () => {
  afterEach(() => vi.useRealTimers())

  beforeEach(() => {
    vi.useFakeTimers()
    mocks.settingsStore = {
      settings: reactive({ AIAPI_NETWORK_API_KEY: 'key-one', AIAPI_NETWORK_API_MODEL: 'curated/model-one' }),
      isSettingDirty: vi.fn(() => false),
      updateSettingLocally: vi.fn((key, value) => { mocks.settingsStore.settings[key] = value }),
    }
    mocks.fetchModels.mockReset()
    mocks.getCachedModels.mockReset().mockReturnValue(null)
  })

  it('preserves curated order and keeps picker browsing non-mutating', async () => {
    mocks.fetchModels.mockResolvedValue([
      { value: 'vendor/claude', name: 'Friendly Sonnet' },
      { value: 'provider/other', name: 'Other Model' },
    ])
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    const curatedSelect = wrapper.find('.model-select')
    expect(curatedSelect.findAll('option').map(option => option.element.value)).toEqual([
      'curated/model-one', 'curated/model-two', 'custom',
    ])
    expect(wrapper.get('[data-test="model-catalog-picker"]').text()).toContain('Friendly Sonnet')
    expect(wrapper.getComponent({ name: 'ModelCatalogPicker' }).props('showPricing')).toBe(false)
    await wrapper.get('[data-test="open-picker"]').trigger('click')
    await wrapper.get('[aria-label="Search models"]').setValue('vendor/')
    await wrapper.get('[aria-label="Sort models"]').setValue('Name')
    await wrapper.get('[data-test="close-picker"]').trigger('click')
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('AIAPI_NETWORK_API_MODEL', expect.anything())
    wrapper.unmount()
  })

  it('writes a selected catalog model, then clears the catalog value when a curated model is selected', async () => {
    mocks.fetchModels.mockResolvedValue([
      { value: 'server/model', name: 'Server Model' },
      { value: 'server/other', name: 'Other Server Model' },
    ])
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    const curatedSelect = wrapper.find('.model-select')
    const picker = wrapper.get('[data-test="model-catalog-picker"]')
    await picker.get('[data-value="server/model"]').trigger('click')
    expect(mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL).toBe('server/model')
    expect(mocks.settingsStore.settings).not.toHaveProperty('AIAPI_NETWORK_MODEL_SOURCE')
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('AIAPI_NETWORK_MODEL_SOURCE', expect.anything())
    expect(curatedSelect.element.value).toBe('server/model')
    expect(picker.get('[data-value="server/model"]').attributes('aria-checked')).toBe('true')
    await curatedSelect.setValue('curated/model-two')
    expect(mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL).toBe('curated/model-two')
    expect(picker.get('[data-value="server/model"]').attributes('aria-checked')).toBe('false')
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('AIAPI_NETWORK_MODELS', expect.anything())
    wrapper.unmount()
  })

  it('asks for a key before it loads the catalog', async () => {
    mocks.settingsStore.settings.AIAPI_NETWORK_API_KEY = ''
    mocks.fetchModels.mockResolvedValue([{ value: 'keyed/model', name: 'Keyed Model' }])
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    expect(mocks.fetchModels).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Add an API key to discover available models.')
    expect(wrapper.find('[data-test="model-catalog-picker"]').exists()).toBe(false)

    await wrapper.get('[data-test="api-key"]').setValue('key-one')
    await vi.advanceTimersByTimeAsync(400)
    await flushPromises()
    expect(mocks.fetchModels).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'key-one' }))
    expect(mocks.getCachedModels).toHaveBeenCalledWith('key-one')
    expect(wrapper.get('[data-test="model-catalog-picker"]').text()).toContain('Keyed Model')
    expect(wrapper.text()).not.toContain('Add an API key to discover available models.')
    wrapper.unmount()
  })

  it('keeps the saved model as the picker value and preserves models missing from the catalog', async () => {
    mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL = 'server/saved-model'
    mocks.fetchModels.mockResolvedValue([
      { value: 'server/saved-model', name: 'Saved Server Model' },
      { value: 'server/another-model', name: 'Another Server Model' },
    ])
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    expect(wrapper.find('.model-select').element.value).toBe('server/saved-model')
    expect(wrapper.get('[data-value="server/saved-model"]').attributes('aria-checked')).toBe('true')
    expect(wrapper.getComponent({ name: 'ModelCatalogPicker' }).props('modelValue')).toBe('server/saved-model')
    expect(mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL).toBe('server/saved-model')
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('AIAPI_NETWORK_API_MODEL', 'server/saved-model')
    wrapper.unmount()

    mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL = 'legacy/provider-model'
    mocks.fetchModels.mockResolvedValue([{ value: 'server/model', name: 'Server Model' }])
    const legacy = mount(AiapiNetworkApiSettings)
    await flushPromises()
    expect(legacy.text()).toContain('Saved model was not listed by AI API.')
    expect(legacy.find('.model-select').findAll('option').map(option => option.element.value)).toContain('legacy/provider-model')
    expect(legacy.getComponent({ name: 'ModelCatalogPicker' }).props('modelValue')).toBe('legacy/provider-model')
    expect(mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL).toBe('legacy/provider-model')
    legacy.unmount()
  })

  it('clears catalog selection for Custom and preserves custom edits made while discovery is pending', async () => {
    const pending = deferred()
    mocks.fetchModels.mockReturnValue(pending.promise)
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    const curatedSelect = wrapper.find('.model-select')
    await curatedSelect.setValue('custom')
    await wrapper.get('[placeholder="aiapi_network_custom_model_placeholder"]').setValue('custom/model-entered')
    expect(mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL).toBe('custom/model-entered')
    const writesBeforeDiscoveryResult = mocks.settingsStore.updateSettingLocally.mock.calls.length
    pending.resolve([{ value: 'server/model', name: 'Server Model' }])
    await flushPromises()
    expect(curatedSelect.element.value).toBe('custom')
    expect(wrapper.get('[placeholder="aiapi_network_custom_model_placeholder"]').element.value).toBe('custom/model-entered')
    expect(wrapper.getComponent({ name: 'ModelCatalogPicker' }).props('modelValue')).toBe('custom/model-entered')
    expect(mocks.settingsStore.updateSettingLocally).toHaveBeenCalledTimes(writesBeforeDiscoveryResult)
    wrapper.unmount()
  })

  it('preserves Custom selected during the key debounce and still syncs a pre-schedule saved model', async () => {
    mocks.settingsStore.settings.AIAPI_NETWORK_API_KEY = ''
    const pending = deferred()
    mocks.fetchModels.mockReturnValueOnce(pending.promise).mockResolvedValue([])
    const wrapper = mount(AiapiNetworkApiSettings)
    await wrapper.get('[data-test="api-key"]').setValue('secret-key')
    await wrapper.find('.model-select').setValue('custom')
    await vi.advanceTimersByTimeAsync(400)
    pending.resolve([{ value: 'curated/model-one', name: 'Curated One' }])
    await flushPromises()
    expect(wrapper.find('.model-select').element.value).toBe('custom')
    expect(wrapper.get('[placeholder="aiapi_network_custom_model_placeholder"]').exists()).toBe(true)
    expect(mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL).toBe('curated/model-one')
    wrapper.unmount()

    mocks.settingsStore.settings.AIAPI_NETWORK_API_KEY = 'secret-key'
    mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL = 'server/saved-model'
    const saved = deferred()
    mocks.fetchModels.mockReturnValueOnce(saved.promise)
    const savedWrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    saved.resolve([{ value: 'server/saved-model', name: 'Saved Model' }])
    await flushPromises()
    expect(savedWrapper.find('.model-select').element.value).toBe('server/saved-model')
    expect(mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL).toBe('server/saved-model')
    savedWrapper.unmount()
  })

  it('synchronizes saved catalog models without writing the setting and honors user interaction during discovery', async () => {
    mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL = 'server/model'
    const pending = deferred()
    mocks.fetchModels.mockReturnValue(pending.promise)
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    await wrapper.find('.model-select').setValue('custom')
    pending.resolve([{ value: 'server/model', name: 'Server Model' }])
    await flushPromises()
    expect(wrapper.find('.model-select').element.value).toBe('custom')
    expect(mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL).toBe('server/model')
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('AIAPI_NETWORK_API_MODEL', 'server/model')
    wrapper.unmount()
  })

  it('uses cached models and shows localized loading, failure, and empty states', async () => {
    mocks.getCachedModels.mockReturnValue([{ value: 'cached/model', name: 'Cached Model' }])
    const cached = mount(AiapiNetworkApiSettings)
    await flushPromises()
    expect(mocks.fetchModels).not.toHaveBeenCalled()
    expect(cached.get('[data-test="model-catalog-picker"]').text()).toContain('Cached Model')
    cached.unmount()

    mocks.getCachedModels.mockReturnValue(null)
    const pending = deferred()
    mocks.fetchModels.mockReturnValueOnce(pending.promise)
    const loading = mount(AiapiNetworkApiSettings)
    await nextTick()
    expect(loading.text()).toContain('Loading model catalog…')
    pending.reject(new Error('offline'))
    await flushPromises()
    expect(loading.text()).toContain('Could not load AI API models.')
    loading.unmount()

    mocks.fetchModels.mockResolvedValueOnce([])
    const empty = mount(AiapiNetworkApiSettings)
    await flushPromises()
    expect(empty.text()).toContain('No models were returned by AI API.')
    empty.unmount()

    mocks.fetchModels.mockResolvedValueOnce(Array.from({ length: 60 }, (_, index) => ({
      value: `model/${index}`, name: `Model ${index}`,
    })))
    const capped = mount(AiapiNetworkApiSettings)
    await flushPromises()
    expect(capped.get('[data-test="model-catalog-picker"]').findAll('button[data-value]')).toHaveLength(60)
    capped.unmount()
  })

  it('does not write a model when discovery adds catalog entries', async () => {
    mocks.fetchModels.mockResolvedValue(Array.from({ length: 600 }, (_, index) => ({
      value: `model/${index}`, name: `Model ${index}`,
    })))
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    expect(wrapper.get('[data-test="model-catalog-picker"]').findAll('button[data-value]')).toHaveLength(600)
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('AIAPI_NETWORK_API_MODEL', expect.anything())
    wrapper.unmount()
  })

  it('debounces rapid credential changes, ignores stale responses, and aborts on unmount', async () => {
    const first = deferred()
    const second = deferred()
    mocks.fetchModels.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    const firstSignal = mocks.fetchModels.mock.calls[0][0].signal
    await wrapper.get('[data-test="api-key"]').setValue('key-two')
    await wrapper.get('[data-test="api-key"]').setValue('key-three')
    await flushPromises()
    expect(firstSignal.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(400)
    expect(mocks.fetchModels).toHaveBeenCalledTimes(2)
    expect(mocks.fetchModels.mock.calls[1][0].apiKey).toBe('key-three')
    const secondSignal = mocks.fetchModels.mock.calls[1][0].signal
    second.resolve([{ value: 'latest/model', name: 'Latest Model' }])
    await flushPromises()
    first.resolve([{ value: 'stale/model', name: 'Stale Model' }])
    await flushPromises()
    expect(wrapper.get('[data-test="model-catalog-picker"]').text()).toContain('Latest Model')
    expect(wrapper.get('[data-test="model-catalog-picker"]').text()).not.toContain('Stale Model')
    wrapper.unmount()
    expect(secondSignal.aborted).toBe(true)
  })

  it('announces catalog loading, failure, empty, and saved-model warnings to screen readers', async () => {
    const liveStatusFor = (target, text) => {
      const status = target.findAll('[role="status"]').find(node => node.text().includes(text))
      expect(status, `expected a live status announcing "${text}"`).toBeTruthy()
      expect(status.attributes('aria-live')).toBe('polite')
      expect(status.attributes('aria-atomic')).toBe('true')
    }

    const pending = deferred()
    mocks.fetchModels.mockReturnValueOnce(pending.promise)
    const wrapper = mount(AiapiNetworkApiSettings)
    await nextTick()
    liveStatusFor(wrapper, 'Loading model catalog…')
    pending.reject(new Error('offline'))
    await flushPromises()
    liveStatusFor(wrapper, 'Could not load AI API models.')
    wrapper.unmount()

    mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL = 'legacy/missing-model'
    mocks.fetchModels.mockResolvedValueOnce([])
    const empty = mount(AiapiNetworkApiSettings)
    await flushPromises()
    liveStatusFor(empty, 'No models were returned by AI API.')
    liveStatusFor(empty, 'Saved model was not listed by AI API.')
    empty.unmount()
  })

  it('keeps the catalog picker outside the discovery live region', async () => {
    mocks.fetchModels.mockResolvedValue(Array.from({ length: 60 }, (_, index) => ({
      value: `model/${index}`, name: `Model ${index}`,
    })))
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    const picker = wrapper.get('[data-test="model-catalog-picker"]')
    expect(picker.element.closest('[role="status"], [aria-live]')).toBeNull()
    wrapper.unmount()
  })

  it('keeps the catalog live region mounted while its text moves through loading, failure, empty, and settled states', async () => {
    const pending = deferred()
    mocks.fetchModels.mockReturnValueOnce(pending.promise)
    const wrapper = mount(AiapiNetworkApiSettings)
    const catalogRegion = () => wrapper.findAll('[role="status"]')[1]
    expect(catalogRegion().text()).toBe('')
    expect(catalogRegion().classes()).toContain('ti-sr-only')
    const regionElement = catalogRegion().element

    await nextTick()
    expect(catalogRegion().element).toBe(regionElement)
    expect(catalogRegion().text()).toBe('Loading model catalog…')
    expect(catalogRegion().classes()).not.toContain('ti-sr-only')

    pending.reject(new Error('offline'))
    await flushPromises()
    expect(catalogRegion().element).toBe(regionElement)
    expect(catalogRegion().text()).toBe('Could not load AI API models.')

    mocks.fetchModels.mockResolvedValueOnce([])
    await wrapper.get('[data-test="api-key"]').setValue('key-two')
    await vi.advanceTimersByTimeAsync(400)
    await flushPromises()
    expect(catalogRegion().element).toBe(regionElement)
    expect(catalogRegion().text()).toBe('No models were returned by AI API.')

    mocks.fetchModels.mockResolvedValueOnce([{ value: 'server/model', name: 'Server Model' }])
    await wrapper.get('[data-test="api-key"]').setValue('key-three')
    await vi.advanceTimersByTimeAsync(400)
    await flushPromises()
    expect(catalogRegion().element).toBe(regionElement)
    expect(catalogRegion().text()).toBe('')
    expect(catalogRegion().classes()).toContain('ti-sr-only')
    wrapper.unmount()
  })

  it('keeps the saved-model warning live region mounted until the warning clears', async () => {
    mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL = 'legacy/missing-model'
    mocks.fetchModels.mockResolvedValue([{ value: 'server/model', name: 'Server Model' }])
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    const warningRegion = () => wrapper.findAll('[role="status"]')[0]
    expect(warningRegion().text()).toBe('Saved model was not listed by AI API.')
    expect(warningRegion().classes()).not.toContain('ti-sr-only')
    const regionElement = warningRegion().element

    mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL = 'server/model'
    await nextTick()
    expect(warningRegion().element).toBe(regionElement)
    expect(warningRegion().text()).toBe('')
    expect(warningRegion().classes()).toContain('ti-sr-only')
    wrapper.unmount()
  })

  it('reconciles external model changes read-only and protects local Custom drafts', async () => {
    mocks.fetchModels.mockResolvedValue([])
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL = 'curated/model-two'
    await nextTick()
    expect(wrapper.get('.model-select').element.value).toBe('curated/model-two')
    mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL = 'custom'
    await nextTick()
    expect(wrapper.get('.model-select').element.value).toBe('custom')
    expect(wrapper.get('[placeholder="aiapi_network_custom_model_placeholder"]').exists()).toBe(true)
    mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL = 'external/unknown'
    await nextTick()
    expect(wrapper.get('.model-select').element.value).toBe('custom')
    expect(wrapper.get('[placeholder="aiapi_network_custom_model_placeholder"]').element.value).toBe('external/unknown')
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('AIAPI_NETWORK_API_MODEL', expect.anything())
    await wrapper.get('[placeholder="aiapi_network_custom_model_placeholder"]').setValue('local-draft')
    expect(wrapper.get('.model-select').element.value).toBe('custom')
    expect(mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL).toBe('local-draft')
    wrapper.unmount()
  })

  it('does not let late discovery restore a selection made by an external update', async () => {
    const pending = deferred()
    mocks.fetchModels.mockReturnValue(pending.promise)
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL = 'curated/model-two'
    await nextTick()
    pending.resolve([{ value: 'curated/model-one', name: 'Old Model' }])
    await flushPromises()
    expect(wrapper.get('.model-select').element.value).toBe('curated/model-two')
    wrapper.unmount()
  })

  it('selects the current external model when deferred discovery advertises it', async () => {
    const pending = deferred()
    mocks.fetchModels.mockReturnValue(pending.promise)
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL = 'external/catalog-model'
    await nextTick()
    pending.resolve([{ value: 'external/catalog-model', name: 'External Model' }])
    await flushPromises()
    expect(wrapper.get('.model-select').element.value).toBe('external/catalog-model')
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('AIAPI_NETWORK_API_MODEL', 'external/catalog-model')
    wrapper.unmount()
  })

  it('keeps a dirty Custom draft selected when discovery returns the same ID', async () => {
    const model = 'vendor/custom-draft'
    mocks.settingsStore.settings.AIAPI_NETWORK_API_MODEL = model
    mocks.settingsStore.isSettingDirty.mockReturnValue(true)
    const pending = deferred()
    mocks.fetchModels.mockReturnValue(pending.promise)
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    pending.resolve([{ value: model, name: 'Catalog Match' }])
    await flushPromises()
    expect(wrapper.get('.model-select').element.value).toBe('custom')
    expect(wrapper.get('[placeholder="aiapi_network_custom_model_placeholder"]').element.value).toBe(model)
    wrapper.unmount()
  })

  it('associates the main Model label with its native select and keeps selection working', async () => {
    mocks.fetchModels.mockResolvedValue([])
    const wrapper = mount(AiapiNetworkApiSettings)
    const select = wrapper.get('#aiapi-network-model-select')
    const label = wrapper.get('label[for="aiapi-network-model-select"]')
    expect(label.element.control).toBe(select.element)
    await select.setValue('curated/model-two')
    expect(select.element.value).toBe('curated/model-two')
    const ids = wrapper.findAll('[id]').map(element => element.attributes('id'))
    expect(ids).toHaveLength(new Set(ids).size)
    wrapper.unmount()
  })

  it('keeps Custom chosen before the first key when discovery succeeds', async () => {
    mocks.settingsStore.settings.AIAPI_NETWORK_API_KEY = ''
    mocks.fetchModels.mockResolvedValue([{ value: 'curated/model-one', name: 'Curated One' }])
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    await wrapper.get('.model-select').setValue('custom')
    await wrapper.get('[data-test="api-key"]').setValue('first-key')
    vi.advanceTimersByTime(400)
    await flushPromises()
    expect(mocks.fetchModels).toHaveBeenCalledTimes(1)
    expect(wrapper.get('.model-select').element.value).toBe('custom')
    expect(wrapper.find('[placeholder="aiapi_network_custom_model_placeholder"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it.each([
    ['edited', 'key-two\nkey-three'],
    ['cleared', ''],
  ])('ignores a key test when the keys are %s before it finishes', async (_, edited) => {
    mocks.settingsStore.settings.AIAPI_NETWORK_API_KEY = 'key-one\nkey-two'
    mocks.fetchModels.mockResolvedValue([])
    const pending = deferred()
    ApiKeyManager.testKeysDirect.mockReturnValueOnce(pending.promise)
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    const input = wrapper.getComponent('[data-test="api-key"]')
    input.vm.$emit('test', 'aiapi_network')
    await input.setValue(edited)
    pending.resolve({ allInvalid: false, messageKey: 'ok', params: {}, reorderedString: 'key-two\nkey-one' })
    await flushPromises()
    expect(mocks.settingsStore.settings.AIAPI_NETWORK_API_KEY).toBe(edited)
    wrapper.unmount()
  })

  it('ignores a key test that finishes after the panel closes', async () => {
    mocks.settingsStore.settings.AIAPI_NETWORK_API_KEY = 'key-one\nkey-two'
    mocks.fetchModels.mockResolvedValue([])
    const pending = deferred()
    ApiKeyManager.testKeysDirect.mockReturnValueOnce(pending.promise)
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    wrapper.getComponent('[data-test="api-key"]').vm.$emit('test', 'aiapi_network')
    wrapper.unmount()
    pending.resolve({ allInvalid: false, messageKey: 'ok', params: {}, reorderedString: 'key-two\nkey-one' })
    await flushPromises()
    expect(mocks.settingsStore.settings.AIAPI_NETWORK_API_KEY).toBe('key-one\nkey-two')
  })

  it('stores the reordered keys when they were not edited during the test', async () => {
    mocks.settingsStore.settings.AIAPI_NETWORK_API_KEY = 'key-one\nkey-two'
    mocks.fetchModels.mockResolvedValue([])
    ApiKeyManager.testKeysDirect.mockResolvedValueOnce({ allInvalid: false, messageKey: 'ok', params: {}, reorderedString: 'key-two\nkey-one' })
    const wrapper = mount(AiapiNetworkApiSettings)
    await flushPromises()
    wrapper.getComponent('[data-test="api-key"]').vm.$emit('test', 'aiapi_network')
    await flushPromises()
    expect(mocks.settingsStore.settings.AIAPI_NETWORK_API_KEY).toBe('key-two\nkey-one')
    wrapper.unmount()
  })

  it('names the Custom model input through its label prop', async () => {
    mocks.fetchModels.mockResolvedValue([])
    const wrapper = mount(AiapiNetworkApiSettings)
    await wrapper.get('.model-select').setValue('custom')
    const field = wrapper.findAllComponents(BaseInput).find(input => input.props('placeholder') === 'aiapi_network_custom_model_placeholder')
    expect(field.props('label')).toBe('aiapi_network_custom_model_label')
    wrapper.unmount()
  })
})
