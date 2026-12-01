<template>
  <div
    ref="toolbarElement"
    class="translation-window-toolbar"
    :class="theme"
    :style="{ '--ti-window-header-gap': compactToolbar ? '4px' : '8px' }"
    data-testid="translation-window-toolbar"
  >
    <div class="ti-header-actions">
      <ProviderSelector
        v-if="showProviderSelector && provider"
        :model-value="provider"
        :mode="providerSelectorMode"
        :is-global="providerSelectorIsGlobal"
        :allow-default="providerSelectorAllowDefault"
        :allow-set-default="providerSelectorAllowSetDefault"
        :only-configured="providerSelectorOnlyConfigured"
        :required-feature="providerSelectorRequiredFeature"
        class="ti-window-provider-selector"
        data-testid="translation-window-toolbar-provider-selector"
        @update:model-value="handleProviderChange"
        @provider-change="handleProviderChange"
        @mousedown.stop
        @touchstart.stop
      />

      <button
        v-if="showPinButton"
        type="button"
        class="ti-action-btn"
        :class="{ 'ti-active': isPinned }"
        :title="pinTitle"
        :aria-label="pinTitle"
        data-testid="translation-window-toolbar-pin"
        @click.stop="emit('toggle-pin')"
        @mousedown.stop
        @touchstart.stop
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
        >
          <path
            fill="currentColor"
            d="M16 9V4l1 0V2H7v2l1 0v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z"
          />
        </svg>
      </button>

      <button
        v-if="showCopyButton"
        type="button"
        class="ti-action-btn"
        :title="copyTitle"
        :aria-label="copyTitle"
        data-testid="translation-window-toolbar-copy"
        @click.stop="emit('copy')"
        @mousedown.stop
        @touchstart.stop
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
        >
          <path
            fill="currentColor"
            d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"
          />
        </svg>
      </button>

      <TTSButton
        v-if="showTTSButton"
        ref="ttsButtonRef"
        :text="ttsText"
        :language="ttsLanguage"
        :is-dictionary="isDictionary"
        :idle-tooltip="ttsIdleTooltip"
        :playing-tooltip="ttsPlayingTooltip"
        size="sm"
        variant="secondary"
        class="ti-smart-tts-btn"
        data-testid="translation-window-toolbar-tts"
        @mousedown.stop
        @touchstart.stop
        @tts-started="forwardTtsStarted"
        @tts-stopped="forwardTtsStopped"
        @tts-error="forwardTtsError"
        @state-changed="forwardTtsStateChanged"
      />

      <button
        v-if="showOriginalButton"
        type="button"
        class="ti-action-btn"
        :class="{ 'ti-original-visible': showOriginal }"
        :title="originalTitle"
        :aria-label="originalTitle"
        data-testid="translation-window-toolbar-original"
        @click.stop="emit('toggle-original')"
        @mousedown.stop
        @touchstart.stop
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
        >
          <path
            fill="currentColor"
            d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8s8 3.58 8 8s-3.58 8-8 8zm-2-9.41V12h2.59L15 14.41V16h-4v-1.59L8.59 12H7v-2h3.59L13 7.59V6h4v1.59L14.41 10H12v.59z"
          />
        </svg>
      </button>
    </div>

    <div class="ti-header-close">
      <span
        v-if="canSelectWindowLanguages"
        class="ti-window-language-pair-wrap"
      >
        <button
          ref="languagePairTriggerRef"
          type="button"
          class="ti-window-language-pair"
          :title="languagePairTitle"
          dir="ltr"
          aria-haspopup="dialog"
          :aria-expanded="languagePopoverOpen"
          data-testid="translation-window-language-pair"
          @click.stop="toggleLanguagePopover"
          @mousedown.stop
          @touchstart.stop
        >
          <span class="ti-window-language-code">
            <span>{{ sourceCodeLabel }}</span>
            <span aria-hidden="true"> → </span>
            <span>{{ targetCodeLabel }}</span>
          </span>
          <MaskIcon
            class="ti-language-pair-arrow"
            :src="dropdownArrowIcon"
            :size="8"
          />
        </button>
        <div
          v-if="languagePopoverOpen"
          ref="languageDialogRef"
          class="ti-window-language-popover"
          :style="languagePopoverStyle"
          role="dialog"
          :aria-label="languageDialogLabel"
          @click.stop
          @mousedown.stop
          @touchstart.stop
          @keydown.esc.stop.prevent="closeLanguagePopover"
        >
          <LanguageSelector
            v-model:source-language="draftSource"
            v-model:target-language="draftTarget"
            :provider="provider"
            :dark="theme === 'dark'"
            allow-auto
            :show-labels="false"
            :swap-title="t('popup_swap_languages_title')"
            :swap-alt="t('popup_swap_languages_alt_icon')"
            floating-window
            :enable-select-element-integration="false"
            :validate-selected-pair="guardUnsupportedLanguagePair"
            @pair-validity-change="handlePairValidityChange"
          />
          <p
            v-if="guardUnsupportedLanguagePair && !languagePairIsValid"
            class="ti-window-language-error"
            role="status"
          >{{ t(
            languagePairInvalidReason === "unverified"
              ? "window_language_pair_unverified"
              : "window_language_pair_unsupported",
            languagePairInvalidReason === "unverified"
              ? "Language support could not be verified. Try again when provider language data is available."
              : "This language pair is not supported by this provider.",
          ) }}</p>
          <button
            type="button"
            class="ti-window-language-translate"
            data-testid="translation-window-language-translate"
            :disabled="guardUnsupportedLanguagePair && !languagePairIsValid"
            @click="submitLanguagePair"
          >{{ t("popup_translate_button_text") || "Translate" }}</button>
        </div>
      </span>
      <span
        v-else-if="targetLanguageLabel"
        :ref="setTargetLabelElement"
        class="ti-target-language-label"
        :title="targetLabelTitle || undefined"
        data-testid="translation-window-toolbar-target-language"
      >
        {{ targetLanguageLabel }}
      </span>

      <span
        v-if="detectedLanguageLabel && !canSelectWindowLanguages"
        :ref="setDetectedLabelElement"
        class="ti-detected-language-label"
        :title="detectedLabelTitle || undefined"
        data-testid="translation-window-toolbar-detected-language"
      >
        {{ detectedLanguageLabel }}
      </span>

      <button
        v-if="showCloseButton"
        type="button"
        class="ti-action-btn"
        :title="closeTitle"
        :aria-label="closeTitle"
        data-testid="translation-window-toolbar-close"
        @click.stop="emit('close')"
        @mousedown.stop
        @touchstart.stop
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
        >
          <path
            fill="currentColor"
            d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"
          />
        </svg>
      </button>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import "./TranslationWindowToolbar.scss";
