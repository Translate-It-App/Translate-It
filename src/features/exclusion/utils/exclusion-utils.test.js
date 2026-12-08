import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkUrlExclusionAsync,
  getPageUrlForExclusion,
  isUrlAllowedAsync,
} from './exclusion-utils.js';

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

  it.each(['about:blank', 'about:srcdoc'])(
    'resolves nested %s frames through their about parent',
    async (url) => {
      const top = {
        location: { href: 'https://excluded.example/private' },
      };
      top.top = top;
      top.parent = top;
      const aboutParent = { location: { href: 'about:srcdoc' }, parent: top, top };
      vi.stubGlobal('window', { location: { href: url }, parent: aboutParent, top });
      sendMessage.mockResolvedValue({ success: true, excluded: true });

      expect(getPageUrlForExclusion(url)).toBe('https://excluded.example/private');
      await expect(checkUrlExclusionAsync()).resolves.toBe(true);
      await expect(isUrlAllowedAsync(url)).resolves.toBe(false);
      expect(sendMessage).toHaveBeenNthCalledWith(1, {
        action: 'isCurrentPageExcluded',
        data: { url: 'https://excluded.example/private' },
      });
      expect(sendMessage).toHaveBeenNthCalledWith(2, {
        action: 'isCurrentPageExcluded',
        data: { url: 'https://excluded.example/private' },
      });
    },
  );

  it('fails closed when an about parent URL cannot be resolved', async () => {
    const frame = {
      location: { href: 'about:blank' },
      top: {},
      get parent() {
        throw new Error('Parent frame is inaccessible');
      },
    };
    vi.stubGlobal('window', frame);

    await expect(checkUrlExclusionAsync()).resolves.toBe(true);
    await expect(isUrlAllowedAsync()).resolves.toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('uses the latest top URL when nested about parents survive SPA navigation', () => {
    const top = { location: { href: 'https://allowed.example/page' } };
    top.top = top;
    top.parent = top;
    const parent = { location: { href: 'about:srcdoc' }, parent: top, top };
    vi.stubGlobal('window', {
      location: { href: 'about:srcdoc' },
      parent,
      top,
    });

    expect(getPageUrlForExclusion()).toBe('https://allowed.example/page');
    top.location.href = 'https://blocked.example/page';
    expect(getPageUrlForExclusion()).toBe('https://blocked.example/page');
  });

  it('keeps top-level about URLs restricted', () => {
    const top = { location: { href: 'about:blank' } };
    top.top = top;
    top.parent = top;
    vi.stubGlobal('window', top);
    expect(getPageUrlForExclusion()).toBe('about:blank');
  });

  it('leaves ordinary iframe URLs unchanged', () => {
    const top = { location: { href: 'https://parent.example/page' } };
    top.top = top;
    const frame = {
      location: { href: 'https://frame.example/document' },
      parent: top,
      top,
    };
    vi.stubGlobal('window', frame);

    expect(getPageUrlForExclusion()).toBe('https://frame.example/document');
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
