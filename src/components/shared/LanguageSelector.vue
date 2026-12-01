<template>
  <div
    ref="languageControlsRef"
    class="ti-language-controls"
    :class="{
      'ti-language-controls--vertical': isVerticalLayout && isSidepanelContext,
      'ti-language-controls--dark': dark,
      'ti-compact-mode': compact,
      'ti-floating-window-mode': floatingWindow,
    }"
  >
    <!-- Regular Language Selection -->
    <template v-if="!isAutoLanguageProvider">
      <!-- Source + swap are hidden in target-only mode (e.g. live dubbing) -->
      <template v-if="!targetOnly">
        <!-- Source Language Dropdown -->
        <div
          class="ti-language-control-group ti-language-control-group--source"
          :class="{
            'ti-language-control-group--with-default-action':
              showDefaultActions,
          }"
        >
          <label
            v-if="showLabels"
            class="ti-language-control-label"
            :for="sourceSelectId"
          >{{ t("source_language_label") || "Source Language" }}</label>
          <div class="ti-language-control-shell">
            <select
              :id="sourceSelectId"
              v-model="sourceLanguage"
              class="ti-language-select"
              :aria-label="
                floatingWindow ? (t('source_language_label') || 'Source Language') : undefined
              "
              :title="sourceTitle"
              :disabled="disabled"
              @click="handleDropdownClick"
            >
              <option
                v-if="!sourceLanguage"
                value=""
                disabled
              >
                {{ t("select_language_placeholder") || "Select Language" }}
              </option>
              <option
                v-if="hasAutoDetect && allowAuto"
                value="auto"
              >
                {{ autoDetectLabel }}
              </option>
              <option
                v-else-if="validateSelectedPair && sourceLanguage === 'auto'"
                value="auto"
              >
                {{ autoDetectLabel }} ({{ t('language_unsupported_label', 'Unsupported') }})
              </option>
              <option
                v-for="language in availableLanguages"
                :key="language.code"
                :value="language.code"
              >
                {{ language.name }}{{ language.isBeta ? ` (${t('deepl_beta_label')})` : '' }}{{ language.invalidReason ? ` (${t(language.invalidReason === 'unverified' ? 'language_unverified_label' : 'language_unsupported_label', language.invalidReason === 'unverified' ? 'Unverified' : 'Unsupported')})` : '' }}
              </option>
            </select>
            <button
              v-if="showDefaultActions"
              type="button"
              class="ti-default-action-button"
              :class="{ 'is-active': sourceIsSavedDefault }"
              :title="sourceDefaultTitle || 'Set source as default'"
              :aria-label="sourceDefaultTitle || 'Set source as default'"
              :disabled="disabled || !defaultActionsEnabled"
              @click="emit('set-default-source')"
            >
              <span
                aria-hidden="true"
                class="ti-default-action-icon"
                >{{ sourceIsSavedDefault ? "★" : "☆" }}</span
              >
            </button>
          </div>
        </div>

        <button
          type="button"
          class="ti-swap-button ti-swap-button--mirrored"
          :title="swapTitle"
          :disabled="disabled || !isSwapPossible"
          :class="{ 'ti-swap-button--disabled': !isSwapPossible }"
          @click="handleSwapLanguages"
        >
          <img
            :src="swapIcon"
            :alt="swapAlt"
          />
        </button>
      </template>

      <!-- Target Language Dropdown -->
        <div
        class="ti-language-control-group ti-language-control-group--target"
        :class="{
          'ti-language-control-group--with-default-action': showDefaultActions,
        }"
        >
          <label
            v-if="showLabels"
            class="ti-language-control-label"
            :for="resolvedTargetSelectId"
          >{{ t("target_language_label") || "Target Language" }}</label>
          <div class="ti-language-control-shell">
            <select
              :id="resolvedTargetSelectId"
            v-model="targetLanguage"
              class="ti-language-select"
              :aria-label="
                floatingWindow ? (t('target_language_label') || 'Target Language') : undefined
              "
            :title="targetTitle"
            :disabled="disabled"
            @click="handleDropdownClick"
          >
            <option
              v-for="language in targetLanguages"
              :key="language.code"
              :value="language.code"
            >
              {{ language.name }}{{ language.isBeta ? ` (${t('deepl_beta_label')})` : '' }}{{ language.invalidReason ? ` (${t(language.invalidReason === 'unverified' ? 'language_unverified_label' : 'language_unsupported_label', language.invalidReason === 'unverified' ? 'Unverified' : 'Unsupported')})` : '' }}
            </option>
          </select>
          <button
            v-if="showDefaultActions"
            type="button"
            class="ti-default-action-button"
            :class="{ 'is-active': targetIsSavedDefault }"
            :title="targetDefaultTitle || 'Set target as default'"
            :aria-label="targetDefaultTitle || 'Set target as default'"
            :disabled="disabled || !defaultActionsEnabled"
            @click="emit('set-default-target')"
          >
            <span
              aria-hidden="true"
              class="ti-default-action-icon"
              >{{ targetIsSavedDefault ? "★" : "☆" }}</span
            >
          </button>
        </div>
      </div>
    </template>

    <!-- Smart Language Indicator (e.g. for Vajehyab) -->
    <div
      v-else
      class="ti-smart-language-badge"
      :title="autoLanguageTitle"
    >
      <template v-if="vajehyabSearchUrl">
        <a
          :href="vajehyabSearchUrl"
          target="_blank"
          class="ti-smart-link"
          @click.stop
        >
          {{ autoLanguageLabel }}
          <span class="ti-external-icon">↗</span>
        </a>
      </template>
      <span
        v-else
        class="ti-smart-text"
        >{{ autoLanguageLabel }}</span
      >
    </div>
    <span
      v-if="deepLLanguageStatus"
      class="ti-language-status"
      role="status"
      aria-live="polite"
    >{{ t(deepLLanguageStatus) }}</span>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, useId, watch } from "vue";
