// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('webextension-polyfill', () => ({
  default: {
    tabs: {
      sendMessage: vi.fn(),
      query: vi.fn(() => Promise.resolve([])),
      onRemoved: { addListener: vi.fn() },
      onActivated: { addListener: vi.fn() },
    },
    webNavigation: {
      getAllFrames: vi.fn(() => Promise.resolve([])),
      onCommitted: { addListener: vi.fn() },
    },
    scripting: { executeScript: vi.fn() },
    runtime: {
      sendMessage: vi.fn(() => Promise.resolve()),
      getURL: vi.fn(() => 'chrome-extension://test/'),
      id: 'test',
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    storage: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  },
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), operation: vi.fn(), init: vi.fn() }),
}));

vi.mock('@/shared/messaging/core/MessagingCore.js', () => ({
  MessagingContexts: { CONTENT: 'CONTENT', BACKGROUND: 'BACKGROUND' },
  MessageFormat: { create: vi.fn((action, data, ctx) => ({ action, data, context: ctx })) },
}));

vi.mock('@/shared/messaging/core/MessageActions.js', () => ({
  MessageActions: {
    ACTIVATE_SELECT_ELEMENT_MODE: 'activateSelectElementMode',
    DEACTIVATE_SELECT_ELEMENT_MODE: 'deactivateSelectElementMode',
    GET_SELECT_ELEMENT_FRAME_STATE: 'getSelectElementFrameState',
    SELECT_ELEMENT_STATE_CHANGED: 'selectElementStateChanged',
  },
}));

vi.mock('@/core/tabPermissions.js', () => ({
  tabPermissionChecker: {
    checkTabAccess: vi.fn(() => Promise.resolve({ isAccessible: true, fullUrl: 'https://www.youtube.com/watch', isRestricted: false })),
  },
}));

vi.mock('@/core/extensionContext.js', () => ({
  default: { isContextError: vi.fn(() => false), handleContextError: vi.fn(), isValidSync: vi.fn(() => true) },
}));

vi.mock('@/shared/error-management/ErrorHandler.js', () => ({ ErrorHandler: class { handle() {} } }));

vi.mock('@/features/element-selection/utils/activationError.js', () => ({
  getSelectElementActivationErrorMessage: vi.fn(() => Promise.resolve('Could not activate')),
}));

vi.mock('@/features/exclusion/utils/exclusion-utils.js', () => ({
  checkUrlExclusionAsync: vi.fn(() => Promise.resolve(false)),
}));

vi.mock('@/core/background/handlers/page-translation/handlePageTranslation.js', () => ({
  revokeManualPageAuthority: vi.fn(() => Promise.resolve(true)),
}));

import browser from 'webextension-polyfill';
import {
  clearDeactivationPending,
  clearStateForTab,
  clearTabParticipants,
  getParticipants,
  getProvisionalCleanupFrames,
  getRecoveryCleanupDebt,
  clearRecoveryCleanupDebt,
  isDeactivationPending,
  discoverAndReconcileActiveFrames,
  isNoReceiverSafeForFrame,
} from './selectElementStateManager.js';
import { handleActivateSelectElementMode } from './handleActivateSelectElementMode.js';
import { handleDeactivateSelectElementMode } from './handleDeactivateSelectElementMode.js';

const TAB_ID = 7701;

const TOP_FRAME = { frameId: 0, url: 'https://www.youtube.com/watch?v=abc', documentId: 'doc-top' };
const IFRAME_FRAME = { frameId: 7, url: 'https://www.youtube.com/embed/xyz', documentId: 'doc-iframe' };
const BLANK_FRAME = { frameId: 138, url: 'about:blank', documentId: 'doc-blank' };
const SRCDOC_FRAME = { frameId: 139, url: 'about:srcdoc', documentId: 'doc-srcdoc' };
const CHROME_FRAME = { frameId: 200, url: 'chrome://extensions', documentId: 'doc-chrome' };

