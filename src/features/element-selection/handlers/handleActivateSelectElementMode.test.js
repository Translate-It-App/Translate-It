// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import browser from 'webextension-polyfill';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';

// Mock webextension-polyfill
vi.mock('webextension-polyfill', () => ({
  default: {
    tabs: {
      query: vi.fn(),
      sendMessage: vi.fn()
    },
    webNavigation: {
      getAllFrames: vi.fn()
    }
  }
}));

// Mock local dependencies
vi.mock('./selectElementStateManager.js', () => ({
  completeActivationAttempt: vi.fn(),
  compensateInvalidatedActivationAttempts: vi.fn(() => Promise.resolve([])),
  setStateForTab: vi.fn(),
  createActivationGeneration: vi.fn(() => 1),
  getActivationEpoch: vi.fn(() => 'epoch-1'),
  getActivationAttemptToken: vi.fn(() => ({})),
  getActiveSessionRevision: vi.fn(() => 0),
  getCompatibilityFrames: vi.fn(() => new Map()),
  getParticipants: vi.fn(() => new Map()),
  getProvisionalCleanupFrames: vi.fn(() => []),
  getRecoveryCleanupDebt: vi.fn(() => []),
  getCurrentGeneration: vi.fn(() => undefined),
  getSelectElementLifecycleIntent: vi.fn(() => 0),
  getStateForTab: vi.fn(() => ({ active: false, documentToken: 'doc-token' })),
  invalidateActivationAttempt: vi.fn(() => [{ generation: 1, frameIds: [0] }]),
  invalidateOlderActivationAttempts: vi.fn(() => []),
  invalidateRetainedSessionRecovery: vi.fn(),
  isActivationAttemptCurrent: vi.fn(() => true),
  isDeactivationPending: vi.fn(() => false),
  isRetainedSessionRecoveryCurrent: vi.fn(() => true),
  isStructurallyNonInjectableFrame: vi.fn(() => false),
  recordActivationAttemptFrames: vi.fn(),
  retainCompatibilityFrames: vi.fn(),
  retainRecoveryCleanupDebt: vi.fn(),
  registerParticipant: vi.fn(() => true),
  settleActivationAttemptFrame: vi.fn(),
}));

vi.mock('./handleDeactivateSelectElementMode.js', () => ({
  handleDeactivateSelectElementMode: vi.fn(),
}));

vi.mock('@/core/tabPermissions.js', () => ({
  tabPermissionChecker: {
    checkTabAccess: vi.fn()
  }
}));

vi.mock('@/core/extensionContext.js', () => ({
  default: {
    isContextError: vi.fn(() => false),
    handleContextError: vi.fn()
  }
}));

vi.mock('@/shared/error-management/ErrorHandler.js');

vi.mock('../utils/activationError.js', () => ({
  getSelectElementActivationErrorMessage: vi.fn(() => Promise.resolve('Could not activate Select Element mode.')),
}));

vi.mock('@/core/background/handlers/page-translation/handlePageTranslation.js', () => ({
  revokeManualPageAuthority: vi.fn(() => Promise.resolve(true)),
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }))
}));

vi.mock('@/shared/messaging/core/MessageActions.js', () => ({
  MessageActions: {
    ACTIVATE_SELECT_ELEMENT_MODE: 'ACTIVATE_SELECT_ELEMENT_MODE',
    DEACTIVATE_SELECT_ELEMENT_MODE: 'DEACTIVATE_SELECT_ELEMENT_MODE',
    GET_SELECT_ELEMENT_FRAME_STATE: 'GET_SELECT_ELEMENT_FRAME_STATE',
  }
}));

vi.mock('@/shared/messaging/core/MessagingCore.js', () => ({
  MessagingContexts: { CONTENT: 'CONTENT' },
  MessageFormat: {
    create: vi.fn((action, data, context) => ({ action, data, context }))
  }
}));

import { handleActivateSelectElementMode } from './handleActivateSelectElementMode.js';
import { tabPermissionChecker } from '@/core/tabPermissions.js';
import {
  compensateInvalidatedActivationAttempts,
  createActivationGeneration,
  getActivationEpoch,
  getActivationAttemptToken,
  getActiveSessionRevision,
  getCurrentGeneration,
  getParticipants,
  getProvisionalCleanupFrames,
  getSelectElementLifecycleIntent,
  getStateForTab,
  invalidateActivationAttempt,
  invalidateOlderActivationAttempts,
  invalidateRetainedSessionRecovery,
  isActivationAttemptCurrent,
  isDeactivationPending,
  isRetainedSessionRecoveryCurrent,
  isStructurallyNonInjectableFrame,
  recordActivationAttemptFrames,
  retainCompatibilityFrames,
  registerParticipant,
  setStateForTab,
  settleActivationAttemptFrame,
} from './selectElementStateManager.js';
import { handleDeactivateSelectElementMode } from './handleDeactivateSelectElementMode.js';

