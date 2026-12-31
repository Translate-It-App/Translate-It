<template>
  <div class="aiapi-network-settings">
    <h3>{{ t('aiapi_network_api_settings_title') || 'AI API (aiapi.network) Settings' }}</h3>
    <div class="setting-group vertical api-key-info">
      <p class="setting-description">
        {{ t('aiapi_network_api_key_info') || 'You can get your API key from the AI API dashboard.' }}
      </p>
      <a
        class="api-link"
        href="https://aiapi.network/keys"
        target="_blank"
        rel="noopener noreferrer"
      >
        {{ t('aiapi_network_api_key_link') || 'Get Your API Key' }}
      </a>
    </div>
    <ApiKeyInput
      id="AIAPI_NETWORK_API_KEY"
      v-model="aiapiNetworkApiKey"
      :label="t('custom_api_settings_api_key_label') || 'API Keys'"
      :placeholder="t('aiapi_network_api_key_placeholder') || 'Enter your API keys (one per line)'"
      :provider-id="ProviderRegistryIds.AIAPI_NETWORK"
      :testing="testingKeys"
      :test-result="testResult"
      @test="testKeys"
    />
    <div class="setting-group vertical">
      <label for="aiapi-network-model-select">{{ t('PROVIDER_MODEL_LABEL') || 'Model' }}</label>
      <BaseSelect
        id="aiapi-network-model-select"
        v-model="aiapiNetworkApiModel"
        :options="aiapiNetworkApiModelOptions"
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
        >{{ t('aiapi_network_model_not_listed') || 'Saved model was not listed by AI API.' }}</small>
      </div>
    </div>
    <div
      v-if="selectedModelOption === 'custom'"
      class="setting-group vertical"
    >
      <BaseInput
        v-model="aiapiNetworkCustomModel"
        :label="t('aiapi_network_custom_model_label') || 'Custom Model Name'"
        :placeholder="t('aiapi_network_custom_model_placeholder') || 'Enter custom model name (e.g., deepseek-v4.1-flash)'"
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
          v-if="!hasAiapiNetworkKey"
          class="model-discovery-status"
        >{{ t('aiapi_network_models_missing_key') || 'Add an API key to discover available models.' }}</small>
        <small
          v-else-if="modelDiscoveryLoading"
          class="model-discovery-status"
        >{{ t('aiapi_network_models_loading') || 'Loading model catalog…' }}</small>
        <small
          v-else-if="modelDiscoveryFailed"
          class="model-discovery-status"
        >{{ t('aiapi_network_models_discovery_failed') || 'Could not load AI API models.' }}</small>
        <small
          v-else-if="modelDiscoverySucceeded && discoveredModels.length === 0"
          class="model-discovery-status"
        >{{ t('aiapi_network_models_empty') || 'No models were returned by AI API.' }}</small>
      </div>
      <template v-if="modelDiscoverySucceeded && discoveredModels.length > 0">
        <ModelCatalogPicker
          v-model="catalogModelSelection"
          :models="discoveredModels"
        />
      </template>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, onBeforeUnmount, onMounted, watch } from 'vue'
import "./AiapiNetworkApiSettings.scss"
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
  fetchAiapiNetworkModels,
  getCachedAiapiNetworkModels,
} from '@/features/translation/providers/AiapiNetworkModelDiscovery.js'

const { t } = useI18n()
const { rtlSelectStyle } = useRTLSelect()

const settingsStore = useSettingsStore()

const aiapiNetworkApiKey = computed({
  get: () => settingsStore.settings?.AIAPI_NETWORK_API_KEY || '',
  set: (value) => settingsStore.updateSettingLocally('AIAPI_NETWORK_API_KEY', value)
})

const selectedModelOption = ref(CONFIG.AIAPI_NETWORK_API_MODEL)
const discoveredModels = ref([])
const modelDiscoveryLoading = ref(false)
const modelDiscoveryFailed = ref(false)
const modelDiscoverySucceeded = ref(false)
const customModelVisible = ref(false)
const hasAiapiNetworkKey = computed(() => ApiKeyManager.parseKeys(aiapiNetworkApiKey.value).length > 0)
let discoveryRequestId = 0
let discoveryTimer
let activeController
let selectionInteraction = 0
let lastObservedModel = settingsStore.settings?.AIAPI_NETWORK_API_MODEL || CONFIG.AIAPI_NETWORK_API_MODEL
let externalSelectionInteraction = -1
let externalSelectionModel
let localModelUpdate = false
// Custom was picked in the dropdown, so a later model list must not undo it.
let customChosen = false
const updateModelLocally = (value) => {
  localModelUpdate = true
  settingsStore.updateSettingLocally('AIAPI_NETWORK_API_MODEL', value)
  localModelUpdate = false
}