/** A frame that hosts the Select Element content script. */
const eligibleResponder = (msg) => {
  if (msg.action === 'getSelectElementFrameState') return { active: false, documentToken: 'token-current' };
  if (msg.action === 'activateSelectElementMode') {
    return {
      success: true,
      activated: true,
      activationGeneration: msg.data.activationGeneration,
      activationEpoch: msg.data.activationEpoch,
    };
  }
  if (msg.action === 'deactivateSelectElementMode') {
    return { success: true, cleanupCompleted: true, activated: false };
  }
  return undefined;
};

/**
 * A frame that has a listener which never answers Select Element actions
 * (for example a content script that only registers runtime.onMessage).
 */
const silentResponder = msg => (msg.action === 'getSelectElementFrameState' ? { active: false, hasManager: false, documentToken: 'token-current' } : undefined);

function installFrames(frames, respondersByFrameId) {
  browser.webNavigation.getAllFrames.mockImplementation(async () => frames);
  browser.tabs.sendMessage.mockImplementation(async (_tabId, msg, target) => {
    const frameId = target?.frameId ?? 0;
    const responder = respondersByFrameId[frameId];
    return responder ? responder(msg) : undefined;
  });
}

const activationCalls = () => browser.tabs.sendMessage.mock.calls.filter(([, message]) => (
  message.action === 'activateSelectElementMode'
));
const dispatchedActivationFrameIds = () => activationCalls().map(([, , target]) => target?.frameId);
const dispatchedActivationTargets = () => activationCalls().map(([, , target]) => target);