import { useLanguages } from "@/composables/shared/useLanguages.js";
import { useErrorHandler } from "@/composables/shared/useErrorHandler.js";
import { useUnifiedI18n } from "@/composables/shared/useUnifiedI18n.js";
import { useSelectElementTranslation } from "@/features/translation/composables/useTranslationModes.js";
import browser from "webextension-polyfill";
import { getScopedLogger } from "@/shared/logging/logger.js";
import { LOG_COMPONENTS } from "@/shared/logging/logConstants.js";
import { CONFIG } from "@/shared/config/config.js";
import { AUTO_DETECT_VALUE } from "../../shared/config/constants";
import { utilsFactory } from "@/utils/UtilsFactory.js";
import {
  PROVIDER_SUPPORTED_LANGUAGES,
  PROVIDER_LANGUAGE_PAIRS,
  getProviderLanguageCode,
  getCanonicalCode,
} from "@/shared/config/languageConstants.js";
import { findProviderById } from "@/features/translation/providers/ProviderManifest.js";
import { useSettingsStore } from "@/features/settings/stores/settings.js";
import { DEEPL_LANGUAGE_CATALOG_TTL_MS, getDeepLEligibleKeys, getDeepLLanguageIdentity, matchDeepLLanguage, normalizeDeepLLanguageTag, resolveDeepLLanguageTag } from "@/features/translation/providers/DeepLLanguageDiscovery.js";

// Import adjacent SCSS
import "./LanguageSelector.scss";

const logger = getScopedLogger(LOG_COMPONENTS.UI, "LanguageSelector");

// Props (must be defined first before using props.*)
const props = defineProps({
  sourceLanguage: {
    type: String,
    default: AUTO_DETECT_VALUE,
  },
  targetLanguage: {
    type: String,
    default: "en",
  },
  provider: {
    type: String,
    default: "",
  },
  disabled: {
    type: Boolean,
    default: false,
  },
  compact: {
    type: Boolean,
    default: false,
  },
  floatingWindow: {
    type: Boolean,
    default: false,
  },
  showDefaultActions: {
    type: Boolean,
    default: false,
  },
  defaultActionsEnabled: {
    type: Boolean,
    default: true,
  },
  sourceIsSavedDefault: {
    type: Boolean,
    default: false,
  },
  targetIsSavedDefault: {
    type: Boolean,
    default: false,
  },
  // i18n labels
  autoDetectLabel: {
    type: String,
    default: AUTO_DETECT_VALUE,
  },
  sourceTitle: {
    type: String,
    default: "Source Language",
  },
  targetTitle: {
    type: String,
    default: "Target Language",
  },
  swapTitle: {
    type: String,
    default: "Swap Languages",
  },
  swapAlt: {
    type: String,
    default: "Swap",
  },
  sourceDefaultTitle: {
    type: String,
    default: "",
  },
  targetDefaultTitle: {
    type: String,
    default: "",
  },
  autoLanguageLabel: {
    type: String,
    default: "واژه‌یاب",
  },
  autoLanguageTitle: {
    type: String,
    default: "This provider handles language detection automatically",
  },
  lastKeyword: {
    type: String,
    default: "",
  },
  allowAuto: {
    type: Boolean,
    default: true,
  },
  dark: {
    type: Boolean,
    default: false,
  },
  // Enable select element mode integration (deactivates select mode on dropdown click)
  // Should be disabled for standalone pages like Subtitle that don't have element selection
  enableSelectElementIntegration: {
    type: Boolean,
    default: true,
  },
  // Target-only mode: hides the source dropdown, swap button and source
  // default action (e.g. live dubbing needs only a target language)
  targetOnly: {
    type: Boolean,
    default: false,
  },
  targetSelectId: {
    type: String,
    default: "",
  },
  showLabels: {
    type: Boolean,
    default: false,
  },
  validateSelectedPair: {
    type: Boolean,
    default: false,
  },
});

