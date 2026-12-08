import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const localEmit = vi.hoisted(() => vi.fn());

vi.mock('@/core/PageEventBus.js', () => ({
  pageEventBus: { emit: localEmit },
}));
vi.mock('@/core/memory/ResourceTracker.js', () => ({
  default: class ResourceTracker {},
}));
vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import NotificationManager from './NotificationManager.js';

describe('NotificationManager top-frame routing', () => {
  beforeEach(() => {
    localEmit.mockClear();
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
});
