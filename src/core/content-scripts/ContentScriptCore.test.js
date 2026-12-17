import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const featureManagerMock = vi.hoisted(() => ({
  initialize: vi.fn().mockResolvedValue(undefined),
  checkForUrlChange: vi.fn().mockResolvedValue(false),
}));

vi.mock('@/core/managers/content/FeatureManager.js', () => ({
  FeatureManager: { getInstance: () => featureManagerMock },
}));

const isUrlAllowedAsync = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('@/features/exclusion/utils/exclusion-utils.js', () => ({ isUrlAllowedAsync }));

import { ContentScriptCore } from './ContentScriptCore.js';
import { IFrameContentScriptCore } from './IFrameContentScriptCore.js';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';

describe('Vue infrastructure frame contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    delete window.translateItContentCore;
    delete window.featureManager;
  });

  it('main content core exposes Vue infrastructure loading', () => {
    const core = ContentScriptCore();
    expect(typeof core.loadVueApp).toBe('function');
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

  it('iframe core exposes only text-field-scoped UI loading', () => {
    const core = IFrameContentScriptCore();
    expect(core.loadVueApp).toBeUndefined();
    expect(typeof core.ensureTextFieldIconUI).toBe('function');
    expect(core.vueLoaded).toBe(false);
  });

  it('tiny iframe core refuses an explicit Vue load', async () => {
    const core = IFrameContentScriptCore({ tinyFrame: true });
    expect(core.loadVueApp).toBeUndefined();
    expect(await core.ensureTextFieldIconUI()).toBe(false);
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

  it('iframe generic Vue feature request remains unavailable and does not mount UI', async () => {
    const iframeCore = IFrameContentScriptCore();
    const ensureTextFieldIconUI = vi.spyOn(iframeCore, 'ensureTextFieldIconUI');
    window.translateItContentCore = iframeCore;
    expect(await iframeCore.loadFeature('vue')).toBeNull();
    expect(ensureTextFieldIconUI).not.toHaveBeenCalled();
    expect(iframeCore.vueLoaded).toBe(false);
  });
});
