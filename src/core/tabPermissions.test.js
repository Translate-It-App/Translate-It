import { afterEach, describe, expect, it } from 'vitest';
import { checkContentScriptAccess, isRestrictedUrl } from './tabPermissions.js';

const originalLocation = Object.getOwnPropertyDescriptor(window, 'location');
const originalTop = Object.getOwnPropertyDescriptor(window, 'top');

function setWindowContext(url, isSubframe = false) {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { href: url },
  });
  Object.defineProperty(window, 'top', {
    configurable: true,
    value: isSubframe ? {} : window,
  });
}

afterEach(() => {
  Object.defineProperty(window, 'location', originalLocation);
  Object.defineProperty(window, 'top', originalTop);
});

describe('checkContentScriptAccess', () => {
  it.each(['about:blank', 'about:srcdoc', 'about:blank?frame=1', 'about:srcdoc#frame'])(
    'allows an inherited-origin %s subframe',
    (url) => {
      setWindowContext(url, true);

      expect(checkContentScriptAccess()).toMatchObject({
        url,
        isAccessible: true,
        isRestricted: false,
        errorMessage: null,
      });
    },
  );

  it.each([
    ['top-level about:blank', 'about:blank', false],
    ['top-level about:srcdoc', 'about:srcdoc', false],
    ['other about subframe', 'about:config', true],
    ['browser internal subframe', 'chrome://settings', true],
  ])('continues blocking %s', (_label, url, isSubframe) => {
    setWindowContext(url, isSubframe);

    expect(checkContentScriptAccess()).toMatchObject({
      isAccessible: false,
      isRestricted: true,
    });
  });

  it('does not change the general about URL restriction', () => {
    expect(isRestrictedUrl('about:blank')).toBe(true);
    expect(isRestrictedUrl('about:srcdoc')).toBe(true);
  });
});
