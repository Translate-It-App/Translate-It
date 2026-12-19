import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const localEmit = vi.hoisted(() => vi.fn());
const runtimeSendMessage = vi.hoisted(() => vi.fn(() => Promise.resolve({ success: true })));

vi.mock('@/core/PageEventBus.js', () => ({
  pageEventBus: { emit: localEmit },
}));
vi.mock('@/core/memory/ResourceTracker.js', () => ({
  default: class ResourceTracker {},
}));
vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('webextension-polyfill', () => ({
  default: { runtime: { sendMessage: runtimeSendMessage } },
}));

import NotificationManager from './NotificationManager.js';

describe('NotificationManager top-frame routing', () => {
  beforeEach(() => {
    localEmit.mockClear();
    runtimeSendMessage.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('dispatches opted-in notifications to a listener in the top frame', () => {
    const topWindow = new EventTarget();
    const received = vi.fn();
    topWindow.addEventListener('show-notification', (event) => received(event.detail));
    vi.stubGlobal('window', {
      top: topWindow,
      CustomEvent,
    });
    const manager = new NotificationManager();

    manager.show('warning', 'warning', 5000, { topFrame: true });

    expect(received).toHaveBeenCalledWith(expect.objectContaining({
      message: 'warning',
      type: 'warning',
    }));
    expect(localEmit).not.toHaveBeenCalled();
  });

  it('routes extension-update warning notifications to the top frame', () => {
    const topWindow = new EventTarget();
    const received = vi.fn();
    topWindow.addEventListener('show-notification', (event) => received(event.detail));
    vi.stubGlobal('window', { top: topWindow, CustomEvent });

    new NotificationManager().show(
      'Extension updated',
      'warning',
      Infinity,
      { id: 'extension-update-warning', persistent: true, topFrame: true },
    );

    expect(received).toHaveBeenCalledWith(expect.objectContaining({
      id: 'extension-update-warning',
      message: 'Extension updated',
      type: 'warning',
    }));
    expect(localEmit).not.toHaveBeenCalled();
  });

  it('falls back to the local bus when the top frame is inaccessible', () => {
    const frame = { CustomEvent };
    Object.defineProperty(frame, 'top', {
      get() { throw new Error('cross-origin'); },
    });
    vi.stubGlobal('window', frame);
    const manager = new NotificationManager();

    manager.show('warning', 'warning', 5000, { topFrame: true });

    expect(localEmit).toHaveBeenCalledWith('show-notification', expect.objectContaining({
      message: 'warning',
      type: 'warning',
    }));
  });

  it('keeps iframe dismissAll local and never relays it to the top frame', () => {
    const frame = { CustomEvent, addEventListener: vi.fn() };
    frame.top = {};
    vi.stubGlobal('window', frame);
    const manager = new NotificationManager();
    manager.setFieldNotificationContext({
      documentToken: 'doc',
      operationId: 'operation',
      owner: { notificationRevision: 0 },
    });

    manager.dismissAll();

    expect(localEmit).toHaveBeenCalledWith('dismiss_all_notifications');
    expect(runtimeSendMessage).not.toHaveBeenCalled();
  });

  it('routes an owned iframe lifecycle with increasing revisions and retries failed delivery', async () => {
    vi.useFakeTimers();
    try {
      const frame = { CustomEvent, addEventListener: vi.fn() };
      frame.top = {};
      vi.stubGlobal('window', frame);
      runtimeSendMessage.mockRejectedValueOnce(new Error('background unavailable'));
      const owner = { notificationRevision: 0 };
      const manager = new NotificationManager();
      manager.setFieldNotificationContext({ documentToken: 'doc', operationId: 'op', owner });
      manager.showStatus('Translating...', { id: 'field-op' });
      await vi.advanceTimersByTimeAsync(250);
      manager.update('field-op', 'Done', { type: 'success', duration: 4000 });
      await vi.advanceTimersByTimeAsync(250);

      const sent = runtimeSendMessage.mock.calls.map(([message]) => message.data);
      expect(sent.map(({ kind, revision }) => [kind, revision])).toEqual([
        ['show', 1],
        ['show', 1],
        ['update', 2],
      ]);
      expect(sent[1].expiresAt).toBe(sent[0].expiresAt);
    } finally {
      vi.useRealTimers();
    }
  });

  it('suspends and resumes a BFCache document, but tears down normal unloads', () => {
    const listeners = new Map();
    const frame = {
      CustomEvent,
      addEventListener: vi.fn((name, callback) => listeners.set(name, callback)),
    };
    frame.top = {};
    vi.stubGlobal('window', frame);
    const manager = new NotificationManager();
    manager.setFieldNotificationContext({
      documentToken: 'bfcache-doc', operationId: 'op', owner: { notificationRevision: 0 },
    });
    const pagehide = listeners.get('pagehide');
    pagehide({ persisted: true });
    expect(runtimeSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      data: { kind: 'suspend', documentToken: 'bfcache-doc' },
    }));
    listeners.get('pageshow')({ persisted: true });
    expect(runtimeSendMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      data: { kind: 'resume', documentToken: 'bfcache-doc' },
    }));
    pagehide({ persisted: false });
    expect(runtimeSendMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      data: { kind: 'teardown', documentToken: 'bfcache-doc' },
    }));
  });

  it('drops pre-suspend retries and waits for resume before delivering new updates', async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Map();
      vi.stubGlobal('window', { top: {}, addEventListener: (name, callback) => listeners.set(name, callback) });
      const manager = new NotificationManager();
      manager.setFieldNotificationContext({ documentToken: 'restore-race', operationId: 'op', owner: {} });
      runtimeSendMessage.mockRejectedValueOnce(new Error('background unavailable'));
      manager.showStatus('Working', { id: 'field-op' });
      await vi.advanceTimersByTimeAsync(0);
      listeners.get('pagehide')({ persisted: true });
      runtimeSendMessage.mockResolvedValueOnce({ success: false, retryable: true });
      listeners.get('pageshow')({ persisted: true });
      manager.update('field-op', 'Done', { type: 'success', duration: 800 });
      await vi.advanceTimersByTimeAsync(500);
      const sent = runtimeSendMessage.mock.calls.map(([message]) => message.data);
      expect(sent.map(({ kind }) => kind)).toEqual(['show', 'suspend', 'resume', 'resume', 'update']);
      expect(sent.at(-1).expiresAt).toBe(Date.now() + 300);
    } finally {
      vi.useRealTimers();
    }
  });
});