const activationCalls = () => browser.tabs.sendMessage.mock.calls.filter(([, message]) => (
  message.action === 'ACTIVATE_SELECT_ELEMENT_MODE'
));

describe('handleActivateSelectElementMode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    if (!browser.webNavigation) browser.webNavigation = {};
    browser.webNavigation.getAllFrames = vi.fn();
    createActivationGeneration.mockReturnValue(1);
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => (
      message.action === 'GET_SELECT_ELEMENT_FRAME_STATE'
        ? { active: false, documentToken: 'doc-token' }
        : {
          success: true,
          activated: true,
          activationGeneration: message.data.activationGeneration,
          activationEpoch: message.data.activationEpoch,
        }
    ));
    getActivationEpoch.mockReturnValue('epoch-1');
    getActivationAttemptToken.mockReturnValue({});
    getActiveSessionRevision.mockReturnValue(0);
    getCurrentGeneration.mockReturnValue(undefined);
    getParticipants.mockReturnValue(new Map());
    getProvisionalCleanupFrames.mockReturnValue([]);
    getStateForTab.mockReturnValue({ active: false, documentToken: 'doc-token' });
    invalidateOlderActivationAttempts.mockReturnValue([]);
    invalidateRetainedSessionRecovery.mockReturnValue(true);
    isActivationAttemptCurrent.mockReturnValue(true);
    invalidateActivationAttempt.mockReturnValue([{ generation: 1, frameIds: [0] }]);
    isDeactivationPending.mockReturnValue(false);
    isRetainedSessionRecoveryCurrent.mockReturnValue(true);
    isStructurallyNonInjectableFrame.mockReturnValue(false);
    compensateInvalidatedActivationAttempts.mockResolvedValue([]);
    recordActivationAttemptFrames.mockReturnValue(undefined);
    retainCompatibilityFrames.mockReturnValue(undefined);
    settleActivationAttemptFrame.mockReturnValue(undefined);
    registerParticipant.mockReturnValue(true);
    tabPermissionChecker.checkTabAccess.mockResolvedValue({ isAccessible: true, isRestricted: false, fullUrl: 'https://example.com' });
    browser.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 0 }]);
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => message.action === 'GET_SELECT_ELEMENT_FRAME_STATE'
      ? { active: false, documentToken: 'doc-token' }
      : ({
      success: true,
      activated: true,
      activationGeneration: 1,
      activationEpoch: 'epoch-1',
      }));
    handleDeactivateSelectElementMode.mockResolvedValue({ success: true, tabId: 1, active: false });
  });

  it('should activate mode for a specific tab', async () => {
    const message = { data: { tabId: 1, active: true } };
    const response = await handleActivateSelectElementMode(message, {});
    const activationCall = activationCalls()[0];

    expect(response.success, JSON.stringify(response)).toBe(true);
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(1, expect.objectContaining({
      action: 'ACTIVATE_SELECT_ELEMENT_MODE',
      data: expect.objectContaining({ active: true })
    }), { frameId: 0 });
    expect(activationCall[1].data).not.toHaveProperty('activate');
    expect(activationCall[1].data.activationGeneration).toBe(1);
    expect(activationCall[1].data.activationEpoch).toBe('epoch-1');
    expect(setStateForTab).toHaveBeenCalledWith(1, true);
  });

  it('registers strict authority when content echoes epoch and generation', async () => {
    browser.tabs.sendMessage.mockImplementation(async (_tabId, contentMessage) => (
      contentMessage.action === 'GET_SELECT_ELEMENT_FRAME_STATE' ? { active: false, documentToken: 'doc-token' } : {
        success: true,
        activated: true,
        activationEpoch: contentMessage.data.activationEpoch,
        activationGeneration: contentMessage.data.activationGeneration,
      }
    ));

    const response = await handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
    );

    expect(response).toMatchObject({ success: true, activated: true });
    expect(registerParticipant).toHaveBeenCalledWith(1, 0, 1);
    expect(setStateForTab).toHaveBeenCalledWith(1, true);
  });

  it('R5 uses current epoch and generation for retained-session re-authorization', async () => {
    const response = await handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
    );
    const activationCall = activationCalls()[0];

    expect(response).toMatchObject({ success: true, activated: true });
    expect(activationCall[1].data).toMatchObject({
      activationEpoch: 'epoch-1',
      activationGeneration: 1,
    });
    expect(activationCall[1].data).not.toHaveProperty('recoveryDeadlineAt');
  });

  it('recovery aborts when token invalidated before generation creation', async () => {
    let resolvePermission;
    tabPermissionChecker.checkTabAccess.mockReturnValue(new Promise(r => { resolvePermission = r; }));
    getActivationAttemptToken.mockReturnValue(undefined);
    isRetainedSessionRecoveryCurrent.mockReturnValue(true);
    const recoveryToken = 999;
    const promise = handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
      { recoveryToken, expectedRevision: 0, expectedGeneration: undefined },
    );
    await vi.waitFor(() => expect(tabPermissionChecker.checkTabAccess).toHaveBeenCalled());
    // Explicit deactivate invalidates recovery
    isRetainedSessionRecoveryCurrent.mockReturnValue(false);
    resolvePermission({ isAccessible: true, isRestricted: false, fullUrl: 'https://example.com' });
    const response = await promise;
    expect(response.success).toBe(false);
    expect(response.activated).toBe(false);
    expect(createActivationGeneration).not.toHaveBeenCalled();
    expect(activationCalls()).toHaveLength(0);
  });

  it('explicit user activation invalidates retained recovery', async () => {
    const response = await handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
    );
    expect(invalidateRetainedSessionRecovery).toHaveBeenCalledWith(1);
    expect(response.success, JSON.stringify(response)).toBe(true);
  });

  it('recovery activation does not invalidate itself', async () => {
    getActivationAttemptToken.mockReturnValue(undefined);
    isRetainedSessionRecoveryCurrent.mockReturnValue(true);
    const response = await handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
      { recoveryToken: 123, expectedRevision: 0, expectedGeneration: undefined },
    );
    expect(invalidateRetainedSessionRecovery).not.toHaveBeenCalled();
    expect(response.success, JSON.stringify(response)).toBe(true);
  });

  it('rejects an activation ACK from a different epoch', async () => {
    browser.tabs.sendMessage.mockResolvedValue({
      success: true,
      activated: true,
      activationEpoch: 'old-epoch',
      activationGeneration: 1,
    });

    const response = await handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
    );

    expect(response.success).toBe(false);
    expect(registerParticipant).not.toHaveBeenCalled();
    expect(setStateForTab).not.toHaveBeenCalledWith(1, true);
  });

  it('should find active tab if no tabId provided', async () => {
    browser.tabs.query.mockResolvedValue([{ id: 2 }]);
    const message = { data: { active: true } };
    
    await handleActivateSelectElementMode(message, {});

    expect(browser.tabs.query).toHaveBeenCalledWith({ active: true, currentWindow: true });
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(2, expect.anything(), { frameId: 0 });
  });

  it('should handle permission check failures', async () => {
    tabPermissionChecker.checkTabAccess.mockResolvedValue({ 
      isAccessible: false, 
      errorMessage: 'Restricted page', 
      fullUrl: 'chrome://settings' 
    });
    
    const message = { data: { tabId: 3, active: true } };
    const response = await handleActivateSelectElementMode(message, {});

    expect(response.success).toBe(false);
    expect(response.isRestrictedPage).toBe(true);
    expect(response).not.toHaveProperty('errorDetails');
    expect(activationCalls()).toHaveLength(0);
  });

  it('should handle communication errors with content script', async () => {
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => {
      if (message.action === 'GET_SELECT_ELEMENT_FRAME_STATE') return { active: false, hasManager: false, documentToken: 'doc-token' };
      throw new Error('Connection closed');
    });
    
    const message = { data: { tabId: 1, active: true } };
    const response = await handleActivateSelectElementMode(message, {});

    expect(response.success).toBe(false);
    expect(response.message).toContain('Failed to communicate');
    expect(response.errorDetails).toEqual({
      message: 'Could not activate Select Element mode.',
      type: ErrorTypes.SELECT_ELEMENT,
    });
  });

  it('settles a proven no-receiver frame without provisional cleanup debt', async () => {
    browser.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 3 }]);
    browser.tabs.sendMessage.mockImplementation((_tabId, _message, { frameId }) => {
      if (_message.action === 'GET_SELECT_ELEMENT_FRAME_STATE') return Promise.resolve({ active: false, documentToken: 'doc-token' });
      if (frameId === 3) {
        return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
      }
      return Promise.resolve({ success: true, activated: true, activationGeneration: 1, activationEpoch: 'epoch-1' });
    });

    const response = await handleActivateSelectElementMode({ data: { tabId: 1, active: true } }, {});

    expect(response.success, JSON.stringify(response)).toBe(true);
    expect(registerParticipant).toHaveBeenCalledWith(1, 0, 1);
    expect(settleActivationAttemptFrame).toHaveBeenCalledWith(1, 1, 3);
  });

  it('retains ambiguous delivery failures as provisional cleanup ownership', async () => {
    browser.tabs.sendMessage.mockRejectedValue(new Error('Connection closed'));

    await handleActivateSelectElementMode({ data: { tabId: 1, active: true } }, {});

    expect(settleActivationAttemptFrame).not.toHaveBeenCalled();
  });

  it('should handle legacy boolean responses (true)', async () => {
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => (
      message.action === 'GET_SELECT_ELEMENT_FRAME_STATE' ? { active: false, hasManager: false, documentToken: 'doc-token' } : true
    ));
    
    const message = { data: { tabId: 1, active: true } };
    const response = await handleActivateSelectElementMode(message, {});

    expect(response.success).toBe(true);
    expect(setStateForTab).not.toHaveBeenCalledWith(1, true);
    expect(registerParticipant).not.toHaveBeenCalled();
    expect(retainCompatibilityFrames).toHaveBeenCalledWith(1, 1, [0]);
  });

  it('should not establish authority without a generation echo', async () => {
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => (
      message.action === 'GET_SELECT_ELEMENT_FRAME_STATE'
        ? { active: false, hasManager: false, documentToken: 'doc-token' }
        : { success: true, activated: true }
    ));

    const response = await handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
    );

    expect(response.success, JSON.stringify(response)).toBe(true);
    expect(registerParticipant).not.toHaveBeenCalled();
    expect(setStateForTab).not.toHaveBeenCalledWith(1, true);
    expect(retainCompatibilityFrames).toHaveBeenCalledWith(1, 1, [0]);
  });

  it('should reject mismatched generation echoes without authority', async () => {
    browser.tabs.sendMessage.mockResolvedValue({
      success: true,
      activated: true,
      activationGeneration: 2,
    });

    const response = await handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
    );

    expect(response.success).toBe(false);
    expect(registerParticipant).not.toHaveBeenCalled();
    expect(setStateForTab).not.toHaveBeenCalledWith(1, true);
  });

  it('should reject generation-verified ACKs from invalidated activation attempts', async () => {
    isActivationAttemptCurrent.mockReturnValue(false);
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => message.action === 'GET_SELECT_ELEMENT_FRAME_STATE'
      ? { active: false, hasManager: false, documentToken: 'doc-token' }
      : ({
      success: true,
      activated: true,
      activationGeneration: 1,
      activationEpoch: 'epoch-1',
      }));

    const response = await handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
    );

    expect(response.success).toBe(false);
    expect(registerParticipant).not.toHaveBeenCalled();
    expect(setStateForTab).not.toHaveBeenCalledWith(1, true);
    expect(isActivationAttemptCurrent).toHaveBeenCalledWith(1, 1, expect.anything());
    expect(getActivationAttemptToken).toHaveBeenCalledWith(1);
  });

  it.each([
    ['confirmed', true],
    ['unconfirmed', false],
  ])('invalidates a timed-out activation before its late ACK with %s cleanup', async (_label, cleanupConfirmed) => {
    vi.useFakeTimers();
    try {
      let resolveActivation;
      browser.tabs.sendMessage.mockImplementation((_tabId, message) => (
        message.action === 'GET_SELECT_ELEMENT_FRAME_STATE'
          ? Promise.resolve({ active: false, documentToken: 'doc-token' })
          : new Promise(resolve => { resolveActivation = resolve; })
      ));
      compensateInvalidatedActivationAttempts.mockImplementation(async () => {
        if (cleanupConfirmed) settleActivationAttemptFrame(1, 1, 0);
        return [{ settled: cleanupConfirmed }];
      });
      const pending = handleActivateSelectElementMode({ data: { tabId: 1, active: true } }, {});
      await vi.waitFor(() => expect(resolveActivation).toEqual(expect.any(Function)));
      await vi.advanceTimersByTimeAsync(2500);
      await expect(pending).resolves.toMatchObject({ success: false, activated: false });
      expect(invalidateActivationAttempt).toHaveBeenCalledWith(1, 1, expect.anything());
      expect(compensateInvalidatedActivationAttempts).toHaveBeenCalledWith(
        1,
        [{ generation: 1, frameIds: [0] }],
      );

      resolveActivation({
        success: true,
        activated: true,
        activationGeneration: 1,
        activationEpoch: 'epoch-1',
      });
      await Promise.resolve();
      expect(registerParticipant).not.toHaveBeenCalled();
      expect(setStateForTab).not.toHaveBeenCalledWith(1, true);
      expect(settleActivationAttemptFrame).toHaveBeenCalledTimes(cleanupConfirmed ? 2 : 0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not dispatch when the UI request deadline has already elapsed before handler entry', async () => {
    vi.useFakeTimers();
    try {
      const timestamp = Date.now() - 2500;
      const response = await handleActivateSelectElementMode(
        { timestamp, data: { tabId: 1, active: true } },
        {},
      );

      expect(response).toMatchObject({ success: false, activated: false });
      expect(browser.tabs.sendMessage).not.toHaveBeenCalledWith(
        1,
        expect.objectContaining({ action: 'ACTIVATE_SELECT_ELEMENT_MODE' }),
        expect.anything(),
      );
      expect(createActivationGeneration).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not invalidate an older timed-out activation after a newer activation is current', async () => {
    vi.useFakeTimers();
    try {
      let resolveActivation;
      browser.tabs.sendMessage.mockImplementation((_tabId, message) => (
        message.action === 'GET_SELECT_ELEMENT_FRAME_STATE'
          ? Promise.resolve({ active: false, documentToken: 'doc-token' })
          : new Promise(resolve => { resolveActivation = resolve; })
      ));
      let current = true;
      isActivationAttemptCurrent.mockImplementation(() => current);
      const pending = handleActivateSelectElementMode({ data: { tabId: 1, active: true } }, {});
      await vi.waitFor(() => expect(resolveActivation).toEqual(expect.any(Function)));
      compensateInvalidatedActivationAttempts.mockClear();
      current = false;
      await vi.advanceTimersByTimeAsync(2500);
      await expect(pending).resolves.toMatchObject({ success: false, activated: false });
      expect(invalidateActivationAttempt).not.toHaveBeenCalled();
      expect(compensateInvalidatedActivationAttempts).not.toHaveBeenCalled();
      resolveActivation({ success: true, activated: true, activationGeneration: 1, activationEpoch: 'epoch-1' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('tracks delivered frames provisionally and rejects their late ACKs', async () => {
    let resolveFrameThree;
    browser.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 0 }, { frameId: 3 }]);
    browser.tabs.sendMessage.mockImplementation((_tabId, _message, { frameId }) => {
      if (_message.action === 'GET_SELECT_ELEMENT_FRAME_STATE') return Promise.resolve({ active: false, documentToken: 'doc-token' });
      if (frameId === 0) {
        return Promise.resolve({ success: true, activated: true, activationGeneration: 1, activationEpoch: 'epoch-1' });
      }
      return new Promise(resolve => {
        resolveFrameThree = resolve;
      });
    });

    const activation = handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
    );
    await vi.waitFor(() => expect(resolveFrameThree).toEqual(expect.any(Function)));

    expect(recordActivationAttemptFrames).toHaveBeenCalledWith(1, 1, [0]);
    expect(recordActivationAttemptFrames).toHaveBeenCalledWith(1, 1, [3]);
    isActivationAttemptCurrent.mockReturnValue(false);
    resolveFrameThree({ success: true, activated: true, activationGeneration: 1 });

    await expect(activation).resolves.toMatchObject({ success: false, activated: false });
    expect(registerParticipant).not.toHaveBeenCalled();
    expect(setStateForTab).not.toHaveBeenCalledWith(1, true);
  });

  it('allows newer activation after older attempt invalidation', async () => {
    let resolveFirstActivation;
    let invalidated = false;
    browser.tabs.sendMessage.mockImplementation((_tabId, message) => {
      if (message.action === 'GET_SELECT_ELEMENT_FRAME_STATE') return Promise.resolve({ active: false, documentToken: 'doc-token' });
      if (message.data.activationGeneration === 1) {
        return new Promise(resolve => {
          resolveFirstActivation = resolve;
        });
      }
      return Promise.resolve({
        success: true,
        activated: true,
        activationGeneration: 2,
        activationEpoch: 'epoch-1',
      });
    });
    isActivationAttemptCurrent.mockImplementation((_tabId, generation) => (
      generation === 2 || (generation === 1 && !invalidated)
    ));
    createActivationGeneration.mockReturnValueOnce(1).mockReturnValueOnce(2);

    const firstActivation = handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
    );
    await vi.waitFor(() => expect(resolveFirstActivation).toEqual(expect.any(Function)));
    await handleActivateSelectElementMode({ data: { tabId: 1, active: false } }, {});
    invalidated = true;
    const secondActivation = handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
    );

    resolveFirstActivation({
      success: true,
      activated: true,
      activationGeneration: 1,
      activationEpoch: 'epoch-1',
    });

    const [firstResponse, secondResponse] = await Promise.all([firstActivation, secondActivation]);

    expect(firstResponse.success).toBe(false);
    expect(secondResponse.success).toBe(true);
    expect(registerParticipant).toHaveBeenCalledTimes(1);
    expect(registerParticipant).toHaveBeenCalledWith(1, 0, 2);
    expect(setStateForTab).toHaveBeenCalledWith(1, true);
  });

  it('should handle legacy boolean responses (false) on accessible pages', async () => {
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => (
      message.action === 'GET_SELECT_ELEMENT_FRAME_STATE' ? { active: false, hasManager: false, documentToken: 'doc-token' } : false
    ));
    
    const message = { data: { tabId: 1, active: true } };
    const response = await handleActivateSelectElementMode(message, {});

    expect(response.success).toBe(false);
    expect(response.isLegacyResponse).toBe(true);
    expect(setStateForTab).not.toHaveBeenCalledWith(1, true);
  });

  it('should handle structured error response from content script', async () => {
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => message.action === 'GET_SELECT_ELEMENT_FRAME_STATE'
      ? { active: false, hasManager: false, documentToken: 'doc-token' }
      : ({
      success: false, 
      error: 'Already active',
      errorType: 'MODEL_MISSING',
      isCompatibilityIssue: true 
      }));
    
    const message = { data: { tabId: 1, active: true } };
    const response = await handleActivateSelectElementMode(message, {});

    expect(response.success).toBe(false);
    expect(response.message).toBe('Could not activate Select Element mode.');
    expect(response.error).toBe('Could not activate Select Element mode.');
    expect(response.isCompatibilityIssue).toBe(true);
    expect(response.errorType).toBe('MODEL_MISSING');
    expect(response.errorDetails).toEqual({
      message: 'Could not activate Select Element mode.',
      type: 'MODEL_MISSING',
    });
  });

  it('sanitizes unknown activation exceptions while retaining diagnostics in logs', async () => {
    const technicalMessage = 'Could not establish connection. Receiving end does not exist: INTERNAL_PORT_9f81';
    browser.tabs.query.mockRejectedValueOnce(new Error(technicalMessage));

    const response = await handleActivateSelectElementMode({ data: { active: true } }, {});

    expect(response).toMatchObject({
      success: false,
      message: 'Could not activate Select Element mode.',
      error: 'Could not activate Select Element mode.',
      errorDetails: {
        message: 'Could not activate Select Element mode.',
        type: ErrorTypes.SELECT_ELEMENT,
      },
    });
    expect(JSON.stringify(response)).not.toContain('INTERNAL_PORT_9f81');
    expect(JSON.stringify(response)).not.toContain('Receiving end does not exist');
  });

  it('should route deactivation through the authoritative barrier', async () => {
    const message = { data: { tabId: 1, active: false } };
    const response = await handleActivateSelectElementMode(message, {});

    expect(response.success).toBe(true);
    expect(handleDeactivateSelectElementMode).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { tabId: 1, active: false },
      }),
      {},
    );
    expect(browser.tabs.sendMessage).not.toHaveBeenCalled();
    expect(setStateForTab).not.toHaveBeenCalledWith(1, false);
  });

  it('should not invalidate existing state when activation has no strict ACK', async () => {
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => (
      message.action === 'GET_SELECT_ELEMENT_FRAME_STATE'
        ? undefined
        : { success: true, activated: false }
    ));

    const response = await handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
    );

    expect(response.success).toBe(false);
    expect(response.activated).toBe(false);
    expect(setStateForTab).not.toHaveBeenCalledWith(1, false);
    expect(setStateForTab).not.toHaveBeenCalledWith(1, true);
  });

  it('should reject an activation response without confirmed state', async () => {
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => (
      message.action === 'GET_SELECT_ELEMENT_FRAME_STATE'
        ? undefined
        : { success: true }
    ));

    const response = await handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
    );

    expect(response.success).toBe(false);
    expect(setStateForTab).not.toHaveBeenCalledWith(1, true);
  });

  it('starts all frame-state probes before any delayed probe resolves', async () => {
    const resolveProbe = [];
    browser.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 0 }, { frameId: 4 }]);
    browser.tabs.sendMessage.mockImplementation((_tabId, message) => {
      if (message.action === 'GET_SELECT_ELEMENT_FRAME_STATE') {
        return new Promise(resolve => resolveProbe.push(resolve));
      }
      return Promise.resolve({
        success: true, activated: true,
        activationGeneration: message.data.activationGeneration,
        activationEpoch: message.data.activationEpoch,
      });
    });
    const pending = handleActivateSelectElementMode({ data: { tabId: 1, active: true } }, {});
    await vi.waitFor(() => expect(resolveProbe.length).toBeGreaterThanOrEqual(2));
    resolveProbe.forEach(resolve => resolve({ active: false, hasManager: false, documentToken: 'doc-token' }));
    await vi.waitFor(() => expect(resolveProbe).toHaveLength(4));
    resolveProbe.slice(2).forEach(resolve => resolve({ active: false, hasManager: false, documentToken: 'doc-token' }));
    await expect(pending).resolves.toMatchObject({ success: true });
  });

  it('fails closed at the bounded probe deadline without creating or dispatching an activation', async () => {
    vi.useFakeTimers();
    try {
      browser.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 0 }]);
      browser.tabs.sendMessage.mockImplementation((_tabId, message) => (
        message.action === 'GET_SELECT_ELEMENT_FRAME_STATE'
          ? new Promise(() => {})
          : Promise.resolve({ success: true, activated: true })
      ));
      const pending = handleActivateSelectElementMode({ data: { tabId: 1, active: true } }, {});
      await vi.advanceTimersByTimeAsync(2000);
      await expect(pending).resolves.toMatchObject({ success: false, activated: false });
      expect(createActivationGeneration).not.toHaveBeenCalled();
      expect(activationCalls()).toHaveLength(0);
      expect(setStateForTab).not.toHaveBeenCalledWith(1, false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('continues past an eligible no-receiver child without dispatching an unverified activation', async () => {
    browser.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 0 }, { frameId: 4 }]);
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message, target) => {
      if (message.action === 'GET_SELECT_ELEMENT_FRAME_STATE') {
        if (target.frameId === 4) throw new Error('Could not establish connection. Receiving end does not exist.');
        return { active: false, documentToken: 'doc-token' };
      }
      if (target.frameId === 4) throw new Error('Could not establish connection. Receiving end does not exist.');
      return {
        success: true, activated: true,
        activationGeneration: message.data.activationGeneration,
        activationEpoch: message.data.activationEpoch,
      };
    });

    const response = await handleActivateSelectElementMode({ data: { tabId: 1, active: true } }, {});

    expect(response).toMatchObject({ success: true, activated: true });
    expect(activationCalls()).toHaveLength(1);
    expect(settleActivationAttemptFrame).not.toHaveBeenCalledWith(1, 1, 4);
    expect(settleActivationAttemptFrame).toHaveBeenCalledWith(1, 1, 0);
    expect(registerParticipant).toHaveBeenCalledWith(1, 0, 1);
  });

  it('runs the cleanup barrier for known ownership before tolerating no-receiver probes', async () => {
    const ownedFrames = new Map([[4, { generation: 99 }]]);
    const ownedDebt = [{ frameId: 4 }];
    getParticipants.mockReturnValue(ownedFrames);
    getProvisionalCleanupFrames.mockReturnValue(ownedDebt);
    handleDeactivateSelectElementMode.mockResolvedValue({ success: false });
    browser.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 0 }, { frameId: 4 }]);
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message, target) => {
      if (message.action === 'GET_SELECT_ELEMENT_FRAME_STATE' && target.frameId === 4) {
        throw new Error('Receiving end does not exist');
      }
      return { active: false, documentToken: 'doc-token' };
    });

    const response = await handleActivateSelectElementMode({ data: { tabId: 1, active: true } }, {});

    expect(response).toMatchObject({ success: false, activated: false });
    expect(handleDeactivateSelectElementMode).toHaveBeenCalled();
    expect(ownedFrames.has(4)).toBe(true);
    expect(getProvisionalCleanupFrames(1)).toEqual(ownedDebt);
    expect(createActivationGeneration).not.toHaveBeenCalled();
    expect(activationCalls()).toHaveLength(0);
  });

  it.each([
    ['ambiguous transport failure', async () => { throw new Error('Connection closed'); }],
    ['malformed probe response', async () => ({ active: 'unknown' })],
  ])('fails closed for %s probe results and preserves ownership', async (_label, probeResult) => {
    const ownedDebt = [{ frameId: 4 }];
    getProvisionalCleanupFrames.mockReturnValue(ownedDebt);
    browser.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 4 }]);
    browser.tabs.sendMessage.mockImplementation((_tabId, message) => (
      message.action === 'GET_SELECT_ELEMENT_FRAME_STATE' ? probeResult() : Promise.resolve({ success: true })
    ));

    const response = await handleActivateSelectElementMode({ data: { tabId: 1, active: true } }, {});

    expect(response).toMatchObject({ success: false, activated: false });
    expect(createActivationGeneration).not.toHaveBeenCalled();
    expect(activationCalls()).toHaveLength(0);
    expect(getProvisionalCleanupFrames(1)).toEqual(ownedDebt);
    expect(settleActivationAttemptFrame).not.toHaveBeenCalled();
  });

  it.each([
    ['rejected enumeration', () => browser.webNavigation.getAllFrames.mockRejectedValue(new Error('enumeration failed'))],
    ['missing enumeration', () => { browser.webNavigation.getAllFrames = undefined; }],
    ['malformed enumeration', () => browser.webNavigation.getAllFrames.mockResolvedValue(null)],
  ])('fails closed for %s and preserves pending cleanup ownership', async (_label, arrange) => {
    arrange();
    const { getProvisionalCleanupFrames } = await import('./selectElementStateManager.js');
    getProvisionalCleanupFrames.mockReturnValue([{ frameId: 4 }]);
    const response = await handleActivateSelectElementMode({ data: { tabId: 1, active: true } }, {});
    expect(response).toMatchObject({ success: false, activated: false });
    expect(createActivationGeneration).not.toHaveBeenCalled();
    expect(activationCalls()).toHaveLength(0);
    expect(settleActivationAttemptFrame).not.toHaveBeenCalled();
  });

  it('does not dispatch after the caller-safe deadline when tab access is delayed', async () => {
    vi.useFakeTimers();
    try {
      let resolvePermission;
      tabPermissionChecker.checkTabAccess.mockReturnValue(new Promise(resolve => { resolvePermission = resolve; }));
      const pending = handleActivateSelectElementMode({ data: { tabId: 1, active: true } }, {});
      await vi.waitFor(() => expect(resolvePermission).toEqual(expect.any(Function)));
      await vi.advanceTimersByTimeAsync(3000);
      resolvePermission({ isAccessible: true, isRestricted: false, fullUrl: 'https://example.com' });
      await expect(pending).resolves.toMatchObject({ success: false, activated: false });
      expect(createActivationGeneration).not.toHaveBeenCalled();
      expect(activationCalls()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a late frame enumeration without creating a generation or mutating ownership', async () => {
    vi.useFakeTimers();
    try {
      let resolveFrames;
      browser.webNavigation.getAllFrames.mockReturnValue(new Promise(resolve => { resolveFrames = resolve; }));
      const ownedDebt = [{ frameId: 4 }];
      getProvisionalCleanupFrames.mockReturnValue(ownedDebt);
      const pending = handleActivateSelectElementMode({ data: { tabId: 1, active: true } }, {});
      await vi.waitFor(() => expect(resolveFrames).toEqual(expect.any(Function)));
      await vi.advanceTimersByTimeAsync(3000);
      resolveFrames([{ frameId: 0 }]);
      await expect(pending).resolves.toMatchObject({ success: false, activated: false });
      expect(createActivationGeneration).not.toHaveBeenCalled();
      expect(activationCalls()).toHaveLength(0);
      expect(getProvisionalCleanupFrames(1)).toEqual(ownedDebt);
      expect(settleActivationAttemptFrame).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not dispatch a probe-paused activation after lifecycle supersession', async () => {
    let resolveProbe;
    let lifecycleIntent = 0;
    getSelectElementLifecycleIntent.mockImplementation(() => lifecycleIntent);
    handleDeactivateSelectElementMode.mockImplementation(async () => {
      lifecycleIntent += 1;
      return { success: true, active: false };
    });
    browser.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 0 }]);
    browser.tabs.sendMessage.mockImplementation((_tabId, message) => {
      if (message.action === 'GET_SELECT_ELEMENT_FRAME_STATE') return new Promise(resolve => { resolveProbe = resolve; });
      return Promise.resolve({ success: true, activated: true });
    });
    const pending = handleActivateSelectElementMode({ data: { tabId: 1, active: true } }, {});
    await vi.waitFor(() => expect(resolveProbe).toEqual(expect.any(Function)));
    await handleActivateSelectElementMode({ data: { tabId: 1, active: false } }, {});
    resolveProbe({ active: false, hasManager: false, documentToken: 'doc-token' });
    await expect(pending).resolves.toMatchObject({ success: false, activated: false });
    expect(createActivationGeneration).not.toHaveBeenCalled();
    expect(activationCalls()).toHaveLength(0);
    expect(setStateForTab).not.toHaveBeenCalled();
  });

  it('should activate and register every frame with a strict ACK', async () => {
    browser.webNavigation.getAllFrames.mockResolvedValue([
      { frameId: 0 },
      { frameId: 4 },
    ]);
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message) => message.action === 'GET_SELECT_ELEMENT_FRAME_STATE'
      ? { active: false, hasManager: false, documentToken: 'doc-token' }
      : ({
      success: true,
      activated: true,
      activationGeneration: 1,
      activationEpoch: 'epoch-1',
      }));

    const response = await handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
    );

    expect(response.success, JSON.stringify(response)).toBe(true);
    expect(activationCalls()).toHaveLength(2);
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(1, expect.anything(), { frameId: 0 });
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(1, expect.anything(), { frameId: 4 });
    expect(registerParticipant).toHaveBeenCalledWith(1, 0, 1);
    expect(registerParticipant).toHaveBeenCalledWith(1, 4, 1);
    expect(registerParticipant.mock.calls.map(([, , generation]) => generation)).toEqual([1, 1]);
    expect(setStateForTab).toHaveBeenCalledWith(1, true);
  });

  it('should publish active state when at least one frame confirms activation', async () => {
    browser.webNavigation.getAllFrames.mockResolvedValue([
      { frameId: 0 },
      { frameId: 4 },
    ]);
    browser.tabs.sendMessage.mockImplementation(async (_tabId, message, { frameId }) => {
      if (message.action === 'GET_SELECT_ELEMENT_FRAME_STATE') return { active: false, documentToken: 'doc-token' };
      return frameId === 0
        ? { success: true, activated: true, activationGeneration: 1, activationEpoch: 'epoch-1' }
        : { success: false, error: 'Frame unavailable' };
    });

    const response = await handleActivateSelectElementMode(
      { data: { tabId: 1, active: true } },
      {},
    );

    expect(response.success).toBe(true);
    expect(registerParticipant).toHaveBeenCalledTimes(1);
    expect(registerParticipant).toHaveBeenCalledWith(1, 0, 1);
    expect(setStateForTab).toHaveBeenCalledWith(1, true);
  });
});