// Emits
const emit = defineEmits([
  "update:sourceLanguage",
  "update:targetLanguage",
  "swap-languages",
  "set-default-source",
  "set-default-target",
  "pair-validity-change",
]);

// Composables
const { t } = useUnifiedI18n();
const languages = useLanguages();
const settingsStore = useSettingsStore();
const { handleError } = useErrorHandler();

// Conditionally initialize select element integration only when enabled
// This prevents GET_SELECT_ELEMENT_STATE messages from being sent on pages
// like Subtitle that don't have element selection capability
const selectElementIntegration = props.enableSelectElementIntegration
  ? useSelectElementTranslation()
  : { isSelectModeActive: { value: false }, deactivateSelectMode: () => {} };

const { isSelectModeActive, deactivateSelectMode } = selectElementIntegration;

// Computed
const sourceLanguage = computed({
  get: () => props.sourceLanguage,
  set: (value) => emit("update:sourceLanguage", value),
});
const controlId = useId();
const sourceSelectId = props.showLabels ? `${controlId}-source` : undefined;
const resolvedTargetSelectId = computed(() => props.targetSelectId || (props.showLabels ? `${controlId}-target` : undefined));

const targetLanguage = computed({
  get: () => props.targetLanguage,
  set: (value) => emit("update:targetLanguage", value),
});

const providerInfo = computed(() => findProviderById(props.provider));
const isDeepLProvider = computed(() => props.provider?.toLowerCase().includes('deepl'));
const providerLanguageProfile = computed(() => {
  const originalKey = props.provider?.toLowerCase() || '';
  let providerKey = originalKey;
  let mappingKey = 'GOOGLE';
  if (providerKey.includes('google')) {
    providerKey = 'google';
  } else if (providerKey.includes('lingva')) {
    providerKey = 'google';
    mappingKey = 'LINGVA';
  } else if (providerKey.includes('bing') || providerKey.includes('edge')) {
    providerKey = 'bing';
    mappingKey = 'BING';
  } else if (providerKey.includes('yandex')) {
    providerKey = 'yandex';
    mappingKey = 'YANDEX';
  } else if (providerKey.includes('browser')) {
    providerKey = 'browserapi';
    mappingKey = 'BROWSER';
  }
  return {
    mappingKey,
    supportedCodes: PROVIDER_SUPPORTED_LANGUAGES[providerKey],
  };
});

const supportsStaticProviderLanguage = (code, { supportedCodes, mappingKey }) => {
  const wireCode = getProviderLanguageCode(code, mappingKey);
  const normalizedCode = code.toLowerCase();
  const normalizedWireCode = wireCode.toLowerCase();
  // Bing uses Cyrillic for unspecified Serbian and Filipino for Tagalog.
  const bingEquivalent = mappingKey === 'BING'
    && ((normalizedCode === 'sr' && normalizedWireCode === 'sr-cyrl')
      || (normalizedCode === 'tl' && normalizedWireCode === 'fil'));
  return (bingEquivalent || getCanonicalCode(code) === getCanonicalCode(wireCode))
    && supportedCodes.some(supported => {
      const normalized = supported.toLowerCase();
      return normalized === normalizedCode || normalized === normalizedWireCode;
    });
};

// Reactive TTL clock so freshness degrades as the snapshot ages even without
// a store change; the expiry tick also requests fresh capabilities so the
// swap state can recover without trusting stale results.
const catalogClock = ref(Date.now());
let catalogExpiryTimer = null;

