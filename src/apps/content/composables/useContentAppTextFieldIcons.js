import { ref, onBeforeUnmount, onMounted } from 'vue';
import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { pageEventBus } from '@/core/PageEventBus.js';

const logger = getScopedLogger(LOG_COMPONENTS.CONTENT_APP, 'useContentAppTextFieldIcons');

/**
 * Composable for managing TextFieldIcon components in the ContentApp.
 * Handles their registration, positioning updates, and visibility.
 * 
 * @param {Object} tracker - Resource tracker for event listeners
 * @returns {Object} State and methods for icon management
 */
export function useContentAppTextFieldIcons(tracker, onTextFieldIconsReady) {
  const activeIcons = ref([]); // Stores { id, position, visible, targetElement, attachmentMode } for each icon
  const iconRefs = ref(new Map()); // Stores Vue component references
  const registered = [];

  onBeforeUnmount(() => {
    for (const [event, handler] of registered) pageEventBus.off(event, handler);
    registered.length = 0;
  });

  /**
   * Icon reference management helper
   * 
   * @param {string} iconId - Unique ID of the icon
   * @param {HTMLElement|null} el - Component instance or null
   */
  const setIconRef = (iconId, el) => {
    if (el) {
      iconRefs.value.set(iconId, el);
    } else {
      iconRefs.value.delete(iconId);
    }
  };

  /**
   * Retrieves a component reference for an icon
   * 
   * @param {string} iconId - Unique ID of the icon
   * @returns {Object|undefined} Component reference
   */
  const getIconRef = (iconId) => {
    return iconRefs.value.get(iconId);
  };

  /**
   * Handler for icon click events
   */
  const onIconClick = (id) => {
    logger.info(`TextFieldIcon clicked: ${id}`);
    if (pageEventBus) {
      pageEventBus.emit('text-field-icon-clicked', { id });
    }
  };

  const onIconFocus = (detail) => {
    if (detail?.type === 'blur') pageEventBus?.emit('text-field-icon-focus-changed', detail);
  };

  /**
   * Handler for icon position update events from the component
   */
  const onIconPositionUpdated = (data) => {
    logger.debug(`TextFieldIcon position updated:`, data);
  };

  onMounted(() => {
    const pageEventBus = window.pageEventBus;
    if (!pageEventBus || pageEventBus.bus !== window
        || typeof pageEventBus.on !== 'function'
        || typeof pageEventBus.off !== 'function') {
      return;
    }

    const register = (event, handler) => {
      registered.push([event, handler]);
      tracker.addEventListener(pageEventBus, event, handler);
    };

    try {
      // Listen for TextFieldIcon registration
      register('add-field-icon', (detail) => {
        // SECURITY/DUPLICATION FIX: Only handle the icon if it's meant for this specific frame.
        const isForThisFrame = detail.targetElement?.ownerDocument === document && detail.targetElement.isConnected;
      
        if (!isForThisFrame) {
          logger.debug('Field icon requested, but target element is not in this frame. Skipping.');
          return;
        }

        logger.info('Event: add-field-icon', detail);
        if (!activeIcons.value.some(icon => icon.id === detail.id)) {
          activeIcons.value.push({
            id: detail.id,
            position: detail.position,
            visible: detail.visible !== false,
            targetElement: detail.targetElement,
            attachmentMode: detail.attachmentMode || 'smart',
            positioningMode: detail.positioningMode || 'absolute'
          });
        }
      });

      // Listen for icon removal
      register('remove-field-icon', (detail) => {
        logger.info('Event: remove-field-icon', detail);
        const iconIndex = activeIcons.value.findIndex(icon => icon.id === detail.id);
        if (iconIndex !== -1) {
          iconRefs.value.delete(detail.id);
          activeIcons.value.splice(iconIndex, 1);
        }
      });

      // Listen for batch removal
      register('remove-all-field-icons', () => {
        logger.info('Event: remove-all-field-icons');
        iconRefs.value.clear();
        activeIcons.value = [];
      });

      // Listen for position updates
      register('update-field-icon-position', (detail) => {
        logger.debug('Event: update-field-icon-position', detail);
        const icon = activeIcons.value.find(icon => icon.id === detail.id);
        if (icon) {
          icon.position = detail.position;
          icon.visible = detail.visible !== false;
        
          const iconComponent = getIconRef(detail.id);
          if (iconComponent) {
            if (iconComponent.updatePositionImmediate) {
              iconComponent.updatePositionImmediate(detail.position);
            } else if (iconComponent.updatePosition) {
              iconComponent.updatePosition(detail.position);
            }

            if (!iconComponent.isSmoothFollowing?.()) {
              iconComponent.enableSmoothFollowing?.();
            }
          }
        }
      });

      // Listen for visibility updates
      register('update-field-icon-visibility', (detail) => {
        const icon = activeIcons.value.find(icon => icon.id === detail.id);
        if (icon) {
          icon.visible = detail.visible;

          const iconComponent = getIconRef(detail.id);
          if (iconComponent) {
            if (detail.visible && iconComponent.show) {
              iconComponent.show();
            } else if (!detail.visible && iconComponent.hide) {
              iconComponent.hide();
            }
          }
        }
      });

      onTextFieldIconsReady?.();
    } catch (error) {
      for (const [event, handler] of registered) {
        try { pageEventBus.off(event, handler); } catch { /* continue listener rollback */ }
      }
      logger.error('Failed to register text-field icon listeners:', error);
    }
  });

  return {
    activeIcons,
    setIconRef,
    getIconRef,
    onIconClick,
    onIconFocus,
    onIconPositionUpdated
  };
}
