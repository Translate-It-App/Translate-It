<template>
  <div class="trustedrouter-settings">
    <h3>{{ t('trustedrouter_api_settings_title') || 'TrustedRouter API Settings' }}</h3>
    <div class="setting-group vertical api-key-info">
      <p class="setting-description">
        {{ t('trustedrouter_api_key_info') || 'Get your TrustedRouter API key from' }}
      </p>
      <a
        class="api-link"
        href="https://trustedrouter.com/console/api-keys"
        target="_blank"
        rel="noopener noreferrer"
      >
        {{ t('trustedrouter_api_key_link') || 'Get TrustedRouter API Key' }}
      </a>
    </div>
    <ApiKeyInput
      id="TRUSTEDROUTER_API_KEY"
      v-model="trustedrouterApiKey"
      :label="t('custom_api_settings_api_key_label') || 'API Keys'"
      :placeholder="t('trustedrouter_api_key_placeholder') || 'Enter your API keys (one per line)'"
      :provider-id="ProviderRegistryIds.TRUSTEDROUTER"
      :testing="testingKeys"
      :test-result="testResult"
      @test="testKeys"
    />
    <div class="setting-group vertical">
      <label for="trustedrouter-model-select">{{ t('PROVIDER_MODEL_LABEL') || 'Model' }}</label>
      <BaseSelect
        id="trustedrouter-model-select"
        v-model="trustedrouterApiModel"
        :options="trustedrouterApiModelOptions"
        class="model-select"
        :style="rtlSelectStyle"
      />
      <div
        class="model-discovery-status-live"
        :class="{ 'ti-sr-only': !savedModelNotAdvertised }"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <small
          v-if="savedModelNotAdvertised"
          class="model-discovery-status"
        >{{ t('trustedrouter_model_not_listed') || 'Saved model was not listed by TrustedRouter.' }}</small>
      </div>
    </div>
    <div
      v-if="selectedModelOption === 'custom'"
      class="setting-group vertical"
    >
      <BaseInput
        v-model="trustedrouterCustomModel"
        :label="t('trustedrouter_custom_model_label') || 'Custom Model Name'"
        :placeholder="t('trustedrouter_custom_model_placeholder') || 'Enter custom model name (e.g., provider/model-name)'"
        dir="ltr"
      />
    </div>
    <div class="setting-group vertical">
      <div
        class="model-discovery-status-live"
        :class="{ 'ti-sr-only': !catalogStatusVisible }"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        <small
          v-if="modelDiscoveryLoading"
          class="model-discovery-status"
        >{{ t('trustedrouter_models_loading') || 'Loading model catalog…' }}</small>
        <small
          v-else-if="modelDiscoveryFailed"
          class="model-discovery-status"
        >{{ t('trustedrouter_models_discovery_failed') || 'Could not load TrustedRouter models.' }}</small>
        <small
          v-else-if="modelDiscoverySucceeded && discoveredModels.length === 0"
          class="model-discovery-status"
        >{{ t('trustedrouter_models_empty') || 'No models were returned by TrustedRouter.' }}</small>
      </div>
      <template v-if="modelDiscoverySucceeded && discoveredModels.length > 0">
        <ModelCatalogPicker
          v-model="catalogModelSelection"
          :models="discoveredModels"
          show-pricing
        />
      </template>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, onBeforeUnmount, onMounted, watch } from 'vue'
import "./TrustedRouterApiSettings.scss"
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '@/features/settings/stores/settings.js'
import { CONFIG } from '@/shared/config/config.js'
import BaseInput from '@/components/base/BaseInput.vue'
import BaseSelect from '@/components/base/BaseSelect.vue'
import ModelCatalogPicker from '@/components/feature/api-settings/ModelCatalogPicker.vue'
import ApiKeyInput from './ApiKeyInput.vue'
import { useRTLSelect } from '@/composables/ui/useRTLSelect.js'
import { ApiKeyManager } from '@/features/translation/providers/ApiKeyManager.js'
import { ProviderRegistryIds } from '@/features/translation/providers/ProviderConstants.js'
import { presentProviderSettingsError } from '@/features/settings/presentation/ProviderSettingsErrorPresenter.js'
import {
  fetchTrustedRouterModels,
  getCachedTrustedRouterModels,
} from '@/features/translation/providers/TrustedRouterModelDiscovery.js'