const isDeepLLanguageCatalogFresh = () => {
  if (!props.provider?.toLowerCase().includes('deepl')) return false;
  const capabilities = settingsStore.deepLLanguageCapabilities;
  // Accept a fresh snapshot from any currently eligible key: capability
  // discovery fails over to the first succeeding key, matching settings.js.
  let eligibleIdentities;
  try {
    eligibleIdentities = new Set(getDeepLEligibleKeys(settingsStore.settings?.DEEPL_API_KEY || '', settingsStore.settings?.DEEPL_API_TIER)
      .map(key => getDeepLLanguageIdentity(key, settingsStore.settings?.DEEPL_API_TIER)));
  } catch { return false; }
  // max(reactive clock, Date.now()) keeps the clock as a TTL-expiry dependency
  // while a freshly fetched snapshot (never older than now) reads age 0.
  const age = capabilities?.fetchedAt == null ? Infinity : Math.max(catalogClock.value, Date.now()) - capabilities.fetchedAt;
  return capabilities?.status === 'ready' && eligibleIdentities.has(capabilities.identity) && age >= 0 && age < DEEPL_LANGUAGE_CATALOG_TTL_MS;
};
const hasFreshDeepLCatalog = computed(isDeepLLanguageCatalogFresh);
const deepLLanguageStatus = computed(() => {
  if (!props.provider?.toLowerCase().includes('deepl') || hasFreshDeepLCatalog.value) return '';
  return settingsStore.deepLLanguageCapabilities?.status === 'loading'
    ? 'deepl_languages_loading'
    : 'deepl_languages_unavailable';
});
const requestDeepLLanguageCatalog = () => {
  if (!props.provider?.toLowerCase().includes('deepl') || !settingsStore.refreshDeepLLanguageCapabilities) return;
  try {
    getDeepLLanguageIdentity(settingsStore.settings?.DEEPL_API_KEY || '', settingsStore.settings?.DEEPL_API_TIER);
    const refreshed = settingsStore.refreshDeepLLanguageCapabilities({ forProvider: props.provider });
    refreshed?.catch?.(() => { /* a failed refresh leaves the store state untouched */ });
  } catch { /* no request without a configured, tier-eligible key */ }
};
const scheduleDeepLCatalogExpiryCheck = () => {
  if (catalogExpiryTimer) { clearTimeout(catalogExpiryTimer); catalogExpiryTimer = null; }
  const capabilities = settingsStore.deepLLanguageCapabilities;
  const age = capabilities?.fetchedAt == null ? Infinity : Date.now() - capabilities.fetchedAt;
  if (capabilities?.status !== 'ready' || age < 0 || age >= DEEPL_LANGUAGE_CATALOG_TTL_MS) return;
  // Fires exactly when age reaches TTL: the store rule treats age >= TTL as
  // expired, so no window exists where the button renders enabled while the
  // handler would reject.
  catalogExpiryTimer = setTimeout(() => {
    catalogExpiryTimer = null;
    catalogClock.value = Date.now();
    requestDeepLLanguageCatalog();
  }, DEEPL_LANGUAGE_CATALOG_TTL_MS - age);
};

watch(() => [
  props.provider,
  settingsStore.settings?.DEEPL_API_KEY,
  settingsStore.settings?.DEEPL_API_TIER,
  settingsStore.settings?.PROXY_ENABLED,
  settingsStore.settings?.PROXY_TYPE,
  settingsStore.settings?.PROXY_HOST,
  settingsStore.settings?.PROXY_PORT,
  settingsStore.settings?.PROXY_USERNAME,
  settingsStore.settings?.PROXY_PASSWORD,
], requestDeepLLanguageCatalog, { immediate: true });
watch(() => settingsStore.deepLLanguageCapabilities, scheduleDeepLCatalogExpiryCheck, { deep: true });
onMounted(scheduleDeepLCatalogExpiryCheck);
onUnmounted(() => {
  if (catalogExpiryTimer) {
    clearTimeout(catalogExpiryTimer);
    catalogExpiryTimer = null;
  }
});
const hasAutoDetect = computed(() =>
  providerInfo.value?.features?.includes("autoDetect"),
);
const isAutoLanguageProvider = computed(() =>
  providerInfo.value?.features?.includes("autoLanguage"),
);

const isVajehyab = computed(() => props.provider?.toLowerCase() === "vajehyab");
const vajehyabSearchUrl = computed(() => {
  if (!isVajehyab.value || !props.lastKeyword) return "";
  return `https://vajehyab.com/?q=${encodeURIComponent(props.lastKeyword)}`;
});