const aiapiNetworkApiModelOptions = computed(() => {
  const curated = (CONFIG.AIAPI_NETWORK_MODELS || []).filter(model => model.value !== 'custom')
  const options = curated.map(model => ({ value: model.value, label: model.name || model.value }))
  const savedModel = settingsStore.settings?.AIAPI_NETWORK_API_MODEL || CONFIG.AIAPI_NETWORK_API_MODEL
  const catalogModel = discoveredModels.value.find(model => model.value === savedModel)
  if (savedModel && savedModel !== 'custom' && !options.some(option => option.value === savedModel)) {
    options.push({
      value: savedModel,
      label: catalogModel ? catalogModel.name : `${savedModel} — ${t('aiapi_network_saved_model_label') || 'Saved model'}`,
      legacy: !catalogModel,
    })
  }
  const custom = (CONFIG.AIAPI_NETWORK_MODELS || []).find(model => model.value === 'custom')
  options.push({ value: 'custom', label: custom?.name || 'Custom Model' })
  return options
})

const savedModelNotAdvertised = computed(() => {
  const savedModel = settingsStore.settings?.AIAPI_NETWORK_API_MODEL || CONFIG.AIAPI_NETWORK_API_MODEL
  return modelDiscoverySucceeded.value
    && Boolean(savedModel)
    && savedModel !== 'custom'
    && !discoveredModels.value.some(model => model.value === savedModel)
})

// Persistent live region is only placed in flow while it carries a message.
const catalogStatusVisible = computed(() => !hasAiapiNetworkKey.value
  || modelDiscoveryLoading.value
  || modelDiscoveryFailed.value
  || (modelDiscoverySucceeded.value && discoveredModels.value.length === 0))

// Initialize selectedModelOption based on current stored value
const initializeModelSelection = () => {
  const currentModel = settingsStore.settings?.AIAPI_NETWORK_API_MODEL || CONFIG.AIAPI_NETWORK_API_MODEL;
  const isPredefined = (CONFIG.AIAPI_NETWORK_MODELS || []).some(option => option.value === currentModel && option.value !== 'custom');
  selectedModelOption.value = isPredefined ? currentModel : 'custom';
  customModelVisible.value = !isPredefined
}

watch(() => settingsStore.settings?.AIAPI_NETWORK_API_MODEL || CONFIG.AIAPI_NETWORK_API_MODEL, (model) => {
  if (model === lastObservedModel) return
  lastObservedModel = model
  if (localModelUpdate) return
  selectionInteraction++
  customChosen = false
  externalSelectionInteraction = selectionInteraction
  externalSelectionModel = model
  const isKnown = (CONFIG.AIAPI_NETWORK_MODELS || []).some(option => option.value === model && option.value !== 'custom')
    || discoveredModels.value.some(option => option.value === model)
  selectedModelOption.value = isKnown ? model : 'custom'
  customModelVisible.value = !isKnown
}, { flush: 'sync' })

const syncSavedSelection = (requestId, key, selectionAtStart) => {
  const savedModel = settingsStore.settings?.AIAPI_NETWORK_API_MODEL || CONFIG.AIAPI_NETWORK_API_MODEL
  const isCurrentExternalSelection = selectionAtStart !== selectionInteraction
    && externalSelectionInteraction === selectionInteraction
    && externalSelectionModel === savedModel
  if (requestId !== discoveryRequestId
    || key !== aiapiNetworkApiKey.value
    || customChosen
    || settingsStore.isSettingDirty('AIAPI_NETWORK_API_MODEL')
    || (selectionAtStart !== selectionInteraction && !isCurrentExternalSelection)
    || selectedModelOption.value !== 'custom') return
  const isPredefined = (CONFIG.AIAPI_NETWORK_MODELS || []).some(model => model.value === savedModel && model.value !== 'custom')
    || discoveredModels.value.some(model => model.value === savedModel)
  if (isPredefined) {
    selectedModelOption.value = savedModel
    customModelVisible.value = false
  }
}

