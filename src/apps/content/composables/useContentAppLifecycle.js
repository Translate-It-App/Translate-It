import { onMounted, onUnmounted, watchEffect } from 'vue';
import browser from 'webextension-polyfill';
import { ToastIntegration } from '@/shared/toast/ToastIntegration.js';
import NotificationManager from '@/core/managers/core/NotificationManager.js';
import { getSelectElementNotificationManager } from '@/features/element-selection/SelectElementNotificationManager.js';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import { WINDOWS_MANAGER_EVENTS } from '@/core/PageEventBus.js';
import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import ExtensionContextManager from '@/core/extensionContext.js';
import { UI_HOST_IDS } from '@/shared/constants/ui.js';
import { applyTheme } from '@/utils/ui/theme.js';

const logger = getScopedLogger(LOG_COMPONENTS.CONTENT_APP, 'useContentAppLifecycle');
let latestMountGeneration = 0;
let currentToastOwner = null;

/**
 * Composable for managing the lifecycle of the ContentApp.
 * Handles initialization of settings, managers, and cleanup on navigation.
 * 
 * @param {Object} options - Configuration options
 * @param {Object} options.settingsStore - The settings store instance
 * @param {Object} options.tracker - Resource tracker for event listeners
 * @param {Function} options.updateToastRTL - Function to initialize RTL
 * @param {Function} options.onNavigationCleanup - Callback for navigation cleanup
 * @returns {Object} Lifecycle state and methods
 */
export function useContentAppLifecycle({ 
  settingsStore, 
  tracker, 
  updateToastRTL,
  onNavigationCleanup 
}) {
  let toastIntegration = null;
  let selectElementNotificationManager = null;
  const toastOwner = Symbol('content-app-toast-owner');
  let isMounted = false;
  let mountGeneration = null;
  const isCurrentMount = () => isMounted && mountGeneration === latestMountGeneration;

  const getHostElement = () => document.getElementById(UI_HOST_IDS.MAIN) || document.getElementById(UI_HOST_IDS.IFRAME);

  // Apply theme specifically to our shadow host element, not the host page document root
  const host = getHostElement();
  if (host) {
    applyTheme(settingsStore.settings.THEME || 'auto', host);
  }

  watchEffect(() => {
    if (!settingsStore.isInitialized) {
      return;
    }

    const hostEl = getHostElement();
    if (hostEl) {
      applyTheme(settingsStore.isDarkTheme ? 'dark' : 'light', hostEl);
    }
  });

  /**
   * Initializes all required managers and services
   */
  const initializeApp = async () => {
    logger.info('ContentApp: initialization started');
    if (!isCurrentMount()) return;
    
    // 1. Ensure settings are loaded
    if (!settingsStore.isInitialized) {
      logger.debug('ContentApp: Loading settings store...');
      await settingsStore.loadSettings();
      if (!isCurrentMount()) return;
      logger.debug('ContentApp: Settings store loaded');
    }

    if (!isCurrentMount()) return;
    const pageEventBus = window.pageEventBus;
    if (!pageEventBus) return;

    // 2. Initialize Toast Integration
    try {
      if (!isCurrentMount()) return;
      logger.debug('ContentApp: Initializing ToastIntegration...');
      toastIntegration = ToastIntegration.createSingleton(pageEventBus);
      toastIntegration.initialize();
      currentToastOwner = toastOwner;
      logger.debug('ContentApp: ToastIntegration initialized');
    } catch (error) {
      logger.warn('ToastIntegration initialization failed:', error);
    }

    // Select Element owns this manager itself in iframes; avoid a second ContentApp owner there.
    if (window === window.top && isCurrentMount()) {
      try {
        logger.debug('ContentApp: Initializing SelectElementNotificationManager...');
        const notificationManager = new NotificationManager();
        const manager = await getSelectElementNotificationManager(notificationManager);
        if (!isCurrentMount()) return;
        selectElementNotificationManager = manager;
        logger.debug('ContentApp: SelectElementNotificationManager initialized');
      } catch (error) {
        logger.warn('Failed to initialize SelectElementNotificationManager:', error);
      }
    }

    // 4. CRITICAL: Initialize RTL for toasts
    if (updateToastRTL) {
      if (!isCurrentMount()) return;
      await updateToastRTL();
      if (!isCurrentMount()) return;
      logger.debug('ContentApp: RTL initialized');
    }
  };

  /**
   * Sets up general application event listeners
   */
  const setupGeneralListeners = () => {
    const pageEventBus = window.pageEventBus;
    if (!pageEventBus) return;

    // Open Options Page
    tracker.addEventListener(pageEventBus, WINDOWS_MANAGER_EVENTS.OPEN_SETTINGS, async (detail) => {
      try {
        logger.info('Received open-options-page event:', detail);
        const anchor = detail?.section || detail?.anchor;
        
        await browser.runtime.sendMessage({
          action: MessageActions.OPEN_OPTIONS_PAGE,
          data: { anchor }
        });
      } catch (err) {
        if (ExtensionContextManager.isContextError(err)) {
          ExtensionContextManager.handleContextError(err, 'ContentApp:open-settings', {
            notifyUser: true,
          });
        } else {
          logger.error('Error opening options page:', err);
        }
      }
    });

    // Navigation Cleanup
    tracker.addEventListener(pageEventBus, 'navigation-detected', (detail) => {
      logger.info('Navigation detected, cleaning up UI state:', detail);
      if (onNavigationCleanup) {
        onNavigationCleanup(detail);
      }
    });

    // Mounted Test Event
    tracker.addEventListener(pageEventBus, 'ui-host-mounted', () => {
      logger.info('Successfully received the ui-host-mounted test event!');
    });

    tracker.addEventListener(browser.runtime.onMessage, 'addListener', (message) => {
      if (!message || message.action !== 'THEME_CHANGED') {
        return false;
      }

      const theme = message.payload?.theme;
      if (!theme) {
        return false;
      }

      logger.debug('Theme changed from options:', theme);
      settingsStore.updateSettingLocally('THEME', theme);
      const hostEl = getHostElement();
      if (hostEl) {
        applyTheme(theme, hostEl);
      }
      return false;
    });

  };

  onMounted(async () => {
    isMounted = true;
    mountGeneration = ++latestMountGeneration;
    await initializeApp();
    if (!isCurrentMount()) return;
    setupGeneralListeners();
    logger.debug('ContentApp Lifecycle: initialization complete');
  });

  onUnmounted(async () => {
    isMounted = false;
    logger.info('ContentApp Lifecycle: unmounting component');

    // Shutdown toast integration
    try {
      if (toastIntegration && currentToastOwner === toastOwner) {
        currentToastOwner = null;
        toastIntegration.shutdown();
      }
    } catch (error) {
      logger.warn('Error shutting down ToastIntegration:', error);
    }

    // Cleanup SelectElement Notification Manager
    try {
      if (selectElementNotificationManager) {
        await selectElementNotificationManager.cleanup();
        const { SelectElementNotificationManager } = await import('@/features/element-selection/SelectElementNotificationManager.js');
        SelectElementNotificationManager.clearInstance();
      }
    } catch (error) {
      logger.warn('Error cleaning up SelectElementNotificationManager:', error);
    }
  });

  return {
    toastIntegration,
    selectElementNotificationManager
  };
}
