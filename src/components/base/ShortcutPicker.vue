<template>
  <div
    ref="pickerRef"
    class="shortcut-picker"
    :class="{ 'is-recording': isRecording }"
  >
    <BaseButton
      class="shortcut-button"
      :class="{ recording: isRecording }"
      :disabled="disabled"
      @click="toggleRecording"
    >
      <template v-if="isRecording">
        <span
          v-if="currentKeys.length === 0"
          class="recording-placeholder"
        >
          {{ t("shortcut_waiting") || "Press keys..." }}
        </span>
        <div
          v-else
          class="shortcut-display"
        >
          <template
            v-for="(key, index) in currentKeys"
            :key="index"
          >
            <span class="kbd-key">{{ formatKey(key) }}</span>
            <span
              v-if="index < currentKeys.length - 1"
              class="shortcut-separator"
              >+</span
            >
          </template>
        </div>
      </template>
      <template v-else>
        <span
          v-if="!shortcut"
          class="recording-placeholder"
          >{{
            placeholder ||
            t("set_shortcut_placeholder") ||
            "Click to set shortcut"
          }}</span
        >
        <div
          v-else
          class="shortcut-display"
        >
          <template
            v-for="(key, index) in savedKeys"
            :key="index"
          >
            <span class="kbd-key">{{ formatKey(key) }}</span>
            <span
              v-if="index < savedKeys.length - 1"
              class="shortcut-separator"
              >+</span
            >
          </template>
        </div>
      </template>
    </BaseButton>

    <!-- Inline Actions when recording (Placed after button to appear on the trailing side) -->
    <Transition name="actions-slide">
      <div
        v-if="isRecording"
        class="recording-actions-inline"
      >
        <button
          class="action-btn confirm"
          :disabled="currentKeys.length === 0"
          :title="t('confirm') || 'Confirm'"
          @click.stop="confirmShortcut"
        >
          ✓
        </button>
        <div class="actions-divider" />
        <button
          class="action-btn cancel"
          :title="t('cancel') || 'Cancel'"
          @click.stop="cancelRecording"
        >
          ✕
        </button>
      </div>
    </Transition>
  </div>
</template>

<script setup>
import { ref, computed, onUnmounted } from "vue";
import "./ShortcutPicker.scss";
import BaseButton from "@/components/base/BaseButton.vue";
import { useUnifiedI18n } from "@/composables/shared/useUnifiedI18n.js";

const props = defineProps({
  modelValue: {
    type: String,
    default: "",
  },
  placeholder: {
    type: String,
    default: "",
  },
  disabled: {
    type: Boolean,
    default: false,
  },
});

const emit = defineEmits(["update:modelValue"]);

const { t } = useUnifiedI18n();
const modifierKeys = ["Ctrl", "Alt", "Option", "Shift", "Cmd"];
const isRecording = ref(false);
const currentKeys = ref([]);
const pickerRef = ref(null);
const hasPrimaryKey = computed(() =>
  currentKeys.value.some((key) => !modifierKeys.includes(key)),
);

const shortcut = computed({
  get: () => props.modelValue,
  set: (value) => emit("update:modelValue", value),
});
// A trailing plus can be the primary key, as in "Ctrl+Shift++".
const savedKeys = computed(() => shortcut.value.split(/\+(?!$)/));

const toggleRecording = () => {
  if (props.disabled) return;

  if (isRecording.value) {
    cancelRecording();
  } else {
    isRecording.value = true;
    currentKeys.value = [];
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("mousedown", handleOutsideClick);
  }
};

const cancelRecording = () => {
  isRecording.value = false;
  currentKeys.value = [];
  removeKeyListeners();
};

const confirmShortcut = () => {
  if (currentKeys.value.length > 0) {
    shortcut.value = currentKeys.value.join("+");
  }
  cancelRecording();
};

const handleOutsideClick = (event) => {
  if (pickerRef.value && !pickerRef.value.contains(event.target)) {
    cancelRecording();
  }
};

const heldModifiers = (event) =>
  [
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    event.metaKey && "Cmd",
  ].filter(Boolean);

const handleKeyDown = (event) => {
  if (!isRecording.value) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat) return;

  if (event.key === "Enter" && hasPrimaryKey.value) {
    confirmShortcut();
    return;
  }
  if (event.key === "Escape") {
    cancelRecording();
    return;
  }

  const keys = heldModifiers(event);
  const key = normalizeKey(event.key);
  if (key && !modifierKeys.includes(key)) {
    currentKeys.value = [...keys, key];
  } else if (!hasPrimaryKey.value && keys.length > 0) {
    currentKeys.value = keys;
  }
};

const handleKeyUp = (event) => {
  if (!isRecording.value) return;
  event.preventDefault();
  event.stopPropagation();

  // Keep the captured chord until another primary key is pressed.
  if (hasPrimaryKey.value) return;
  const keys = heldModifiers(event);
  if (keys.length > 0) currentKeys.value = keys;
};

const removeKeyListeners = () => {
  window.removeEventListener("keydown", handleKeyDown);
  window.removeEventListener("keyup", handleKeyUp);
  window.removeEventListener("mousedown", handleOutsideClick);
};

const normalizeKey = (key) => {
  if (key === "Control") return "Ctrl";
  if (key === "Meta") return "Cmd";
  if (key === " ") return "Space";
  if (
    key === "Enter" ||
    key === "Escape" ||
    key === "Tab" ||
    key === "Backspace"
  )
    return null;

  // F1-F12
  if (/^F[1-9][0-2]?$/.test(key)) return key;

  if (key.length === 1) return key.toUpperCase();

  return null;
};

const formatKey = (key) => {
  const keyMap = {
    Ctrl: "Ctrl",
    Alt: "Alt",
    Shift: "Shift",
    Cmd: "⌘",
    Option: "⌥",
    Space: "Space",
  };
  return keyMap[key] || key;
};

onUnmounted(() => {
  removeKeyListeners();
});
</script>
