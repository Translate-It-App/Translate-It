import { beforeEach, describe, expect, it, vi } from 'vitest';
import browser from 'webextension-polyfill';
import { handleNotificationUpdateClick } from './onNotificationClicked.js';

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: { getURL: vi.fn(path => `extension://${path}`) },
    tabs: { create: vi.fn().mockResolvedValue(true) },
    notifications: {
      clear: vi.fn().mockResolvedValue(true),
      onClicked: { addListener: vi.fn() }
    }
  }
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ debug: vi.fn(), error: vi.fn() })
}));

describe('notification click handler', () => {
  beforeEach(() => vi.clearAllMocks());

  it('opens the About options page and clears the clicked update notification', async () => {
    await handleNotificationUpdateClick('update-notification');

    expect(browser.runtime.getURL).toHaveBeenCalledWith('src/html/options.html#about');
    expect(browser.tabs.create).toHaveBeenCalledWith({
      url: 'extension://src/html/options.html#about'
    });
    expect(browser.notifications.clear).toHaveBeenCalledWith('update-notification');
  });
});
