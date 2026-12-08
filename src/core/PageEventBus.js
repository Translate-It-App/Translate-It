/**
 * PageEventBus.js
 * A simple, lightweight event bus for communication within the same page context.
 * This is used for communication between our vanilla JS content scripts and the
 * in-page Vue UI Host application.
 */
class EventBus {
  constructor() {
    // Use window as the global event bus. This is often more reliable than document
    // for cross-bundle communication in extension content scripts.
    this.bus = typeof window !== "undefined" ? window : null;
    this.ownerDocument = typeof document !== "undefined" ? document : null;

    // Store wrapped callbacks for proper removal
    this.wrappedCallbacks = new Map();
  }

  on(event, callback) {
    if (!this.bus) return; // Do nothing in non-document contexts (e.g., background script)

    const wrappedCallback = (e) => {
      try {
        callback(e.detail);
      } catch (err) {
        // Handle context-related errors silently to prevent console spam after invalidation
        const isContext = (err?.message || err || "").toLowerCase().includes("extension context invalidated");
        if (!isContext) {
          console.error(`[PageEventBus] Error in listener for ${event}:`, err);
        }
      }
    };

    // Store mapping from original callback to wrapped callback
    if (!this.wrappedCallbacks.has(event)) {
      this.wrappedCallbacks.set(event, new Map());
    }
    this.wrappedCallbacks.get(event).set(callback, wrappedCallback);

    this.bus.addEventListener(event, wrappedCallback);

    // Return unsubscribe function
    return () => this.off(event, callback);
  }

  off(event, callback) {
    if (!this.bus) return;

    const eventCallbacks = this.wrappedCallbacks.get(event);
    if (eventCallbacks && eventCallbacks.has(callback)) {
      const wrappedCallback = eventCallbacks.get(callback);
      this.bus.removeEventListener(event, wrappedCallback);
      eventCallbacks.delete(callback);

      if (eventCallbacks.size === 0) {
        this.wrappedCallbacks.delete(event);
      }
    }
  }

  emit(event, detail = {}) {
    if (!this.bus) return;
    this.bus.dispatchEvent(new CustomEvent(event, { detail }));
  }
}

// Create the instance, but favor an existing window instance for cross-bundle singleton behavior
const createEventBusInstance = () => {
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    const candidate = window.pageEventBus;
    if (
      candidate?.bus === window &&
      candidate.ownerDocument === document &&
      typeof candidate.on === "function" &&
      typeof candidate.off === "function" &&
      typeof candidate.emit === "function"
    ) {
      return candidate;
    }
  }
  return new EventBus();
};

export const pageEventBus = createEventBusInstance();

// Attach to window for global access (fix for cross-context event delivery)
if (typeof window !== "undefined") {
  window.pageEventBus = pageEventBus;
}

// WindowsManager essential event constants
export const WINDOWS_MANAGER_EVENTS = {
  // Core window management
  SHOW_WINDOW: "windows-manager-show-window",
  UPDATE_WINDOW: "windows-manager-update-window",
  SHOW_ICON: "windows-manager-show-icon",
  DISMISS_WINDOW: "windows-manager-dismiss-window",
  DISMISS_ICON: "windows-manager-dismiss-icon",

  // Mobile specific
  SHOW_MOBILE_SHEET: "windows-manager-show-mobile-sheet",

  // Element Translation Sync
  ELEMENT_TRANSLATIONS_AVAILABLE: "element-translations-available",
  ELEMENT_TRANSLATIONS_CLEARED: "element-translations-cleared",

  // Settings
  OPEN_SETTINGS: "open-options-page",

  // Icon interaction
  ICON_CLICKED: "windows-manager-icon-clicked",
};

// Helper functions for essential WindowsManager events
export const WindowsManagerEvents = {
  // Core window management
  showWindow: (detail) =>
    pageEventBus.emit(WINDOWS_MANAGER_EVENTS.SHOW_WINDOW, detail),
  updateWindow: (id, detail) =>
    pageEventBus.emit(WINDOWS_MANAGER_EVENTS.UPDATE_WINDOW, { id, ...detail }),
  showIcon: (detail) =>
    pageEventBus.emit(WINDOWS_MANAGER_EVENTS.SHOW_ICON, detail),
  dismissWindow: (id, withAnimation = true) =>
    pageEventBus.emit(WINDOWS_MANAGER_EVENTS.DISMISS_WINDOW, {
      id,
      withAnimation,
    }),
  dismissIcon: (id) =>
    pageEventBus.emit(WINDOWS_MANAGER_EVENTS.DISMISS_ICON, { id }),
  showMobileSheet: (detail) =>
    pageEventBus.emit(WINDOWS_MANAGER_EVENTS.SHOW_MOBILE_SHEET, detail),

  // Icon interactions
  iconClicked: (detail) =>
    pageEventBus.emit(WINDOWS_MANAGER_EVENTS.ICON_CLICKED, detail),
};

// Page Translation Hover events
export const PAGE_TRANSLATION_EVENTS = {
  SHOW_TOOLTIP: "page-translation-show-tooltip",
  HIDE_TOOLTIP: "page-translation-hide-tooltip",
  UPDATE_TOOLTIP_POSITION: "page-translation-update-tooltip-position",
};

export const PageTranslationEvents = {
  showTooltip: (detail) =>
    pageEventBus.emit(PAGE_TRANSLATION_EVENTS.SHOW_TOOLTIP, detail),
  hideTooltip: () => pageEventBus.emit(PAGE_TRANSLATION_EVENTS.HIDE_TOOLTIP),
  updateTooltipPosition: (detail) =>
    pageEventBus.emit(PAGE_TRANSLATION_EVENTS.UPDATE_TOOLTIP_POSITION, detail),
};
