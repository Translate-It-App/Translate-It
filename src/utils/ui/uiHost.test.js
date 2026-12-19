import { afterEach, describe, expect, it, vi } from 'vitest';
import { UI_HOST_IDS } from '@/shared/constants/ui.js';
import { getUiHostElement, isEventInsideUiHost, isUiHostInModalDialog, setUiHostElement } from './uiHost.js';

afterEach(() => {
  setUiHostElement(null);
  document.body.innerHTML = '';
});

describe('uiHost', () => {
  it('prefers the registered host and falls back to host IDs', () => {
    expect(getUiHostElement()).toBeNull();
    const iframeHost = document.createElement('div');
    iframeHost.id = UI_HOST_IDS.IFRAME;
    document.body.appendChild(iframeHost);
    expect(getUiHostElement()).toBe(iframeHost);

    const detached = document.createElement('div');
    setUiHostElement(detached);
    expect(getUiHostElement()).toBe(detached);
  });

  it('detects events retargeted out of a page shadow root through the composed path', () => {
    const pageHost = document.createElement('div');
    document.body.appendChild(pageHost);
    const uiHost = document.createElement('div');
    pageHost.attachShadow({ mode: 'open' }).appendChild(uiHost);
    const inner = document.createElement('button');
    uiHost.attachShadow({ mode: 'open' }).appendChild(inner);
    setUiHostElement(uiHost);

    let inside;
    const listener = event => {
      expect(event.target).toBe(pageHost);
      inside = isEventInsideUiHost(event);
    };
    document.addEventListener('click', listener);
    inner.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    document.removeEventListener('click', listener);
    expect(inside).toBe(true);

    expect(isEventInsideUiHost({ target: pageHost })).toBe(false);
    expect(isEventInsideUiHost({ target: inner }, null)).toBe(false);
  });

  it('reports whether the host sits directly in a modal dialog', () => {
    const dialog = document.createElement('dialog');
    dialog.matches = vi.fn(selector => selector === ':modal');
    const host = document.createElement('div');
    dialog.appendChild(host);
    expect(isUiHostInModalDialog(host)).toBe(true);

    dialog.matches = vi.fn(() => { throw new SyntaxError('unsupported'); });
    expect(isUiHostInModalDialog(host)).toBe(false);
    expect(isUiHostInModalDialog(null)).toBe(false);
  });
});
