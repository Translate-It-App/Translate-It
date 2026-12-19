// src/managers/core/NotificationManager.js

import { pageEventBus } from '@/core/PageEventBus.js';
import ResourceTracker from '@/core/memory/ResourceTracker.js';
import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import browser from 'webextension-polyfill';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';

const FIELD_NOTIFICATION_MAX_AGE = 210_000;
let fieldDocument;

/**
 * NotificationManager (v2)
 * A lightweight wrapper for showing in-page notifications via the UI Host.
 * This class provides a clean API for other content-script modules.
 * It determines the correct way to show a notification based on the context.
 */
export default class NotificationManager extends ResourceTracker {
  constructor() {
    super('notification-manager');
    this.logger = getScopedLogger(LOG_COMPONENTS.NOTIFICATIONS, 'NotificationManager');
    this.activeStatusId = null;
    this.fieldNotificationContext = null;
  }

  setFieldNotificationContext(context) {
    this.fieldNotificationContext = context;
    if (context?.owner) context.owner.notificationRevision ||= 0;
    if (context && window !== window.top && fieldDocument?.token !== context.documentToken) {
      const lifecycle = { token: context.documentToken, generation: 0, hidden: false };
      fieldDocument = lifecycle;
      const sendLifecycle = kind => browser.runtime.sendMessage({
        action: MessageActions.FIELD_NOTIFICATION_RELAY,
        data: { kind, documentToken: lifecycle.token },
      });
      window.addEventListener('pagehide', (event) => {
        if (event.isTrusted === false) return;
        lifecycle.hidden = true;
        lifecycle.generation += 1;
        const kind = event.persisted ? 'suspend' : 'teardown';
        void sendLifecycle(kind).catch(() => {});
      });
      window.addEventListener('pageshow', (event) => {
        if (!event.persisted || event.isTrusted === false) return;
        lifecycle.hidden = false;
        const generation = lifecycle.generation;
        const deadline = Date.now() + FIELD_NOTIFICATION_MAX_AGE;
        const resume = async (attempt = 0) => {
          if (lifecycle.generation !== generation || Date.now() >= deadline) return;
          try {
            if ((await sendLifecycle('resume'))?.success === true) return;
          } catch { /* the restored frame may not be reachable yet */ }
          await new Promise(resolve => setTimeout(resolve, Math.min(250 * (2 ** attempt), 8_000)));
          return resume(attempt + 1);
        };
        lifecycle.resume = resume();
      });
    }
  }

  sendFieldNotification(data) {
    const context = this.fieldNotificationContext;
    if (!context?.owner || window === window.top) return false;
    const lifecycle = fieldDocument;
    if (lifecycle?.hidden) return true;
    const generation = lifecycle?.generation;
    const expiresAt = Date.now() + (
      data.kind === 'dismiss' || data.persistent
        ? FIELD_NOTIFICATION_MAX_AGE
        : Math.min(Math.max(Number(data.duration) || 4000, 1), FIELD_NOTIFICATION_MAX_AGE)
    );
    const payload = {
      documentToken: context.documentToken,
      operationId: context.operationId,
      revision: ++context.owner.notificationRevision,
      ...data,
      expiresAt,
    };
    const deliver = async (attempt = 0) => {
      if (lifecycle?.resume) await lifecycle.resume;
      if (fieldDocument !== lifecycle || lifecycle?.generation !== generation || Date.now() >= expiresAt) return;
      try {
        const response = await browser.runtime.sendMessage({
          action: MessageActions.FIELD_NOTIFICATION_RELAY,
          data: payload,
        });
        if (response?.success === true) return;
      } catch { /* retry while the bounded delivery window is live */ }
      const delay = Math.min(250 * (2 ** attempt), 8_000);
      setTimeout(() => void deliver(attempt + 1), delay);
    };
    void deliver();
    return true;
  }

