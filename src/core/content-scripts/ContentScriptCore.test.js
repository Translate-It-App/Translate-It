import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.unmock('@/core/contextCore.js');

const featureManagerMock = vi.hoisted(() => ({
  initialize: vi.fn().mockResolvedValue(undefined),
  checkForUrlChange: vi.fn().mockResolvedValue(false),
}));

vi.mock('@/core/managers/content/FeatureManager.js', () => ({
  FeatureManager: { getInstance: () => featureManagerMock },
}));

const isUrlAllowedAsync = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('@/features/exclusion/utils/exclusion-utils.js', () => ({ isUrlAllowedAsync }));

const vueMock = vi.hoisted(() => ({
  loadVueApp: vi.fn().mockResolvedValue(true),
  cleanupVueApp: vi.fn(),
  initializeLegacyHandlers: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./chunks/lazy-vue-app.js', () => ({
  loadVueApp: vueMock.loadVueApp,
  cleanupVueApp: vueMock.cleanupVueApp,
}));
vi.mock('./legacy-handlers.js', () => ({
  initializeLegacyHandlers: vueMock.initializeLegacyHandlers,
}));

import { ContentScriptCore } from './ContentScriptCore.js';
import { IFrameContentScriptCore } from './IFrameContentScriptCore.js';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import browser from 'webextension-polyfill';
import ExtensionContextManager from '@/core/extensionContext.js';
import { clearFieldNotificationQueue, publishFieldNotification, subscribeFieldNotifications } from './fieldNotificationChannel.js';