/**
 * Canonical Translate It name for an exact normalized code match (pt vs
 * pt-BR stay distinct). DeepL-specific codes without a match return ''.
 */
const canonicalNameFor = (code) => {
  const normalized = normalizeDeepLLanguageTag(code);
  if (!normalized) return "";
  return languages.allLanguages.value?.find(language => normalizeDeepLLanguageTag(language.code) === normalized)?.name || "";
};

/**
 * Display name for a DeepL catalog entry: the canonical name on an exact
 * code match, otherwise the official DeepL name, otherwise the code itself.
 */
const deepLDisplayNameFor = (catalogEntry, code) => (
  (catalogEntry && canonicalNameFor(catalogEntry.lang))
  || catalogEntry?.name
  || canonicalNameFor(code)
  || code
);

/**
 * DeepL dropdown order, mirroring other providers: entries exactly matching
 * a canonical code first in allLanguages order, then DeepL-only
 * languages/variants in relative API order. Sorts the freshly mapped option
 * copies; never mutates the catalog or cached data.
 */
const orderDeepLLanguages = (entries) => {
  const order = new Map((languages.allLanguages.value || []).map((language, index) => [normalizeDeepLLanguageTag(language.code), index]));
  const canonical = [];
  const deepLOnly = [];
  for (const entry of entries) {
    const normalized = normalizeDeepLLanguageTag(entry.code);
    if (normalized && order.has(normalized)) canonical.push(entry);
    else deepLOnly.push(entry);
  }
  canonical.sort((a, b) => order.get(normalizeDeepLLanguageTag(a.code)) - order.get(normalizeDeepLLanguageTag(b.code)));
  return [...canonical, ...deepLOnly];
};

/**
 * Base list of languages supported by the provider's general capabilities.
 * Does not include source/target specific pair restrictions yet.
 */
const providerBaseLanguages = computed(() => {
  const all = languages.allLanguages.value || [];
  if (!props.provider) return all;

  if (props.provider.toLowerCase().includes("deepl")) {
    const capabilities = settingsStore.deepLLanguageCapabilities;
    if (hasFreshDeepLCatalog.value) {
      return orderDeepLLanguages(capabilities.catalog.map(entry => ({ code: entry.lang, normalizedTag: entry.normalizedTag, name: deepLDisplayNameFor(entry, entry.lang), isBeta: entry.metadataValid === true && entry.status === 'beta', usableAsSource: entry.usableAsSource, usableAsTarget: entry.usableAsTarget })));
    }
    return [sourceLanguage.value, targetLanguage.value].reduce((entries, code) => {
      if (code) {
        const index = entries.findIndex(entry => normalizeDeepLLanguageTag(entry.code) === normalizeDeepLLanguageTag(code));
        if (index === -1)         entries.push({ code, name: deepLDisplayNameFor(undefined, code), isBeta: false });
        else entries[index] = { ...entries[index], code };
      }
      return entries;
    }, [...all]);
  }

  const profile = providerLanguageProfile.value;
  const { supportedCodes, mappingKey } = profile;
  if (supportedCodes) {
    if (props.validateSelectedPair) {
      return all.filter(language => supportsStaticProviderLanguage(language.code, profile));
    }
    return all.filter((lang) => {
      const providerCode = getProviderLanguageCode(lang.code, mappingKey);
      return (
        supportedCodes.includes(providerCode) ||
        supportedCodes.includes(lang.code)
      );
    });
  }

  return all;
});

const withSelectedDeepLLanguage = (list, savedTag, direction) => {
  if (!savedTag) return list;
  const normalized = normalizeDeepLLanguageTag(savedTag);
  const resolved = resolveDeepLLanguageTag(savedTag, direction);
  const existing = list.find(language => normalizeDeepLLanguageTag(language.code) === normalized)
    || (resolved !== normalized && list.find(language => normalizeDeepLLanguageTag(language.code) === resolved));
  const catalogEntry = settingsStore.deepLLanguageCapabilities?.catalog?.find(entry => entry.normalizedTag === resolved);
  const selected = existing || (hasFreshDeepLCatalog.value && catalogEntry ? {
    code: catalogEntry.lang,
    name: deepLDisplayNameFor(catalogEntry, savedTag),
    isBeta: catalogEntry.metadataValid === true && catalogEntry.status === 'beta',
    usableAsSource: catalogEntry.usableAsSource,
    usableAsTarget: catalogEntry.usableAsTarget
  } : { code: savedTag, name: deepLDisplayNameFor(undefined, savedTag), isBeta: false });
  const preserved = { ...selected, code: savedTag };
  if (existing) return list.map(language => language === existing ? preserved : language);
  return [...list, preserved];
};