  /**
   * Shows a notification.
   *
   * @param {string} message The message to display.
   * @param {('error'|'warning'|'success'|'info'|'status'|'revert'|'select-element')} [type='info'] The type of notification.
   * @param {number|null} [duration=4000] The duration in ms. Use Infinity for persistent notifications.
   * @param {Object} [options={}] Additional options for the notification.
   * @param {boolean} [options.persistent=false] Whether the notification should be persistent.
   * @param {boolean} [options.hasCheckbox=false] Whether to show a checkbox.
   * @param {string} [options.checkboxLabel=''] Label for the checkbox.
   * @param {Array} [options.actions=[]] Array of action objects {label, eventName, onClick, handler}.
   * @param {string} [options.id] Optional specific ID for the notification.
   * @returns {string} A unique ID for the notification.
   */
  show(message, type = 'info', duration = 4000, options = {}) {
    const toastId = options.id
      || (this.fieldNotificationContext && window !== window.top
        ? `field-${this.fieldNotificationContext.documentToken}-${this.fieldNotificationContext.operationId}`
        : `${type}-${Date.now()}`);

    const detail = {
      id: toastId,
      message,
      type,
      duration: options.persistent || duration === Infinity || duration === 0 ? Infinity : duration,
      persistent: options.persistent || duration === Infinity || duration === 0 || false,
      hasCheckbox: options.hasCheckbox || false,
      checkboxLabel: options.checkboxLabel || '',
      actions: options.actions || []
    };

    const logLevel = type === 'error' ? 'error' : 'info';
    this.logger[logLevel](`[Notification] Showing ${type} notification: ${message}`);
    
    if (options.topFrame || !this.sendFieldNotification({ kind: options.isUpdate ? 'update' : 'show', ...detail })) {
      const eventBus = options.topFrame ? this.getTopFrameEventBus() : null;
      (eventBus || pageEventBus).emit('show-notification', detail);
    }

    return toastId;
  }

  getTopFrameEventBus() {
    try {
      const top = window.top;
      return {
        emit: (event, detail) => {
          try {
            top.dispatchEvent(new window.CustomEvent(event, { detail }));
          } catch {
            pageEventBus.emit(event, detail);
          }
        },
      };
    } catch {
      return null;
    }
  }

  /**
   * Shows a status/loading notification. 
   * If a status notification is already showing, it updates it.
   * 
   * @param {string} message The status message.
   * @param {Object} [options={}] Additional options.
   * @returns {string} The notification ID.
   */
  showStatus(message, options = {}) {
    if (this.activeStatusId) {
      return this.update(this.activeStatusId, message, { type: 'status', ...options });
    }

    this.activeStatusId = this.show(message, 'status', 0, { 
      persistent: true, 
      ...options 
    });
    
    return this.activeStatusId;
  }

  /**
   * Updates an existing notification.
   * 
   * @param {string} toastId The ID of the notification to update.
   * @param {string} message New message.
   * @param {Object} [options={}] New options.
   * @returns {string} The notification ID.
   */
  update(toastId, message, options = {}) {
    this.logger.debug(`[Notification] Updating notification ${toastId}: ${message}`);
    
    const detail = {
      id: toastId,
      message,
      type: options.type || 'info',
      duration: options.persistent || options.duration === Infinity ? Infinity : (options.duration || 4000),
      persistent: options.persistent || false,
      actions: options.actions || [],
      isUpdate: true
    };

    if (!this.sendFieldNotification({ kind: 'update', ...detail })) pageEventBus.emit('show-notification', detail);
    return toastId;
  }

  /**
   * Dismisses a notification by its ID.
   * @param {string} toastId The ID of the notification to dismiss.
   */
  dismiss(toastId) {
    if (!toastId) return;
    
    if (toastId === this.activeStatusId) {
      this.activeStatusId = null;
    }

    this.logger.info(`[Notification] Dismissing notification: ${toastId}`);
    if (!this.sendFieldNotification({ kind: 'dismiss', id: toastId })) pageEventBus.emit('dismiss_notification', { id: toastId });
  }

  /**
   * Dismisses all currently visible notifications.
   */
  dismissAll() {
    this.activeStatusId = null;
    this.logger.info('[Notification] Dismissing all notifications');
    pageEventBus.emit('dismiss_all_notifications');
  }

  cleanup() {
    this.fieldNotificationContext = null;
    this.activeStatusId = null;
    super.cleanup();
  }
}
