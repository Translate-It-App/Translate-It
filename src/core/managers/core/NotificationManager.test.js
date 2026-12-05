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

  it('routes opted-in notifications through the accessible top frame bus', () => {
    const topEmit = vi.fn();
    vi.stubGlobal('window', {
      top: { pageEventBus: { emit: topEmit } },
    });
    const manager = new NotificationManager();

    manager.show('warning', 'warning', 5000, { topFrame: true });

    expect(topEmit).toHaveBeenCalledWith('show-notification', expect.objectContaining({
      message: 'warning',
      type: 'warning',
    }));
    expect(localEmit).not.toHaveBeenCalled();
  });

  it('falls back to the local bus when the top frame is inaccessible', () => {
    const frame = { pageEventBus: { emit: localEmit } };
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