/**
 * Filtered languages for the SOURCE dropdown.
 */
const languageSupportStatus = (code, direction) => {
  if (direction === 'source' && code === AUTO_DETECT_VALUE) return hasAutoDetect.value && props.allowAuto ? 'supported' : 'unsupported';
  if (!code || code === AUTO_DETECT_VALUE) return 'unsupported';
  if (isDeepLProvider.value) {
    if (!hasFreshDeepLCatalog.value) return 'unverified';
    const status = matchDeepLLanguage(settingsStore.deepLLanguageCapabilities.catalog, code, direction);
    return status === 'supported' ? 'supported' : status === 'unsupported' ? 'unsupported' : 'unverified';
  }
  const profile = providerLanguageProfile.value;
  const supportedLanguage = profile.supportedCodes
    ? supportsStaticProviderLanguage(code, profile)
    : providerBaseLanguages.value.some(language => language.code === code);
  if (!supportedLanguage) return 'unsupported';
  const restrictedMap = PROVIDER_LANGUAGE_PAIRS[props.provider];
  if (!restrictedMap) return 'supported';
  const supported = direction === 'source'
    ? !!restrictedMap[code]
    : (sourceLanguage.value === AUTO_DETECT_VALUE
      ? Object.values(restrictedMap).some(targets => targets.includes(code))
      : !!restrictedMap[sourceLanguage.value]?.includes(code));
  return supported ? 'supported' : 'unsupported';
};

const availableLanguages = computed(() => {
  let filtered = providerBaseLanguages.value;
  if (hasFreshDeepLCatalog.value) {
    const catalog = settingsStore.deepLLanguageCapabilities.catalog;
    filtered = filtered.filter(language => matchDeepLLanguage(catalog, language.code, 'source') === 'supported');
    return withSelectedDeepLLanguage(filtered, sourceLanguage.value, 'source').map(language => ({
      ...language,
      invalidReason: props.validateSelectedPair && matchDeepLLanguage(catalog, language.code, 'source') !== 'supported'
        ? (matchDeepLLanguage(catalog, language.code, 'source') === 'unknown' ? 'unverified' : 'unsupported')
        : '',
    }));
  }

  // Apply restricted source mapping if applicable (e.g., Vajehyab)
  const restrictedMap = PROVIDER_LANGUAGE_PAIRS[props.provider];
  if (restrictedMap) {
    filtered = filtered.filter((l) => !!restrictedMap[l.code]);
  }

  return preserveUnsupportedSelection(filtered, sourceLanguage.value, 'source');
});

/**
 * Filtered languages for the TARGET dropdown.
 */
const targetLanguages = computed(() => {
  const base = providerBaseLanguages.value;
  if (hasFreshDeepLCatalog.value) {
    const catalog = settingsStore.deepLLanguageCapabilities.catalog;
    const filtered = base.filter(language => matchDeepLLanguage(catalog, language.code, 'target') === 'supported');
    return withSelectedDeepLLanguage(filtered, targetLanguage.value, 'target').map(language => ({
      ...language,
      invalidReason: props.validateSelectedPair && matchDeepLLanguage(catalog, language.code, 'target') !== 'supported'
        ? (matchDeepLLanguage(catalog, language.code, 'target') === 'unknown' ? 'unverified' : 'unsupported')
        : '',
    }));
  }
  const restrictedMap = PROVIDER_LANGUAGE_PAIRS[props.provider];

  if (restrictedMap) {
    const currentSource = sourceLanguage.value;
    // For specialized providers, filter targets based on the current source
    if (currentSource !== AUTO_DETECT_VALUE && restrictedMap[currentSource]) {
      const allowedTargets = restrictedMap[currentSource];
      return preserveUnsupportedSelection(base.filter((l) => allowedTargets.includes(l.code)), targetLanguage.value, 'target');
    } else if (currentSource === AUTO_DETECT_VALUE) {
      // If source is auto (and somehow allowed), show union of all possible targets
      const allPossibleTargets = new Set(Object.values(restrictedMap).flat());
      return preserveUnsupportedSelection(base.filter((l) => allPossibleTargets.has(l.code)), targetLanguage.value, 'target');
    }
  }

  // Standard provider: Just filter out Auto-Detect from target languages
  return preserveUnsupportedSelection(base.filter((lang) => lang.code !== AUTO_DETECT_VALUE), targetLanguage.value, 'target');
});