import ProviderSelector from "@/components/shared/ProviderSelector.vue";
import TTSButton from "@/components/shared/TTSButton.vue";
import LanguageSelector from "@/components/shared/LanguageSelector.vue";
import MaskIcon from "@/components/shared/MaskIcon.vue";
import dropdownArrowIcon from "@/icons/ui/dropdown-arrow.svg?url";
import { getCanonicalCode, getLanguageNameFromCode } from "@/shared/config/languageConstants.js";
import { findProviderById } from "@/features/translation/providers/ProviderManifest.js";
import { useUnifiedI18n } from "@/composables/shared/useUnifiedI18n.js";

defineOptions({
  name: "TranslationWindowToolbar",
});

const props = defineProps({
  provider: { type: String, default: "" },
  ownerContextKey: { type: [String, Number], default: "" },
  theme: { type: String, default: "light" },
  isPinned: { type: Boolean, default: false },
  showOriginal: { type: Boolean, default: false },
  isDictionary: { type: Boolean, default: false },
  ttsText: { type: String, default: "" },
  ttsLanguage: { type: String, default: "" },
  // Optional contextual TTS tooltips; empty keeps TTSButton defaults.
  ttsIdleTooltip: { type: String, default: "" },
  ttsPlayingTooltip: { type: String, default: "" },
  targetLanguageLabel: { type: String, default: "" },
  detectedLanguageLabel: { type: String, default: "" },
  languageSelectionEnabled: { type: Boolean, default: false },
  guardUnsupportedLanguagePair: { type: Boolean, default: false },
  sourceLanguage: { type: String, default: "auto" },
  requestedSourceLanguage: { type: String, default: "auto" },
  targetLanguage: { type: String, default: "en" },
  requestedTargetLanguage: { type: String, default: "" },
  pinTitle: { type: String, default: "" },
  copyTitle: { type: String, default: "" },
  originalTitle: { type: String, default: "" },
  closeTitle: { type: String, default: "" },
  showProviderSelector: { type: Boolean, default: true },
  showPinButton: { type: Boolean, default: true },
  showCopyButton: { type: Boolean, default: true },
  showTTSButton: { type: Boolean, default: true },
  showOriginalButton: { type: Boolean, default: true },
  showCloseButton: { type: Boolean, default: true },
  providerSelectorMode: {
    type: String,
    default: "icon-only",
    validator: (value) =>
      ["split", "button", "icon-only", "compact", "mobile"].includes(value),
  },
  providerSelectorIsGlobal: { type: Boolean, default: false },
  providerSelectorAllowDefault: { type: Boolean, default: false },
  providerSelectorAllowSetDefault: { type: Boolean, default: true },
  providerSelectorOnlyConfigured: { type: Boolean, default: true },
  providerSelectorRequiredFeature: { type: String, default: "translation" },
});

