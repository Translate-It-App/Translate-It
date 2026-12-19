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
    :dark-theme-override="(settingsStore.settings?.THEME ?? 'auto') === 'auto' ? systemPrefersDark : undefined"
    @click="onIconClick"
    @focus="onIconFocus"
    @position-updated="onIconPositionUpdated"
  />
</template>

<script setup>
import { useResourceTracker } from '@/composables/core/useResourceTracker.js';
import { onUnmounted, ref } from 'vue';
import browser from 'webextension-polyfill';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import { useSettingsStore } from '@/features/settings/stores/settings.js';
import TextFieldIcon from '@/features/text-field-interaction/components/TextFieldIcon.vue';
import { useContentAppTextFieldIcons } from './composables/useContentAppTextFieldIcons.js';

const props = defineProps({
  onTextFieldIconsReady: { type: Function, required: true },
});
const tracker = useResourceTracker('iframe-text-field-icon-app');
const settingsStore = useSettingsStore();
const systemPrefersDark = ref(false);
let latestThemeRevision = -1;
let isActive = true;
tracker.addEventListener(browser.runtime.onMessage, 'addListener', message => {
  const data = message?.data;
  if (message?.action !== MessageActions.TEXT_FIELD_ICON_SYSTEM_THEME ||
      data?.type !== 'update' || !Number.isSafeInteger(data.revision) ||
      data.revision <= latestThemeRevision) return false;
  latestThemeRevision = data.revision;
  systemPrefersDark.value = !!data.prefersDark;
  return false;
});
void Promise.resolve(browser.runtime.sendMessage({
  action: MessageActions.TEXT_FIELD_ICON_SYSTEM_THEME,
  data: { type: 'request' },
})).then(response => {
  const snapshot = response?.snapshot;
  if (!isActive || snapshot?.available !== true ||
      !Number.isSafeInteger(snapshot.revision) ||
      snapshot.revision <= latestThemeRevision) return;
  latestThemeRevision = snapshot.revision;
  systemPrefersDark.value = !!snapshot.prefersDark;
}).catch(() => {});
const settingsInitialization = settingsStore.loadSettings()
  .then(() => settingsStore.isInitialized, () => false);
const { activeIcons, setIconRef, onIconClick, onIconFocus, onIconPositionUpdated } =
  useContentAppTextFieldIcons(tracker, {
    onReady: props.onTextFieldIconsReady,
  });

onUnmounted(() => {
  isActive = false;
  void settingsInitialization.then(() => settingsStore.cleanupStoreResources());
});
</script>
