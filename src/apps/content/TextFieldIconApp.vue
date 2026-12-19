<template>
  <TextFieldIcon
    v-for="icon in activeIcons"
    :id="icon.id"
    :key="icon.id"
    :ref="el => setIconRef(icon.id, el)"
    :position="icon.position"
    :visible="icon.visible"
    :target-element="icon.targetElement"
    :attachment-mode="icon.attachmentMode"
    :positioning-mode="icon.positioningMode"
    @click="onIconClick"
    @focus="onIconFocus"
    @position-updated="onIconPositionUpdated"
  />
</template>

<script setup>
import { useResourceTracker } from '@/composables/core/useResourceTracker.js';
import { onUnmounted } from 'vue';
import { useSettingsStore } from '@/features/settings/stores/settings.js';
import TextFieldIcon from '@/features/text-field-interaction/components/TextFieldIcon.vue';
import { useContentAppTextFieldIcons } from './composables/useContentAppTextFieldIcons.js';

const props = defineProps({
  onTextFieldIconsReady: { type: Function, required: true },
});
const tracker = useResourceTracker('iframe-text-field-icon-app');
const settingsStore = useSettingsStore();
const settingsInitialization = settingsStore.loadSettings()
  .then(() => settingsStore.isInitialized, () => false);
const { activeIcons, setIconRef, onIconClick, onIconFocus, onIconPositionUpdated } =
  useContentAppTextFieldIcons(tracker, {
    onReady: props.onTextFieldIconsReady,
  });

onUnmounted(() => {
  void settingsInitialization.then(() => settingsStore.cleanupStoreResources());
});
</script>