const discoverModels = async (apiKey, selectionAtStart = selectionInteraction) => {
  const requestId = ++discoveryRequestId
  const key = typeof apiKey === 'string' ? apiKey : ''
  activeController?.abort()
  const controller = new AbortController()
  activeController = controller
  modelDiscoveryFailed.value = false
  const cached = getCachedAiapiNetworkModels(key)
  if (cached !== null) {
    discoveredModels.value = cached
    modelDiscoverySucceeded.value = true
    modelDiscoveryLoading.value = false
    syncSavedSelection(requestId, key, selectionAtStart)
    return
  }
  if (!ApiKeyManager.parseKeys(key).length) {
    modelDiscoveryLoading.value = false
    return
  }
  modelDiscoveryLoading.value = true
  try {
    const models = await fetchAiapiNetworkModels({ apiKey: key, signal: controller.signal })
    if (requestId !== discoveryRequestId || key !== aiapiNetworkApiKey.value) return
    discoveredModels.value = models
    modelDiscoverySucceeded.value = true
    modelDiscoveryFailed.value = false
    syncSavedSelection(requestId, key, selectionAtStart)
  } catch {
    if (requestId !== discoveryRequestId || key !== aiapiNetworkApiKey.value) return
    modelDiscoverySucceeded.value = false
    modelDiscoveryFailed.value = true
  } finally {
    if (requestId === discoveryRequestId && key === aiapiNetworkApiKey.value) modelDiscoveryLoading.value = false
  }
}

const catalogModelSelection = computed({
  get: () => {
    return settingsStore.settings?.AIAPI_NETWORK_API_MODEL || CONFIG.AIAPI_NETWORK_API_MODEL
  },
  set: (value) => {
    if (!value) return
    selectionInteraction++
    customChosen = false
    selectedModelOption.value = value
    customModelVisible.value = false
    updateModelLocally(value)
  }
})

watch(aiapiNetworkApiKey, (apiKey) => {
  clearTimeout(discoveryTimer)
  discoveryRequestId++
  activeController?.abort()
  activeController = null
  discoveredModels.value = []
  modelDiscoverySucceeded.value = false
  modelDiscoveryFailed.value = false
  modelDiscoveryLoading.value = false
  const requestId = ++discoveryRequestId
  const scheduledSelection = selectionInteraction
  discoveryTimer = setTimeout(() => {
    if (requestId === discoveryRequestId) discoverModels(apiKey, scheduledSelection)
  }, 400)
}, { flush: 'sync' })

let panelClosed = false
onBeforeUnmount(() => {
  panelClosed = true
  clearTimeout(discoveryTimer)
  discoveryRequestId++
  activeController?.abort()
  activeController = null
})

const aiapiNetworkApiModel = computed({
  get: () => selectedModelOption.value,
  set: (value) => {
    selectionInteraction++
    customChosen = value === 'custom'
    const wasCustom = selectedModelOption.value === 'custom'
    customModelVisible.value = value === 'custom' && wasCustom ? customModelVisible.value : false
    selectedModelOption.value = value;
    if (value !== 'custom') {
      updateModelLocally(value)
    }
    // If 'custom' is selected, wait for user input in custom field
  }
})

const aiapiNetworkCustomModel = computed({
  get: () => selectedModelOption.value === 'custom' && customModelVisible.value
    ? settingsStore.settings?.AIAPI_NETWORK_API_MODEL || CONFIG.AIAPI_NETWORK_API_MODEL
    : '',
  set: (value) => {
    selectionInteraction++
    customModelVisible.value = true
    updateModelLocally(value)
  }
})

// Test keys functionality
const testingKeys = ref(false)
const testResult = ref(null)

const testKeys = async (providerId) => {
  const testedKeys = aiapiNetworkApiKey.value
  if (!testedKeys.trim()) return

  testingKeys.value = true
  testResult.value = null

  try {
    // Test keys directly from textbox value, passing current Model context
    const result = await ApiKeyManager.testKeysDirect(
      testedKeys,
      providerId,
      {
        apiModel: aiapiNetworkApiModel.value === 'custom' ? aiapiNetworkCustomModel.value : aiapiNetworkApiModel.value
      }
    )

    // The keys were edited or the panel was closed during the test, so the result no longer applies
    if (panelClosed || testedKeys !== aiapiNetworkApiKey.value) return

    // Store messageKey and params for reactive translation in ApiKeyInput
    testResult.value = {
      allInvalid: result.allInvalid,
      messageKey: result.messageKey,
      params: result.params,
      reorderedString: result.reorderedString
    }

    // Update the local value with the reordered keys
    if (!result.allInvalid && result.reorderedString) {
      settingsStore.updateSettingLocally('AIAPI_NETWORK_API_KEY', result.reorderedString)
    }
  } catch (error) {
    if (testedKeys !== aiapiNetworkApiKey.value) return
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
  discoverModels(aiapiNetworkApiKey.value)
})
</script>
