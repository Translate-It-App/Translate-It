import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DismissalManager } from "./DismissalManager.js";
import { setUiHostElement } from "@/utils/ui/uiHost.js";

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

describe("DismissalManager listeners inside native modal dialogs", () => {
  let state;
  let facade;
  let manager;
  let dismiss;

  beforeEach(() => {
    state = { isIconMode: true, isVisible: false };
    facade = { _removeDismissListener: vi.fn() };
    manager = new DismissalManager(facade, { state });
    dismiss = vi.spyOn(manager, "dismiss").mockResolvedValue(undefined);
    manager._addDismissListener();
  });

  afterEach(() => {
    document.removeEventListener("click", facade._dismissHandler);
    document.removeEventListener("keydown", facade._escapeKeyHandler);
    setUiHostElement(null);
    document.body.innerHTML = "";
  });

  function placeHost(parent) {
    const host = document.createElement("div");
    parent.appendChild(host);
    setUiHostElement(host);
    return host;
  }

  it("prevents the dialog's Escape default only while the UI host is inside a modal dialog", () => {
    const dialog = document.createElement("dialog");
    dialog.matches = vi.fn((selector) => selector === ":modal");
    document.body.appendChild(dialog);
    placeHost(dialog);

    const inDialog = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    facade._escapeKeyHandler(inDialog);
    expect(inDialog.defaultPrevented).toBe(true);
    expect(dismiss).toHaveBeenCalledOnce();

    const rootHost = placeHost(document.documentElement);
    const ordinary = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    facade._escapeKeyHandler(ordinary);
    expect(ordinary.defaultPrevented).toBe(false);
    expect(dismiss).toHaveBeenCalledTimes(2);
    rootHost.remove();
  });

  it("treats clicks retargeted from a UI host inside a page shadow root as inside clicks", () => {
    const pageHost = document.createElement("div");
    document.body.appendChild(pageHost);
    const host = placeHost(pageHost.attachShadow({ mode: "open" }));
    const button = document.createElement("button");
    host.attachShadow({ mode: "open" }).appendChild(button);

    let insideEvent;
    const capture = (event) => { insideEvent = event; };
    document.addEventListener("click", capture);
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    document.removeEventListener("click", capture);

    expect(insideEvent.target).toBe(pageHost);
    expect(dismiss).not.toHaveBeenCalled();
  });
});
