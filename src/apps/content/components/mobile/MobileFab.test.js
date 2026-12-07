import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { pageEventBus } from "@/core/PageEventBus.js";
import { SELECTION_EVENTS } from "@/features/text-selection/events/SelectionEvents.js";
import MobileFab from "./MobileFab.vue";

const mocks = vi.hoisted(() => ({
  showMobileSheet: vi.fn(),
  openSheet: vi.fn(),
}));

vi.mock("@/utils/ui/styleInjector.js", () => ({
  injectStylesToShadowRoot: vi.fn(),
}));
vi.mock("@/store/modules/mobile.js", () => ({
  useMobileStore: () => ({
    pageTranslationData: {},
    selectionData: { text: "" },
    activeView: null,
    openSheet: mocks.openSheet,
  }),
}));
vi.mock("@/features/settings/stores/settings.js", () => ({
  useSettingsStore: () => ({ settings: {} }),
}));
vi.mock("@/shared/storage/core/StorageCore.js", () => ({
  storageManager: {
    get: vi.fn().mockResolvedValue({
      MOBILE_FAB_POSITION: { y: 200, side: "right" },
    }),
    set: vi.fn(),
  },
}));
vi.mock("@/composables/shared/useUnifiedI18n.js", () => ({
  useUnifiedI18n: () => ({ t: (key) => key }),
}));
vi.mock("@/composables/core/useResourceTracker.js", () => ({
  useResourceTracker: () => ({
    addEventListener: (target, event, callback, options) =>
      typeof target.on === "function"
        ? target.on(event, callback)
        : target.addEventListener(event, callback, options),
    trackTimeout: (callback, delay) => setTimeout(callback, delay),
    trackResource: vi.fn(),
    cleanup: vi.fn(),
  }),
}));
vi.mock("@/utils/browser/compatibility.js", () => ({
  deviceDetector: { isMobile: () => false },
}));
vi.mock("@/shared/logging/logger.js", () => ({
  getScopedLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("@/core/extensionContext.js", () => ({
  default: {
    isContextError: () => false,
    handleContextError: vi.fn(),
  },
}));
vi.mock("@/components/shared/PageTranslationStatus.vue", () => ({
  default: { template: "<span />" },
}));
vi.mock("@/core/content-scripts/chunks/lazy-styles.js", () => ({
  sheetUiStyles: "",
}));

describe("MobileFab selection sensitivity", () => {
  let wrapper;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.windowsManagerInstance;
    vi.restoreAllMocks();
  });

  const mountFab = async () => {
    wrapper = mount(MobileFab);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(200);
    await flushPromises();
    window.windowsManagerInstance = {
      _showMobileSheet: mocks.showMobileSheet,
    };
    return wrapper;
  };

  it("does not stringify a sensitive live fallback selection", async () => {
    vi.useFakeTimers();
    const field = document.createElement("input");
    field.setAttribute("autocomplete", "cc-number");
    document.body.append(field);
    const selection = {
      anchorNode: field,
      focusNode: field,
      rangeCount: 0,
      toString: vi.fn(() => "4111111111111111"),
    };
    vi.spyOn(window, "getSelection").mockReturnValue(selection);

    try {
      const fab = await mountFab();
      await fab.find(".mobile-fab").trigger("click");
      expect(selection.toString).not.toHaveBeenCalled();
      expect(mocks.showMobileSheet).not.toHaveBeenCalled();
    } finally {
      field.remove();
      vi.useRealTimers();
    }
  });

  it("does not fall back to live selection when an event-owned source is blocked", async () => {
    vi.useFakeTimers();
    const canSubmitSelection = vi.fn(() => false);
    const selection = { toString: vi.fn(() => "unrelated live selection") };
    vi.spyOn(window, "getSelection").mockReturnValue(selection);

    try {
      const fab = await mountFab();
      pageEventBus.emit(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, {
        text: "captured source",
        options: { canSubmitSelection },
      });
      await fab.find(".mobile-fab").trigger("click");

      expect(canSubmitSelection).toHaveBeenCalledOnce();
      expect(selection.toString).not.toHaveBeenCalled();
      expect(mocks.showMobileSheet).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