const emit = defineEmits([
  "close",
  "copy",
  "provider-change",
  "toggle-pin",
  "toggle-original",
  "tts-started",
  "tts-stopped",
  "tts-error",
  "tts-state-changed",
  "language-pair-submit",
]);

const { t } = useUnifiedI18n();
const lastProviderChangeValue = ref("");
const ttsButtonRef = ref(null);
const toolbarElement = ref(null);
const compactToolbar = ref(false);
const targetLabelElement = ref(null);
const detectedLabelElement = ref(null);
const targetLabelTitle = ref("");
const detectedLabelTitle = ref("");
const languagePopoverOpen = ref(false);
const languagePairTriggerRef = ref(null);
const languageDialogRef = ref(null);
const languagePopoverStyle = ref({});
const languageDialogLabel = computed(() => `${t("source_language_label")} / ${t("target_language_label")}`);
const canSelectWindowLanguages = computed(() => props.languageSelectionEnabled &&
  !findProviderById(props.provider)?.features?.includes("autoLanguage"));
const draftSource = ref(props.requestedSourceLanguage);
const draftTarget = ref(props.requestedTargetLanguage || props.targetLanguage);
const languagePairIsValid = ref(!props.guardUnsupportedLanguagePair);
const languagePairInvalidReason = ref("unsupported");
const handlePairValidityChange = (status = {}) => {
  const valid = typeof status === "boolean" ? status : status.valid;
  const reason = typeof status === "boolean" ? "" : status.reason;
  languagePairIsValid.value = Boolean(valid);
  languagePairInvalidReason.value = reason || "unsupported";
};
const sourceCodeLabel = computed(() => (props.sourceLanguage === "auto" ? "AUTO" : props.sourceLanguage).toUpperCase());
const targetCodeLabel = computed(() => props.targetLanguage.toUpperCase());
const languageName = (code) => code === "auto" ? "Auto-Detect" : getLanguageNameFromCode(getCanonicalCode(code)) || code;
const languagePairTitle = computed(() => `${languageName(props.sourceLanguage)} → ${languageName(props.targetLanguage)}`);
const handleLanguagePopoverOutsideClick = (event) => {
  const path = event.composedPath?.() || [];
  if (path.includes(languageDialogRef.value) || path.includes(languagePairTriggerRef.value)) return;
  void closeLanguagePopover({ restoreFocus: false });
};
const removeLanguagePopoverListeners = () => {
  window.removeEventListener("resize", updateLanguagePopoverPosition);
  window.removeEventListener("scroll", updateLanguagePopoverPosition, true);
  document.removeEventListener("pointerdown", handleLanguagePopoverOutsideClick, true);
};
const closeLanguagePopover = async ({ restoreFocus = true } = {}) => {
  languagePopoverOpen.value = false;
  removeLanguagePopoverListeners();
  await nextTick();
  if (restoreFocus) languagePairTriggerRef.value?.focus?.();
};
const updateLanguagePopoverPosition = () => {
  const trigger = languagePairTriggerRef.value?.getBoundingClientRect();
  const popover = languageDialogRef.value;
  if (!trigger || !popover) return;
  const margin = 12;
  const gap = 4;
  const height = Math.min(popover.scrollHeight, window.innerHeight - margin * 2);
  const below = window.innerHeight - trigger.bottom - gap - margin;
  const above = trigger.top - gap - margin;
  const placeBelow = below >= Math.min(height, 180) || below >= above;
  const available = Math.max(0, placeBelow ? below : above);
  const width = Math.min(popover.offsetWidth, window.innerWidth - margin * 2);
  const rtl = getComputedStyle(languagePairTriggerRef.value.parentElement).direction === "rtl";
  const left = Math.max(margin, Math.min(
    rtl ? trigger.left : trigger.right - width,
    window.innerWidth - width - margin,
  ));
  languagePopoverStyle.value = {
    position: "fixed",
    left: `${left}px`,
    top: `${placeBelow ? trigger.bottom + gap : trigger.top - gap - Math.min(height, available)}px`,
    maxHeight: `${available}px`,
    overflowY: "auto",
    boxSizing: "border-box",
  };
};
const toggleLanguagePopover = async () => {
  if (languagePopoverOpen.value) {
    await closeLanguagePopover();
    return;
  }
  languagePopoverOpen.value = true;
  draftSource.value = props.requestedSourceLanguage || "auto";
  draftTarget.value = props.requestedTargetLanguage || props.targetLanguage || "en";
  await nextTick();
  if (!languagePopoverOpen.value || !languageDialogRef.value) return;
  updateLanguagePopoverPosition();
  window.addEventListener("resize", updateLanguagePopoverPosition);
  window.addEventListener("scroll", updateLanguagePopoverPosition, true);
  document.addEventListener("pointerdown", handleLanguagePopoverOutsideClick, true);
  languageDialogRef.value?.querySelector("select")?.focus?.();
};
watch(() => [props.requestedSourceLanguage, props.requestedTargetLanguage, props.targetLanguage], ([source, requestedTarget, target]) => {
  if (!languagePopoverOpen.value) {
    draftSource.value = source || "auto";
    draftTarget.value = requestedTarget || target || "en";
  }
});
watch(() => [props.ownerContextKey, props.provider], () => {
  languagePopoverOpen.value = false;
  removeLanguagePopoverListeners();
  draftSource.value = props.requestedSourceLanguage || "auto";
  draftTarget.value = props.requestedTargetLanguage || props.targetLanguage || "en";
});
const submitLanguagePair = () => {
  if (props.guardUnsupportedLanguagePair && !languagePairIsValid.value) return;
  emit("language-pair-submit", { sourceLanguage: draftSource.value, targetLanguage: draftTarget.value });
  void closeLanguagePopover();
};
let toolbarResizeObserver = null;

