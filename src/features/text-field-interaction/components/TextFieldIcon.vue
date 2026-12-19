<template>
  <Transition
    name="icon"
    appear
  >
    <button
      v-if="internalVisible && !isFullscreen"
      :id="id"
      class="ti-field-icon translation-icon"
      :data-id="id"
      :data-translate-ui="true"
      :class="computedClasses"
      :style="computedStyle"
      :title="t('translateWithTranslateIt')"
      :aria-label="t('translateWithTranslateIt')"
      role="button"
      tabindex="0"
      @click="onClick"
      @mousedown="onMouseDown"
      @mouseup="onMouseUp"
      @mouseenter="onMouseEnter"
      @mouseleave="onMouseLeave"
      @focus="onFocus"
      @blur="onBlur"
      @keydown="onKeydown"
    >
      <span
        class="ti-field-icon__dot"
        aria-hidden="true"
      />
      <svg
        class="ti-field-icon__svg"
        viewBox="0 0 64 64"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <g><path
          fill="#0fa438"
          d="M 1.5,-0.5 C 10.5,-0.5 19.5,-0.5 28.5,-0.5C 30.4285,3.28543 31.7618,7.28543 32.5,11.5C 33.5946,16.7841 35.2613,21.7841 37.5,26.5C 37.8333,27.8333 38.1667,29.1667 38.5,30.5C 39.6047,34.3517 40.938,38.0184 42.5,41.5C 43.1098,42.391 43.4431,43.391 43.5,44.5C 43.4326,45.9587 43.7659,47.2921 44.5,48.5C 39.5,49.1667 34.5,49.8333 29.5,50.5C 19.4176,50.8074 9.41756,50.4741 -0.5,49.5C -0.5,33.5 -0.5,17.5 -0.5,1.5C 0.5,1.16667 1.16667,0.5 1.5,-0.5 Z"
        /></g>
        <g><path
          fill="#e1eae1"
          d="M 16.5,10.5 C 17.8221,10.33 18.9887,10.6634 20,11.5C 23.3371,19.3461 26.1705,27.3461 28.5,35.5C 27.1779,35.67 26.0113,35.3366 25,34.5C 24.6954,29.6915 22.1954,27.6915 17.5,28.5C 15.8333,28.8333 14.1667,29.1667 12.5,29.5C 11.8333,31.1667 11.1667,32.8333 10.5,34.5C 9.27704,35.6139 7.94371,35.7805 6.5,35C 9.70148,26.7659 13.0348,18.5992 16.5,10.5 Z"
        /></g>
        <g><path
          fill="#25a640"
          d="M 20.5,23.5 C 18.7354,24.4614 16.7354,24.7947 14.5,24.5C 15.562,21.4844 16.7286,18.4844 18,15.5C 19.1356,18.0964 19.969,20.763 20.5,23.5 Z"
        /></g>
        <g><path
          fill="#6a8491"
          d="M 43.5,44.5 C 43.4431,43.391 43.1098,42.391 42.5,41.5C 46.3171,39.3756 46.3171,37.0423 42.5,34.5C 43.2421,33.7132 44.0754,33.0465 45,32.5C 47.8245,36.6749 49.9912,36.3416 51.5,31.5C 47.2172,30.5078 42.8839,30.1744 38.5,30.5C 38.1667,29.1667 37.8333,27.8333 37.5,26.5C 40.5,26.5 43.5,26.5 46.5,26.5C 46.5,25.5 46.5,24.5 46.5,23.5C 47.8333,23.5 49.1667,23.5 50.5,23.5C 50.5,24.5 50.5,25.5 50.5,26.5C 53.5,26.5 56.5,26.5 59.5,26.5C 59.5,27.8333 59.5,29.1667 59.5,30.5C 58.1667,30.5 56.8333,30.5 55.5,30.5C 54.7263,33.3809 53.3929,36.0476 51.5,38.5C 52.5794,40.543 54.246,41.8763 56.5,42.5C 57.7445,43.9554 57.5778,45.2887 56,46.5C 53.5426,45.0222 51.0426,43.6888 48.5,42.5C 46.8228,43.1869 45.1561,43.8535 43.5,44.5 Z"
        /></g>
        <g><path
          fill="#93c298"
          d="M 20.5,23.5 C 21.0431,23.56 21.3764,23.8933 21.5,24.5C 19.0268,25.7969 16.6934,25.7969 14.5,24.5C 16.7354,24.7947 18.7354,24.4614 20.5,23.5 Z"
        /></g>
        <g><path
          fill="#e5eae8"
          d="M 38.5,30.5 C 42.8839,30.1744 47.2172,30.5078 51.5,31.5C 49.9912,36.3416 47.8245,36.6749 45,32.5C 44.0754,33.0465 43.2421,33.7132 42.5,34.5C 46.3171,37.0423 46.3171,39.3756 42.5,41.5C 40.938,38.0184 39.6047,34.3517 38.5,30.5 Z"
        /></g>
        <g><path
          fill="#f0f1f1"
          d="M 32.5,11.5 C 42.9154,11.1917 53.2487,11.525 63.5,12.5C 63.5,28.8333 63.5,45.1667 63.5,61.5C 62.5,61.8333 61.8333,62.5 61.5,63.5C 52.5,63.5 43.5,63.5 34.5,63.5C 34.5,63.1667 34.5,62.8333 34.5,62.5C 38.1803,58.817 41.5136,54.817 44.5,50.5C 45.8333,49.8333 45.8333,49.1667 44.5,48.5C 43.7659,47.2921 43.4326,45.9587 43.5,44.5C 45.1561,43.8535 46.8228,43.1869 48.5,42.5C 51.0426,43.6888 53.5426,45.0222 56,46.5C 57.5778,45.2887 57.7445,43.9554 56.5,42.5C 54.246,41.8763 52.5794,40.543 51.5,38.5C 53.3929,36.0476 54.7263,33.3809 55.5,30.5C 56.8333,30.5 58.1667,30.5 59.5,30.5C 59.5,29.1667 59.5,27.8333 59.5,26.5C 56.5,26.5 53.5,26.5 50.5,26.5C 50.5,25.5 50.5,24.5 50.5,23.5C 49.1667,23.5 47.8333,23.5 46.5,23.5C 46.5,24.5 46.5,25.5 46.5,26.5C 43.5,26.5 40.5,26.5 37.5,26.5C 35.2613,21.7841 33.5946,16.7841 32.5,11.5 Z"
        /></g>
        <g><path
          fill="#2d9397"
          d="M 44.5,48.5 C 45.8333,49.1667 45.8333,49.8333 44.5,50.5C 39.5,50.5 34.5,50.5 29.5,50.5C 34.5,49.8333 39.5,49.1667 44.5,48.5 Z"
        /></g>
        <g><path
          fill="#1c66c0"
          d="M 29.5,50.5 C 34.5,50.5 39.5,50.5 44.5,50.5C 41.5136,54.817 38.1803,58.817 34.5,62.5C 32.8346,58.505 31.1679,54.505 29.5,50.5 Z"
        /></g>
      </svg>
    </button>
  </Transition>