const preserveUnsupportedSelection = (list, code, direction) => {
  if (!props.validateSelectedPair || !code) return list;
  const status = languageSupportStatus(code, direction);
  if (list.some(language => language.code === code)) {
    return status === 'supported' ? list : list.map(language => language.code === code ? { ...language, invalidReason: status } : language);
  }
  return [...list, {
    code,
    name: deepLDisplayNameFor(undefined, code),
    isBeta: false,
    invalidReason: status === 'supported' ? '' : status,
  }];
};
const selectedPairValidation = computed(() => {
  if (!props.validateSelectedPair) return { valid: true, reason: '' };
  if (!isDeepLProvider.value && !languages.isLoaded.value) return { valid: false, reason: 'unverified' };
  const sourceStatus = languageSupportStatus(sourceLanguage.value, 'source');
  const targetStatus = languageSupportStatus(targetLanguage.value, 'target');
  if (sourceStatus !== 'supported' || targetStatus !== 'supported') {
    return { valid: false, reason: sourceStatus === 'unsupported' || targetStatus === 'unsupported' ? 'unsupported' : 'unverified' };
  }
  if (isDeepLProvider.value) {
    const valid = resolveDeepLLanguageTag(sourceLanguage.value, 'source') !== resolveDeepLLanguageTag(targetLanguage.value, 'target');
    return { valid, reason: valid ? '' : 'unsupported' };
  }
  const restrictedMap = PROVIDER_LANGUAGE_PAIRS[props.provider];
  const valid = !restrictedMap || (sourceLanguage.value !== AUTO_DETECT_VALUE
    ? !!restrictedMap[sourceLanguage.value]?.includes(targetLanguage.value)
    : Object.values(restrictedMap).some(targets => targets.includes(targetLanguage.value)));
  return { valid, reason: valid ? '' : 'unsupported' };
});
watch(selectedPairValidation, value => emit('pair-validity-change', value), { immediate: true });
watch([sourceLanguage, targetLanguage], () => emit('pair-validity-change', selectedPairValidation.value));

const swapIcon = computed(() => {
  return browser.runtime.getURL("icons/ui/swap.png");
});

const isDeepLSwapPairSupported = (source, target) => {
  const catalog = settingsStore.deepLLanguageCapabilities?.catalog;
  return isDeepLLanguageCatalogFresh()
    && resolveDeepLLanguageTag(source, 'source') !== resolveDeepLLanguageTag(target, 'target')
    && matchDeepLLanguage(catalog, source, 'source') === 'supported'
    && matchDeepLLanguage(catalog, target, 'target') === 'supported';
};

const isSwapPossible = computed(() => {
  if (isDeepLProvider.value) {
    if (!hasFreshDeepLCatalog.value
      || matchDeepLLanguage(settingsStore.deepLLanguageCapabilities.catalog, targetLanguage.value, 'source') !== 'supported') return false;

    const nextTargetCandidates = sourceLanguage.value === AUTO_DETECT_VALUE
      ? [...new Set([CONFIG?.TARGET_LANGUAGE || 'en', 'en'])]
      : [sourceLanguage.value === targetLanguage.value ? 'en' : sourceLanguage.value];
    return nextTargetCandidates.every(language =>
      resolveDeepLLanguageTag(targetLanguage.value, 'source') !== resolveDeepLLanguageTag(language, 'target')
      && matchDeepLLanguage(settingsStore.deepLLanguageCapabilities.catalog, language, 'target') === 'supported'
    );
  }

  const restrictedMap = PROVIDER_LANGUAGE_PAIRS[props.provider];
  if (!restrictedMap) return true;

  const currentSource = sourceLanguage.value;
  const currentTarget = targetLanguage.value;

  // Swap is possible if the target can become a source,
  // AND the current source is a valid target for that new source (or is auto-detect).
  return (
    !!restrictedMap[currentTarget] &&
    (currentSource === AUTO_DETECT_VALUE ||
      restrictedMap[currentTarget].includes(currentSource))
  );
});

// Reactive data for responsive layout (only for sidepanel)
const languageControlsRef = ref(null);
const isVerticalLayout = ref(false);
const MIN_WIDTH_THRESHOLD = 220; // Minimum width before switching to vertical layout
const isSidepanelContext = ref(false);