describe('activation dispatch only targets structurally eligible frames', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearStateForTab(TAB_ID);
    clearRecoveryCleanupDebt(TAB_ID);
    clearTabParticipants(TAB_ID);
    clearDeactivationPending(TAB_ID);
  });

  it('dispatches to inherited about subframes but excludes browser-internal frames', async () => {
    installFrames(
      [TOP_FRAME, IFRAME_FRAME, BLANK_FRAME, SRCDOC_FRAME, CHROME_FRAME],
      { 0: eligibleResponder, 7: eligibleResponder, 138: eligibleResponder, 139: eligibleResponder, 200: silentResponder },
    );

    const activation = await handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, { tab: { id: TAB_ID } });
    expect(activation.success).toBe(true);

    expect(dispatchedActivationFrameIds()).toEqual([0, 7, 138, 139]);
    expect(dispatchedActivationFrameIds()).not.toContain(200);

    expect(getProvisionalCleanupFrames(TAB_ID)).toEqual([]);

    const deactivation = await handleDeactivateSelectElementMode({ data: { tabId: TAB_ID } }, { tab: { id: TAB_ID } });
    expect(deactivation.success).toBe(true);

    const reactivation = await handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, { tab: { id: TAB_ID } });
    expect(reactivation.success).toBe(true);
  });

  it('keeps provisional cleanup ownership for an eligible frame that answers undefined', async () => {
    installFrames(
      [TOP_FRAME, IFRAME_FRAME],
      { 0: eligibleResponder, 7: silentResponder },
    );

    const activation = await handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, { tab: { id: TAB_ID } });
    expect(activation.success).toBe(true);

    // The eligible frame was dispatched to and stayed silent: ownership is retained.
    expect(dispatchedActivationFrameIds()).toContain(7);
    expect(getProvisionalCleanupFrames(TAB_ID).map(debt => debt.frameId)).toEqual([7]);

    const deactivation = await handleDeactivateSelectElementMode({ data: { tabId: TAB_ID } }, { tab: { id: TAB_ID } });
    expect(deactivation.success).toBe(false);
    expect(isDeactivationPending(TAB_ID)).toBe(true);
  });

  it('activates eligible frames normally alongside filtered frames', async () => {
    installFrames(
      [TOP_FRAME, IFRAME_FRAME, BLANK_FRAME, SRCDOC_FRAME],
      { 0: eligibleResponder, 7: eligibleResponder, 138: eligibleResponder, 139: eligibleResponder },
    );

    const activation = await handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, { tab: { id: TAB_ID } });
    expect(activation.success).toBe(true);
    expect(activation.activated).toBe(true);

    expect([...getParticipants(TAB_ID).keys()].sort()).toEqual([0, 138, 139, 7]);
    expect(getProvisionalCleanupFrames(TAB_ID)).toEqual([]);
  });

  it('preserves document identity for dispatched frames', async () => {
    installFrames(
      [TOP_FRAME, IFRAME_FRAME, BLANK_FRAME, SRCDOC_FRAME],
      { 0: eligibleResponder, 7: eligibleResponder, 138: eligibleResponder, 139: eligibleResponder },
    );

    await handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, { tab: { id: TAB_ID } });

    expect(dispatchedActivationTargets()).toEqual([
      { frameId: 0, documentId: 'doc-top' },
      { frameId: 7, documentId: 'doc-iframe' },
      { frameId: 138, documentId: 'doc-blank' },
      { frameId: 139, documentId: 'doc-srcdoc' },
    ]);
  });

  it('probes a frame added to the dispatch inventory and targets it with its returned token', async () => {
    let inventoryCalls = 0;
    const inventories = [];
    browser.webNavigation.getAllFrames.mockImplementation(async () => {
      inventoryCalls += 1;
      const frames = inventoryCalls === 1 ? [TOP_FRAME] : [TOP_FRAME, IFRAME_FRAME];
      inventories.push(frames);
      return frames;
    });
    browser.tabs.sendMessage.mockImplementation(async (_tabId, msg, target) => {
      const responder = { 0: eligibleResponder, 7: eligibleResponder }[target?.frameId ?? 0];
      return responder?.(msg);
    });

    const activation = await handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, {});

    expect(activation.success).toBe(true);
    expect(inventoryCalls).toBe(2);
    expect(inventories).toEqual([[TOP_FRAME], [TOP_FRAME, IFRAME_FRAME]]);
    expect(activationCalls().map(([, message, target]) => [target.frameId, message.data.expectedDocumentToken]))
      .toEqual([[0, 'token-current'], [7, 'token-current']]);
  });

  it('runs a recovery barrier and does not activate when the final inventory reveals cleanup debt', async () => {
    let inventoryCalls = 0;
    const actions = [];
    browser.webNavigation.getAllFrames.mockImplementation(async () => {
      inventoryCalls += 1;
      return [{ ...TOP_FRAME, documentId: inventoryCalls === 1 ? 'doc-original' : 'doc-new' }];
    });
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => {
      actions.push(message.action);
      if (message.action === 'getSelectElementFrameState') {
        return {
          active: false,
          documentToken: 'token-new',
          globalDeactivationUnconfirmed: inventoryCalls > 1,
          managerId: 'manager-1',
          globalDeactivationRequestSequence: inventoryCalls > 1 ? 2 : 1,
        };
      }
      if (message.action === 'deactivateSelectElementMode') {
        return { success: true, cleanupCompleted: true, activated: false };
      }
      return eligibleResponder(message);
    });

    const activation = await handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, {});

    expect(activation).toMatchObject({ success: false, activated: false });
    expect(actions.indexOf('deactivateSelectElementMode')).toBeGreaterThan(actions.lastIndexOf('getSelectElementFrameState'));
    expect(activationCalls()).toHaveLength(0);
  });

  it('retains failed token-only final-probe cleanup and blocks reads and later activation', async () => {
    let inventoryCalls = 0;
    let cleanupCalls = 0;
    browser.webNavigation.getAllFrames.mockImplementation(async () => {
      inventoryCalls += 1;
      return [{ frameId: 0, url: TOP_FRAME.url }];
    });
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => {
      if (message.action === 'getSelectElementFrameState') {
        return {
          active: false,
          documentToken: 'token-debt',
          globalDeactivationUnconfirmed: inventoryCalls > 1,
          managerId: 'manager-debt',
          globalDeactivationRequestSequence: inventoryCalls > 1 ? 9 : 8,
        };
      }
      if (message.action === 'deactivateSelectElementMode') {
        cleanupCalls += 1;
        return { success: false, cleanupCompleted: false, activated: false };
      }
      return eligibleResponder(message);
    });

    const first = await handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, {});
    expect(first).toMatchObject({ success: false, activated: false });
    expect(getRecoveryCleanupDebt(TAB_ID)).toMatchObject([{
      frameId: 0, documentToken: 'token-debt',
      recoveryState: { managerId: 'manager-debt', globalDeactivationRequestSequence: 9 },
    }]);
    expect(activationCalls()).toHaveLength(0);

    const { handleGetSelectElementState } = await import('./handleGetSelectElementState.js');
    const cleanupsBeforeRead = cleanupCalls;
    await expect(handleGetSelectElementState({ data: { tabId: TAB_ID } }, {}))
      .resolves.toMatchObject({ cleanupPending: true });
    expect(cleanupCalls).toBe(cleanupsBeforeRead);
    const second = await handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, {});
    expect(second).toMatchObject({ success: false, activated: false });
    expect(cleanupCalls).toBeGreaterThan(1);
    expect(getRecoveryCleanupDebt(TAB_ID)).toHaveLength(1);
    expect(activationCalls()).toHaveLength(0);
  });

  it('probes a replacement document by its new native documentId before dispatch', async () => {
    let inventoryCalls = 0;
    browser.webNavigation.getAllFrames.mockImplementation(async () => {
      inventoryCalls += 1;
      return inventoryCalls === 1 ? [TOP_FRAME] : [{ ...TOP_FRAME, documentId: 'doc-replacement' }];
    });
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => eligibleResponder(message));

    const activation = await handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, {});

    expect(activation.success).toBe(true);
    expect(browser.tabs.sendMessage.mock.calls.some(([, message, target]) => (
      message.action === 'getSelectElementFrameState'
      && target?.documentId === 'doc-replacement'
    ))).toBe(true);
    expect(activationCalls()[0][2]).toEqual({ frameId: 0, documentId: 'doc-replacement' });
  });

  it('uses the final same-frame token when native documentId is unavailable', async () => {
    let inventoryCalls = 0;
    let stateCalls = 0;
    browser.webNavigation.getAllFrames.mockImplementation(async () => {
      inventoryCalls += 1;
      return [{ frameId: 0, url: TOP_FRAME.url }];
    });
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => {
      if (message.action === 'getSelectElementFrameState') {
        stateCalls += 1;
        return { active: false, documentToken: stateCalls <= 1 ? 'token-old' : 'token-replacement' };
      }
      return {
        success: true,
        activated: true,
        activationGeneration: message.data.activationGeneration,
        activationEpoch: message.data.activationEpoch,
      };
    });

    await handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, {});

    expect(activationCalls()[0][1].data.expectedDocumentToken).toBe('token-replacement');
    expect(inventoryCalls).toBe(2);
  });

  it('does not accept activation when the document changes after the final token probe', async () => {
    let stateCalls = 0;
    browser.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 0, url: TOP_FRAME.url }]);
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => {
      if (message.action === 'getSelectElementFrameState') {
        stateCalls += 1;
        return { active: false, documentToken: stateCalls === 1 ? 'token-inventory' : 'token-probed' };
      }
      if (message.action === 'activateSelectElementMode') {
        expect(message.data.expectedDocumentToken).toBe('token-probed');
        return { success: false, activated: false, documentIdentityMismatch: true };
      }
      return undefined;
    });

    const activation = await handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, {});

    expect(activation).toMatchObject({ success: false, activated: false });
    expect(getParticipants(TAB_ID).size).toBe(0);
  });

  it('fails closed when a changed dispatch target has an unknown document-token probe', async () => {
    let inventoryCalls = 0;
    browser.webNavigation.getAllFrames.mockImplementation(async () => {
      inventoryCalls += 1;
      return inventoryCalls === 1 ? [TOP_FRAME] : [TOP_FRAME, IFRAME_FRAME];
    });
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message, target) => {
      if (message.action === 'getSelectElementFrameState') {
        if (target.frameId === IFRAME_FRAME.frameId) throw new Error('probe timed out');
        return { active: false, documentToken: 'token-current' };
      }
      return eligibleResponder(message);
    });

    const activation = await handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, {});

    expect(activation).toMatchObject({ success: false, activated: false });
    expect(activationCalls()).toHaveLength(0);
    expect(getProvisionalCleanupFrames(TAB_ID)).toEqual([]);
  });

  it('keeps supported-about receivers unresolved but preserves ordinary exclusion safety', async () => {
    const frame = BLANK_FRAME;
    const ordinaryFrame = { frameId: 141, url: 'https://example.com/excluded', documentId: 'doc-excluded' };
    const { checkUrlExclusionAsync } = await import('@/features/exclusion/utils/exclusion-utils.js');
    checkUrlExclusionAsync.mockResolvedValueOnce(true);
    browser.scripting.executeScript.mockResolvedValue([{ result: { width: 20, height: 20 } }]);
    expect(await isNoReceiverSafeForFrame(frame, TAB_ID)).toBe(false);
    expect(await isNoReceiverSafeForFrame(ordinaryFrame, TAB_ID)).toBe(true);

    installFrames([frame], {});
    browser.tabs.sendMessage.mockRejectedValueOnce(new Error('Receiving end does not exist'));
    await expect(discoverAndReconcileActiveFrames(TAB_ID)).resolves.toMatchObject({
      status: 'unknown',
      fullyCleaned: false,
    });
  });

  it('releases ownership of an eligible frame that navigated after activation', async () => {
    installFrames(
      [TOP_FRAME, IFRAME_FRAME],
      { 0: eligibleResponder, 7: silentResponder },
    );

    await handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, { tab: { id: TAB_ID } });
    expect(getProvisionalCleanupFrames(TAB_ID).map(debt => debt.frameId)).toEqual([7]);

    // The frame navigated: same frameId, new document identity.
    browser.webNavigation.getAllFrames.mockImplementation(async () => [
      TOP_FRAME,
      { frameId: 7, url: 'https://www.youtube.com/embed/xyz', documentId: 'doc-iframe-2' },
    ]);

    const deactivation = await handleDeactivateSelectElementMode({ data: { tabId: TAB_ID } }, { tab: { id: TAB_ID } });
    expect(deactivation.success).toBe(true);
    expect(getProvisionalCleanupFrames(TAB_ID)).toEqual([]);
  });

  it('does not leave stale ownership after concurrent activations', async () => {
    installFrames(
      [TOP_FRAME, IFRAME_FRAME, BLANK_FRAME],
      { 0: eligibleResponder, 7: eligibleResponder, 138: eligibleResponder },
    );

    const [first, second] = await Promise.all([
      handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, { tab: { id: TAB_ID } }),
      handleActivateSelectElementMode({ data: { tabId: TAB_ID, active: true } }, { tab: { id: TAB_ID } }),
    ]);

    // The superseded attempt reports as superseded; the current one succeeds.
    expect([first.success, second.success].filter(Boolean).length).toBe(1);

    const generations = new Set([...getParticipants(TAB_ID).values()]);
    expect(generations.size).toBe(1);
    expect(getProvisionalCleanupFrames(TAB_ID)).toEqual([]);

    const deactivation = await handleDeactivateSelectElementMode({ data: { tabId: TAB_ID } }, { tab: { id: TAB_ID } });
    expect(deactivation.success).toBe(true);
  });
});