</template>

<script setup>
import './TextFieldIcon.scss';
import { ref, computed, onMounted, watch } from 'vue';
import { useResourceTracker } from '@/composables/core/useResourceTracker.js';
import { useUnifiedI18n } from '@/composables/shared/useUnifiedI18n.js';
import { useMobileStore } from '@/store/modules/mobile.js';
import { useSettingsStore } from '@/features/settings/stores/settings.js';

// Use the new Vue composable for automatic cleanup
const tracker = useResourceTracker('text-field-icon-component')
const mobileStore = useMobileStore();
const settingsStore = useSettingsStore();

// i18n
const { t } = useUnifiedI18n();

const props = defineProps({
  id: { type: String, required: true },
  position: { type: Object, required: true },
  disabled: { type: Boolean, default: false },
  visible: { type: Boolean, default: true },
  size: { type: String, default: 'medium', validator: (value) => ['small', 'medium', 'large'].includes(value) },
  targetElement: { type: Object, default: null }, 
  attachmentMode: { type: String, default: 'smart' },
  positioningMode: { type: String, default: 'absolute', validator: (value) => ['fixed', 'absolute'].includes(value) },
  darkThemeOverride: { type: Boolean, default: undefined }
});

const emit = defineEmits(['click', 'hover', 'focus', 'position-updated']);

