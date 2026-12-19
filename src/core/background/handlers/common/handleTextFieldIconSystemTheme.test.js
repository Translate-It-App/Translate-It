import { beforeEach, describe, expect, it, vi } from 'vitest';
import browser from 'webextension-polyfill';
import { handleTextFieldIconSystemTheme } from './handleTextFieldIconSystemTheme.js';

vi.mock('webextension-polyfill', () => ({
  default: { runtime: { id: 'extension-id' }, tabs: { sendMessage: vi.fn() } },
}));

describe('handleTextFieldIconSystemTheme', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects non-extension and missing-frame senders', async () => {
    expect(await handleTextFieldIconSystemTheme({ data: { type: 'request' } }, {
      id: 'other', tab: { id: 4 }, frameId: 2,
    })).toEqual({ available: false });
    expect(browser.tabs.sendMessage).not.toHaveBeenCalled();
    expect(await handleTextFieldIconSystemTheme({ data: { type: 'request' } }, {
      id: 'extension-id', tab: { id: 4 },
    })).toEqual({ available: false });
  });

  it('routes snapshot requests only to the originating tab top frame', async () => {
    browser.tabs.sendMessage.mockResolvedValue({ available: true, prefersDark: true, revision: 4 });
    const result = await handleTextFieldIconSystemTheme({
      action: 'TEXT_FIELD_ICON_SYSTEM_THEME', data: { type: 'request' },
    }, { id: 'extension-id', tab: { id: 8 }, frameId: 3 });
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(8, {
      action: 'TEXT_FIELD_ICON_SYSTEM_THEME', data: { type: 'snapshot-request' },
    }, { frameId: 0 });
    expect(result.snapshot.revision).toBe(4);
  });

  it('routes notifications to the originating tab only from its top frame', async () => {
    browser.tabs.sendMessage.mockResolvedValue(undefined);
    const message = {
      action: 'TEXT_FIELD_ICON_SYSTEM_THEME',
      data: { type: 'publish', prefersDark: true, revision: 5 },
    };
    await handleTextFieldIconSystemTheme(message, {
      id: 'extension-id', tab: { id: 9 }, frameId: 0,
    });
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(9, {
      action: message.action,
      data: { type: 'update', prefersDark: true, revision: 5 },
    });
    browser.tabs.sendMessage.mockClear();
    await handleTextFieldIconSystemTheme(message, {
      id: 'extension-id', tab: { id: 10 }, frameId: 2,
    });
    expect(browser.tabs.sendMessage).not.toHaveBeenCalled();
  });

  it('reports a missing top-frame receiver without failing the child request', async () => {
    browser.tabs.sendMessage.mockRejectedValue(new Error('Receiving end does not exist'));
    expect(await handleTextFieldIconSystemTheme({
      data: { type: 'request' },
    }, { id: 'extension-id', tab: { id: 8 }, frameId: 2 })).toEqual({ available: false });
  });
});
