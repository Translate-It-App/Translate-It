import { beforeEach, describe, expect, it, vi } from 'vitest';
import browser from 'webextension-polyfill';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import { handleGetSelectedText } from './handleGetSelectedText.js';

const handlerLogger = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: { id: 'extension-id', getURL: vi.fn(() => 'chrome-extension://extension-id/') },
    tabs: { sendMessage: vi.fn() },
  },
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => handlerLogger,
}));

// tests/setup.js stubs contextCore so nothing is a context error; this handler's
// behavior depends on the real classification of transport failures.
vi.mock('@/core/contextCore.js', async (importOriginal) => importOriginal());

describe('handleGetSelectedText', () => {
  const message = { action: 'getSelectedText', data: { tabId: 7 } };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the selection reported by the tab content script', async () => {
    const selectedText = 'private selection content';
    browser.tabs.sendMessage.mockResolvedValue({ selectedText });
    const sendResponse = vi.fn();

    await handleGetSelectedText(message, {}, sendResponse);

    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(7, {
      action: MessageActions.GET_SELECTED_TEXT,
      data: { timestamp: expect.any(Number) },
    });
    expect(sendResponse).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      success: true,
      data: { selectedText, hasSelection: true, tabId: 7 },
    }));
    expect(handlerLogger.debug).toHaveBeenCalledWith('[getSelectedText] Selected text retrieved', {
      tabId: 7,
      textLength: selectedText.length,
    });
    expect(JSON.stringify(handlerLogger.debug.mock.calls)).not.toContain(selectedText);
  });

  it.each([
    'Could not establish connection. Receiving end does not exist.',
    'The message port closed before a response was received.',
  ])('reports no selection when the tab cannot answer: %s', async (failure) => {
    browser.tabs.sendMessage.mockRejectedValue(new Error(failure));
    const sendResponse = vi.fn();

    await handleGetSelectedText(message, {}, sendResponse);

    expect(sendResponse).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      success: true,
      data: { selectedText: '', hasSelection: false, tabId: 7 },
    }));
  });

  it('fails when the extension context is invalidated', async () => {
    browser.tabs.sendMessage.mockRejectedValue(new Error('Extension context invalidated.'));
    const sendResponse = vi.fn();

    await handleGetSelectedText(message, {}, sendResponse);

    expect(sendResponse).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      success: false,
      data: { selectedText: '', hasSelection: false },
    }));
  });
});