const isHovering = ref(false);
const isActive = ref(false);
const isFocused = ref(false);
const isFullscreen = computed(() => mobileStore.isFullscreen);
const isDarkTheme = computed(() => props.darkThemeOverride ?? settingsStore.isDarkTheme);
const collapsed = computed(() => !isHovering.value && !isFocused.value && (props.position.width || 28) !== 32);

// Internal position state for smooth updates
const internalPosition = ref({ ...props.position });
const internalVisible = ref(props.visible);
const isSmoothFollowing = ref(false);

// Watch for position prop changes
watch(() => props.position, (newPosition) => {
  if (newPosition && (newPosition.top !== internalPosition.value.top || newPosition.left !== internalPosition.value.left)) {
    internalPosition.value = { ...newPosition };
    emit('position-updated', { id: props.id, position: newPosition });
  }
}, { deep: true });

// Watch for visibility changes
watch(() => props.visible, (newVisible) => {
  internalVisible.value = newVisible;
});
watch(() => internalVisible.value && !isFullscreen.value, (visible) => {
  if (!visible) {
    isHovering.value = false;
    isFocused.value = false;
  }
});

const computedClasses = computed(() => ({
  'is-hovering': isHovering.value,
  'is-active': isActive.value,
  'is-focused': isFocused.value,
  'is-collapsed': collapsed.value,
  'is-disabled': props.disabled,
  dark: isDarkTheme.value,
  [`placement-${props.position.placement}`]: props.position.placement,
  [`size-${internalPosition.value.width === 24 ? 'small' : internalPosition.value.width === 32 ? 'mobile' : props.size}`]: true,
  'smart-attached': props.attachmentMode === 'smart'
}));

const computedStyle = computed(() => {
  const baseStyle = {
    position: props.positioningMode,
    top: `${internalPosition.value.top}px`,
    left: `${internalPosition.value.left}px`,
  };

  if (isSmoothFollowing.value) {
    baseStyle.transition = 'none';
    baseStyle.willChange = 'transform';
    baseStyle.transform = 'translateZ(0)';
  }

  return baseStyle;
});

const onClick = (event) => {
  if (props.disabled) return;
  event.preventDefault();
  event.stopPropagation();
  isActive.value = true;
  tracker.trackTimeout(() => { isActive.value = false; }, 150);
  emit('click', props.id, event);
};

const onMouseDown = (event) => {
  // Prevent focus loss from the text field
  event.preventDefault();
  event.stopPropagation();
};

const onMouseUp = (event) => {
  event.stopPropagation();
};

const onMouseEnter = (event) => {
  if (props.disabled) return;
  isHovering.value = true;
  emit('hover', { id: props.id, type: 'enter', event });
};

const onMouseLeave = (event) => {
  isHovering.value = false;
  emit('hover', { id: props.id, type: 'leave', event });
};

const onFocus = (event) => {
  if (props.disabled) return;
  isFocused.value = true;
  emit('focus', { id: props.id, type: 'focus', event });
};

const onBlur = (event) => {
  isFocused.value = false;
  emit('focus', { id: props.id, type: 'blur', event });
};

const onKeydown = (event) => {
  if (props.disabled) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    onClick(event);
  }
};

const updatePosition = (newPosition) => {
  internalPosition.value = { ...newPosition };
  emit('position-updated', { id: props.id, position: newPosition });
};

const show = () => { internalVisible.value = true; };
const hide = () => { internalVisible.value = false; };
const forceUpdate = () => { internalPosition.value = { ...internalPosition.value }; };
const enableSmoothFollowing = () => { isSmoothFollowing.value = true; };
const disableSmoothFollowing = () => { isSmoothFollowing.value = false; };
const updatePositionImmediate = (newPosition) => { internalPosition.value = { ...newPosition }; };

defineExpose({
  updatePosition,
  updatePositionImmediate,
  show,
  hide,
  forceUpdate,
  enableSmoothFollowing,
  disableSmoothFollowing,
  getPosition: () => internalPosition.value,
  isVisible: () => internalVisible.value,
  isSmoothFollowing: () => isSmoothFollowing.value
});

onMounted(() => {
  internalPosition.value = { ...props.position };
  internalVisible.value = props.visible;
});
</script>
