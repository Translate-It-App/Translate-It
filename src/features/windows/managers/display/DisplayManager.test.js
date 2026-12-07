import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorTypes } from "@/shared/error-management/ErrorTypes.js";
import { WindowsConfig } from "../core/WindowsConfig.js";
import { DisplayManager } from "./DisplayManager.js";
import { EventCoordinator } from "../events/EventCoordinator.js";
import ExtensionContextManager from "@/core/extensionContext.js";

const mocks = vi.hoisted(() => ({
  events: {
    showWindow: vi.fn(),
    showIcon: vi.fn(),
    updateWindow: vi.fn(),
    showMobileSheet: vi.fn(),
    dismissWindow: vi.fn(),
  },
  messageRouter: {
    _broadcastToAllIframes: vi.fn(),
  },
  isFeatureAllowed: vi.fn(),
  getPresentation: vi.fn(),
  getSetting: vi.fn((key, fallback) => fallback),
  handleContextError: vi.fn(),
  isContextError: vi.fn((error) => error?.type === "CONTEXT_INVALID"),
}));

vi.mock("@/shared/logging/logger.js", () => ({
  getScopedLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  })),
}));

vi.mock("@/shared/logging/logConstants.js", () => ({
  LOG_COMPONENTS: { WINDOWS: "windows" },
}));

vi.mock("../core/WindowsConfig.js", () => ({
  WindowsConfig: {
    TIMEOUTS: {
      OUTSIDE_CLICK_DELAY: 1,
    },
  },
}));

vi.mock("@/core/PageEventBus.js", () => ({
  WindowsManagerEvents: mocks.events,
}));

vi.mock("@/shared/managers/SettingsManager.js", () => ({
  default: { get: mocks.getSetting },
}));

vi.mock("@/shared/config/config.js", () => ({
  SelectionTranslationMode: {
    IMMEDIATE: "immediate",
    ON_CLICK: "onClick",
    ON_FAB_CLICK: "onFabClick",
  },
  TranslationMode: {
    ScreenCapture: "screenCapture",
  },
}));

vi.mock("@/core/extensionContext.js", () => ({
  default: {
    isValidSync: vi.fn(() => true),
    handleContextError: mocks.handleContextError,
    isContextError: mocks.isContextError,
  },
}));

vi.mock("@/utils/browser/compatibility.js", () => ({
  deviceDetector: { shouldEnableMobileUI: vi.fn(() => false) },
}));

vi.mock("@/features/exclusion/core/ExclusionChecker.js", () => ({
  default: {
      getInstance: vi.fn(() => ({
      isFeatureAllowed: mocks.isFeatureAllowed,
    })),
  },
}));

vi.mock("@/shared/constants/mobile.js", () => ({
  MOBILE_CONSTANTS: {
    UI_MODE: { AUTO: "auto", MOBILE: "mobile", DESKTOP: "desktop" },
    VIEWS: { SELECTION: "selection" },
    SHEET_STATE: { PEEK: "peek" },
  },
}));

vi.mock("./SelectionWindowErrorPresenter.js", () => ({
  getSelectionWindowErrorPresentation: mocks.getPresentation,
}));

const createState = () => ({
  isProcessing: false,
  isVisible: false,
  isIconMode: false,
  isPinned: false,
  dockMode: "none",
  activeWindowId: null,
  initialLoadingWindowId: null,
  originalText: null,
  activeSelectionSubmission: null,
  provider: "original-provider",
  translationHistory: [],
  historyIndex: -1,
  isTranslationCancelled: false,
  pendingTranslationWindow: false,
  hasActiveElements: true,
  setActiveWindowId: vi.fn((id) => {
    state.activeWindowId = id;
  }),
  setInitialLoadingWindow: vi.fn((id) => { state.initialLoadingWindowId = id; }),
  clearInitialLoadingWindow: vi.fn((id) => {
    if (state.initialLoadingWindowId !== id) return false;
    state.initialLoadingWindowId = null;
    return true;
  }),
  isInitialLoadingWindow: (id = state.activeWindowId) => state.initialLoadingWindowId === id,
  setOriginalText: vi.fn((text) => { state.originalText = text; }),
  setActiveSelectionSubmission: vi.fn((windowId, text, canSubmitSelection) => {
    state.activeSelectionSubmission = typeof canSubmitSelection === "function"
      ? { windowId, text, canSubmitSelection }
      : null;
  }),
  _releaseUnownedSelectionSubmissions: vi.fn((submissions) => {
    const retained = [
      state.activeSelectionSubmission?.canSubmitSelection,
      state.iconClickContext?.canSubmitSelection,
      ...state.translationHistory.map(({ canSubmitSelection }) => canSubmitSelection),
    ];
    submissions.forEach((guard) => {
      if (guard && !retained.includes(guard)) guard.release?.();
    });
  }),
  setWindowLanguagePair: vi.fn((pair) => { state.windowLanguagePair = pair; }),
  setTranslationCancelled: vi.fn(),
  setPendingTranslationWindow: vi.fn((pending) => { state.pendingTranslationWindow = pending; }),
  setVisible: vi.fn(),
  setIconMode: vi.fn(),
  setProcessing: vi.fn(),
  setProvider: vi.fn(),
  setIconClickContext: vi.fn((context) => { state.iconClickContext = context; }),
  clearTranslationHistory: vi.fn(() => {
    state.translationHistory = [];
    state.historyIndex = -1;
    state.provider = null;
  }),
});

let state;
let facade;
let errorHandler;
let translationHandler;
let manager;

const canonicalError = (type = ErrorTypes.API_ERROR) =>
  Object.assign(new Error(`raw ${type} detail`), {
    type,
    statusCode: 502,
    providerName: "Private Provider",
    providerId: "private-provider",
  });