// Check if component is inside sidepanel
const checkIsSidepanelContext = () => {
  let element = languageControlsRef.value;
  while (element && element.parentElement) {
    if (
      element.parentElement.classList.contains("sidepanel-wrapper") ||
      element.parentElement.closest(".sidepanel-container")
    ) {
      isSidepanelContext.value = true;
      return;
    }
    element = element.parentElement;
  }
  isSidepanelContext.value = false;
};

// Resize observer for responsive behavior
let resizeObserver = null;

const checkLayout = () => {
  if (languageControlsRef.value && isSidepanelContext.value) {
    const width = languageControlsRef.value.offsetWidth;
    isVerticalLayout.value = width < MIN_WIDTH_THRESHOLD;

    logger.debug("[LanguageSelector] Layout check:", {
      width: width,
      isVertical: isVerticalLayout.value,
      threshold: MIN_WIDTH_THRESHOLD,
      isSidepanel: isSidepanelContext.value,
    });
  }
};

// Setup resize observer
const setupResizeObserver = () => {
  checkIsSidepanelContext();

  if (
    languageControlsRef.value &&
    isSidepanelContext.value &&
    "ResizeObserver" in window
  ) {
    resizeObserver = new ResizeObserver(() => {
      requestAnimationFrame(() => {
        checkLayout();
      });
    });
    resizeObserver.observe(languageControlsRef.value);
    checkLayout();
  }
};

// Cleanup resize observer
const cleanupResizeObserver = () => {
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
};

// Methods
const handleSwapLanguages = async () => {
  if (!isSwapPossible.value) {
    logger.debug(
      "[LanguageSelector] Swap blocked: target not supported as source for this provider.",
    );
    return;
  }

  const requestedSource = sourceLanguage.value;
  const requestedTarget = targetLanguage.value;

  try {
    const { getLanguageCodeForTTS: getLanguageCode } =
      await utilsFactory.getI18nUtils();
    const defaultTarget =
      (await getLanguageCode(CONFIG?.TARGET_LANGUAGE)) || "en";

    if (sourceLanguage.value !== requestedSource || targetLanguage.value !== requestedTarget) return;

    logger.debug("[LanguageSelector] Swap requested:", {
      current: { source: sourceLanguage.value, target: targetLanguage.value },
      defaultTarget: defaultTarget,
    });

    let currentSource = sourceLanguage.value;
    const currentTarget = targetLanguage.value;

    // --- User's specific logic restored ---
    // Case 1: Source is auto-detect and the current target is NOT the default target
    if (
      currentSource === AUTO_DETECT_VALUE &&
      currentTarget !== defaultTarget
    ) {
      logger.debug(
        "[LanguageSelector] Source is auto, resolving to default target language:",
        defaultTarget,
      );
      currentSource = defaultTarget;
    }
    // Case 2: Source is auto-detect and the current target IS the default target
    else if (
      currentSource === AUTO_DETECT_VALUE &&
      currentTarget === defaultTarget
    ) {
      logger.debug(
        "[LanguageSelector] Source is auto and target is default, resolving source to `en`",
      );
      currentSource = "en"; // Fallback to English
    }
    // Case 3: Both selected languages are the same
    else if (currentSource === currentTarget) {
      logger.debug(
        "[LanguageSelector] Both languages are the same, resolving source to `en`",
      );
      currentSource = "en"; // Fallback to English
    }

    if (isDeepLProvider.value && !isDeepLSwapPairSupported(currentTarget, currentSource)) return;

    // Perform the final swap with the potentially modified source language
    sourceLanguage.value = currentTarget;
    targetLanguage.value = currentSource;

    logger.debug("[LanguageSelector] Languages swapped to:", {
      source: sourceLanguage.value,
      target: targetLanguage.value,
    });

    emit("swap-languages", {
      newSource: isDeepLProvider.value ? currentTarget : sourceLanguage.value,
      newTarget: isDeepLProvider.value ? currentSource : targetLanguage.value,
    });
  } catch (error) {
    handleError(error, "language-swap-error");
  }
};

const handleDropdownClick = () => {
  if (isSelectModeActive.value) {
    deactivateSelectMode();
  }
};

// Hooks
onMounted(async () => {
  // Languages should already be preloaded by SidepanelApp
  // If not, load them asynchronously
  if (!languages.isLoaded.value) {
    await languages.loadLanguages().catch((error) => {
      handleError(error, "language-selector-languages");
    });
  }

  // Setup resize observer for responsive layout
  // Use setTimeout to ensure DOM is ready and initial width is calculated
  setTimeout(() => {
    setupResizeObserver();
  }, 100);
});

onUnmounted(() => {
  cleanupResizeObserver();
});
</script>
