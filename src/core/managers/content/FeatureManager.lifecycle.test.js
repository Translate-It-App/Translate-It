import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  exclusionChecker: {
    updateUrl: vi.fn(),
    isFeatureAllowed: vi.fn(),
    refreshSettings: vi.fn(),
    getFeatureStatus: vi.fn(),
    initialize: vi.fn().mockResolvedValue(undefined),
  },
  storageManagerOn: vi.fn(),
  storageManagerOff: vi.fn(),
}));

vi.mock('@/features/exclusion/core/ExclusionChecker.js', () => ({
  ExclusionChecker: {
    getInstance: () => mocks.exclusionChecker,
    resetInstance: vi.fn(),
  },
}));

vi.mock('@/shared/storage/core/StorageCore.js', () => ({
  storageManager: {
    on: mocks.storageManagerOn,
    off: mocks.storageManagerOff,
  },
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({
    init: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('@/shared/error-management/ErrorHandler.js', () => ({
  ErrorHandler: { getInstance: () => ({ handle: vi.fn() }) },
}));

vi.mock('@/shared/error-management/ErrorTypes.js', () => ({
  ErrorTypes: {},
}));
vi.mock('@/features/windows/managers/WindowsManager.js', () => ({
  WindowsManager: { resetInstance: vi.fn() },
}));

vi.mock('@/shared/messaging/core/UnifiedMessaging.js', () => ({
  sendMessage: vi.fn().mockResolvedValue({ success: true }),
  sendRegularMessage: vi.fn(),
}));

vi.mock('@/shared/messaging/core/MessageActions.js', () => ({
  MessageActions: { DEACTIVATE_SELECT_ELEMENT_MODE: 'DEACTIVATE_SELECT_ELEMENT_MODE' },
}));

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

import { FeatureManager } from './FeatureManager.js';

describe('FeatureManager lifecycle regressions', () => {
  let manager;
  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.exclusionChecker.isFeatureAllowed.mockResolvedValue(true);
    mocks.exclusionChecker.refreshSettings.mockResolvedValue(undefined);
    // reset singleton
    await FeatureManager.resetInstance();
    // need to handle async cleanup from resetInstance
    manager = new FeatureManager();
    manager._lifecycleRevision = 0;
    manager._navigationRevision = 0;
    manager._featureRevisions.clear();
    manager._activationPromises.clear();
    manager._isCleaningUp = false;
    manager._cleanupPromise = null;
    manager._activeEvaluationPromise = null;
    manager._evaluationInProgress = false;
    manager._evaluationQueue = [];
    if (manager._evaluationDebounceTimer) {
      clearTimeout(manager._evaluationDebounceTimer);
      manager._evaluationDebounceTimer = null;
    }
    manager.activeFeatures.clear();
    manager.requestedFeatures.clear();
    manager.featureHandlers.clear();
    manager._selectElementAuthorityCleanupPending = false;
    manager._selectElementRetirement = null;
    manager.initialized = true;
    // ensure exclusionChecker is set
    manager.exclusionChecker = mocks.exclusionChecker;
  });

  afterEach(async () => {
    manager.cleanup();
    await FeatureManager.resetInstance();
    vi.restoreAllMocks();
  });

  it('pending activation loses to direct deactivation', async () => {
    const activateDeferred = deferred();
    const handler = {
      activate: vi.fn(() => activateDeferred.promise),
      deactivate: vi.fn().mockResolvedValue(true),
    };
    vi.spyOn(manager, 'loadFeatureHandler').mockResolvedValue(handler);
    vi.spyOn(manager, 'shouldActivateFeature').mockResolvedValue(true);

    const activation = manager.activateFeature('selectElement');
    // ensure handler creation started
    await Promise.resolve();
    await Promise.resolve();

    await manager.deactivateFeature('selectElement');

    activateDeferred.resolve(true);
    await activation;

    // give deactivate a chance to complete
    await Promise.resolve();
    expect(manager.isFeatureActive('selectElement')).toBe(false);
    expect(manager.getFeatureHandler('selectElement')).toBeUndefined();
    expect(handler.deactivate).toHaveBeenCalled();
  });

  it('requests authoritative Select Element shutdown before releasing its handler', async () => {
    const handler = {
      deactivate: vi.fn().mockResolvedValue({
        success: true,
        cleanupCompleted: true,
        globalDeactivationRequested: true,
        globalDeactivationSucceeded: true,
      }),
    };
    manager.featureHandlers.set('selectElement', handler);
    manager.activeFeatures.add('selectElement');

    await manager.deactivateFeature('selectElement');

    expect(handler.deactivate).toHaveBeenCalledOnce();
    expect(handler.deactivate).toHaveBeenCalledWith({
      reason: 'manual',
      requestGlobalDeactivation: true,
    });
    expect(manager.isFeatureActive('selectElement')).toBe(false);
    expect(manager.getFeatureHandler('selectElement')).toBeUndefined();
  });

  it('marks the exact manager permanently retiring before awaiting deactivation', async () => {
    const deactivation = deferred();
    const handler = {
      beginPermanentRetirement: vi.fn(),
      deactivate: vi.fn(() => deactivation.promise),
      cleanup: vi.fn().mockResolvedValue(undefined),
    };
    manager.featureHandlers.set('selectElement', handler);
    manager.activeFeatures.add('selectElement');

    const retirement = manager.deactivateFeature('selectElement');

    expect(handler.beginPermanentRetirement).toHaveBeenCalledOnce();
    expect(handler.deactivate).toHaveBeenCalledOnce();
    deactivation.resolve({
      success: true,
      cleanupCompleted: true,
      globalDeactivationRequested: true,
      globalDeactivationSucceeded: true,
    });
    await retirement;
    expect(manager.getFeatureHandler('selectElement')).toBeUndefined();
  });

  it('releases each retired Select Element manager and allows a fresh owner on reactivation', async () => {
    const handlers = Array.from({ length: 2 }, () => ({
      activate: vi.fn().mockResolvedValue(true),
      deactivate: vi.fn().mockResolvedValue({
        success: true,
        cleanupCompleted: true,
        globalDeactivationRequested: true,
        globalDeactivationSucceeded: true,
      }),
      cleanup: vi.fn().mockResolvedValue(undefined),
    }));
    vi.spyOn(manager, 'loadFeatureHandler')
      .mockResolvedValueOnce(handlers[0])
      .mockResolvedValueOnce(handlers[1]);
    vi.spyOn(manager, 'shouldActivateFeature').mockResolvedValue(true);

    for (const handler of handlers) {
      await manager.activateFeature('selectElement');
      expect(manager.getFeatureHandler('selectElement')).toBe(handler);
      await manager.deactivateFeature('selectElement');
      expect(handler.cleanup).toHaveBeenCalledOnce();
      expect(manager.getFeatureHandler('selectElement')).toBeUndefined();
    }
  });

  it('contains retired-manager cleanup failure without retaining active bookkeeping or changing authority confirmation', async () => {
    const handler = {
      deactivate: vi.fn()
        .mockResolvedValueOnce({
          success: true,
          cleanupCompleted: true,
          globalDeactivationRequested: true,
          globalDeactivationSucceeded: true,
        })
        .mockResolvedValue({
          success: true,
          cleanupCompleted: true,
          globalDeactivationRequested: true,
          globalDeactivationSucceeded: true,
        }),
      cleanup: vi.fn()
        .mockRejectedValueOnce(new Error('notification cleanup failed'))
        .mockResolvedValue(undefined),
    };
    manager.featureHandlers.set('selectElement', handler);
    manager.activeFeatures.add('selectElement');

    await manager.deactivateFeature('selectElement');

    expect(manager.featureHandlers.get('selectElement')).toBe(handler);
    expect(manager.activeFeatures.has('selectElement')).toBe(true);
    expect(manager._selectElementAuthorityCleanupPending).toBe(false);

    await manager.deactivateFeature('selectElement');
    expect(handler.cleanup).toHaveBeenCalledTimes(2);
    expect(manager.featureHandlers.has('selectElement')).toBe(false);
  });

  it('keeps the exact manager registered after local cleanup failure and retries it', async () => {
    const handler = {
      isActive: false,
      deactivate: vi.fn()
        .mockResolvedValueOnce({ success: false, cleanupCompleted: false })
        .mockResolvedValueOnce({
          success: true,
          cleanupCompleted: true,
          globalDeactivationRequested: true,
          globalDeactivationSucceeded: true,
        }),
      cleanup: vi.fn().mockResolvedValue(undefined),
    };
    manager.featureHandlers.set('selectElement', handler);
    manager.activeFeatures.add('selectElement');

    await manager.deactivateFeature('selectElement');

    expect(manager.featureHandlers.get('selectElement')).toBe(handler);
    expect(manager.activeFeatures.has('selectElement')).toBe(true);
    expect(handler.cleanup).not.toHaveBeenCalled();

    await manager.deactivateFeature('selectElement');

    expect(manager.featureHandlers.has('selectElement')).toBe(false);
    expect(handler.deactivate).toHaveBeenCalledTimes(2);
    expect(handler.cleanup).toHaveBeenCalledOnce();
  });

  it('retries failed retirement before creating a replacement on re-enable', async () => {
    const handler = {
      isActive: false,
      deactivate: vi.fn().mockResolvedValue({
        success: true,
        cleanupCompleted: true,
        globalDeactivationRequested: true,
        globalDeactivationSucceeded: true,
      }),
      cleanup: vi.fn().mockRejectedValueOnce(new Error('cleanup failed')).mockResolvedValue(undefined),
    };
    const replacement = { activate: vi.fn().mockResolvedValue(true) };
    manager.featureHandlers.set('selectElement', handler);
    manager.activeFeatures.add('selectElement');
    vi.spyOn(manager, 'loadFeatureHandler').mockResolvedValue(replacement);
    vi.spyOn(manager, 'shouldActivateFeature').mockResolvedValue(true);

    await manager.deactivateFeature('selectElement');
    expect(manager._selectElementRetirement.handler).toBe(handler);

    await manager.activateFeature('selectElement');

    expect(handler.cleanup).toHaveBeenCalledTimes(2);
    expect(manager.getFeatureHandler('selectElement')).toBe(replacement);
    expect(replacement.activate).toHaveBeenCalledOnce();
  });

  it('drops the retired lazy cache before a replacement can be loaded', async () => {
    const lazy = await import('@/core/content-scripts/chunks/lazy-features.js');
    lazy.notifyFeatureDeactivated('selectElement');
    const oldHandler = {
      isActive: false,
      activate: vi.fn().mockResolvedValue(true),
      deactivate: vi.fn().mockResolvedValue({
        success: true, cleanupCompleted: true, globalDeactivationRequested: true, globalDeactivationSucceeded: true,
      }),
      cleanup: vi.fn().mockRejectedValueOnce(new Error('cleanup failed')).mockResolvedValue(undefined),
    };
    const replacement = { isActive: false, activate: vi.fn().mockResolvedValue(true) };
    manager.initialized = true;
    manager.featureHandlers.set('selectElement', oldHandler);
    manager.activeFeatures.add('selectElement');
    vi.spyOn(manager, 'loadFeatureHandler').mockResolvedValue(replacement);
    vi.spyOn(manager, 'shouldActivateFeature').mockResolvedValue(true);

    expect(await lazy.loadFeature('selectElement')).toBe(oldHandler);
    await manager.deactivateFeature('selectElement');
    await manager.activateFeature('selectElement');

    expect(await lazy.loadFeature('selectElement')).toBe(replacement);
    expect(lazy.getFeature('selectElement')).toBe(replacement);
  });

  it.each([true, false])('ignores a stale retry Background %s response after a newer retirement', async (success) => {
    const response = deferred();
    const handler = {
      isActive: false,
      deactivate: vi.fn().mockResolvedValue({
        success: true, cleanupCompleted: true, globalDeactivationRequested: true, globalDeactivationSucceeded: true,
      }),
      cleanup: vi.fn().mockRejectedValueOnce(new Error('cleanup failed')).mockResolvedValue(undefined),
    };
    manager.featureHandlers.set('selectElement', handler);
    manager.activeFeatures.add('selectElement');
    vi.spyOn(manager, '_requestSelectElementGlobalDeactivation')
      .mockResolvedValueOnce(true)
      .mockReturnValueOnce(response.promise);
    await manager.deactivateFeature('selectElement');
    const retry = manager.activateFeature('selectElement');
    await Promise.resolve();
    await Promise.resolve();
    const oldRetirement = manager._selectElementRetirement;
    manager._incrementFeatureRevision('selectElement');
    manager._selectElementRetirement = { handler, revision: manager._getFeatureRevision('selectElement'), localCleanupConfirmed: true, authorityConfirmed: false };
    manager._selectElementAuthorityCleanupPending = true;

    response.resolve(success);
    await retry;

    expect(manager._selectElementRetirement).not.toBe(oldRetirement);
    expect(manager._selectElementAuthorityCleanupPending).toBe(true);
    expect(manager._selectElementRetirement.authorityConfirmed).toBe(false);
    expect(manager.getFeatureHandler('selectElement')).toBe(handler);
  });

  it('does not create a replacement while retirement retry continues to fail', async () => {
    const handler = {
      isActive: false,
      deactivate: vi.fn().mockResolvedValue({
        success: true,
        cleanupCompleted: true,
        globalDeactivationRequested: true,
        globalDeactivationSucceeded: true,
      }),
      cleanup: vi.fn().mockRejectedValue(new Error('cleanup failed')),
    };
    manager.featureHandlers.set('selectElement', handler);
    manager.activeFeatures.add('selectElement');
    const load = vi.spyOn(manager, 'loadFeatureHandler');

    await manager.deactivateFeature('selectElement');
    await manager.activateFeature('selectElement');

    expect(manager.getFeatureHandler('selectElement')).toBe(handler);
    expect(manager.isFeatureActive('selectElement')).toBe(true);
    expect(load).not.toHaveBeenCalled();
  });

  it('retries a retained retirement during policy re-evaluation before fresh activation', async () => {
    const handler = {
      isActive: false,
      deactivate: vi.fn().mockResolvedValue({
        success: true,
        cleanupCompleted: true,
        globalDeactivationRequested: true,
        globalDeactivationSucceeded: true,
      }),
      cleanup: vi.fn().mockRejectedValueOnce(new Error('cleanup failed')).mockResolvedValue(undefined),
    };
    const replacement = { activate: vi.fn().mockResolvedValue(true) };
    manager.featureHandlers.set('selectElement', handler);
    manager.activeFeatures.add('selectElement');
    manager.requestedFeatures.add('selectElement');
    vi.spyOn(manager, 'loadFeatureHandler').mockResolvedValue(replacement);
    vi.spyOn(manager, 'shouldActivateFeature').mockResolvedValue(true);

    await manager.deactivateFeature('selectElement');
    const evaluated = new Promise((resolve, reject) => manager._evaluationQueue.push({ resolve, reject }));
    await manager._processEvaluationQueue();
    await evaluated;

    expect(handler.cleanup).toHaveBeenCalledTimes(2);
    expect(manager.getFeatureHandler('selectElement')).toBe(replacement);
    expect(replacement.activate).toHaveBeenCalledOnce();
    expect(manager.isFeatureActive('selectElement')).toBe(true);
  });

  it('does not let a stale retirement retry clear or replace a newer handler', async () => {
    const cleanup = deferred();
    const retiring = {
      isActive: false,
      deactivate: vi.fn().mockResolvedValue({
        success: true,
        cleanupCompleted: true,
        globalDeactivationRequested: true,
        globalDeactivationSucceeded: true,
      }),
      cleanup: vi.fn().mockRejectedValueOnce(new Error('cleanup failed')).mockReturnValue(cleanup.promise),
    };
    const newer = { activate: vi.fn() };
    manager.featureHandlers.set('selectElement', retiring);
    manager.activeFeatures.add('selectElement');
    const load = vi.spyOn(manager, 'loadFeatureHandler');
    await manager.deactivateFeature('selectElement');

    const activation = manager.activateFeature('selectElement');
    await Promise.resolve();
    await Promise.resolve();
    manager.featureHandlers.set('selectElement', newer);
    manager.activeFeatures.add('selectElement');
    cleanup.resolve();
    await activation;

    expect(manager.getFeatureHandler('selectElement')).toBe(newer);
    expect(newer.activate).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  it('does not retire an old handler when ContentMessageHandler owns a newer manager', async () => {
    const handler = {
      isActive: false,
      deactivate: vi.fn().mockResolvedValue({
        success: true,
        cleanupCompleted: true,
        globalDeactivationRequested: true,
        globalDeactivationSucceeded: true,
      }),
      cleanup: vi.fn().mockRejectedValueOnce(new Error('cleanup failed')).mockResolvedValue(undefined),
    };
    const newer = { isActive: false };
    const contentHandler = {
      selectElementManager: handler,
      clearSelectElementManager: vi.fn(function clear(expected) {
        if (this.selectElementManager !== expected) return false;
        this.selectElementManager = null;
        return true;
      }),
    };
    manager.featureHandlers.set('selectElement', handler);
    manager.featureHandlers.set('contentMessageHandler', contentHandler);
    manager.activeFeatures.add('selectElement');
    const load = vi.spyOn(manager, 'loadFeatureHandler');
    await manager.deactivateFeature('selectElement');

    contentHandler.selectElementManager = newer;
    await manager.activateFeature('selectElement');

    expect(manager.getFeatureHandler('selectElement')).toBe(handler);
    expect(contentHandler.selectElementManager).toBe(newer);
    expect(contentHandler.clearSelectElementManager).not.toHaveBeenCalled();
    expect(handler.cleanup).toHaveBeenCalledOnce();
    expect(load).not.toHaveBeenCalled();
  });

  it('retains the ContentMessageHandler manager until local and background cleanup are confirmed', async () => {
    const handler = {
      isActive: false,
      deactivate: vi.fn()
        .mockResolvedValueOnce({
          success: true,
          cleanupCompleted: true,
          globalDeactivationRequested: true,
          globalDeactivationSucceeded: false,
        })
        .mockResolvedValue({
          success: true,
          cleanupCompleted: true,
          globalDeactivationRequested: true,
          globalDeactivationSucceeded: true,
        }),
      cleanup: vi.fn().mockResolvedValue(undefined),
    };
    const contentHandler = {
      selectElementManager: handler,
      clearSelectElementManager: vi.fn(function clear(expected) {
        if (this.selectElementManager !== expected) return false;
        this.selectElementManager = null;
        return true;
      }),
    };
    manager.featureHandlers.set('selectElement', handler);
    manager.featureHandlers.set('contentMessageHandler', contentHandler);
    manager.activeFeatures.add('selectElement');

    await manager.deactivateFeature('selectElement');

    expect(handler.cleanup).not.toHaveBeenCalled();
    expect(contentHandler.selectElementManager).toBe(handler);
    expect(manager._selectElementAuthorityCleanupPending).toBe(true);

    await manager.deactivateFeature('selectElement');

    expect(handler.cleanup).toHaveBeenCalledOnce();
    expect(contentHandler.clearSelectElementManager).toHaveBeenCalledWith(handler);
    expect(contentHandler.selectElementManager).toBeNull();
    expect(manager._selectElementAuthorityCleanupPending).toBe(false);
  });

  it('does not clear a newer ContentMessageHandler manager installed during stale retirement', async () => {
    const cleanup = deferred();
    const retiring = {
      isActive: false,
      deactivate: vi.fn().mockResolvedValue({
        success: true,
        cleanupCompleted: true,
        globalDeactivationRequested: true,
        globalDeactivationSucceeded: true,
      }),
      cleanup: vi.fn(() => cleanup.promise),
    };
    const replacement = { isActive: false };
    const contentHandler = {
      selectElementManager: retiring,
      clearSelectElementManager(expected) {
        if (this.selectElementManager !== expected) return false;
        this.selectElementManager = null;
        return true;
      },
    };
    manager.featureHandlers.set('selectElement', retiring);
    manager.featureHandlers.set('contentMessageHandler', contentHandler);
    manager.activeFeatures.add('selectElement');

    const retirement = manager.deactivateFeature('selectElement');
    await vi.waitFor(() => expect(retiring.cleanup).toHaveBeenCalledOnce());
    contentHandler.selectElementManager = replacement;
    cleanup.resolve();
    await retirement;

    expect(contentHandler.selectElementManager).toBe(replacement);
  });

  it('captures the no-handler manager before authority await and CAS-clears only that instance', async () => {
    const cleanup = deferred();
    const retiring = {
      isActive: false,
      cleanup: vi.fn(() => cleanup.promise),
    };
    const replacement = { isActive: false, cleanup: vi.fn() };
    const contentHandler = {
      selectElementManager: retiring,
      clearSelectElementManager(expected) {
        if (this.selectElementManager !== expected) return false;
        this.selectElementManager = null;
        return true;
      },
    };
    manager.featureHandlers.set('contentMessageHandler', contentHandler);

    const retirement = manager.deactivateFeature('selectElement');
    await vi.waitFor(() => expect(retiring.cleanup).toHaveBeenCalledOnce());
    contentHandler.selectElementManager = replacement;
    cleanup.resolve();
    await retirement;

    expect(contentHandler.selectElementManager).toBe(replacement);
    expect(replacement.cleanup).not.toHaveBeenCalled();
  });

  it('keeps ContentMessageHandler alive for Select Element retry during shutdown', async () => {
    const order = [];
    const selectHandler = {
      deactivate: vi.fn()
        .mockImplementationOnce(async () => {
          order.push('select-unconfirmed');
          return {
            success: true,
            cleanupCompleted: true,
            globalDeactivationRequested: true,
            globalDeactivationSucceeded: false,
          };
        })
        .mockImplementation(async () => {
          order.push('select-confirmed');
          return {
            success: true,
            cleanupCompleted: true,
            globalDeactivationRequested: true,
            globalDeactivationSucceeded: true,
          };
        }),
      cleanup: vi.fn().mockResolvedValue(undefined),
    };
    const contentHandler = {
      deactivate: vi.fn(async () => { order.push('content-cleanup'); }),
    };
    manager.featureHandlers.set('selectElement', selectHandler);
    manager.featureHandlers.set('contentMessageHandler', contentHandler);
    manager.activeFeatures.add('selectElement');
    manager.activeFeatures.add('contentMessageHandler');
    manager.requestedFeatures.add('selectElement');
    manager.requestedFeatures.add('contentMessageHandler');

    await manager.cleanupAsync();

    expect(order.indexOf('select-confirmed')).toBeLessThan(order.indexOf('content-cleanup'));
    expect(selectHandler.deactivate).toHaveBeenCalledTimes(2);
  });

  it('keeps ContentMessageHandler registered when retained-manager disposal fails during shutdown', async () => {
    const retainedManager = {
      isActive: false,
      cleanup: vi.fn().mockRejectedValue(new Error('owner release failed')),
    };
    const contentHandler = {
      selectElementManager: retainedManager,
      deactivate: vi.fn(),
    };
    manager.featureHandlers.set('contentMessageHandler', contentHandler);
    manager.requestedFeatures.add('selectElement');
    manager.requestedFeatures.add('contentMessageHandler');
    manager._selectElementAuthorityCleanupPending = true;

    await manager.cleanupAsync();

    expect(retainedManager.cleanup).toHaveBeenCalled();
    expect(contentHandler.deactivate).not.toHaveBeenCalled();
    expect(manager.featureHandlers.get('contentMessageHandler')).toBe(contentHandler);
    expect(manager._selectElementRetirement?.handler).toBe(retainedManager);
  });

  it('concurrent activation dedupes to one effective activation', async () => {
    const activateDeferred = deferred();
    const handler = {
      activate: vi.fn(() => activateDeferred.promise),
      deactivate: vi.fn(),
    };
    let createCount = 0;
    vi.spyOn(manager, 'loadFeatureHandler').mockImplementation(async () => {
      createCount++;
      return handler;
    });
    vi.spyOn(manager, 'shouldActivateFeature').mockResolvedValue(true);

    const a = manager.activateFeature('selectElement');
    const b = manager.activateFeature('selectElement');

    expect(manager._activationPromises.size).toBe(1);

    activateDeferred.resolve(true);
    await Promise.all([a, b]);

    expect(handler.activate).toHaveBeenCalledTimes(1);
    expect(manager.isFeatureActive('selectElement')).toBe(true);
    expect(createCount).toBe(1);
  });

  it('stale A waits for B: new activation serializes after stale cleanup (same singleton)', async () => {
    const order = [];
    const activateDeferredA = deferred();
    const activateDeferredB = deferred();
    let activateCallCount = 0;
    const handler = {
      activate: vi.fn(() => {
        activateCallCount++;
        if (activateCallCount === 1) {
          order.push('activate A start');
          return activateDeferredA.promise.then((v) => { order.push('activate A end'); return v; });
        }
        order.push('activate B start');
        return activateDeferredB.promise.then((v) => { order.push('activate B end'); return v; });
      }),
      deactivate: vi.fn(async () => { order.push('deactivate A'); }),
    };
    vi.spyOn(manager, 'loadFeatureHandler').mockResolvedValue(handler);
    vi.spyOn(manager, 'shouldActivateFeature').mockResolvedValue(true);

    const activationA = manager.activateFeature('selectElement');
    // wait for A to enter activate
    await new Promise(r => setTimeout(r, 0));
    expect(handler.activate).toHaveBeenCalledTimes(1);
    expect(activateCallCount).toBe(1);

    await manager.deactivateFeature('selectElement');
    expect(manager._featureRevisions.get('selectElement')).toBe(1);

    const activationB = manager.activateFeature('selectElement');
    // B must not start second activate yet
    await new Promise(r => setTimeout(r, 0));
    expect(handler.activate).toHaveBeenCalledTimes(1);
    expect(activateCallCount).toBe(1);

    activateDeferredA.resolve(true);
    await activationA;
    // stale A should have called deactivate before B starts
    expect(order).toContain('deactivate A');
    expect(order.indexOf('deactivate A')).toBeLessThan(order.indexOf('activate B start') !== -1 ? order.indexOf('activate B start') : Infinity);
    // allow B to start after A settles
    await new Promise(r => setTimeout(r, 0));
    expect(handler.activate).toHaveBeenCalledTimes(2);

    activateDeferredB.resolve(true);
    await activationB;

    expect(manager.isFeatureActive('selectElement')).toBe(true);
    expect(handler.deactivate).toHaveBeenCalledTimes(1);
    // no stale deactivate after B
    const deactivateAfterB = order.slice(order.indexOf('activate B end') + 1).filter(x => x === 'deactivate A');
    expect(deactivateAfterB.length).toBe(0);
  });

  it('cleanup during pending activation waits and prevents resurrection', async () => {
    const activateDeferred = deferred();
    const handler = {
      activate: vi.fn(() => activateDeferred.promise),
      deactivate: vi.fn().mockResolvedValue(true),
    };
    vi.spyOn(manager, 'loadFeatureHandler').mockResolvedValue(handler);
    vi.spyOn(manager, 'shouldActivateFeature').mockResolvedValue(true);

    const activation = manager.activateFeature('pageTranslation');
    await Promise.resolve();

    const cleanupPromise = manager.cleanupAsync();
    // cleanup should be pending waiting for activation to settle
    expect(manager._isCleaningUp).toBe(true);

    activateDeferred.resolve(true);
    await activation;
    await cleanupPromise;

    expect(manager.isFeatureActive('pageTranslation')).toBe(false);
    expect(manager.initialized).toBe(false);
  });

  it('cleanup waits for initialize and restores lifecycle once', async () => {
    manager.initialized = true;
    const cleanupPromise = manager.cleanupAsync();
    // immediately call initialize
    const initPromise = manager.initialize();
    // initialize should wait for cleanup
    expect(manager._cleanupPromise).not.toBeNull();
    await cleanupPromise;
    await initPromise;
    expect(manager.initialized).toBe(true);
    expect(manager._isCleaningUp).toBe(false);
  });

  it('in-flight reevaluation invalidated by cleanup does not activate', async () => {
    const shouldDeferred = deferred();
    const loadSpy = vi.spyOn(manager, 'loadFeatureHandler').mockResolvedValue({ activate: vi.fn().mockResolvedValue(true), deactivate: vi.fn() });
    mocks.exclusionChecker.isFeatureAllowed.mockImplementation(() => shouldDeferred.promise);
    manager.requestedFeatures.add('selectElement');
    const reeval = manager.reevaluateFeatures('test');
    // deterministically trigger evaluation without waiting for debounce
    if (manager._evaluationDebounceTimer) {
      clearTimeout(manager._evaluationDebounceTimer);
      manager._evaluationDebounceTimer = null;
    }
    manager._processEvaluationQueue();
    await Promise.resolve();
    expect(manager._activeEvaluationPromise).not.toBeNull();
    expect(manager._evaluationInProgress).toBe(true);
    const cleanupPromise = manager.cleanupAsync();
    shouldDeferred.resolve(true);
    await Promise.allSettled([reeval, cleanupPromise]);
    expect(loadSpy).not.toHaveBeenCalled();
    expect(manager.isFeatureActive('selectElement')).toBe(false);
    expect(manager._activeEvaluationPromise).toBeNull();
    // after cleanup, new evaluation should work
    mocks.exclusionChecker.isFeatureAllowed.mockResolvedValue(true);
    vi.spyOn(manager, 'shouldActivateFeature').mockResolvedValue(true);
    await manager.initialize();
    manager.requestedFeatures.add('selectElement');
    const secondLoadSpy = vi.spyOn(manager, 'loadFeatureHandler').mockResolvedValue({ activate: vi.fn().mockResolvedValue(true), deactivate: vi.fn() });
    const reeval2 = manager.reevaluateFeatures('after-cleanup');
    if (manager._evaluationDebounceTimer) {
      clearTimeout(manager._evaluationDebounceTimer);
      manager._evaluationDebounceTimer = null;
    }
    manager._processEvaluationQueue();
    await reeval2;
    expect(secondLoadSpy).toHaveBeenCalled();
  });

  it('evaluation error is owned by request promises without unhandled rejection', async () => {
    const error = new Error('shouldActivate failure');
    vi.spyOn(manager, 'shouldActivateFeature').mockRejectedValue(error);
    manager.requestedFeatures.add('selectElement');
    const reeval = manager.reevaluateFeatures('error-test');
    if (manager._evaluationDebounceTimer) {
      clearTimeout(manager._evaluationDebounceTimer);
      manager._evaluationDebounceTimer = null;
    }
    manager._processEvaluationQueue();
    await expect(reeval).rejects.toBe(error);
    expect(manager._activeEvaluationPromise).toBeNull();
    expect(manager._evaluationInProgress).toBe(false);
    // later reevaluation can run
    vi.spyOn(manager, 'shouldActivateFeature').mockResolvedValue(true);
    vi.spyOn(manager, 'loadFeatureHandler').mockResolvedValue({ activate: vi.fn().mockResolvedValue(true), deactivate: vi.fn() });
    const reeval2 = manager.reevaluateFeatures('after-error');
    if (manager._evaluationDebounceTimer) {
      clearTimeout(manager._evaluationDebounceTimer);
      manager._evaluationDebounceTimer = null;
    }
    manager._processEvaluationQueue();
    await expect(reeval2).resolves.toBeUndefined();
    expect(manager._activeEvaluationPromise).toBeNull();
  });

  it('empty evaluation completes and clears promise', async () => {
    manager.requestedFeatures.clear();
    const reeval = manager.reevaluateFeatures('empty');
    await new Promise(r => setTimeout(r, 150));
    await reeval;
    expect(manager._activeEvaluationPromise).toBeNull();
    expect(manager._evaluationInProgress).toBe(false);
  });
});