const safePresentation = (overrides = {}) => ({
  displayError: Object.assign(new Error("safe localized message"), {
    type: ErrorTypes.API_ERROR,
  }),
  errorInfo: {
    message: "safe localized message",
    type: ErrorTypes.API_ERROR,
    canRetry: true,
    needsSettings: true,
  },
  canonicalType: ErrorTypes.API_ERROR,
  ...overrides,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  ExtensionContextManager.isValidSync.mockReturnValue(true);
  mocks.getSetting.mockImplementation((key, fallback) => fallback);
  state = createState();
  facade = {
    _isIconToWindowTransition: false,
    _lastDismissedText: null,
    _lastDismissTime: 0,
    dismiss: vi.fn().mockResolvedValue(),
    _addDismissListener: vi.fn(),
    _startTranslationProcess: vi.fn().mockRejectedValue(canonicalError()),
    _isCurrentTranslation: vi.fn(() => true),
    _historyUpdate: vi.fn((entry) => entry ? {
      selectedText: entry.sourceText,
      historyIndex: state.historyIndex,
      historyLength: state.translationHistory.length,
    } : {}),
  };
  errorHandler = {
    getErrorForUI: vi.fn(),
    handle: vi.fn().mockResolvedValue(),
  };
  translationHandler = {
    getEffectiveProvider: vi.fn(() => "fallback-provider"),
    cancelAllTranslations: vi.fn(),
  };
  manager = new DisplayManager(facade, {
    state,
    crossFrameManager: {
      frameId: "frame-1",
      isTopFrame: true,
      messageRouter: mocks.messageRouter,
    },
    translationHandler,
    errorHandler,
    clickManager: { addOutsideClickListener: vi.fn() },
    themeManager: { currentTheme: "dark" },
  });
  mocks.getPresentation.mockResolvedValue(safePresentation());
  mocks.isFeatureAllowed.mockResolvedValue(true);
});

afterEach(() => {
  vi.clearAllTimers();
  WindowsConfig.TIMEOUTS.OUTSIDE_CLICK_DELAY = 1;
  vi.useRealTimers();
});

