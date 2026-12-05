import { beforeEach, describe, expect, it, vi } from 'vitest';

const storageManager = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('@/shared/storage/core/StorageCore.js', () => ({ storageManager }));

import { handleIsCurrentPageExcluded } from './handleIsCurrentPageExcluded.js';

describe('handleIsCurrentPageExcluded', () => {
  const check = (url) => handleIsCurrentPageExcluded({ data: { url } });

  beforeEach(() => {
    storageManager.get.mockReset().mockImplementation((keys) => (
      Array.isArray(keys)
        ? Promise.resolve({ EXCLUDED_SITES: [] })
        : Promise.resolve({ EXTENSION_ENABLED: true })
    ));
  });

  it('matches path-based exclusions on the root host and its subdomains', async () => {
    storageManager.get.mockImplementation((keys) => (
      Array.isArray(keys)
        ? Promise.resolve({ EXCLUDED_SITES: ['/private'] })
        : Promise.resolve({ EXTENSION_ENABLED: true })
    ));

    await expect(check('https://example.com/private/article')).resolves.toEqual({
      success: true,
      excluded: true
    });
    await expect(check('https://docs.example.com/private/article')).resolves.toEqual({
      success: true,
      excluded: true
    });
  });

  it('allows URLs outside the configured exclusion', async () => {
    storageManager.get.mockImplementation((keys) => (
      Array.isArray(keys)
        ? Promise.resolve({ EXCLUDED_SITES: ['/private'] })
        : Promise.resolve({ EXTENSION_ENABLED: true })
    ));

    await expect(check('https://example.com/public/article')).resolves.toEqual({
      success: true,
      excluded: false
    });
  });

  it('fails closed when the URL has no valid exclusion key', async () => {
    await expect(check('data:text/plain,selection')).resolves.toEqual({
      success: true,
      excluded: true
    });
  });

  it('preserves an existing hostname exclusion decision when the shared matcher differs', async () => {
    storageManager.get.mockImplementation((keys) => (
      Array.isArray(keys)
        ? Promise.resolve({ EXCLUDED_SITES: ['prefix.example.com.suffix'] })
        : Promise.resolve({ EXTENSION_ENABLED: true })
    ));

    await expect(check('https://example.com/public/article')).resolves.toEqual({
      success: true,
      excluded: true
    });
  });

  it('excludes every URL when the extension is globally disabled', async () => {
    storageManager.get.mockResolvedValueOnce({ EXTENSION_ENABLED: false });

    await expect(check('https://example.com/public')).resolves.toEqual({
      success: true,
      excluded: true
    });
    expect(storageManager.get).toHaveBeenCalledOnce();
  });

  it.each([
    'chrome-extension://extension-id/popup.html',
    'moz-extension://extension-id/popup.html',
    'chrome://settings',
    'about:blank'
  ])('continues to exclude restricted URL %s', async (url) => {
    await expect(check(url)).resolves.toEqual({ success: true, excluded: true });
    expect(storageManager.get).toHaveBeenCalledOnce();
  });

  it('uses exact local-file path matching', async () => {
    storageManager.get.mockImplementation((keys) => (
      Array.isArray(keys)
        ? Promise.resolve({ EXCLUDED_SITES: ['file:///home/user/private.html'] })
        : Promise.resolve({ EXTENSION_ENABLED: true })
    ));

    await expect(check('file:///home/user/private.html?x=1#section')).resolves.toEqual({
      success: true,
      excluded: true
    });
    await expect(check('file:///home/user/public.html')).resolves.toEqual({
      success: true,
      excluded: false
    });
  });

  it('fails closed when exclusion settings cannot be read', async () => {
    storageManager.get
      .mockResolvedValueOnce({ EXTENSION_ENABLED: true })
      .mockRejectedValueOnce(new Error('storage unavailable'));

    await expect(check('https://example.com/public')).resolves.toEqual({
      success: true,
      excluded: true
    });
  });
});
