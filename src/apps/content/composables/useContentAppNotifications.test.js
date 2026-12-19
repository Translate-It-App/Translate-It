import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({
  error: vi.fn(),
  warning: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  loading: vi.fn(),
  dismiss: vi.fn(),
}));
const sendMessage = vi.hoisted(() => vi.fn(() => Promise.resolve({ success: true })));
const mountedCallbacks = vi.hoisted(() => []);
const unmountedCallbacks = vi.hoisted(() => []);

vi.mock('vue', async importOriginal => ({
  ...await importOriginal(),
  onMounted: vi.fn(callback => mountedCallbacks.push(callback)),
  onUnmounted: vi.fn(callback => unmountedCallbacks.push(callback)),
}));

vi.mock('vue-sonner', () => ({ toast }));
vi.mock('webextension-polyfill', () => ({ default: { runtime: { sendMessage } } }));
vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ debug: vi.fn() }),
}));

import { useContentAppNotifications } from './useContentAppNotifications.js';
import {
  clearFieldNotificationQueue,
  publishFieldNotification,
} from '@/core/content-scripts/fieldNotificationChannel.js';

describe('useContentAppNotifications presentation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sendMessage.mockReset().mockResolvedValue({ success: true });
    clearFieldNotificationQueue();
    for (const notification of window.translateItFieldNotifications?.values() || []) {
      if (notification.timer) clearTimeout(notification.timer);
      if (notification.cleanupTimer) clearTimeout(notification.cleanupTimer);
    }
    mountedCallbacks.length = 0;
    unmountedCallbacks.length = 0;
    window.translateItShownNotifications = new Set();
    window.translateItDismissedNotifications = new Set();
    window.translateItToastStates = new Map();
    window.translateItFieldNotifications = new Map();
    window.__translateItDocumentIdentityToken = 'test-page-document';
    delete window.__translateItFieldNotificationHostGeneration;
    delete window.pageEventBus;
  });
  afterEach(() => unmountedCallbacks.forEach(callback => callback()));

  const createHandlers = () => {
    const handlers = useContentAppNotifications({
      shouldShowGlobalUI: { value: true },
      toastRTL: { value: false },
      tracker: { addEventListener: vi.fn() },
    });
    mountedCallbacks.at(-1)?.();
    return handlers;
  };
  const route = (data) => {
    data.expiresAt ??= Date.now() + (data.kind === 'dismiss' || data.persistent ? 210_000 : data.duration);
    return publishFieldNotification(data, data.sourceFrameId);
  };

  it('presents distinct attempt-owned token confirmations with the same message and type', async () => {
    const { handleShowNotification } = createHandlers();
    const detail = {
      message: 'This provider uses tokens. Continue?',
      type: 'warning',
      duration: Infinity,
      persistent: true,
    };

    await handleShowNotification({ ...detail, id: 'page-translation-token-warning-attempt-a' });
    await handleShowNotification({ ...detail, id: 'page-translation-token-warning-attempt-b' });

    expect(toast.warning).toHaveBeenCalledTimes(2);
    expect(toast.warning.mock.calls.map(([, options]) => options.id)).toEqual([
      'page-translation-token-warning-attempt-a',
      'page-translation-token-warning-attempt-b',
    ]);
  });

  it('continues deduplicating ordinary notifications by message and type', async () => {
    const { handleShowNotification } = createHandlers();
    const detail = { message: 'Saved', type: 'success', duration: 4000 };

    await handleShowNotification({ ...detail, id: 'ordinary-a' });
    await handleShowNotification({ ...detail, id: 'ordinary-b' });

    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  it('keeps routed notifications out of ordinary deduplication bookkeeping and bypasses its dismiss tombstones', async () => {
    const { handleShowNotification, handleDismissNotification } = createHandlers();
    const ordinary = { message: 'Same text', type: 'success', duration: 4000, id: 'ordinary' };
    await handleShowNotification(ordinary);
    const routed = {
      id: 'routed-same-text', message: 'Same text', type: 'success', duration: 4000,
      fieldRouted: true, sourceFrameId: 8, documentToken: 'doc-dedup', operationId: 'op-dedup',
      revision: 1, expiresAt: Date.now() + 4000,
    };
    window.translateItDismissedNotifications.add(routed.id);
    await handleShowNotification(routed, true, Symbol('host'));
    expect(window.translateItShownNotifications.size).toBe(1);
    expect(window.translateItDismissedNotifications.has(routed.id)).toBe(true);
    expect(window.translateItToastStates.has(routed.id)).toBe(false);
    handleDismissNotification({ ...routed, kind: 'dismiss', revision: 2 }, true);
    expect(toast.dismiss).toHaveBeenCalledWith(routed.id);
  });

  it('does not restart same-revision finite toast deadlines on relay retries', async () => {
    vi.useFakeTimers();
    try {
      createHandlers();
      const detail = {
        id: 'finite-retry', message: 'Done', type: 'success', duration: 4000,
        sourceFrameId: 11, documentToken: 'finite-doc', operationId: 'finite-op',
        revision: 1, kind: 'show', expiresAt: Date.now() + 4000,
      };
      route(detail);
      route(detail);
      await Promise.resolve();
      expect(toast.success).toHaveBeenCalledTimes(1);
      expect(toast.success.mock.calls[0][1].duration).toBe(4000);
      await vi.advanceTimersByTimeAsync(1500);
      route(detail);
      await Promise.resolve();
      expect(toast.success).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2500);
      expect(toast.dismiss).toHaveBeenCalledWith(detail.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it('deduplicates repeated context invalidation warnings', async () => {
    const { handleShowNotification } = createHandlers();
    const detail = {
      message: 'Extension updated or reloaded. Please refresh the page to continue.',
      type: 'warning',
      duration: 5000,
    };

    await handleShowNotification({ ...detail, id: 'extension-update-warning' });
    await handleShowNotification({ ...detail, id: 'extension-update-warning' });

    expect(toast.warning).toHaveBeenCalledTimes(1);
  });

  it('shows independent same-message notifications from concurrent frame operations', async () => {
    createHandlers();
    const common = {
      message: 'Translating...', type: 'status', duration: 0, persistent: true,
      fieldRouted: true, sourceFrameId: 8, revision: 1,
      expiresAt: Date.now() + 210_000,
    };
    route({ ...common, id: 'field-a', documentToken: 'doc-a', operationId: 'op-a' });
    route({ ...common, id: 'field-b', sourceFrameId: 9, documentToken: 'doc-b', operationId: 'op-b' });
    await Promise.resolve();
    expect(toast.loading).toHaveBeenCalledTimes(2);
  });

  it('rejects out-of-order updates and dismissals by routed operation revision', async () => {
    createHandlers();
    const current = {
      id: 'field-a', message: 'Done', type: 'success', duration: 4000,
      fieldRouted: true, sourceFrameId: 8, documentToken: 'doc-a', operationId: 'op-a',
      revision: 3, kind: 'update',
      expiresAt: Date.now() + 4000,
    };
    route(current);
    route({ ...current, revision: 2, message: 'Translating', type: 'status' });
    await Promise.resolve();
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.loading).not.toHaveBeenCalled();
    route({ ...current, revision: 2, kind: 'dismiss' });
    expect(toast.dismiss).not.toHaveBeenCalled();
    route({ ...current, revision: 4, kind: 'dismiss' });
    expect(toast.dismiss).toHaveBeenCalledWith('field-a');
  });

  it('allows an explicit terminal error transition to reuse a dismissed status ID', async () => {
    createHandlers();
    const identity = {
      id: 'field-transition', fieldRouted: true, sourceFrameId: 3,
      documentToken: 'doc-transition', operationId: 'op-transition',
    };
    route({
      ...identity, revision: 1, kind: 'show', message: 'Translating',
      type: 'status', duration: 0, persistent: true,
    });
    route({ ...identity, revision: 2, kind: 'dismiss' });
    route({
      ...identity, revision: 3, kind: 'update', isUpdate: true,
      message: 'Safe field failure', type: 'error', duration: 4000,
    });
    route({ ...identity, revision: 4, kind: 'dismiss' });
    await Promise.resolve();

    expect(toast.error).toHaveBeenCalledWith('Safe field failure', expect.objectContaining({ id: identity.id }));
    expect(toast.dismiss).toHaveBeenCalledTimes(2);
  });

  it('expires persistent routed status at the bounded request lifetime without reviving old revisions', async () => {
    vi.useFakeTimers();
    try {
      createHandlers();
      const detail = {
        id: 'field-timeout', message: 'Translating...', type: 'status', duration: 0, persistent: true,
        fieldRouted: true, sourceFrameId: 4, documentToken: 'doc-expiry', operationId: 'op-expiry',
        revision: 1, kind: 'show',
        expiresAt: Date.now() + 210_000,
      };
      route(detail);
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(210_000);
      expect(toast.dismiss).toHaveBeenCalledWith(detail.id);
      route(detail);
      await Promise.resolve();
      expect(toast.loading).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('replays queued cleanup without waiting for Background readiness replay', () => {
    createHandlers();
    const shown = {
      kind: 'show', sourceFrameId: 7, documentToken: 'queued-doc', operationId: 'queued-op',
      id: 'queued-toast', revision: 1, message: 'Translating', type: 'status', persistent: true,
    };
    route(shown);
    unmountedCallbacks.at(-1)();
    route({ ...shown, kind: 'dismiss', revision: 2 });
    expect(toast.dismiss).not.toHaveBeenCalled();

    window.pageEventBus = { emit: vi.fn() };
    const tracker = { addEventListener: vi.fn() };
    useContentAppNotifications({
      shouldShowGlobalUI: { value: true },
      toastRTL: { value: false },
      tracker,
    });
    mountedCallbacks.at(-1)();

    expect(tracker.addEventListener).toHaveBeenCalledTimes(3);
    expect(window.__translateItFieldNotificationHostReady).toBe(true);
    expect(toast.dismiss).toHaveBeenCalledWith(shown.id);
    const readyMessage = sendMessage.mock.calls[0][0];
    expect(readyMessage).toMatchObject({
      action: 'FIELD_NOTIFICATION_RELAY',
      data: {
        kind: 'ready', hostId: expect.any(String),
        hostGeneration: 1, hostDocumentToken: 'test-page-document',
      },
    });
    expect(readyMessage.data.hostId).not.toHaveLength(0);
  });

  it('retries rejected and negatively acknowledged readiness until replay succeeds', async () => {
    vi.useFakeTimers();
    try {
      const detail = {
        kind: 'show', sourceFrameId: 88, documentToken: 'ready-replay-doc',
        operationId: 'ready-replay-op', revision: 1, id: 'ready-replay-toast',
        message: 'Working', type: 'success', duration: 4000,
        expiresAt: Date.now() + 4000,
      };
      sendMessage
        .mockRejectedValueOnce(new Error('temporarily unavailable'))
        .mockResolvedValueOnce({ success: false })
        .mockImplementationOnce(() => {
          route(detail);
          return Promise.resolve({ success: true });
        });
      route(detail);
      createHandlers();
      expect(sendMessage).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(250);
      expect(sendMessage).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(500);
      expect(sendMessage).toHaveBeenCalledTimes(3);
      const readyMessage = sendMessage.mock.calls[0][0];
      expect(readyMessage.data.hostId).toEqual(expect.any(String));
      expect(readyMessage.data).toMatchObject({
        hostGeneration: 1, hostDocumentToken: 'test-page-document',
      });
      expect(sendMessage.mock.calls.map(([message]) => message)).toEqual([
        readyMessage, readyMessage, readyMessage,
      ]);
      expect(toast.success).toHaveBeenCalledTimes(1);
      expect(toast.success.mock.calls[0][1].duration).toBe(3250);
      await vi.advanceTimersByTimeAsync(3250);
      expect(toast.dismiss).toHaveBeenCalledWith(detail.id);
      await vi.advanceTimersByTimeAsync(16_000);
      expect(sendMessage).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives a delayed old-host ready request an older generation after remount', async () => {
    let resolveOldReady;
    sendMessage.mockImplementationOnce(() => new Promise(resolve => { resolveOldReady = resolve; }));
    createHandlers();
    const firstReadyMessage = sendMessage.mock.calls[0][0];
    const detail = {
      kind: 'show', sourceFrameId: 89, documentToken: 'remount-host-doc',
      operationId: 'remount-host-op', revision: 1, id: 'remount-host-toast',
      message: 'Working', type: 'success', duration: 4000,
      expiresAt: Date.now() + 4000,
    };
    route(detail);
    unmountedCallbacks.at(-1)();
    route({ ...detail, kind: 'update', revision: 2, message: 'Still working' });
    sendMessage.mockImplementationOnce(() => {
      route({ ...detail, kind: 'update', revision: 2, message: 'Still working' });
      return Promise.resolve({ success: true });
    });

    createHandlers();
    const secondReadyMessage = sendMessage.mock.calls[1][0];
    expect(firstReadyMessage.data.hostId).toEqual(expect.any(String));
    expect(secondReadyMessage.data.hostId).toEqual(expect.any(String));
    expect(secondReadyMessage.data.hostId).not.toBe(firstReadyMessage.data.hostId);
    expect(firstReadyMessage.data).toMatchObject({
      hostGeneration: 1, hostDocumentToken: 'test-page-document',
    });
    expect(secondReadyMessage.data).toMatchObject({
      hostGeneration: 2, hostDocumentToken: 'test-page-document',
    });
    expect(toast.success).toHaveBeenCalledTimes(2);
    expect(toast.success.mock.calls[1][0]).toBe('Still working');

    resolveOldReady({ success: true });
    await Promise.resolve();
  });

  it('stops readiness retries on unmount, including a pending failed response', async () => {
    vi.useFakeTimers();
    try {
      let resolvePending;
      sendMessage.mockImplementationOnce(() => new Promise(resolve => { resolvePending = resolve; }));
      createHandlers();
      unmountedCallbacks.at(-1)();
      await vi.advanceTimersByTimeAsync(20_000);
      resolvePending({ success: false });
      await Promise.resolve();
      expect(sendMessage).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('times out a hanging readiness attempt and retries until one succeeds', async () => {
    vi.useFakeTimers();
    try {
      let resolveHanging;
      sendMessage
        .mockImplementationOnce(() => new Promise(resolve => { resolveHanging = resolve; }))
        .mockResolvedValueOnce({ success: true });
      createHandlers();

      await vi.advanceTimersByTimeAsync(8_000);
      expect(sendMessage).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(250);
      expect(sendMessage).toHaveBeenCalledTimes(2);

      resolveHanging({ success: true });
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(sendMessage).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['success', () => ({ success: true })],
    ['rejection', () => { throw new Error('late rejection'); }],
  ])('ignores a late readiness %s from an expired attempt', async (_label, settleLate) => {
    vi.useFakeTimers();
    try {
      let settleHanging;
      sendMessage.mockImplementationOnce(() => new Promise((resolve, reject) => {
        settleHanging = () => {
          try {
            const result = settleLate();
            resolve(result);
          } catch (error) {
            reject(error);
          }
        };
      })).mockResolvedValueOnce({ success: false });
      createHandlers();
      await vi.advanceTimersByTimeAsync(8_000);
      await vi.advanceTimersByTimeAsync(250);
      expect(sendMessage).toHaveBeenCalledTimes(2);

      settleHanging();
      await Promise.resolve();
      expect(sendMessage).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(500);
      expect(sendMessage).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry after the original deadline while an attempt is unresolved', async () => {
    vi.useFakeTimers();
    try {
      sendMessage.mockImplementation(() => new Promise(() => {}));
      createHandlers();
      await vi.advanceTimersByTimeAsync(210_000);
      const callsAtDeadline = sendMessage.mock.calls.length;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(callsAtDeadline).toBeGreaterThan(1);
      expect(sendMessage).toHaveBeenCalledTimes(callsAtDeadline);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry readiness beyond the bounded deadline', async () => {
    vi.useFakeTimers();
    try {
      sendMessage.mockResolvedValue({ success: false });
      createHandlers();
      await vi.advanceTimersByTimeAsync(209_999);
      const callsAtDeadline = sendMessage.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1);
      expect(sendMessage).toHaveBeenCalledTimes(callsAtDeadline);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(callsAtDeadline).toBeGreaterThan(1);
      expect(sendMessage).toHaveBeenCalledTimes(callsAtDeadline);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not replay a cached toast on remount after its iframe is removed without a pagehide relay', () => {
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    createHandlers();
    route({
      kind: 'show', sourceFrameId: 8, documentToken: 'removed-doc', operationId: 'removed-op',
      id: 'removed-toast', revision: 1, message: 'Translating', type: 'status', persistent: true,
    });
    expect(toast.loading).toHaveBeenCalledTimes(1);
    unmountedCallbacks.at(-1)();
    iframe.remove();

    // Background acknowledges readiness but sends no replay for the removed frame.
    createHandlers();

    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(toast.loading).toHaveBeenCalledTimes(1);
  });

  it('ignores forged page events claiming trusted routed ownership', async () => {
    const busListeners = new Map();
    window.pageEventBus = {
      on(event, callback) {
        const wrapped = eventObject => callback(eventObject.detail);
        window.addEventListener(event, wrapped);
        busListeners.set(callback, [event, wrapped]);
      },
      off(_event, callback) {
        const registered = busListeners.get(callback);
        if (registered) window.removeEventListener(...registered);
      },
    };
    const tracker = {
      addEventListener(bus, event, callback) {
        bus.on(event, callback);
      },
    };
    useContentAppNotifications({
      shouldShowGlobalUI: { value: true },
      toastRTL: { value: false },
      tracker,
    });
    mountedCallbacks.at(-1)();
    window.dispatchEvent(new CustomEvent('show-notification', { detail: {
      fieldRouted: true, sourceFrameId: 5, documentToken: 'forged', operationId: 'forged',
      revision: 99, id: 'victim', message: 'forged', type: 'error',
    } }));
    window.dispatchEvent(new CustomEvent('dismiss_notification', { detail: {
      fieldRouted: true, sourceFrameId: 5, documentToken: 'forged', operationId: 'forged',
      revision: 100, id: 'victim',
    } }));
    await Promise.resolve();
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.dismiss).not.toHaveBeenCalled();
    expect(window.translateItFieldNotifications.size).toBe(0);
    busListeners.forEach(([event, wrapped]) => window.removeEventListener(event, wrapped));
    delete window.pageEventBus;
  });

  it('dismisses persistent routed toasts when bounded host state is evicted', async () => {
    const { handleShowNotification } = createHandlers();
    for (let revision = 1; revision <= 201; revision += 1) {
      await handleShowNotification({
        id: `eviction-${revision}`, message: 'Working', type: 'status', duration: 0, persistent: true,
        fieldRouted: true, sourceFrameId: 200, documentToken: 'eviction-doc',
        operationId: `operation-${revision}`, revision, expiresAt: Date.now() + 210_000,
      }, true);
    }
    expect(toast.dismiss).toHaveBeenCalledWith('eviction-1');
    expect(window.translateItFieldNotifications.size).toBe(200);
  });

  it('keeps the original persistent expiry through UI unmount and replay', async () => {
    vi.useFakeTimers();
    try {
      const detail = {
        id: 'remount-toast', message: 'Working', type: 'status', duration: 0, persistent: true,
        sourceFrameId: 201, documentToken: 'remount-doc', operationId: 'remount-op',
        revision: 1, kind: 'show',
      };
      createHandlers();
      route(detail);
      await Promise.resolve();
      unmountedCallbacks.forEach(callback => callback());
      await vi.advanceTimersByTimeAsync(100_000);
      createHandlers();
      route(detail); // Background replays the validated revision.
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(110_000);
      expect(toast.dismiss).toHaveBeenCalledWith(detail.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it('replays a finite routed toast on a real remount only for its remaining lifetime', async () => {
    vi.useFakeTimers();
    try {
      const detail = {
        id: 'finite-remount', message: 'Working', type: 'success', duration: 4000,
        sourceFrameId: 202, documentToken: 'finite-remount-doc', operationId: 'finite-remount-op',
        revision: 1, kind: 'show', expiresAt: Date.now() + 4000,
      };
      createHandlers();
      route(detail);
      await Promise.resolve();
      unmountedCallbacks.forEach(callback => callback());
      await vi.advanceTimersByTimeAsync(1500);
      createHandlers();
      expect(toast.success).toHaveBeenCalledTimes(1);
      route(detail); // Background replays the validated revision.
      expect(toast.success).toHaveBeenCalledTimes(2);
      expect(toast.success.mock.calls[1][1].duration).toBe(2500);
      await vi.advanceTimersByTimeAsync(2500);
      route(detail);
      await Promise.resolve();
      expect(toast.success).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