describe("DisplayManager Selection Window error boundary", () => {
  it("uses release coordinates for the icon and retains selection coordinates for Translate", async () => {
    const selectionPosition = { x: 10, y: 20, _isViewportRelative: false };
    const toolbarPosition = { x: 80, y: 110, _isViewportRelative: false };

    await manager.show("selected text", selectionPosition, {}, toolbarPosition);
    await vi.advanceTimersByTimeAsync(100);

    expect(mocks.events.showIcon).toHaveBeenCalledWith(expect.objectContaining({
      text: "selected text",
      position: toolbarPosition,
      selectionPosition,
    }));
    expect(state.iconClickContext).toMatchObject({
      text: "selected text",
      position: selectionPosition,
    });
  });

  it("silently discards an ON_CLICK display when its captured source becomes blocked", async () => {
    const canSubmitSelection = vi.fn(() => false);

    await manager.show("selected text", { x: 10, y: 20 }, { canSubmitSelection });
    await vi.advanceTimersByTimeAsync(100);

    expect(canSubmitSelection).toHaveBeenCalledOnce();
    expect(mocks.events.showIcon).not.toHaveBeenCalled();
    expect(mocks.events.showWindow).not.toHaveBeenCalled();
  });

  it("clears only its own loading window when the final source check blocks", async () => {
    const canSubmitSelection = vi.fn(() => true);
    facade._startTranslationProcess.mockResolvedValue({
      cancelled: true,
      sourceBlocked: true,
      _requestId: 1,
    });

    await manager.show("selected text", { x: 10, y: 20 }, {
      immediate: true,
      canSubmitSelection,
    });

    expect(mocks.events.dismissWindow).toHaveBeenCalledOnce();
    expect(state.clearInitialLoadingWindow).toHaveBeenCalledWith(
      mocks.events.dismissWindow.mock.calls[0][0],
    );
  });

  it("notifies when an explicit selection window fails its early context validity check", async () => {
    ExtensionContextManager.isValidSync.mockReturnValue(false);

    await manager.show("selected text", { x: 10, y: 20 }, { immediate: true });

    expect(ExtensionContextManager.handleContextError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Extension context invalidated",
      }),
      "windows-selection-display",
      { notifyUser: true },
    );
  });

  it("notifies only an opted-in icon click when the context is already invalid", async () => {
    ExtensionContextManager.isValidSync.mockReturnValue(false);

    await manager._showWindow("clicked text", { x: 10, y: 20 }, {
      notifyContextInvalidation: true,
    });

    expect(ExtensionContextManager.handleContextError).toHaveBeenCalledWith(
      new Error("Extension context invalidated"),
      "windows-icon-click",
      { notifyUser: true },
    );
    expect(mocks.events.showWindow).not.toHaveBeenCalled();
  });

  it("keeps passive window display checks silent when context is invalid", async () => {
    ExtensionContextManager.isValidSync.mockReturnValue(false);

    await manager._showWindow("selected text", { x: 10, y: 20 });

    expect(ExtensionContextManager.handleContextError).not.toHaveBeenCalled();
    expect(mocks.events.showWindow).not.toHaveBeenCalled();
  });

  it("uses verified fragment coordinates only for icon placement and keeps selection position null", async () => {
    const toolbarPosition = { x: 80, y: 110, _isViewportRelative: false };

    await manager.show("full selected text", null, { displayInteraction: "multi-click" }, toolbarPosition);
    await vi.advanceTimersByTimeAsync(100);

    expect(mocks.events.showIcon).toHaveBeenCalledWith(expect.objectContaining({
      text: "full selected text",
      position: toolbarPosition,
      selectionPosition: null,
    }));
    expect(state.iconClickContext).toMatchObject({ text: "full selected text", position: null });
    expect(mocks.events.showWindow).not.toHaveBeenCalled();
  });

  it.each([
    ["missing toolbar point", null, { displayInteraction: "multi-click" }],
    ["invalid toolbar point", { x: 10, y: Number.NaN }, { displayInteraction: "multi-click" }],
    ["immediate display", { x: 10, y: 20 }, { immediate: true }],
  ])("rejects fragment-only requests with %s", async (_label, toolbarPosition, options) => {
    await manager.show("selected text", null, options, toolbarPosition);
    await vi.advanceTimersByTimeAsync(100);

    expect(mocks.events.showIcon).not.toHaveBeenCalled();
    expect(mocks.events.showWindow).not.toHaveBeenCalled();
  });

  it("does not use fragment-only geometry to update an existing pinned window", async () => {
    state.isVisible = true;
    state.isPinned = true;

    await manager.show("new selected text", null, { displayInteraction: "multi-click" }, { x: 10, y: 20 });

    expect(translationHandler.cancelAllTranslations).not.toHaveBeenCalled();
    expect(mocks.events.updateWindow).not.toHaveBeenCalled();
    expect(mocks.events.showIcon).not.toHaveBeenCalled();
  });

  it.each(["immediate", "onFabClick"])(
    "rejects null selection geometry when the configured mode is %s",
    async (mode) => {
      mocks.getSetting.mockImplementation((key, fallback) =>
        key === "selectionTranslationMode" ? mode : fallback,
      );

      await manager.show("selected text", null, { displayInteraction: "multi-click" }, { x: 10, y: 20 });

      expect(mocks.events.showIcon).not.toHaveBeenCalled();
      expect(mocks.events.showWindow).not.toHaveBeenCalled();
      expect(mocks.events.showMobileSheet).not.toHaveBeenCalled();
    },
  );

  it("rejects fragment-only geometry if the mode becomes immediate while permission is pending", async () => {
    let resolvePermission;
    mocks.isFeatureAllowed.mockReturnValueOnce(new Promise((resolve) => { resolvePermission = resolve; }));
    const pending = manager.show("selected text", null, { displayInteraction: "multi-click" }, { x: 10, y: 20 });
    mocks.getSetting.mockImplementation((key, fallback) =>
      key === "selectionTranslationMode" ? "immediate" : fallback,
    );

    resolvePermission(true);
    await pending;

    expect(mocks.events.showIcon).not.toHaveBeenCalled();
    expect(mocks.events.showWindow).not.toHaveBeenCalled();
  });

  it("keeps a continuation icon ID while updating text without selection geometry", async () => {
    const token = { originFrameId: "frame-1", sequence: 23 };
    state.isIconMode = true;
    await manager._showIcon("word", { x: 5, y: 6 }, { x: 7, y: 8 }, token);
    const originalId = mocks.events.showIcon.mock.calls[0][0].id;

    await manager.show("full updated text", null, {
      displayInteraction: "multi-click",
      selectionContinuationToken: token,
    }, { x: 10, y: 20 });
    await vi.advanceTimersByTimeAsync(100);

    const iconUpdate = mocks.events.showIcon.mock.calls[1][0];
    expect(iconUpdate).toMatchObject({ id: originalId, text: "full updated text", selectionPosition: null });
    expect(iconUpdate).not.toHaveProperty("position");
    expect(state.iconClickContext).toMatchObject({ text: "full updated text", position: null });
    expect(mocks.events.showWindow).not.toHaveBeenCalled();
  });

  it.each(["double-click selection", "triple-click drag selection"])(
    "shows only the final %s icon after replaceable toolbar delay",
    async (text) => {
      const first = manager.show("intermediate selection", { x: 1, y: 2 });
      await first;
      await vi.advanceTimersByTimeAsync(60);
      await manager.show(text, { x: 30, y: 40 }, { displayInteraction: "multi-click" });

      expect(mocks.events.showIcon).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(99);
      expect(mocks.events.showIcon).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(mocks.events.showIcon).toHaveBeenCalledTimes(1);
      expect(mocks.events.showIcon.mock.calls[0][0]).toMatchObject({
        text,
        position: { x: 30, y: 40 },
      });
      expect(facade.dismiss).toHaveBeenCalledTimes(1);
    },
  );

  it("ignores a permission result that resolves after a newer selection", async () => {
    let resolveOldPermission;
    mocks.isFeatureAllowed
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOldPermission = resolve; }))
      .mockResolvedValueOnce(true);

    const stale = manager.show("stale selection", { x: 1, y: 2 });
    await manager.show("current selection", { x: 30, y: 40 });
    resolveOldPermission(true);
    await stale;
    await vi.advanceTimersByTimeAsync(100);

    expect(mocks.events.showIcon).toHaveBeenCalledTimes(1);
    expect(mocks.events.showIcon.mock.calls[0][0]).toMatchObject({ text: "current selection" });
  });

  it("keeps explicit immediate displays immediate", async () => {
    await manager.show("keyboard selection", { x: 30, y: 40 }, { immediate: true });

    expect(mocks.events.showWindow).toHaveBeenCalledTimes(1);
    expect(manager._pendingOnClickDisplay).toBeNull();
  });

  it.each(["regular-drag", "keyboard-selection"])(
    "shows a positively identified %s selection without the click stabilization delay",
    async (displayInteraction) => {
      await manager.show("selected text", { x: 30, y: 40 }, { displayInteraction });

      expect(mocks.events.showIcon).toHaveBeenCalledTimes(1);
      expect(manager._pendingOnClickDisplay).toBeNull();
    },
  );

  it("keeps unknown interaction context on the replaceable ON_CLICK fallback delay", async () => {
    await manager.show("selected text", { x: 30, y: 40 }, { displayInteraction: "unknown" });

    expect(mocks.events.showIcon).not.toHaveBeenCalled();
    expect(manager._pendingOnClickDisplay).not.toBeNull();
    await vi.advanceTimersByTimeAsync(100);
    expect(mocks.events.showIcon).toHaveBeenCalledTimes(1);
  });

  it("cancels an older pending display but ignores its stale invalidation after a newer show starts", async () => {
    await manager.show("older selection", { x: 1, y: 2 });
    expect(manager._pendingOnClickDisplay).not.toBeNull();

    await vi.advanceTimersByTimeAsync(10);
    const pressTimestamp = Date.now();
    const invalidation = manager.invalidatePendingShows(pressTimestamp);
    expect(invalidation).toMatchObject({ valid: true, cancelledPendingDisplay: true, canRestore: true });
    expect(Number.isInteger(invalidation.requestVersion)).toBe(true);
    expect(manager._pendingOnClickDisplay).toBeNull();
    expect(facade.dismiss).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await manager.show("newer selection", { x: 30, y: 40 });
    const newerPendingDisplay = manager._pendingOnClickDisplay;

    expect(manager.invalidatePendingShows(pressTimestamp)).toMatchObject({
      valid: false, cancelledPendingDisplay: false, canRestore: false,
    });
    expect(manager._pendingOnClickDisplay).toBe(newerPendingDisplay);
    await vi.advanceTimersByTimeAsync(100);

    expect(mocks.events.showIcon).toHaveBeenCalledOnce();
    expect(mocks.events.showIcon.mock.calls[0][0]).toMatchObject({
      text: "newer selection",
      position: { x: 30, y: 40 },
    });
  });

  it('does not grant restore eligibility when no delayed display was canceled', () => {
    expect(manager.invalidatePendingShows(Date.now())).toMatchObject({
      valid: true,
      cancelledPendingDisplay: false,
      canRestore: false,
    });
  });

  it('restores one cancelled Toolbar for a version-matched recovery request', async () => {
    await manager.show('same selection', { x: 30, y: 40 });
    const invalidation = manager.invalidatePendingShows(Date.now());
    expect(invalidation.canRestore).toBe(true);

    await manager.show('same selection', { x: 30, y: 40 }, {
      selectionInteractionId: 12,
      pendingDisplayRestore: { ...invalidation, selectionInteractionId: 12 },
    }, { x: 10, y: 20 });
    await vi.advanceTimersByTimeAsync(100);

    expect(mocks.events.showIcon).toHaveBeenCalledOnce();
    expect(mocks.events.showIcon.mock.calls[0][0]).toMatchObject({
      text: 'same selection',
      position: { x: 10, y: 20 },
    });
  });

  it('rejects stale and visible-UI recovery before changing newer display work', async () => {
    await manager.show('old selection', { x: 1, y: 2 });
    const invalidation = manager.invalidatePendingShows(Date.now());
    await manager.show('new selection', { x: 30, y: 40 });
    const newerPendingDisplay = manager._pendingOnClickDisplay;
    const currentVersion = manager._showRequestVersion;

    await manager.show('old selection', { x: 1, y: 2 }, {
      selectionInteractionId: 13,
      pendingDisplayRestore: { ...invalidation, selectionInteractionId: 13 },
    });
    expect(manager._showRequestVersion).toBe(currentVersion);
    expect(manager._pendingOnClickDisplay).toBe(newerPendingDisplay);

    manager.state.isVisible = true;
    manager.state.isPinned = true;
    await manager.show('old selection', { x: 1, y: 2 }, {
      selectionInteractionId: 13,
      pendingDisplayRestore: {
        canRestore: true,
        requestVersion: currentVersion,
        selectionInteractionId: 13,
      },
    });
    expect(manager._showRequestVersion).toBe(currentVersion);
    expect(mocks.events.showWindow).not.toHaveBeenCalled();
  });

  it('does not update pinned UI when visibility changes during recovery permission checks', async () => {
    await manager.show('same selection', { x: 30, y: 40 });
    const invalidation = manager.invalidatePendingShows(Date.now());
    let resolvePermission;
    mocks.isFeatureAllowed.mockReturnValueOnce(new Promise((resolve) => { resolvePermission = resolve; }));

    const recovery = manager.show('same selection', { x: 30, y: 40 }, {
      selectionInteractionId: 14,
      pendingDisplayRestore: { ...invalidation, selectionInteractionId: 14 },
    });
    state.isVisible = true;
    state.isPinned = true;
    state.originalText = 'same selection';
    resolvePermission(true);
    await recovery;

    expect(facade._startTranslationProcess).not.toHaveBeenCalled();
    expect(mocks.events.updateWindow).not.toHaveBeenCalled();
    expect(manager._pendingOnClickDisplay).toBeNull();
  });

  it("locks the position of a matching Toolbar continuation while updating text and selection geometry", async () => {
    const token = { originFrameId: "frame-1", sequence: 9 };
    state.isIconMode = true;
    await manager._showIcon("word", { x: 5, y: 6 }, { x: 7, y: 8 }, token);
    const originalId = mocks.events.showIcon.mock.calls[0][0].id;
    const dismissCount = facade.dismiss.mock.calls.length;

    await manager.show("full paragraph", { x: 30, y: 40 }, { selectionContinuationToken: token }, { x: 10, y: 20 });
    await vi.advanceTimersByTimeAsync(100);

    expect(facade.dismiss).toHaveBeenCalledTimes(dismissCount);
    expect(mocks.events.showIcon).toHaveBeenCalledTimes(2);
    expect(mocks.events.showIcon.mock.calls[1][0]).toMatchObject({
      id: originalId,
      text: "full paragraph",
      selectionPosition: { x: 30, y: 40 },
      selectionContinuationToken: token,
    });
    expect(mocks.events.showIcon.mock.calls[1][0]).not.toHaveProperty("position");
  });

  it("uses the latest valid cursor position for a continuation before an icon is active", async () => {
    const token = { originFrameId: "frame-1", sequence: 16 };
    const selectionPosition = { x: 30, y: 40 };
    const toolbarPosition = { x: 10, y: 20 };
    state.isIconMode = false;

    await manager.show("pending selection", selectionPosition, {
      displayInteraction: "multi-click",
      selectionContinuationToken: token,
    }, toolbarPosition);
    expect(mocks.events.showIcon).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);

    expect(mocks.events.showIcon).toHaveBeenCalledOnce();
    expect(mocks.events.showIcon.mock.calls[0][0]).toMatchObject({
      position: toolbarPosition,
      selectionPosition,
    });
  });

  it("uses an independent selection's position instead of the previous Toolbar position", async () => {
    const oldToken = { originFrameId: "frame-1", sequence: 17 };
    const oldPosition = { x: 5, y: 6 };
    const selectionPosition = { x: 30, y: 40 };
    const toolbarPosition = { x: 90, y: 100 };
    state.isIconMode = true;
    await manager._showIcon("word", oldPosition, { x: 7, y: 8 }, oldToken);
    const oldIconId = mocks.events.showIcon.mock.calls[0][0].id;

    await manager.show("independent selection", selectionPosition, {}, toolbarPosition);
    await vi.advanceTimersByTimeAsync(100);

    const independentIcon = mocks.events.showIcon.mock.calls[1][0];
    expect(independentIcon.id).not.toBe(oldIconId);
    expect(independentIcon).toMatchObject({ position: toolbarPosition, selectionPosition });
  });

  it("allows a new same-text interaction to replace an active Toolbar without changing selection geometry", async () => {
    const oldToken = { originFrameId: "frame-1", sequence: 18 };
    const oldPosition = { x: 5, y: 6 };
    const oldSelectionPosition = { x: 15, y: 16 };
    const selectionPosition = { x: 30, y: 40 };
    const toolbarPosition = { x: 90, y: 100 };
    state.isIconMode = true;
    await manager._showIcon("same text", oldPosition, oldSelectionPosition, oldToken);
    const oldIconId = state.activeIconId;

    await manager.show("same text", selectionPosition, { displayInteraction: "regular-drag" }, toolbarPosition);
    expect(mocks.events.showIcon).toHaveBeenCalledOnce();
    expect(facade.dismiss).not.toHaveBeenCalled();

    await manager.show("same text", selectionPosition, {
      selectionInteractionId: 22,
      displayInteraction: "regular-drag",
    }, toolbarPosition);

    expect(facade.dismiss).toHaveBeenCalledWith(false, true, expect.any(Number));
    expect(mocks.events.showIcon).toHaveBeenCalledTimes(2);
    const replacement = mocks.events.showIcon.mock.calls[1][0];
    expect(replacement.id).not.toBe(oldIconId);
    expect(replacement).toMatchObject({
      text: "same text",
      position: toolbarPosition,
      selectionPosition,
    });
  });

  it.each(["pinned", "docked"])("skips the same visible text for a %s window without an independent interaction", async (kind) => {
    state.isVisible = true;
    state.originalText = "same text";
    state.isPinned = kind === "pinned";
    state.dockMode = kind === "docked" ? "left" : "none";
    const updateExistingWindow = vi.spyOn(manager, "_updateExistingWindow");

    await manager.show("same text", { x: 30, y: 40 });

    expect(translationHandler.cancelAllTranslations).not.toHaveBeenCalled();
    expect(updateExistingWindow).not.toHaveBeenCalled();
    expect(facade._startTranslationProcess).not.toHaveBeenCalled();
    expect(mocks.events.updateWindow).not.toHaveBeenCalled();
    expect(mocks.events.showWindow).not.toHaveBeenCalled();
    expect(mocks.events.showIcon).not.toHaveBeenCalled();
  });

  it("omits missing cursor coordinates for a verified continuation and keeps selection geometry separate", async () => {
    const token = { originFrameId: "frame-1", sequence: 15 };
    const firstToolbarPosition = { x: 12, y: 18 };
    const selectionPosition = { x: 70, y: 80 };
    state.isIconMode = true;
    await manager._showIcon("word", firstToolbarPosition, { x: 4, y: 8 }, token);
    const id = mocks.events.showIcon.mock.calls[0][0].id;

    await manager.show("expanded paragraph", selectionPosition, {
      selectionContinuationToken: token,
    });
    await vi.advanceTimersByTimeAsync(100);

    const update = mocks.events.showIcon.mock.calls[1][0];
    expect(update.id).toBe(id);
    expect(update).not.toHaveProperty("position");
    expect(update.selectionPosition).toBe(selectionPosition);
  });

  it("does not reuse a stale icon ID when the Toolbar is no longer active", async () => {
    const token = { originFrameId: "frame-1", sequence: 11 };
    state.isIconMode = false;
    state.activeIconId = "dismissed-icon";
    state.selectionContinuationToken = token;

    await manager._showIcon("new text", { x: 1, y: 2 }, { x: 3, y: 4 }, token);

    expect(mocks.events.showIcon.mock.calls[0][0].id).not.toBe("dismissed-icon");
  });

  it("sanitizes desktop initial failure and updates same window once", async () => {
    const error = canonicalError(ErrorTypes.HTTP_ERROR);
    facade._startTranslationProcess.mockRejectedValue(error);

    await manager._showWindow("selected text", { x: 10, y: 20 });

    const windowId = mocks.events.showWindow.mock.calls[0][0].id;
    expect(state.initialLoadingWindowId).toBeNull();
    expect(mocks.events.showWindow.mock.calls[0][0]).toMatchObject({ initialSize: "small", isLoading: true });
    expect(mocks.events.showWindow.mock.calls[0][0]).toMatchObject({
      sourceLanguage: "auto",
      requestedSourceLanguage: "auto",
      targetLanguage: "fa",
      requestedTargetLanguage: "fa",
      detectedSourceLanguage: null,
      providerDetectedSourceLanguage: null,
    });
    expect(state.setInitialLoadingWindow).toHaveBeenCalledWith(windowId);
    expect(state.clearInitialLoadingWindow).toHaveBeenCalledWith(windowId);
    expect(mocks.getPresentation).toHaveBeenCalledWith(
      error,
      "windows-translation",
      errorHandler,
    );
    expect(mocks.events.updateWindow).toHaveBeenCalledTimes(1);
    expect(mocks.events.updateWindow).toHaveBeenCalledWith(
      windowId,
      expect.objectContaining({
        isLoading: false,
        isStreaming: false,
        isError: true,
        initialTranslatedText: "safe localized message",
        errorType: ErrorTypes.API_ERROR,
        canRetry: true,
        needsSettings: true,
        provider: "fallback-provider",
        sourceLanguage: "auto",
        requestedSourceLanguage: "auto",
        targetLanguage: "fa",
        requestedTargetLanguage: "fa",
        detectedSourceLanguage: null,
        providerDetectedSourceLanguage: null,
      }),
    );
    expect(
      mocks.events.updateWindow.mock.calls[0][1].initialTranslatedText,
    ).not.toContain("raw");
  });

  it("clears prior history and provider before creating an independent window", async () => {
    facade._startTranslationProcess.mockResolvedValue({
      translatedText: "new result", provider: "new-provider", sourceLanguage: "en", targetLanguage: "fa",
    });

    await manager._showWindow("new source", { x: 10, y: 20 });

    expect(state.clearTranslationHistory).toHaveBeenCalledTimes(1);
    expect(state.provider).toBeNull();
    expect(mocks.events.showWindow.mock.calls[0][0]).toMatchObject({ historyIndex: -1, historyLength: 0 });
    expect(state.setInitialLoadingWindow).toHaveBeenCalledWith(state.activeWindowId);
    expect(state.clearInitialLoadingWindow).toHaveBeenCalledWith(state.activeWindowId);
  });

  it("publishes history metadata after an initial successful translation", async () => {
    mocks.events.showWindow.mockImplementationOnce((payload) => {
      expect(state.isInitialLoadingWindow(payload.id)).toBe(true);
    });
    facade._startTranslationProcess.mockImplementation(async (sourceText) => {
      state.translationHistory = [{ sourceText, translatedText: "result" }];
      state.historyIndex = 0;
      return { translatedText: "result", provider: "provider", sourceLanguage: "en", targetLanguage: "fa" };
    });

    await manager._showWindow("initial source", { x: 10, y: 20 });

    const windowId = mocks.events.showWindow.mock.calls[0][0].id;
    expect(state.setInitialLoadingWindow).toHaveBeenCalledWith(windowId);
    expect(state.clearInitialLoadingWindow).toHaveBeenCalledWith(windowId);
    expect(mocks.events.updateWindow).toHaveBeenCalledWith(
      windowId,
      expect.objectContaining({ selectedText: "initial source", historyIndex: 0, historyLength: 1 }),
    );
  });

  it.each(["pinned", "docked"])("publishes advancing history metadata on successful %s-window reuses", async (reuseMode) => {
    state.isVisible = true;
    if (reuseMode === "pinned") state.isPinned = true;
    else state.dockMode = "right";
    state.activeWindowId = "pinned-window";
    state.originalText = "initial source";
    facade._startTranslationProcess.mockImplementation(async (sourceText) => {
      state.translationHistory.push({ sourceText, translatedText: `result:${sourceText}` });
      state.historyIndex = state.translationHistory.length - 1;
      return { translatedText: `result:${sourceText}`, provider: "provider" };
    });

    await manager.show("first source", { x: 10, y: 20 });
    await manager.show("second source", { x: 30, y: 40 });

    const successfulUpdates = mocks.events.updateWindow.mock.calls.filter(([, payload]) => payload.isLoading === false);
    expect(successfulUpdates).toHaveLength(2);
    expect(successfulUpdates.map(([id]) => id)).toEqual(["pinned-window", "pinned-window"]);
    expect(successfulUpdates.map(([, payload]) => [payload.selectedText, payload.historyIndex, payload.historyLength])).toEqual([
      ["first source", 0, 1],
      ["second source", 1, 2],
    ]);
    expect(state.setInitialLoadingWindow).not.toHaveBeenCalled();
  });

  it("completes a pinned initial spinner reuse with normal presentation and clears its marker", async () => {
    state.isVisible = true;
    state.isPinned = true;
    state.activeWindowId = "spinner-window";
    state.setInitialLoadingWindow("spinner-window");
    facade._startTranslationProcess.mockResolvedValue({
      translatedText: "translated", provider: "provider", _requestId: 1,
    });

    await manager.show("new selected text", { x: 1, y: 2 });

    expect(facade._startTranslationProcess).toHaveBeenCalledWith("new selected text", "spinner-window", {});
    expect(mocks.events.updateWindow).toHaveBeenLastCalledWith("spinner-window", expect.objectContaining({
      initialSize: "normal", isLoading: false, initialTranslatedText: "translated",
    }));
    expect(state.clearInitialLoadingWindow).toHaveBeenCalledWith("spinner-window");
    expect(state.isInitialLoadingWindow("spinner-window")).toBe(false);
  });

  it("completes a pinned initial spinner reuse error with normal presentation and clears its marker", async () => {
    state.isVisible = true;
    state.isPinned = true;
    state.activeWindowId = "spinner-window";
    state.setInitialLoadingWindow("spinner-window");
    facade._startTranslationProcess.mockRejectedValue(canonicalError());

    await manager.show("new selected text", { x: 1, y: 2 });

    expect(mocks.events.updateWindow).toHaveBeenLastCalledWith("spinner-window", expect.objectContaining({
      initialSize: "normal", isLoading: false, isError: true,
    }));
    expect(state.clearInitialLoadingWindow).toHaveBeenCalledWith("spinner-window");
    expect(state.isInitialLoadingWindow("spinner-window")).toBe(false);
  });

  it("does not update or clear a reopened window when an initial-spinner result becomes stale", async () => {
    state.isVisible = true;
    state.isPinned = true;
    state.activeWindowId = "spinner-window";
    state.setInitialLoadingWindow("spinner-window");
    let resolveTranslation;
    facade._startTranslationProcess.mockReturnValue(new Promise((resolve) => { resolveTranslation = resolve; }));

    const pendingUpdate = manager._updateExistingWindow("new selected text");
    state.activeWindowId = "reopened-window";
    state.setInitialLoadingWindow("reopened-window");
    facade._isCurrentTranslation.mockReturnValue(false);
    resolveTranslation({ translatedText: "stale", _requestId: 1 });
    await pendingUpdate;

    expect(mocks.events.updateWindow).toHaveBeenCalledTimes(1);
    expect(mocks.events.updateWindow).toHaveBeenCalledWith("spinner-window", expect.objectContaining({ isLoading: true }));
    expect(state.clearInitialLoadingWindow).not.toHaveBeenCalledWith("spinner-window");
    expect(state.isInitialLoadingWindow("reopened-window")).toBe(true);
  });

  it("does not let a stale clear remove a reopened window marker", async () => {
    state.setInitialLoadingWindow("reopened-window");
    expect(state.clearInitialLoadingWindow("prior-window")).toBe(false);
    expect(state.isInitialLoadingWindow("reopened-window")).toBe(true);
  });

  it("cancels delayed click activation during cleanup", async () => {
    await manager._showWindow("selected text", { x: 10, y: 20 });

    manager.cleanup();
    manager.cleanup();
    await vi.runAllTimersAsync();

    expect(manager.clickManager.addOutsideClickListener).not.toHaveBeenCalled();
  });

  it("releases a guarded on-click selection when a newer request supersedes it", async () => {
    const canSubmitSelection = vi.fn(() => true);
    canSubmitSelection.release = vi.fn();

    await manager.show("pending selection", { x: 10, y: 20 }, { canSubmitSelection });
    expect(manager._pendingOnClickSelection.guard).toBe(canSubmitSelection);

    await manager.show("replacement selection", { x: 30, y: 40 });

    expect(canSubmitSelection.release).toHaveBeenCalledOnce();
    expect(manager._pendingOnClickSelection.guard).toBeUndefined();
  });

  it("activates outside-click handling once after the delay", async () => {
    await manager._showWindow("selected text", { x: 10, y: 20 });
    await vi.advanceTimersByTimeAsync(1);

    expect(manager.clickManager.addOutsideClickListener).toHaveBeenCalledTimes(1);
    expect(mocks.messageRouter._broadcastToAllIframes).toHaveBeenCalledTimes(1);
  });

  it("replaces pending activation when a newer window is shown", async () => {
    const firstShow = manager._showWindow("first text", { x: 10, y: 20 });
    const secondShow = manager._showWindow("second text", { x: 30, y: 40 });

    await Promise.all([firstShow, secondShow]);
    await vi.advanceTimersByTimeAsync(1);

    expect(manager.clickManager.addOutsideClickListener).toHaveBeenCalledTimes(1);
    expect(mocks.messageRouter._broadcastToAllIframes).toHaveBeenCalledTimes(1);
  });

  it("activates once after bounded icon transition protection across rapid icon clicks", async () => {
    WindowsConfig.TIMEOUTS.OUTSIDE_CLICK_DELAY = 600;
    await manager._showWindow("initial text", { x: 10, y: 20 });
    facade._isIconToWindowTransition = true;
    state.setPendingTranslationWindow(true);
    const first = manager._showWindow("transition text", { x: 30, y: 40 });
    const second = manager._showWindow("second icon click", { x: 40, y: 50 });
    await Promise.all([first, second]);

    await vi.advanceTimersByTimeAsync(500);
    expect(manager.clickManager.addOutsideClickListener).not.toHaveBeenCalled();
    state.setPendingTranslationWindow(false);
    await vi.advanceTimersByTimeAsync(99);
    expect(manager.clickManager.addOutsideClickListener).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(manager.clickManager.addOutsideClickListener).toHaveBeenCalledTimes(1);
    expect(mocks.messageRouter._broadcastToAllIframes).toHaveBeenCalledTimes(1);
  });

  it("uses safe presentation for existing-window update and preserves action fields", async () => {
    state.activeWindowId = "existing-window";
    state.originalText = "old text";
    state.isPinned = true;
    const error = canonicalError(ErrorTypes.API_RESPONSE_INVALID);
    facade._startTranslationProcess.mockRejectedValue(error);

    await manager._updateExistingWindow("new text", {
      sourceLanguage: "de",
      targetLanguage: "it",
    });

    expect(mocks.getPresentation).toHaveBeenCalledWith(
      error,
      "windows-translation",
      errorHandler,
    );
    expect(mocks.events.updateWindow).toHaveBeenCalledTimes(2);
    expect(mocks.events.updateWindow.mock.calls[0][1]).toMatchObject({
      isLoading: true,
      sourceLanguage: "de",
      requestedSourceLanguage: "de",
      targetLanguage: "it",
      requestedTargetLanguage: "it",
      detectedSourceLanguage: null,
      providerDetectedSourceLanguage: null,
    });
    expect(mocks.events.updateWindow.mock.calls[1]).toEqual([
      "existing-window",
      expect.objectContaining({
        initialTranslatedText: "safe localized message",
        errorType: ErrorTypes.API_ERROR,
        canRetry: true,
        needsSettings: true,
        sourceLanguage: "de",
        requestedSourceLanguage: "de",
        targetLanguage: "it",
        requestedTargetLanguage: "it",
        detectedSourceLanguage: null,
        providerDetectedSourceLanguage: null,
      }),
    ]);
    expect(
      mocks.events.updateWindow.mock.calls[1][1].initialTranslatedText,
    ).not.toContain("raw");
  });

  it("keeps the failed reused-window source instead of restoring history source", async () => {
    state.activeWindowId = "existing-window";
    state.translationHistory = [{ sourceText: "old history source" }];
    state.historyIndex = 0;
    facade._startTranslationProcess.mockRejectedValue(canonicalError());

    await manager._updateExistingWindow("new committed source");

    expect(state.originalText).toBe("new committed source");
    expect(mocks.events.updateWindow.mock.calls[1][1]).not.toHaveProperty("selectedText");
    expect(facade._historyUpdate).not.toHaveBeenCalled();
  });

  it("restores the previous sensitivity guard after a blocked replacement for retry and settings changes", async () => {
    const canSubmitOriginalSource = vi.fn(() => true);
    const canSubmitBlockedReplacement = vi.fn(() => false);
    state.activeWindowId = "existing-window";
    state.originalText = "original source";
    state.provider = "original-provider";
    state.setProvider.mockImplementation((provider) => { state.provider = provider; });
    state.windowLanguagePair = { sourceLanguage: "en", targetLanguage: "fr" };
    state.translationHistory = [{
      sourceText: "original source",
      translatedText: "original translation",
      provider: "original-provider",
      sourceLanguage: "en",
      requestedSourceLanguage: "en",
      detectedSourceLanguage: "en",
      providerDetectedSourceLanguage: "en",
      targetLanguage: "fr",
      requestedTargetLanguage: "fr",
      mode: "standard",
    }];
    state.historyIndex = 0;
    state.activeSelectionSubmission = {
      windowId: "existing-window",
      text: "original source",
      canSubmitSelection: canSubmitOriginalSource,
    };
    facade._startTranslationProcess.mockResolvedValue({
      sourceBlocked: true,
      _requestId: 1,
    });

    await manager._updateExistingWindow("blocked replacement", {
      canSubmitSelection: canSubmitBlockedReplacement,
      sourceLanguage: "de",
      targetLanguage: "it",
    });

    expect(state.originalText).toBe("original source");
    expect(state.provider).toBe("original-provider");
    expect(state.windowLanguagePair).toEqual({ sourceLanguage: "en", targetLanguage: "fr" });
    expect(state.activeSelectionSubmission).toEqual({
      windowId: "existing-window",
      text: "original source",
      canSubmitSelection: canSubmitOriginalSource,
    });
    expect(mocks.events.updateWindow.mock.calls[1]).toEqual([
      "existing-window",
      expect.objectContaining({
        isLoading: false,
        isStreaming: false,
        selectedText: "original source",
        initialTranslatedText: "original translation",
        sourceLanguage: "en",
        requestedSourceLanguage: "en",
        detectedSourceLanguage: "en",
        providerDetectedSourceLanguage: "en",
        targetLanguage: "fr",
        requestedTargetLanguage: "fr",
        provider: "original-provider",
        mode: "standard",
      }),
    ]);

    facade._startTranslationProcess.mockResolvedValue({
      translatedText: "translated",
      provider: "provider",
      _requestId: 2,
    });
    const coordinator = new EventCoordinator(facade, {
      state,
      crossFrameManager: { isTopFrame: true },
      translationHandler,
      errorHandler,
      clickManager: {},
      themeManager: {},
      positionCalculator: {},
    });

    await coordinator._handleRetryRequest({ id: "existing-window" });
    await coordinator._handleChangeProviderRequest({
      id: "existing-window",
      provider: "new-provider",
    });
    await coordinator._handleLanguagePair({
      id: "existing-window",
      text: "original source",
      sourceLanguage: "de",
      targetLanguage: "it",
    });

    expect(facade._startTranslationProcess.mock.calls.slice(-3).map(([, , options]) =>
      options.canSubmitSelection,
    )).toEqual([
      canSubmitOriginalSource,
      canSubmitOriginalSource,
      canSubmitOriginalSource,
    ]);
  });

  it("dismisses a sensitivity-blocked replacement when no committed view exists", async () => {
    const blockedGuard = vi.fn(() => false);
    state.activeWindowId = "failed-window";
    state.originalText = "failed source";
    state.translationHistory = [];
    state.historyIndex = -1;
    facade._startTranslationProcess.mockResolvedValue({ sourceBlocked: true, _requestId: 1 });

    await manager._updateExistingWindow("blocked replacement", {
      canSubmitSelection: blockedGuard,
    });

    expect(facade.dismiss).toHaveBeenCalledOnce();
    expect(facade.dismiss).toHaveBeenCalledWith(false, false, null, true);
    expect(mocks.events.updateWindow).toHaveBeenCalledTimes(1);
    expect(mocks.events.updateWindow.mock.calls[0][1]).toMatchObject({ isLoading: true });
  });

  it("sanitizes mobile sheet error payload without creating a toast", async () => {
    const error = canonicalError(ErrorTypes.NETWORK_ERROR);
    facade._startTranslationProcess.mockRejectedValue(error);

    await manager._showMobileSheet("selected text");

    expect(mocks.getPresentation).toHaveBeenCalledWith(
      error,
      "mobile-translation",
      errorHandler,
    );
    expect(mocks.events.showMobileSheet).toHaveBeenCalledTimes(2);
    const errorPayload = mocks.events.showMobileSheet.mock.calls[1][0];
    expect(errorPayload).toMatchObject({
      isLoading: false,
      isStreaming: false,
      isError: true,
      error: "safe localized message",
    });
    expect(errorPayload.error).not.toContain("raw");
    expect(errorHandler.handle).not.toHaveBeenCalled();
  });

  it("clears rejected mobile selection state before closing the sheet", async () => {
    facade._startTranslationProcess.mockResolvedValue({ sourceBlocked: true, _requestId: 1 });

    await manager._showMobileSheet("sensitive selection", {
      canSubmitSelection: vi.fn(() => false),
    });

    expect(mocks.events.showMobileSheet).toHaveBeenNthCalledWith(2, {
      isOpen: false,
      resetSelectionData: true,
    });
  });

  it("passes adapted Error to legacy ErrorHandler without visible UI", async () => {
    const error = canonicalError(ErrorTypes.API_ERROR);
    const presentation = safePresentation();
    mocks.getPresentation.mockResolvedValue(presentation);

    await manager._handleTranslationError(error, "selected text", {
      x: 10,
      y: 20,
    });

    expect(errorHandler.handle).toHaveBeenCalledWith(
      presentation.displayError,
      {
        type: ErrorTypes.API_ERROR,
        context: "windows-manager-translate",
        isSilent: true,
        showInUI: false,
      },
    );
    expect(errorHandler.handle).not.toHaveBeenCalledWith(
      error,
      expect.anything(),
    );
    expect(mocks.events.showWindow).toHaveBeenCalledTimes(1);
    expect(mocks.events.showWindow.mock.calls[0][0].initialTranslatedText).toBe(
      "safe localized message",
    );
  });

  it("does not emit error UI when presenter excludes failure", async () => {
    mocks.getPresentation.mockResolvedValue(null);
    facade._startTranslationProcess.mockRejectedValue(
      canonicalError(ErrorTypes.TRANSLATION_CANCELLED),
    );

    await manager._showWindow("selected text", { x: 10, y: 20 });

    expect(mocks.events.showWindow).toHaveBeenCalledTimes(1);
    expect(mocks.events.updateWindow).not.toHaveBeenCalled();
  });

  it("notifies for an active context failure but not for stale or ordinary failures", async () => {
    const contextError = Object.assign(new Error("context gone"), { type: "CONTEXT_INVALID" });
    mocks.getPresentation.mockResolvedValue(null);
    facade._startTranslationProcess.mockRejectedValue(contextError);

    await manager._showWindow("selected text", { x: 10, y: 20 });

    expect(mocks.handleContextError).toHaveBeenCalledWith(
      contextError, "windows-translation", { notifyUser: true },
    );
    expect(mocks.events.updateWindow).not.toHaveBeenCalled();

    mocks.handleContextError.mockClear();
    facade._isCurrentTranslation.mockReturnValue(false);
    await manager._showWindow("stale text", { x: 10, y: 20 });
    expect(mocks.handleContextError).not.toHaveBeenCalled();

    facade._isCurrentTranslation.mockReturnValue(true);
    facade._startTranslationProcess.mockRejectedValue(canonicalError());
    mocks.getPresentation.mockResolvedValue(null);
    await manager._showWindow("ordinary failure", { x: 10, y: 20 });
    expect(mocks.handleContextError).not.toHaveBeenCalled();
  });
});