describe('Vue infrastructure frame contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vueMock.loadVueApp.mockReset().mockResolvedValue(true);
    vueMock.cleanupVueApp.mockReset();
    vueMock.initializeLegacyHandlers.mockResolvedValue(undefined);
  });

  afterEach(() => {
    delete window.translateItContentCore;
    delete window.featureManager;
    delete window.__translateItFieldNotificationHostReady;
    delete window.__translateItFieldNotificationQueue;
    clearFieldNotificationQueue();
  });

  it('main content core exposes Vue infrastructure loading', () => {
    const core = ContentScriptCore();
    expect(typeof core.loadVueApp).toBe('function');
    expect(core.vueLoaded).toBe(false);
  });

  it('owns the system-theme snapshot and observer independently of Vue', async () => {
    let changeListener;
    const mediaQuery = {
      matches: false,
      addEventListener: vi.fn((event, listener) => { changeListener = listener; }),
      removeEventListener: vi.fn(),
    };
    const previousMatchMedia = window.matchMedia;
    const sendMessage = vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValue({});
    window.matchMedia = vi.fn().mockReturnValue(mediaQuery);
    const core = ContentScriptCore();
    const handlers = new Map();
    core.messageHandler = { registerHandler: (action, handler) => handlers.set(action, handler) };
    await core.registerCoreHandlers();
    core.startSystemThemeObserver();
    core.startSystemThemeObserver();

    expect(core.vueLoaded).toBe(false);
    expect(window.matchMedia).toHaveBeenCalledOnce();
    await expect(handlers.get(MessageActions.TEXT_FIELD_ICON_SYSTEM_THEME)({
      data: { type: 'snapshot-request' },
    })).resolves.toEqual({ available: true, prefersDark: false, revision: 1 });
    expect(sendMessage).toHaveBeenLastCalledWith({
      action: MessageActions.TEXT_FIELD_ICON_SYSTEM_THEME,
      data: { type: 'publish', prefersDark: false, revision: 1 },
    });
    changeListener({ matches: true });
    await expect(handlers.get(MessageActions.TEXT_FIELD_ICON_SYSTEM_THEME)({
      data: { type: 'snapshot-request' },
    })).resolves.toEqual({ available: true, prefersDark: true, revision: 2 });
    expect(sendMessage).toHaveBeenLastCalledWith({
      action: MessageActions.TEXT_FIELD_ICON_SYSTEM_THEME,
      data: { type: 'publish', prefersDark: true, revision: 2 },
    });
    sendMessage.mockImplementationOnce(() => { throw new Error('Extension context invalidated'); });
    expect(ExtensionContextManager.isPermanentContextInvalidation(new Error('Extension context invalidated'))).toBe(true);
    expect(() => changeListener({ matches: false })).not.toThrow();
    expect(sendMessage).toHaveBeenCalledTimes(3);
    expect(mediaQuery.removeEventListener).toHaveBeenCalledOnce();
    expect(core._systemThemePageHideHandler).toBeNull();

    core.cleanupSystemThemeObserver();
    core.cleanupSystemThemeObserver();
    expect(mediaQuery.removeEventListener).toHaveBeenCalledOnce();
    if (previousMatchMedia) window.matchMedia = previousMatchMedia;
    else delete window.matchMedia;
    sendMessage.mockRestore();
  });

  it('re-arms and republishes the theme after a persisted pageshow', async () => {
    const previousMatchMedia = window.matchMedia;
    const initialQuery = {
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const restoredQuery = {
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    window.matchMedia = vi.fn()
      .mockReturnValueOnce(initialQuery)
      .mockReturnValueOnce(restoredQuery);
    const sendMessage = vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValue({});
    const core = ContentScriptCore();
    const handlers = new Map();
    core.messageHandler = { registerHandler: (action, handler) => handlers.set(action, handler) };
    await core.registerCoreHandlers();
    core.startSystemThemeObserver();
    const snapshot = handlers.get(MessageActions.TEXT_FIELD_ICON_SYSTEM_THEME);

    const pagehide = new Event('pagehide');
    Object.defineProperty(pagehide, 'persisted', { value: true });
    window.dispatchEvent(pagehide);
    expect(initialQuery.removeEventListener).toHaveBeenCalledOnce();
    await expect(snapshot({ data: { type: 'snapshot-request' } }))
      .resolves.toEqual({ available: false });

    const pageshow = new Event('pageshow');
    Object.defineProperty(pageshow, 'persisted', { value: true });
    window.dispatchEvent(pageshow);
    expect(restoredQuery.addEventListener).toHaveBeenCalledOnce();
    await expect(snapshot({ data: { type: 'snapshot-request' } }))
      .resolves.toEqual({ available: true, prefersDark: true, revision: 2 });
    expect(sendMessage).toHaveBeenLastCalledWith({
      action: MessageActions.TEXT_FIELD_ICON_SYSTEM_THEME,
      data: { type: 'publish', prefersDark: true, revision: 2 },
    });

    core.cleanupSystemThemeObserver();
    if (previousMatchMedia) window.matchMedia = previousMatchMedia;
    else delete window.matchMedia;
    sendMessage.mockRestore();
  });

  it('cleans the observer on real page teardown but preserves BFCache suspension', async () => {
    const previousMatchMedia = window.matchMedia;
    const mediaQuery = {
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    window.matchMedia = vi.fn().mockReturnValue(mediaQuery);
    const core = ContentScriptCore();
    core.startSystemThemeObserver();

    const teardown = new Event('pagehide');
    Object.defineProperty(teardown, 'persisted', { value: false });
    window.dispatchEvent(teardown);

    expect(mediaQuery.removeEventListener).toHaveBeenCalledOnce();
    expect(core._systemThemePageHideHandler).toBeNull();
    expect(core._systemThemePageShowHandler).toBeNull();
    core.cleanupSystemThemeObserver();
    if (previousMatchMedia) window.matchMedia = previousMatchMedia;
    else delete window.matchMedia;
  });

  it('cleans on permanent context invalidation but not transient messaging failures', () => {
    const previousMatchMedia = window.matchMedia;
    const mediaQuery = {
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    window.matchMedia = vi.fn().mockReturnValue(mediaQuery);
    const core = ContentScriptCore();
    core.startSystemThemeObserver();
    expect(core._systemThemeContextInvalidatedHandler).toBeTypeOf('function');
    const dispatchEvent = vi.spyOn(window, 'dispatchEvent');

    window.dispatchEvent(new window.Event('unrelated-message-error'));
    expect(mediaQuery.removeEventListener).not.toHaveBeenCalled();

    window.dispatchEvent(new window.Event('translate-it-context-invalidated'));
    expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'translate-it-context-invalidated' }));
    expect(mediaQuery.removeEventListener).toHaveBeenCalledOnce();
    expect(core._systemThemePageHideHandler).toBeNull();
    if (previousMatchMedia) window.matchMedia = previousMatchMedia;
    else delete window.matchMedia;
  });

  it('cleans after an asynchronous permanent theme-publish failure', async () => {
    const previousMatchMedia = window.matchMedia;
    const mediaQuery = {
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    window.matchMedia = vi.fn().mockReturnValue(mediaQuery);
    const sendMessage = vi.spyOn(browser.runtime, 'sendMessage')
      .mockRejectedValue(new Error('Extension context invalidated'));
    const core = ContentScriptCore();

    core.startSystemThemeObserver();
    await vi.waitFor(() => expect(mediaQuery.removeEventListener).toHaveBeenCalledOnce());
    expect(core._systemThemePageHideHandler).toBeNull();

    if (previousMatchMedia) window.matchMedia = previousMatchMedia;
    else delete window.matchMedia;
    sendMessage.mockRestore();
  });

  it('keeps the observer active after transient theme-publish rejection', async () => {
    const previousMatchMedia = window.matchMedia;
    const mediaQuery = {
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    window.matchMedia = vi.fn().mockReturnValue(mediaQuery);
    const sendMessage = vi.spyOn(browser.runtime, 'sendMessage')
      .mockRejectedValue(new Error('Receiving end does not exist'));
    const core = ContentScriptCore();

    core.startSystemThemeObserver();
    await Promise.resolve();
    await Promise.resolve();
    expect(mediaQuery.removeEventListener).not.toHaveBeenCalled();
    expect(core._systemThemePageHideHandler).toBeTypeOf('function');

    core.cleanupSystemThemeObserver();
    if (previousMatchMedia) window.matchMedia = previousMatchMedia;
    else delete window.matchMedia;
    sendMessage.mockRestore();
  });

  it('queues latest routed state until the top-frame Toaster is ready', async () => {
    const core = ContentScriptCore();
    const handlers = new Map();
    core.messageHandler = { registerHandler: vi.fn((action, callback) => handlers.set(action, callback)) };
    await core.registerCoreHandlers();
    const relay = handlers.get(MessageActions.FIELD_NOTIFICATION_RELAY);
    const show = {
      kind: 'show', sourceFrameId: 14, documentToken: 'doc', operationId: 'op',
      id: 'field-op', revision: 1, message: 'Translating', type: 'status', persistent: true,
      expiresAt: Date.now() + 210_000,
    };
    const dismiss = { ...show, kind: 'dismiss', revision: 2 };

    expect(await relay({ data: show }, { tab: { id: 1 }, frameId: 2 })).toEqual({ success: false });
    expect(await relay({ data: { ...show, expiresAt: undefined } })).toEqual({ success: false });
    expect(await relay({ data: { ...show, expiresAt: Number.NaN } })).toEqual({ success: false });
    expect(await relay({ data: { ...show, expiresAt: Date.now() - 1 } })).toEqual({ success: false });
    expect(await relay({ data: show })).toMatchObject({ success: true, queued: true });
    expect(await relay({ data: dismiss })).toMatchObject({ success: true, queued: true });
    const received = vi.fn();
    const unsubscribe = subscribeFieldNotifications(received);
    expect(received).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ kind: 'dismiss', revision: 2 }),
    }));

    window.__translateItFieldNotificationHostReady = true;
    expect(await relay({ data: { ...dismiss, revision: 3 } })).toEqual({ success: true, queued: false });
    expect(received).toHaveBeenCalledTimes(2);
    expect(await relay({ data: show })).toMatchObject({ success: true, stale: true });
    unsubscribe();
  });

  it('uses the relay deadline as the cached expiry and rejects expired deliveries', () => {
    const expiresAt = Date.now() + 5000;
    const data = {
      kind: 'show', sourceFrameId: 4, documentToken: 'deadline-doc', operationId: 'deadline-op',
      revision: 1, expiresAt,
    };
    const received = vi.fn();
    const unsubscribe = subscribeFieldNotifications(received);

    expect(publishFieldNotification(data, 4)).toEqual({ success: true, queued: false });
    expect(received.mock.calls[0][0].expiresAt).toBe(expiresAt);
    expect(publishFieldNotification({ ...data, expiresAt: expiresAt + 1 }, 4)).toEqual({ success: false });
    expect(publishFieldNotification({ ...data, revision: 2, expiresAt: Date.now() - 1 }, 4))
      .toEqual({ success: true, stale: true });

    unsubscribe();
  });

  it('clears Vue readiness and in-flight ownership during explicit UI cleanup', async () => {
    const core = ContentScriptCore();
    core.vueLoaded = true;
    core._vueLoadPromise = Promise.resolve(true);
    await core.cleanupVueApp();
    expect(core.vueLoaded).toBe(false);
    expect(core._vueLoadPromise).toBeNull();
  });

  it('coalesces overlapping Vue loads and reports no-op loads as not ready', async () => {
    const core = ContentScriptCore();
    let resolveLoad;
    vueMock.loadVueApp.mockReturnValueOnce(new Promise(resolve => { resolveLoad = resolve; }));

    const first = core.loadVueApp();
    const second = core.loadVueApp();
    expect(second).toBe(first);
    resolveLoad(true);
    await expect(first).resolves.toBe(true);
    expect(core.vueLoaded).toBe(true);

    await core.cleanupVueApp();
    vueMock.loadVueApp.mockResolvedValueOnce(false);
    await expect(core.loadVueApp()).resolves.toBe(false);
    expect(core.vueLoaded).toBe(false);
  });

  it('does not invoke a lazy loader whose dynamic import resolves after cleanup', async () => {
    const core = ContentScriptCore();
    const stale = core.loadVueApp();
    await core.cleanupVueApp();

    await expect(stale).resolves.toBe(false);
    expect(vueMock.loadVueApp).not.toHaveBeenCalled();
    expect(vueMock.initializeLegacyHandlers).not.toHaveBeenCalled();

    await expect(core.loadVueApp()).resolves.toBe(true);
    expect(vueMock.loadVueApp).toHaveBeenCalledOnce();
    expect(core.vueLoaded).toBe(true);
  });

  it('fences an in-flight loader across cleanup and replacement load', async () => {
    const core = ContentScriptCore();
    // The chunk's loader is deferred, modeling completion after cleanup.
    let resolveOldLoad;
    vueMock.loadVueApp
      .mockReturnValueOnce(new Promise(resolve => { resolveOldLoad = resolve; }))
      .mockResolvedValueOnce(true);

    const old = core.loadVueApp();
    await vi.waitFor(() => expect(vueMock.loadVueApp).toHaveBeenCalledOnce());
    await core.cleanupVueApp();
    const replacement = core.loadVueApp();
    resolveOldLoad(true);
    await expect(old).resolves.toBe(false);
    await expect(replacement).resolves.toBe(true);
    expect(core.vueLoaded).toBe(true);
    expect(vueMock.initializeLegacyHandlers).not.toHaveBeenCalled();
  });

  it('does not run legacy fallback or disturb a replacement when an old load rejects', async () => {
    const core = ContentScriptCore();
    let rejectOldLoad;
    vueMock.loadVueApp
      .mockReturnValueOnce(new Promise((_, reject) => { rejectOldLoad = reject; }))
      .mockResolvedValueOnce(true);

    const old = core.loadVueApp();
    await vi.waitFor(() => expect(vueMock.loadVueApp).toHaveBeenCalledOnce());
    await core.cleanupVueApp();
    const replacement = core.loadVueApp();
    rejectOldLoad(new Error('stale load'));
    await expect(old).resolves.toBe(false);
    expect(core._vueLoadPromise).toBe(replacement);
    await expect(replacement).resolves.toBe(true);
    expect(core.vueLoaded).toBe(true);
    expect(vueMock.initializeLegacyHandlers).not.toHaveBeenCalled();
    expect(core._vueLoadPromise).toBeNull();
  });

  it('waits for asynchronous lazy cleanup before invoking a replacement loader', async () => {
    const core = ContentScriptCore();
    let finishCleanup;
    vueMock.cleanupVueApp.mockImplementationOnce(() => new Promise(resolve => { finishCleanup = resolve; }));
    let resolveLoad;
    vueMock.loadVueApp.mockReturnValueOnce(new Promise(resolve => { resolveLoad = resolve; }));

    const cleanup = core.cleanupVueApp();
    await vi.waitFor(() => expect(vueMock.cleanupVueApp).toHaveBeenCalledOnce());
    const replacement = core.loadVueApp();
    await Promise.resolve();
    expect(vueMock.loadVueApp).not.toHaveBeenCalled();

    finishCleanup();
    await cleanup;
    await vi.waitFor(() => expect(vueMock.loadVueApp).toHaveBeenCalledOnce());
    resolveLoad(true);
    await expect(replacement).resolves.toBe(true);
    expect(core.vueLoaded).toBe(true);
  });

  it('does not invoke legacy fallback when a stale lazy loader rejects', async () => {
    const core = ContentScriptCore();
    let rejectLoad;
    vueMock.loadVueApp.mockReturnValueOnce(new Promise((_, reject) => { rejectLoad = reject; }));
    const staleLoad = core.loadVueApp();
    await vi.waitFor(() => expect(vueMock.loadVueApp).toHaveBeenCalledOnce());
    await core.cleanupVueApp();
    rejectLoad(new Error('stale failure'));
    await expect(staleLoad).resolves.toBe(false);
    expect(vueMock.initializeLegacyHandlers).not.toHaveBeenCalled();
    expect(core.vueLoaded).toBe(false);
  });

  it('registers SPA navigation in core messaging', async () => {
    const core = ContentScriptCore();
    const messageHandler = { registerHandler: vi.fn() };
    core.messageHandler = messageHandler;

    await core.registerCoreHandlers();

    const registration = messageHandler.registerHandler.mock.calls.find(
      ([action]) => action === 'SPA_NAVIGATION'
    );
    expect(registration).toBeDefined();

    const navigationCursor = { documentEpoch: 1, routeRevision: 2, url: 'https://example.com/new-route' };
    await registration[1]({ data: { navigationCursor } });

    expect(featureManagerMock.initialize).toHaveBeenCalledOnce();
    expect(featureManagerMock.checkForUrlChange).toHaveBeenCalledExactlyOnceWith({
      navigationCursor, navigationUnavailable: undefined,
    });
  });

  it('registers Desktop FAB status and override handlers only on the main-frame core', async () => {
    const core = ContentScriptCore();
    const messageHandler = { registerHandler: vi.fn() };
    core.messageHandler = messageHandler;
    await core.registerCoreHandlers();

    const handlers = new Map(messageHandler.registerHandler.mock.calls);
    const getStatus = handlers.get(MessageActions.DESKTOP_FAB_GET_STATUS);
    const setOverride = handlers.get(MessageActions.DESKTOP_FAB_SET_OVERRIDE);
    expect(getStatus).toBeTypeOf('function');
    expect(setOverride).toBeTypeOf('function');
    expect(await getStatus()).toEqual({
      success: true, status: 'unavailable', url: window.location.href, reason: 'ui-absent',
    });

    const controller = {
      getStatus: vi.fn().mockResolvedValue({ success: true, status: 'visible', url: window.location.href }),
      setOverride: vi.fn().mockResolvedValue({ success: true, status: 'hidden', url: window.location.href }),
    };
    core.desktopFabController = controller;
    expect(await getStatus()).toMatchObject({ status: 'visible' });
    const data = { expectedUrl: window.location.href, override: 'hide' };
    expect(await setOverride({ data })).toMatchObject({ status: 'hidden' });
    expect(controller.setOverride).toHaveBeenCalledWith(data);
    expect(await setOverride({ data: { ...data, expectedUrl: 'https://stale.example/' } }))
      .toEqual({
        success: false, status: 'unavailable', url: window.location.href, reason: 'stale-url',
      });
    expect(controller.setOverride).toHaveBeenCalledOnce();

    const iframe = IFrameContentScriptCore();
    const iframeHandler = { registerHandler: vi.fn() };
    iframe.messageHandler = iframeHandler;
    iframe.registerCoreHandlers();
    expect(iframeHandler.registerHandler).not.toHaveBeenCalledWith(MessageActions.DESKTOP_FAB_GET_STATUS, expect.any(Function));
    expect(iframeHandler.registerHandler).not.toHaveBeenCalledWith(MessageActions.DESKTOP_FAB_SET_OVERRIDE, expect.any(Function));
  });

  it('answers selected-text requests with the trimmed page selection only on the main-frame core', async () => {
    const core = ContentScriptCore();
    const messageHandler = { registerHandler: vi.fn() };
    core.messageHandler = messageHandler;
    await core.registerCoreHandlers();

    const getSelectedText = new Map(messageHandler.registerHandler.mock.calls)
      .get(MessageActions.GET_SELECTED_TEXT);
    expect(getSelectedText).toBeTypeOf('function');

    const paragraph = document.createElement('p');
    paragraph.textContent = '  Guten Morgen  ';
    document.body.appendChild(paragraph);
    try {
      window.getSelection().removeAllRanges();
      expect(await getSelectedText()).toEqual({ selectedText: '' });

      const range = document.createRange();
      range.selectNodeContents(paragraph);
      window.getSelection().addRange(range);
      expect(await getSelectedText()).toEqual({ selectedText: 'Guten Morgen' });
    } finally {
      window.getSelection().removeAllRanges();
      paragraph.remove();
    }

    const iframe = IFrameContentScriptCore();
    const iframeHandler = { registerHandler: vi.fn() };
    iframe.messageHandler = iframeHandler;
    iframe.registerCoreHandlers();
    expect(iframeHandler.registerHandler).not.toHaveBeenCalledWith(MessageActions.GET_SELECTED_TEXT, expect.any(Function));
  });

  it('rejects sensitive selected fields but preserves non-sensitive editable selections', async () => {
    const core = ContentScriptCore();
    const messageHandler = { registerHandler: vi.fn() };
    core.messageHandler = messageHandler;
    await core.registerCoreHandlers();
    const getSelectedText = new Map(messageHandler.registerHandler.mock.calls)
      .get(MessageActions.GET_SELECTED_TEXT);
    const field = document.createElement('div');
    field.setAttribute('contenteditable', 'true');
    field.textContent = 'selected editable text';
    document.body.append(field);
    const range = document.createRange();
    range.selectNodeContents(field);
    const selection = window.getSelection();
    const stringifySelection = vi.spyOn(selection, 'toString');
    try {
      selection.removeAllRanges();
      selection.addRange(range);
      expect(await getSelectedText()).toEqual({ selectedText: 'selected editable text' });
      expect(stringifySelection).toHaveBeenCalledOnce();
      stringifySelection.mockClear();
      field.setAttribute('autocomplete', 'section-login New-Password');
      expect(await getSelectedText()).toEqual({ selectedText: '' });
      expect(stringifySelection).not.toHaveBeenCalled();
    } finally {
      selection.removeAllRanges();
      field.remove();
    }
  });

  it.each(['single', 'multiple'])('rejects a sensitive field in %s page ranges before stringification', async (mode) => {
    const core = ContentScriptCore();
    const messageHandler = { registerHandler: vi.fn() };
    core.messageHandler = messageHandler;
    await core.registerCoreHandlers();
    const getSelectedText = new Map(messageHandler.registerHandler.mock.calls)
      .get(MessageActions.GET_SELECTED_TEXT);
    const before = document.createTextNode('before');
    const field = document.createElement('div');
    field.setAttribute('contenteditable', 'true');
    field.setAttribute('autocomplete', 'cc-number');
    field.textContent = 'private';
    const after = document.createTextNode('after');
    document.body.append(before, field, after);
    const range = document.createRange();
    range.setStart(before, 0);
    range.setEnd(after, after.length);
    const ordinary = document.createRange();
    ordinary.selectNodeContents(before);
    const ranges = mode === 'multiple' ? [ordinary, range] : [range];
    const stringify = vi.fn(() => 'private');
    const getSelection = vi.spyOn(window, 'getSelection').mockReturnValue({
      anchorNode: before, focusNode: after,
      rangeCount: ranges.length,
      getRangeAt: (index) => ranges[index],
      toString: stringify,
    });
    try {
      expect(await getSelectedText()).toEqual({ selectedText: '' });
      expect(stringify).not.toHaveBeenCalled();
    } finally {
      getSelection.mockRestore();
      before.remove();
      field.remove();
      after.remove();
    }
  });

  it('does not read the selection unless the page policy allows it', async () => {
    // isUrlAllowedAsync is false for an excluded site, with the extension turned off
    // (isCurrentPageExcluded excludes every page then), and when the policy can't be read.
    isUrlAllowedAsync.mockResolvedValueOnce(false);
    const core = ContentScriptCore();
    const messageHandler = { registerHandler: vi.fn() };
    core.messageHandler = messageHandler;
    await core.registerCoreHandlers();
    const getSelectedText = new Map(messageHandler.registerHandler.mock.calls)
      .get(MessageActions.GET_SELECTED_TEXT);

    const getSelection = vi.spyOn(window, 'getSelection');
    try {
      expect(await getSelectedText()).toEqual({ selectedText: '' });
      expect(isUrlAllowedAsync).toHaveBeenCalledWith(window.location.href);
      expect(getSelection).not.toHaveBeenCalled();
    } finally {
      getSelection.mockRestore();
    }
  });

  it('does not read a selection after the URL changes during the policy check', async () => {
    let resolvePolicy
    isUrlAllowedAsync.mockReturnValueOnce(new Promise(resolve => { resolvePolicy = resolve }))
    const core = ContentScriptCore();
    const messageHandler = { registerHandler: vi.fn() };
    core.messageHandler = messageHandler;
    await core.registerCoreHandlers();
    const getSelectedText = new Map(messageHandler.registerHandler.mock.calls)
      .get(MessageActions.GET_SELECTED_TEXT);
    const initialUrl = window.location.href;
    const changedUrl = new URL(initialUrl);
    changedUrl.pathname = '/changed-during-policy-check';
    const getSelection = vi.spyOn(window, 'getSelection');

    try {
      const response = getSelectedText();
      window.history.pushState({}, '', changedUrl.href);
      resolvePolicy(true);

      expect(await response).toEqual({ selectedText: '' });
      expect(isUrlAllowedAsync).toHaveBeenCalledWith(initialUrl);
      expect(getSelection).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState({}, '', initialUrl);
      getSelection.mockRestore();
    }
  });

  it('iframe content core does not expose Vue loading', () => {
    const core = IFrameContentScriptCore();
    expect(core.loadVueApp).toBeUndefined();
    expect(core.vueLoaded).toBe(false);
  });

  it('iframe content core registers and handles SPA navigation locally', async () => {
    const core = IFrameContentScriptCore();
    const messageHandler = { registerHandler: vi.fn() };
    core.messageHandler = messageHandler;

    core.registerCoreHandlers();

    const registration = messageHandler.registerHandler.mock.calls.find(
      ([action]) => action === 'SPA_NAVIGATION'
    );
    expect(registration).toBeDefined();

    const navigationCursor = { documentEpoch: 2, routeRevision: 1, url: 'https://frame.example.com/#two' };
    await registration[1]({ data: { navigationCursor } });

    expect(featureManagerMock.initialize).toHaveBeenCalledOnce();
    expect(featureManagerMock.checkForUrlChange).toHaveBeenCalledExactlyOnceWith({
      navigationCursor, navigationUnavailable: undefined,
    });
  });

  it('iframe loadFeature("vue") resolves null without mounting Vue', async () => {
    const iframeCore = IFrameContentScriptCore();
    window.translateItContentCore = iframeCore;

    const result = await iframeCore.loadFeature('vue');

    expect(result).toBeNull();
  });
});
