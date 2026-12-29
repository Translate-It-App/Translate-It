import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, reactive } from 'vue'
import TrustedRouterApiSettings from './TrustedRouterApiSettings.vue'

const mocks = vi.hoisted(() => ({
  settingsStore: null,
  fetchModels: vi.fn(),
  getCachedModels: vi.fn(() => null),
  testKeysDirect: vi.fn(),
}))

const translations = {
  trustedrouter_catalog_search_label: 'Search TrustedRouter models',
  trustedrouter_catalog_search_placeholder: 'Search by model ID or name',
  trustedrouter_catalog_results_label: 'Available TrustedRouter models',
  trustedrouter_catalog_no_matches: 'No models match your search.',
  trustedrouter_models_loading: 'Loading model catalog…',
  trustedrouter_models_discovery_failed: 'Could not load TrustedRouter models.',
  trustedrouter_models_empty: 'No models were returned by TrustedRouter.',
  trustedrouter_model_not_listed: 'Saved model was not listed by TrustedRouter.',
  trustedrouter_saved_model_label: 'Saved model',
  trustedrouter_catalog_showing_count: ({ shown, total }) => `Showing ${shown} of ${total} matching models`,
}

vi.mock('@/features/settings/stores/settings.js', () => ({ useSettingsStore: () => mocks.settingsStore }))
vi.mock('@/features/translation/providers/TrustedRouterModelDiscovery.js', () => ({
  fetchTrustedRouterModels: mocks.fetchModels,
  getCachedTrustedRouterModels: mocks.getCachedModels,
}))
vi.mock('@/shared/config/config.js', () => ({
  CONFIG: {
    TRUSTEDROUTER_API_MODEL: 'curated/model-one',
    TRUSTEDROUTER_MODELS: [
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
vi.mock('@/features/translation/providers/ApiKeyManager.js', () => ({ ApiKeyManager: { testKeysDirect: mocks.testKeysDirect } }))
vi.mock('@/features/translation/providers/ProviderConstants.js', () => ({ ProviderRegistryIds: { TRUSTEDROUTER: 'trustedrouter' } }))
vi.mock('@/features/settings/presentation/ProviderSettingsErrorPresenter.js', () => ({ presentProviderSettingsError: vi.fn() }))
vi.mock('./ApiKeyInput.vue', () => ({
  default: {
    props: ['modelValue'],
    emits: ['update:modelValue', 'test'],
    template: '<input data-test="api-key" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"><button data-test="test-keys" @click="$emit(\'test\', \'trustedrouter\')" />',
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
    props: ['models', 'modelValue', 'showPricing'],
    emits: ['update:modelValue'],
    template: '<div data-test="model-catalog-picker"><input aria-label="Search models"><select aria-label="Sort models"><option>API order</option><option>Name</option></select><button v-for="model in models" :key="model.value" :data-value="model.value" :aria-checked="model.value === modelValue" @click="$emit(\'update:modelValue\', model.value)">{{ model.name }}</button></div>',
  },
}))

const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('TrustedRouterApiSettings model catalog', () => {
  afterEach(() => vi.useRealTimers())

  beforeEach(() => {
    vi.useFakeTimers()
    mocks.settingsStore = {
      settings: reactive({ TRUSTEDROUTER_API_KEY: 'key-one', TRUSTEDROUTER_API_MODEL: 'curated/model-one' }),
      isSettingDirty: vi.fn(() => false),
      updateSettingLocally: vi.fn((key, value) => { mocks.settingsStore.settings[key] = value }),
    }
    mocks.fetchModels.mockReset()
    mocks.getCachedModels.mockReset().mockReturnValue(null)
  })

  it('keeps keys the user edits while a key test runs', async () => {
    mocks.fetchModels.mockResolvedValue([])
    const keyTest = deferred()
    mocks.testKeysDirect.mockReturnValueOnce(keyTest.promise)
    const wrapper = mount(TrustedRouterApiSettings)
    await wrapper.get('[data-test="test-keys"]').trigger('click')
    await wrapper.get('[data-test="api-key"]').setValue('key-two')
    keyTest.resolve({ allInvalid: false, reorderedString: 'key-one' })
    await flushPromises()
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_API_KEY).toBe('key-two')

    mocks.testKeysDirect.mockResolvedValueOnce({ allInvalid: false, reorderedString: 'key-three' })
    await wrapper.get('[data-test="test-keys"]').trigger('click')
    await flushPromises()
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_API_KEY).toBe('key-three')
    wrapper.unmount()
  })

  it('keeps curated models first and writes a catalog choice only after explicit picker selection', async () => {
    mocks.fetchModels.mockResolvedValue([
      { value: 'vendor/claude', name: 'Friendly Sonnet', pricing: null },
      { value: 'provider/other', name: 'Other Model', pricing: null },
    ])
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    const curatedSelect = wrapper.find('select')
    expect(curatedSelect.findAll('option').map(option => option.element.value)).toEqual([
      'curated/model-one', 'curated/model-two', 'custom',
    ])
    expect(wrapper.get('[data-test="model-catalog-picker"]').text()).toContain('Friendly Sonnet')
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_API_MODEL', expect.anything())
    await wrapper.get('[aria-label="Search models"]').setValue('something')
    await wrapper.get('[aria-label="Sort models"]').setValue('Name')
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_API_MODEL', expect.anything())
    await wrapper.get('[data-value="provider/other"]').trigger('click')
    expect(mocks.settingsStore.updateSettingLocally).toHaveBeenCalledWith('TRUSTEDROUTER_API_MODEL', 'provider/other')
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE).toBe('catalog')
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_MODELS', expect.anything())
    wrapper.unmount()
  })

  it('derives catalog selection from the effective model across catalog and curated choices', async () => {
    mocks.fetchModels.mockResolvedValue([
      { value: 'server/model', name: 'Server Model', pricing: null },
      { value: 'server/other', name: 'Other Server Model', pricing: null },
    ])
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    const curatedSelect = wrapper.find('select')
    const picker = wrapper.get('[data-test="model-catalog-picker"]')

    await picker.get('[data-value="server/model"]').trigger('click')
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL).toBe('server/model')
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE).toBe('catalog')
    expect(picker.get('[data-value="server/model"]').attributes('aria-checked')).toBe('true')
    expect(curatedSelect.element.value).toBe('server/model')

    await curatedSelect.setValue('curated/model-two')
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL).toBe('curated/model-two')
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE).toBe('curated')
    expect(curatedSelect.element.value).toBe('curated/model-two')
    expect(picker.get('[data-value="server/model"]').attributes('aria-checked')).toBe('false')
    wrapper.unmount()
  })

  it('clears catalog selection in Custom mode while custom editing still updates the saved model', async () => {
    mocks.fetchModels.mockResolvedValue([{ value: 'server/model', name: 'Server Model', pricing: null }])
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    const curatedSelect = wrapper.find('select')
    await curatedSelect.setValue('custom')
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE).toBe('custom')
    expect(wrapper.get('[data-value="server/model"]').attributes('aria-checked')).toBe('false')
    await wrapper.get('[placeholder="trustedrouter_custom_model_placeholder"]').setValue('custom/model-id')
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL).toBe('custom/model-id')
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE).toBe('custom')
    expect(wrapper.get('[data-value="server/model"]').attributes('aria-checked')).toBe('false')
    wrapper.unmount()
  })

  it('preserves a saved non-catalog model and custom model editing', async () => {
    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = 'legacy/provider-model'
    mocks.fetchModels.mockResolvedValue([{ value: 'new/model', name: 'New Model', pricing: null }])
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    expect(wrapper.text()).toContain('Saved model was not listed by TrustedRouter.')
    expect(wrapper.findAll('select')[0].element.value).toBe('custom')
    expect(wrapper.findAll('select')[0].findAll('option').map(option => option.element.value)).toEqual([
      'curated/model-one', 'curated/model-two', 'legacy/provider-model', 'custom',
    ])
    expect(wrapper.get('[placeholder="trustedrouter_custom_model_placeholder"]').element.value).toBe('legacy/provider-model')
    wrapper.unmount()
  })

  it.each([
    ['curated model advertised', 'curated/model-one', ['curated/model-one'], false],
    ['curated model missing from server', 'curated/model-one', ['server/model'], true],
    ['arbitrary custom model missing from server', 'custom/provider-model', ['server/model'], true],
    ['saved model found in catalog', 'server/model', ['server/model'], false],
  ])('shows saved-model notice when appropriate: %s', async (_label, savedModel, catalog, noticeExpected) => {
    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = savedModel
    mocks.fetchModels.mockResolvedValue(catalog.map(value => ({ value, name: value, pricing: null })))
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    expect(wrapper.text().includes('Saved model was not listed by TrustedRouter.')).toBe(noticeExpected)
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL).toBe(savedModel)
    wrapper.unmount()
  })

  it('uses the in-memory cache on mount', async () => {
    mocks.getCachedModels.mockReturnValue([{ value: 'cached/model', name: 'Cached Model', pricing: null }])
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    expect(mocks.fetchModels).not.toHaveBeenCalled()
    expect(wrapper.get('[data-test="model-catalog-picker"]').text()).toContain('Cached Model')
    wrapper.unmount()
  })

  it('keeps custom edits made during discovery and never auto-replaces the model', async () => {
    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = 'my-custom-model'
    const pending = deferred()
    mocks.fetchModels.mockReturnValue(pending.promise)
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    await wrapper.get('[placeholder="trustedrouter_custom_model_placeholder"]').setValue('vendor/custom-in-catalog')
    pending.resolve([{ value: 'vendor/custom-in-catalog', name: 'Listed Model', pricing: null }])
    await flushPromises()
    expect(wrapper.find('select').element.value).toBe('custom')
    expect(wrapper.get('[placeholder="trustedrouter_custom_model_placeholder"]').element.value).toBe('vendor/custom-in-catalog')
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL).toBe('vendor/custom-in-catalog')
    wrapper.unmount()
  })

  it('shows localized loading, failure, and empty states while rendering discovered results', async () => {
    const pending = deferred()
    mocks.fetchModels.mockReturnValueOnce(pending.promise)
    const loading = mount(TrustedRouterApiSettings)
    await nextTick()
    expect(loading.text()).toContain('Loading model catalog…')
    pending.reject(new Error('offline'))
    await flushPromises()
    expect(loading.text()).toContain('Could not load TrustedRouter models.')
    loading.unmount()

    mocks.fetchModels.mockResolvedValueOnce([])
    const empty = mount(TrustedRouterApiSettings)
    await flushPromises()
    expect(empty.text()).toContain('No models were returned by TrustedRouter.')
    empty.unmount()

    mocks.fetchModels.mockResolvedValueOnce(Array.from({ length: 60 }, (_, index) => ({
      value: `model/${index}`, name: `Model ${index}`, pricing: null,
    })))
    const capped = mount(TrustedRouterApiSettings)
    await flushPromises()
    expect(capped.get('[data-test="model-catalog-picker"]').findAll('button')).toHaveLength(60)
    capped.unmount()
  })

  it('does not write a model when a response adds a catalog entry', async () => {
    mocks.fetchModels.mockResolvedValue(Array.from({ length: 600 }, (_, index) => ({
      value: `model/${index}`, name: `Model ${index}`, pricing: null,
    })))
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    expect(wrapper.get('[data-test="model-catalog-picker"]').findAll('button')).toHaveLength(600)
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_API_MODEL', expect.anything())
    wrapper.unmount()
  })

  it('loads the public catalog once, without handing over the API key', async () => {
    mocks.fetchModels.mockResolvedValue([{ value: 'server/model', name: 'Server Model', pricing: null }])
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    await wrapper.get('[data-test="api-key"]').setValue('key-two')
    await vi.runAllTimersAsync()
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_API_KEY).toBe('key-two')
    expect(mocks.fetchModels).toHaveBeenCalledTimes(1)
    expect(Object.keys(mocks.fetchModels.mock.calls[0][0])).toEqual(['signal'])
    expect(wrapper.get('[data-test="model-catalog-picker"]').text()).toContain('Server Model')
    wrapper.unmount()
  })

  it('aborts pending discovery on unmount and ignores its late result', async () => {
    const pending = deferred()
    mocks.fetchModels.mockReturnValue(pending.promise)
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    const signal = mocks.fetchModels.mock.calls[0][0].signal
    wrapper.unmount()
    expect(signal.aborted).toBe(true)
    pending.resolve([{ value: 'late/model', name: 'Late Model', pricing: null }])
    await flushPromises()
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_API_MODEL', 'late/model')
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
    const wrapper = mount(TrustedRouterApiSettings)
    await nextTick()
    liveStatusFor(wrapper, 'Loading model catalog…')
    pending.reject(new Error('offline'))
    await flushPromises()
    liveStatusFor(wrapper, 'Could not load TrustedRouter models.')
    wrapper.unmount()

    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = 'legacy/missing-model'
    mocks.fetchModels.mockResolvedValueOnce([])
    const empty = mount(TrustedRouterApiSettings)
    await flushPromises()
    liveStatusFor(empty, 'No models were returned by TrustedRouter.')
    liveStatusFor(empty, 'Saved model was not listed by TrustedRouter.')
    empty.unmount()
  })

  it.each([
    ['failure', pending => pending.reject(new Error('offline')), 'Could not load TrustedRouter models.', false],
    ['empty', pending => pending.resolve([]), 'No models were returned by TrustedRouter.', false],
    ['settled', pending => pending.resolve([{ value: 'curated/model-one', name: 'One', pricing: null }]), '', true],
  ])('keeps the catalog live region mounted while its text moves from loading to %s', async (_state, settle, text, hidden) => {
    const pending = deferred()
    mocks.fetchModels.mockReturnValueOnce(pending.promise)
    const wrapper = mount(TrustedRouterApiSettings)
    const catalogRegion = () => wrapper.findAll('[role="status"]')[1]
    expect(catalogRegion().text()).toBe('')
    expect(catalogRegion().classes()).toContain('ti-sr-only')
    const regionElement = catalogRegion().element

    await nextTick()
    expect(catalogRegion().element).toBe(regionElement)
    expect(catalogRegion().text()).toBe('Loading model catalog…')
    expect(catalogRegion().classes()).not.toContain('ti-sr-only')

    settle(pending)
    await flushPromises()
    expect(catalogRegion().element).toBe(regionElement)
    expect(catalogRegion().text()).toBe(text)
    expect(catalogRegion().classes().includes('ti-sr-only')).toBe(hidden)
    wrapper.unmount()
  })

  it('keeps the saved-model warning live region mounted until the warning clears', async () => {
    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = 'legacy/missing-model'
    mocks.fetchModels.mockResolvedValue([{ value: 'server/model', name: 'Server Model', pricing: null }])
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    const warningRegion = () => wrapper.findAll('[role="status"]')[0]
    expect(warningRegion().text()).toBe('Saved model was not listed by TrustedRouter.')
    expect(warningRegion().classes()).not.toContain('ti-sr-only')
    const regionElement = warningRegion().element

    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = 'server/model'
    await nextTick()
    expect(warningRegion().element).toBe(regionElement)
    expect(warningRegion().text()).toBe('')
    expect(warningRegion().classes()).toContain('ti-sr-only')
    wrapper.unmount()
  })

  it('preserves saved catalog/custom provenance when reselecting the saved model after failed discovery', async () => {
    mocks.fetchModels.mockRejectedValue(new Error('offline'))
    for (const [model, source] of [['google/gemini-2.5-flash', 'catalog'], ['my-manual-model', 'custom']]) {
      mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = model
      mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE = source
      const wrapper = mount(TrustedRouterApiSettings)
      await flushPromises()
      expect(wrapper.text()).toContain('Could not load TrustedRouter models.')
      await wrapper.get('.model-select').setValue(model)
      expect(mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL).toBe(model)
      // This pair matches the migration-safe catalog/custom cases: no silent remap.
      expect(mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE).toBe(source)
      wrapper.unmount()
    }

    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = 'legacy/unknown-model'
    mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE = 'legacy'
    const legacy = mount(TrustedRouterApiSettings)
    await flushPromises()
    await legacy.get('.model-select').setValue('legacy/unknown-model')
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE).toBe('legacy')
    legacy.unmount()
  })

  it('does not carry saved provenance onto a different unknown model ID', async () => {
    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = 'google/gemini-2.5-flash'
    mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE = 'catalog'
    mocks.fetchModels.mockRejectedValue(new Error('offline'))
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    // No unlisted option exists, so the select coerces to ''; provenance must not carry over.
    await wrapper.get('.model-select').setValue('unlisted-model-id')
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL).toBe('')
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE).toBe('legacy')
    wrapper.unmount()
  })

  it('reconciles external models read-only and keeps Custom input drafts selected', async () => {
    mocks.fetchModels.mockResolvedValue([])
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = 'curated/model-two'
    await nextTick()
    expect(wrapper.get('.model-select').element.value).toBe('curated/model-two')
    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = 'custom'
    await nextTick()
    expect(wrapper.get('.model-select').element.value).toBe('custom')
    expect(wrapper.get('[placeholder="trustedrouter_custom_model_placeholder"]').exists()).toBe(true)
    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = 'external/unknown'
    await nextTick()
    expect(wrapper.get('.model-select').element.value).toBe('custom')
    expect(wrapper.get('[placeholder="trustedrouter_custom_model_placeholder"]').element.value).toBe('external/unknown')
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_API_MODEL', expect.anything())
    await wrapper.get('[placeholder="trustedrouter_custom_model_placeholder"]').setValue('local-draft')
    expect(wrapper.get('.model-select').element.value).toBe('custom')
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL).toBe('local-draft')
    wrapper.unmount()
  })

  it('does not let a late discovery result replace a newer external selection', async () => {
    const pending = deferred()
    mocks.fetchModels.mockReturnValue(pending.promise)
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = 'curated/model-two'
    await nextTick()
    pending.resolve([{ value: 'curated/model-one', name: 'Old Model', pricing: null }])
    await flushPromises()
    expect(wrapper.get('.model-select').element.value).toBe('curated/model-two')
    wrapper.unmount()
  })

  it('selects the current external catalog model when deferred discovery advertises it', async () => {
    const pending = deferred()
    mocks.fetchModels.mockReturnValue(pending.promise)
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = 'external/catalog-model'
    mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE = 'catalog'
    await nextTick()
    pending.resolve([{ value: 'external/catalog-model', name: 'External Model', pricing: null }])
    await flushPromises()
    expect(wrapper.get('.model-select').element.value).toBe('external/catalog-model')
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE).toBe('catalog')
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_API_MODEL', 'external/catalog-model')
    wrapper.unmount()
  })

  it.each(['fetched', 'cached'])('keeps an explicitly Custom saved model selected when it appears in the %s catalog', async (path) => {
    const model = 'vendor/custom-model'
    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = model
    mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE = 'custom'
    if (path === 'cached') {
      mocks.getCachedModels.mockReturnValue([{ value: model, name: 'Same ID', pricing: null }])
    } else {
      mocks.fetchModels.mockResolvedValue([{ value: model, name: 'Same ID', pricing: null }])
    }

    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()

    expect(wrapper.get('.model-select').element.value).toBe('custom')
    expect(wrapper.get('[placeholder="trustedrouter_custom_model_placeholder"]').element.value).toBe(model)
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL).toBe(model)
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE).toBe('custom')
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_API_MODEL', model)
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_MODEL_SOURCE', 'catalog')
    wrapper.unmount()
  })

  it('keeps a dirty Custom draft selected when discovery returns the same ID', async () => {
    const model = 'vendor/custom-draft'
    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = model
    mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE = 'custom'
    mocks.settingsStore.isSettingDirty.mockReturnValue(true)
    const pending = deferred()
    mocks.fetchModels.mockReturnValue(pending.promise)
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    pending.resolve([{ value: model, name: 'Catalog Match', pricing: null }])
    await flushPromises()
    expect(wrapper.get('.model-select').element.value).toBe('custom')
    expect(wrapper.get('[placeholder="trustedrouter_custom_model_placeholder"]').element.value).toBe(model)
    expect(mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE).toBe('custom')
    wrapper.unmount()
  })

  it('uses external source-only changes to distinguish a catalog ID from Custom without writing', async () => {
    const model = 'vendor/listed-model'
    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = model
    mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE = 'catalog'
    mocks.fetchModels.mockResolvedValue([{ value: model, name: 'Listed Model', pricing: null }])
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    expect(wrapper.get('.model-select').element.value).toBe(model)

    mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE = 'custom'
    await nextTick()
    expect(wrapper.get('.model-select').element.value).toBe('custom')
    expect(wrapper.get('[placeholder="trustedrouter_custom_model_placeholder"]').element.value).toBe(model)

    mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE = 'catalog'
    await nextTick()
    expect(wrapper.get('.model-select').element.value).toBe(model)
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_API_MODEL', expect.anything())
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_MODEL_SOURCE', expect.anything())
    wrapper.unmount()
  })

  it.each(['model-first', 'source-first'])('keeps an externally selected catalog-listed ID Custom when source arrives %s', async (order) => {
    const model = 'vendor/listed-model'
    mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE = 'catalog'
    mocks.fetchModels.mockResolvedValue([{ value: model, name: 'Listed Model', pricing: null }])
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()

    if (order === 'model-first') {
      mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = model
      await nextTick()
      mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE = 'custom'
    } else {
      mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE = 'custom'
      await nextTick()
      mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = model
    }
    await nextTick()

    expect(wrapper.get('.model-select').element.value).toBe('custom')
    expect(wrapper.get('[placeholder="trustedrouter_custom_model_placeholder"]').element.value).toBe(model)
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_API_MODEL', expect.anything())
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_MODEL_SOURCE', expect.anything())
    wrapper.unmount()
  })

  it('does not promote a current external Custom model when deferred discovery later lists it', async () => {
    const model = 'vendor/external-custom'
    const pending = deferred()
    mocks.fetchModels.mockReturnValue(pending.promise)
    const wrapper = mount(TrustedRouterApiSettings)
    await flushPromises()
    mocks.settingsStore.settings.TRUSTEDROUTER_API_MODEL = model
    mocks.settingsStore.settings.TRUSTEDROUTER_MODEL_SOURCE = 'custom'
    await nextTick()
    pending.resolve([{ value: model, name: 'Catalog Match', pricing: null }])
    await flushPromises()

    expect(wrapper.get('.model-select').element.value).toBe('custom')
    expect(wrapper.get('[placeholder="trustedrouter_custom_model_placeholder"]').element.value).toBe(model)
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_API_MODEL', expect.anything())
    expect(mocks.settingsStore.updateSettingLocally).not.toHaveBeenCalledWith('TRUSTEDROUTER_MODEL_SOURCE', expect.anything())
    wrapper.unmount()
  })

  it('associates the main Model label with its native select and keeps selection working', async () => {
    mocks.fetchModels.mockResolvedValue([])
    const wrapper = mount(TrustedRouterApiSettings)
    const select = wrapper.get('#trustedrouter-model-select')
    const label = wrapper.get('label[for="trustedrouter-model-select"]')
    expect(label.element.control).toBe(select.element)
    await select.setValue('curated/model-two')
    expect(select.element.value).toBe('curated/model-two')
    const ids = wrapper.findAll('[id]').map(element => element.attributes('id'))
    expect(ids).toHaveLength(new Set(ids).size)
    wrapper.unmount()
  })
})