const { t } = useI18n()
const { rtlSelectStyle } = useRTLSelect()

const settingsStore = useSettingsStore()

const trustedrouterApiKey = computed({
  get: () => settingsStore.settings?.TRUSTEDROUTER_API_KEY || '',
  set: (value) => settingsStore.updateSettingLocally('TRUSTEDROUTER_API_KEY', value)
})

const selectedModelOption = ref(CONFIG.TRUSTEDROUTER_API_MODEL)
const discoveredModels = ref([])
const modelDiscoveryLoading = ref(false)
const modelDiscoveryFailed = ref(false)
const modelDiscoverySucceeded = ref(false)
const customModelVisible = ref(false)
let discoveryRequestId = 0
let activeController
let selectionInteraction = 0
let lastObservedModel = settingsStore.settings?.TRUSTEDROUTER_API_MODEL || CONFIG.TRUSTEDROUTER_API_MODEL
let lastObservedModelSource = settingsStore.settings?.TRUSTEDROUTER_MODEL_SOURCE || CONFIG.TRUSTEDROUTER_MODEL_SOURCE
let externalSelectionInteraction = -1
let externalSelectionModel
let externalSelectionSource
let localModelUpdate = false
const updateModelLocally = (value) => {
  localModelUpdate = true
  settingsStore.updateSettingLocally('TRUSTEDROUTER_API_MODEL', value)
  localModelUpdate = false
}
const updateModelSourceLocally = (value) => {
  localModelUpdate = true
  settingsStore.updateSettingLocally('TRUSTEDROUTER_MODEL_SOURCE', value)
  localModelUpdate = false
}

const trustedrouterApiModelOptions = computed(() => {
  const curated = (CONFIG.TRUSTEDROUTER_MODELS || []).filter(model => model.value !== 'custom')
  const options = curated.map(model => ({ value: model.value, label: model.name || model.value }))
  const savedModel = settingsStore.settings?.TRUSTEDROUTER_API_MODEL || CONFIG.TRUSTEDROUTER_API_MODEL
  const catalogModel = discoveredModels.value.find(model => model.value === savedModel)
  if (savedModel && savedModel !== 'custom' && !options.some(option => option.value === savedModel)) {
    const label = catalogModel
      ? catalogModel.name
      : `${savedModel} — ${t('trustedrouter_saved_model_label') || 'Saved model'}`
    options.push({ value: savedModel, label, legacy: !catalogModel })
  }
  const custom = (CONFIG.TRUSTEDROUTER_MODELS || []).find(model => model.value === 'custom')
  options.push({ value: 'custom', label: custom?.name || 'Custom Model' })
  return options
})

const savedModelNotAdvertised = computed(() => {
  const savedModel = settingsStore.settings?.TRUSTEDROUTER_API_MODEL || CONFIG.TRUSTEDROUTER_API_MODEL
  return modelDiscoverySucceeded.value
    && Boolean(savedModel)
    && savedModel !== 'custom'
    && !discoveredModels.value.some(model => model.value === savedModel)
})

// Persistent live region is only placed in flow while it carries a message.
const catalogStatusVisible = computed(() => modelDiscoveryLoading.value
  || modelDiscoveryFailed.value
  || (modelDiscoverySucceeded.value && discoveredModels.value.length === 0))

