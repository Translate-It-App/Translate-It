// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import browser from 'webextension-polyfill';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';
import {
  getSelectElementActivationFailure,
  notifySelectElementActivationFailure,
} from './activationError.js';

const logger = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock('webextension-polyfill', () => ({
  default: {
    notifications: { create: vi.fn() },
    runtime: { getURL: vi.fn((path) => `chrome-extension://id/${path}`) },
  },
}));

vi.mock('@/utils/i18n/i18n.js', () => ({
  getTranslationString: vi.fn(async (key) => ({
    name: 'Translate It',
    SELECT_ELEMENT_ACTIVATION_FAILED: 'Localized activation failure',
  })[key]),
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => logger,
}));

describe('Select Element activation failure feedback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    browser.notifications.create.mockResolvedValue('id');
  });

  it.each([
    'Content script did not confirm Select Element activation',
    'Select Element previous session cleanup pending',
  ])('reports "%s" with the localized message', async (message) => {
    const failure = await getSelectElementActivationFailure({ success: false, message });

    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({
      message: 'Localized activation failure',
      type: ErrorTypes.SELECT_ELEMENT,
    });
  });

  it('reports a request that ended without a reply', async () => {
    await expect(getSelectElementActivationFailure()).resolves.toBeInstanceOf(Error);
  });

  it.each([
    ['a successful activation', { success: true, activated: true }],
    ['a superseded request', { success: false, superseded: true }],
  ])('has nothing to report for %s', async (_name, result) => {
    await expect(getSelectElementActivationFailure(result)).resolves.toBeNull();

    await notifySelectElementActivationFailure(result);
    expect(browser.notifications.create).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('shows one replaceable browser notification outside the page', async () => {
    await notifySelectElementActivationFailure({ success: false });

    expect(browser.notifications.create).toHaveBeenCalledExactlyOnceWith(
      'select-element-activation-failed',
      {
        type: 'basic',
        iconUrl: 'chrome-extension://id/icons/extension/extension_icon_128.png',
        title: 'Translate It',
        message: 'Localized activation failure',
      },
    );
  });

  it('does not reject when the browser refuses the notification', async () => {
    browser.notifications.create.mockRejectedValue(new Error('denied'));

    await expect(notifySelectElementActivationFailure({ success: false })).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledOnce();
  });
});
