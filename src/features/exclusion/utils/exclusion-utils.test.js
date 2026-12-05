import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkUrlExclusionAsync, isUrlAllowedAsync } from './exclusion-utils.js';

describe('page policy helpers', () => {
  const url = 'https://example.com/article';
  let sendMessage;

  beforeEach(() => {
    sendMessage = vi.fn();
    vi.stubGlobal('browser', { runtime: { sendMessage } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['allowed', () => sendMessage.mockResolvedValue({ success: true, excluded: false }), true],
    ['excluded', () => sendMessage.mockResolvedValue({ success: true, excluded: true }), false],
    ['unsuccessful', () => sendMessage.mockResolvedValue({ success: false, error: 'URL is required' }), false],
    ['missing', () => sendMessage.mockResolvedValue(undefined), false],
    ['failed', () => sendMessage.mockRejectedValue(new Error('Receiving end does not exist.')), false],
  ])('isUrlAllowedAsync allows reading only on an explicit allow: %s reply', async (_label, arrange, expected) => {
    arrange();

    await expect(isUrlAllowedAsync(url)).resolves.toBe(expected);
    expect(sendMessage).toHaveBeenCalledWith({ action: 'isCurrentPageExcluded', data: { url } });
  });

  it('keeps checkUrlExclusionAsync failing open for its startup callers', async () => {
    sendMessage.mockRejectedValue(new Error('Receiving end does not exist.'));

    await expect(checkUrlExclusionAsync(url)).resolves.toBe(false);
  });
});