// Initialize selectedModelOption based on current stored value
const initializeModelSelection = () => {
  const currentModel = settingsStore.settings?.TRUSTEDROUTER_API_MODEL || CONFIG.TRUSTEDROUTER_API_MODEL;
  const isPredefined = (settingsStore.settings?.TRUSTEDROUTER_MODEL_SOURCE || CONFIG.TRUSTEDROUTER_MODEL_SOURCE) !== 'custom'
    && (CONFIG.TRUSTEDROUTER_MODELS || []).some(option => option.value === currentModel && option.value !== 'custom');
  selectedModelOption.value = isPredefined ? currentModel : 'custom';
  customModelVisible.value = !isPredefined
}

watch(() => [
  settingsStore.settings?.TRUSTEDROUTER_API_MODEL || CONFIG.TRUSTEDROUTER_API_MODEL,
  settingsStore.settings?.TRUSTEDROUTER_MODEL_SOURCE || CONFIG.TRUSTEDROUTER_MODEL_SOURCE,
], ([model, source]) => {
  if (model === lastObservedModel && source === lastObservedModelSource) return
  lastObservedModel = model
  lastObservedModelSource = source
  if (localModelUpdate) return
  selectionInteraction++
  externalSelectionInteraction = selectionInteraction
  externalSelectionModel = model
  externalSelectionSource = source
  const isKnown = (CONFIG.TRUSTEDROUTER_MODELS || []).some(option => option.value === model && option.value !== 'custom')
    || discoveredModels.value.some(option => option.value === model)
  const isCustom = source === 'custom' || !isKnown
  selectedModelOption.value = isCustom ? 'custom' : model
  customModelVisible.value = isCustom
}, { flush: 'sync' })

// The catalog is public, so discovery does not depend on the API key.
const discoverModels = async () => {
  const requestId = ++discoveryRequestId
  const selectionAtStart = selectionInteraction
  activeController?.abort()
  const controller = new AbortController()
  activeController = controller
  modelDiscoveryFailed.value = false
  const cached = getCachedTrustedRouterModels()
  if (cached !== null) {
    discoveredModels.value = cached
    modelDiscoverySucceeded.value = true
    modelDiscoveryLoading.value = false
    syncSavedSelection(requestId, selectionAtStart)
    return
  }
  modelDiscoveryLoading.value = true
  try {
    const models = await fetchTrustedRouterModels({ signal: controller.signal })
    if (requestId !== discoveryRequestId) return
    discoveredModels.value = models
    modelDiscoverySucceeded.value = true
    modelDiscoveryFailed.value = false
    syncSavedSelection(requestId, selectionAtStart)
  } catch {
    if (requestId !== discoveryRequestId) return
    modelDiscoverySucceeded.value = false
    modelDiscoveryFailed.value = true
  } finally {
    if (requestId === discoveryRequestId) modelDiscoveryLoading.value = false
  }
}

const syncSavedSelection = (requestId, selectionAtStart) => {
  const savedModel = settingsStore.settings?.TRUSTEDROUTER_API_MODEL || CONFIG.TRUSTEDROUTER_API_MODEL
  const isCurrentExternalSelection = selectionAtStart !== selectionInteraction
    && externalSelectionInteraction === selectionInteraction
    && externalSelectionModel === savedModel
    && externalSelectionSource !== 'custom'
  if (requestId !== discoveryRequestId
    || settingsStore.isSettingDirty('TRUSTEDROUTER_API_MODEL')
    || (selectionAtStart !== selectionInteraction && !isCurrentExternalSelection)
    || (settingsStore.settings?.TRUSTEDROUTER_MODEL_SOURCE || CONFIG.TRUSTEDROUTER_MODEL_SOURCE) === 'custom'
    || selectedModelOption.value !== 'custom') return
  const isKnown = (CONFIG.TRUSTEDROUTER_MODELS || []).some(model => model.value === savedModel && model.value !== 'custom')
    || discoveredModels.value.some(model => model.value === savedModel)
  if (isKnown) {
    selectedModelOption.value = savedModel
    customModelVisible.value = false
  }
}

