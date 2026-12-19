import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@/core/contextCore.js');

const runtime = vi.hoisted(() => ({
  id: 'extension-id',
  getURL: vi.fn(() => 'chrome-extension://extension-id/test'),
}));

const notificationShow = vi.hoisted(() => vi.fn());

vi.mock('webextension-polyfill', () => ({
  default: { runtime },
}));

vi.mock('@/core/managers/core/NotificationManager.js', () => ({
  default: class NotificationManager {
    show(...args) { notificationShow(...args); }
  },
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: vi.fn(() => ({ debug: vi.fn() })),
}));

import { contextState } from './contextCore.js';
import { handleContextError } from './contextErrorHandler.js';
import ExtensionContextManager from './extensionContext.js';

describe('contextErrorHandler', () => {
  beforeEach(() => {
    contextState.isInvalidated = false;
    contextState.notificationShown = false;
    notificationShow.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('silently handles permanent invalidation by default without consuming notification throttle', () => {
    const result = handleContextError(new Error('Extension context invalidated'), 'test');

    expect(result).toEqual({ handled: true, silent: true });
    expect(contextState.isInvalidated).toBe(true);
    expect(contextState.notificationShown).toBe(false);
    expect(notificationShow).not.toHaveBeenCalled();
  });

  it('signals permanent context invalidation to active content lifecycles', () => {
    expect(ExtensionContextManager.isPermanentContextInvalidation(new Error('Extension context invalidated'))).toBe(true);
    const listener = vi.fn();
    window.addEventListener('translate-it-context-invalidated', listener);

    handleContextError(new Error('Extension context invalidated'), 'test');

    expect(listener).toHaveBeenCalledOnce();
    window.removeEventListener('translate-it-context-invalidated', listener);
  });

  it('notifies only on opt-in, with stable notification ID for host deduplication', () => {
    const error = new Error('Extension context invalidated');
    handleContextError(error, 'test', { notifyUser: true });
    handleContextError(error, 'test', { notifyUser: true });

    expect(notificationShow).toHaveBeenCalledTimes(2);
    expect(notificationShow).toHaveBeenCalledWith(
      'Extension updated or reloaded. Please refresh the page to continue.',
      'warning',
      5000,
      { id: 'extension-update-warning', persistent: false, topFrame: true },
    );
    expect(contextState.notificationShown).toBe(false);
  });

  it('does not notify outside the content environment', () => {
    vi.stubGlobal('document', undefined);

    handleContextError(new Error('Extension context invalidated'), 'test', { notifyUser: true });

    expect(notificationShow).not.toHaveBeenCalled();
  });

  it('does not notify for transient messaging failures even on opt-in paths', () => {
    const invalidationSignal = vi.fn();
    window.addEventListener('translate-it-context-invalidated', invalidationSignal);
    const result = handleContextError(new Error('Receiving end does not exist'), 'test', { notifyUser: true });

    expect(result).toEqual({ handled: true, silent: true });
    expect(contextState.isInvalidated).toBe(false);
    expect(invalidationSignal).not.toHaveBeenCalled();
    window.removeEventListener('translate-it-context-invalidated', invalidationSignal);
    expect(notificationShow).not.toHaveBeenCalled();
  });

  it('preserves ordinary error handling, fallback action and propagation', () => {
    const fallbackAction = vi.fn();
    const result = handleContextError(new Error('Unexpected failure'), 'test', { fallbackAction, notifyUser: true });

    expect(result).toEqual({ handled: true, silent: true });
    expect(fallbackAction).toHaveBeenCalledOnce();
    expect(contextState.isInvalidated).toBe(false);
    expect(notificationShow).not.toHaveBeenCalled();
  });
});