const setTargetLabelElement = (element) => {
  targetLabelElement.value = element;
};
const setDetectedLabelElement = (element) => {
  detectedLabelElement.value = element;
};

const updateLabelTitles = () => {
  targetLabelTitle.value = targetLabelElement.value &&
    targetLabelElement.value.scrollWidth > targetLabelElement.value.clientWidth + 1
    ? props.targetLanguageLabel
    : "";
  detectedLabelTitle.value = detectedLabelElement.value &&
    detectedLabelElement.value.scrollWidth > detectedLabelElement.value.clientWidth + 1
    ? props.detectedLanguageLabel
    : "";
};

const updateToolbarGap = (width = toolbarElement.value?.getBoundingClientRect().width) => {
  if (Number.isFinite(width) && width > 0) compactToolbar.value = width <= 320;
};

watch(
  [targetLabelElement, detectedLabelElement, () => props.targetLanguageLabel, () => props.detectedLanguageLabel],
  ([targetElement, detectedElement], previous = []) => {
    const [previousTarget, previousDetected] = previous;
    if (toolbarResizeObserver) {
      if (previousTarget && previousTarget !== targetElement) toolbarResizeObserver.unobserve(previousTarget);
      if (previousDetected && previousDetected !== detectedElement) toolbarResizeObserver.unobserve(previousDetected);
    }
    updateLabelTitles();
    if (toolbarResizeObserver) {
      if (targetElement) toolbarResizeObserver.observe(targetElement);
      if (detectedElement) toolbarResizeObserver.observe(detectedElement);
    }
  },
  { flush: "post" },
);

if (typeof ResizeObserver !== "undefined") {
  toolbarResizeObserver = new ResizeObserver((entries = []) => {
    updateLabelTitles();
    const toolbarWidth = entries.find((entry) => entry.target === toolbarElement.value)?.contentRect.width;
    if (toolbarWidth !== undefined) updateToolbarGap(toolbarWidth);
  });
}

onMounted(() => {
  if (!toolbarElement.value) return;
  updateToolbarGap();
  toolbarResizeObserver?.observe(toolbarElement.value);
});

onBeforeUnmount(() => {
  removeLanguagePopoverListeners();
  toolbarResizeObserver?.disconnect();
  toolbarResizeObserver = null;
});

const handleProviderChange = (newProvider) => {
  const normalizedProvider =
    typeof newProvider === "string" ? newProvider.trim() : "";

  if (
    !normalizedProvider ||
    normalizedProvider === lastProviderChangeValue.value
  ) {
    return;
  }

  lastProviderChangeValue.value = normalizedProvider;
  queueMicrotask(() => {
    if (lastProviderChangeValue.value === normalizedProvider) {
      lastProviderChangeValue.value = "";
    }
  });

  emit("provider-change", normalizedProvider);
};

const stopTTS = async (options = {}) =>
  ttsButtonRef.value?.stop?.(options) ?? true;

const forwardTtsStarted = (...args) => emit("tts-started", ...args);
const forwardTtsStopped = (...args) => emit("tts-stopped", ...args);
const forwardTtsError = (...args) => emit("tts-error", ...args);
const forwardTtsStateChanged = (...args) => emit("tts-state-changed", ...args);

defineExpose({
  stopTTS,
  isLanguagePopoverOpen: () => languagePopoverOpen.value,
  closeLanguagePopover,
});
</script>
