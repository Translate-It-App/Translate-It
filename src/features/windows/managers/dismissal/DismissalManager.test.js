import { beforeEach, describe, expect, it, vi } from "vitest";
import { DismissalManager } from "./DismissalManager.js";

const mocks = vi.hoisted(() => ({
  dismissIcon: vi.fn(),
  dismissWindow: vi.fn(),
  emit: vi.fn(),
}));

vi.mock("@/core/PageEventBus.js", () => ({
  WindowsManagerEvents: {
    dismissIcon: mocks.dismissIcon,
    dismissWindow: mocks.dismissWindow,
  },
  pageEventBus: { emit: mocks.emit },
}));

describe("DismissalManager forced dismissal", () => {
  let state;
  let facade;
  let manager;

  beforeEach(() => {
    vi.clearAllMocks();
    state = {
      isIconMode: false,
      isVisible: true,
      activeWindowId: "window-1",
      originalText: "sensitive source",
      setVisible: vi.fn((visible) => { state.isVisible = visible; }),
      clearIconClickContext: vi.fn(),
      setTranslationCancelled: vi.fn(),
      reset: vi.fn(() => {
        state.isVisible = false;
        state.activeWindowId = null;
      }),
    };
    facade = {
      _lastDismissTime: Date.now(),
      _isDismissing: false,
      displayManager: { shouldUseMobileUI: () => false },
      isTextFieldElement: () => false,
      _removeDismissListener: vi.fn(),
    };
    manager = new DismissalManager(facade, {
      state,
      translationHandler: { cancelAllTranslations: vi.fn() },
    });
  });

  it("bypasses the recent-dismissal throttle for a blocked source with no result", async () => {
    await manager.dismiss(false);
    expect(state.reset).not.toHaveBeenCalled();
    expect(mocks.dismissWindow).not.toHaveBeenCalled();

    await manager.dismiss(false, false, true);

    expect(mocks.dismissWindow).toHaveBeenCalledWith("window-1", false);
    expect(state.reset).toHaveBeenCalledOnce();
  });
});