const catalogModelSelection = computed({
  get: () => {
    return settingsStore.settings?.TRUSTEDROUTER_API_MODEL || CONFIG.TRUSTEDROUTER_API_MODEL
  },
  set: (value) => {
    if (!value) return
    selectionInteraction++
    selectedModelOption.value = value
    customModelVisible.value = false
    updateModelLocally(value)
    updateModelSourceLocally('catalog')
  }
})

onBeforeUnmount(() => {
  discoveryRequestId++
  activeController?.abort()
  activeController = null
})

const trustedrouterApiModel = computed({
  get: () => selectedModelOption.value,
  set: (value) => {
    selectionInteraction++
    if (value !== 'custom') customModelVisible.value = false
    else customModelVisible.value = true
    // Capture before either setting is modified: the write-through store would
    // otherwise make the "previous" model indistinguishable from the new value.
    const previousModel = settingsStore.settings?.TRUSTEDROUTER_API_MODEL || CONFIG.TRUSTEDROUTER_API_MODEL
    const previousSource = settingsStore.settings?.TRUSTEDROUTER_MODEL_SOURCE || CONFIG.TRUSTEDROUTER_MODEL_SOURCE
    selectedModelOption.value = value;
    if (value !== 'custom') {
      updateModelLocally(value)
    }
    const isCurated = (CONFIG.TRUSTEDROUTER_MODELS || []).some(model => model.value === value && model.value !== 'custom')
    const isCatalog = discoveredModels.value.some(model => model.value === value)
    // Reselecting the already-saved model must not demote explicit catalog/custom
    // provenance when discovery is unavailable; genuinely new IDs still resolve below.
    const isReselectedSaved = value !== 'custom' && value === previousModel
      && (previousSource === 'catalog' || previousSource === 'custom')
    updateModelSourceLocally(value === 'custom' ? 'custom' : isCurated ? 'curated' : isCatalog ? 'catalog' : isReselectedSaved ? previousSource : 'legacy')
    // If 'custom' is selected, wait for user input in custom field
  }
})

const trustedrouterCustomModel = computed({
  get: () => selectedModelOption.value === 'custom' && customModelVisible.value
    ? settingsStore.settings?.TRUSTEDROUTER_API_MODEL || CONFIG.TRUSTEDROUTER_API_MODEL
    : '',
  set: (value) => {
    selectionInteraction++
    customModelVisible.value = true
    updateModelLocally(value)
    updateModelSourceLocally('custom')
  }
})

// Test keys functionality
const testingKeys = ref(false)
const testResult = ref(null)

const testKeys = async (providerId) => {
  if (!trustedrouterApiKey.value.trim()) return

  testingKeys.value = true
  testResult.value = null
  const testedKeys = trustedrouterApiKey.value

  try {
    // Test keys directly from textbox value, passing current Model context
    const result = await ApiKeyManager.testKeysDirect(
      testedKeys,
      providerId,
      {
        apiModel: trustedrouterApiModel.value === 'custom' ? trustedrouterCustomModel.value : trustedrouterApiModel.value
      }
    )

    // Store messageKey and params for reactive translation in ApiKeyInput
    testResult.value = {
      allInvalid: result.allInvalid,
      messageKey: result.messageKey,
      params: result.params,
      reorderedString: result.reorderedString
    }

    // Update the local value with the reordered keys, unless the user edited them meanwhile
    if (!result.allInvalid && result.reorderedString && trustedrouterApiKey.value === testedKeys) {
      settingsStore.updateSettingLocally('TRUSTEDROUTER_API_KEY', result.reorderedString)
    }
  } catch (error) {
    testResult.value = {
      allInvalid: true,
      ...presentProviderSettingsError(error)
    }
  } finally {
    testingKeys.value = false
  }
}

// Initialize model selection on mount
onMounted(() => {
  initializeModelSelection()
  discoverModels()
})
</script>
