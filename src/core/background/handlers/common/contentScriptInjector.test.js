import { beforeEach, describe, expect, it, vi } from 'vitest';

const { browser } = vi.hoisted(() => ({ browser: {
  scripting: { executeScript: vi.fn() },
  webNavigation: { getAllFrames: vi.fn() },
  tabs: { executeScript: vi.fn() },
} }));

vi.mock('webextension-polyfill', () => ({ default: browser }));
vi.mock('@/shared/logging/logger.js', () => ({ getScopedLogger: () => ({ debug: vi.fn() }) }));
vi.mock('@/shared/logging/logConstants.js', () => ({ LOG_COMPONENTS: { BACKGROUND: 'background' } }));

const {
  injectIframeContentScript,
  injectIframeContentScriptsForTab,
  injectMediaObserverForTab,
  shouldInjectIframeScript,
} = await import('./contentScriptInjector.js');

beforeEach(() => {
  vi.clearAllMocks();
  browser.webNavigation.getAllFrames = vi.fn();
  browser.scripting.executeScript.mockResolvedValue(undefined);
});

describe('iframe content script eligibility', () => {
  it.each([
    ['same-origin subframe', { tabId: 7, frameId: 1, url: 'https://example.test/frame' }, true],
    ['cross-origin subframe', { tabId: 7, frameId: 2, url: 'https://other.test/frame' }, true],
    ['about:blank subframe', { tabId: 7, frameId: 3, url: 'about:blank' }, true],
    ['about:srcdoc subframe', { tabId: 7, frameId: 4, url: 'about:srcdoc' }, true],
    ['top-level about:blank', { tabId: 7, frameId: 0, url: 'about:blank' }, false],
    ['top-level about:srcdoc', { tabId: 7, frameId: 0, url: 'about:srcdoc' }, false],
    ['other about page', { tabId: 7, frameId: 5, url: 'about:config' }, false],
    ['browser internal page', { tabId: 7, frameId: 6, url: 'chrome://settings' }, false],
    ['javascript URL', { tabId: 7, frameId: 7, url: 'javascript:alert(1)' }, false],
  ])('handles %s', (_case, details, expected) => {
    expect(shouldInjectIframeScript(details)).toBe(expected);
  });

  it('targets only eligible subframes, including inherited-origin blank documents', async () => {
    browser.webNavigation.getAllFrames.mockResolvedValue([
      { frameId: 0, url: 'https://example.test/' },
      { frameId: 1, url: 'https://example.test/same-origin' },
      { frameId: 2, url: 'https://other.test/cross-origin' },
      { frameId: 3, url: 'about:blank' },
      { frameId: 4, url: 'about:srcdoc' },
      { frameId: 5, url: 'about:config' },
      { frameId: 6, url: 'chrome://settings' },
      { frameId: 7, url: 'javascript:alert(1)' },
    ]);

    expect(await injectIframeContentScriptsForTab(7)).toBe(4);
    expect(browser.scripting.executeScript).toHaveBeenCalledTimes(4);
    for (const frameId of [1, 2, 3, 4]) {
      expect(browser.scripting.executeScript).toHaveBeenCalledWith({
        target: { tabId: 7, frameIds: [frameId] },
        files: ['src/core/content-scripts/index-iframe.js'],
      });
    }
  });

  it('keeps targeted injection restricted to positive frame ids', async () => {
    expect(await injectIframeContentScript(7, 0)).toBe(false);
    expect(browser.scripting.executeScript).not.toHaveBeenCalled();
  });
});

describe('injectMediaObserverForTab', () => {
  it('injects the observer into all injectable frames', async () => {
    browser.webNavigation.getAllFrames.mockResolvedValue([
      { frameId: 0, url: 'https://example.test/' },
      { frameId: 2, url: 'https://example.test/frame' },
      { frameId: 3, url: 'chrome://settings' },
    ]);

    expect(await injectMediaObserverForTab(7)).toEqual({ success: true, injectedFrameCount: 2 });
    expect(browser.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 7, frameIds: [0, 2] },
      files: ['src/features/live-dubbing/content/index-media-observer.js'],
    });
  });

  it('includes origin-fallback about:blank child frames', async () => {
    browser.webNavigation.getAllFrames.mockResolvedValue([
      { frameId: 0, url: 'https://example.test/' },
      { frameId: 1, parentFrameId: 0, url: 'about:blank' },
    ]);

    expect(await injectMediaObserverForTab(7)).toEqual({ success: true, injectedFrameCount: 2 });
    expect(browser.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 7, frameIds: [0, 1] },
      files: ['src/features/live-dubbing/content/index-media-observer.js'],
    });
  });

  it('returns explicit failure when frame enumeration is unavailable', async () => {
    browser.webNavigation.getAllFrames = undefined;
    expect(await injectMediaObserverForTab(7)).toEqual({ success: false, injectedFrameCount: 0 });
  });

  it('returns explicit failure when script injection fails', async () => {
    browser.webNavigation.getAllFrames.mockResolvedValue([{ frameId: 0, url: 'https://example.test/' }]);
    browser.scripting.executeScript.mockRejectedValue(new Error('denied'));
    expect(await injectMediaObserverForTab(7)).toEqual({ success: false, injectedFrameCount: 0 });
  });
});
