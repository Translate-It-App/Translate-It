import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import { getDocumentIdentity, installDocumentIdentityProbe } from './DocumentIdentity.js';

function createBrowserAPI() {
  let listener;
  const addListener = vi.fn(callback => { listener = callback; });
  const listenerReturns = [];
  const browserAPI = { runtime: {
    onMessage: { addListener },
    sendMessage: message => new Promise(resolve => {
      const keepAlive = listener(message, {}, resolve);
      listenerReturns.push(keepAlive);
      if (keepAlive !== true) resolve(undefined);
    }),
  } };
  return { browserAPI, addListener, listenerReturns };
}

describe('shared document identity probe', () => {
  beforeEach(() => {
    delete window.__translateItDocumentIdentityToken;
    delete window.__translateItDocumentIdentityProbeInstalled;
  });

  it('shares one stable identity across feature users and answers the neutral probe', async () => {
    const { browserAPI } = createBrowserAPI();
    const pageToken = installDocumentIdentityProbe(browserAPI);
    const fieldToken = window.__translateItDocumentIdentityToken;
    expect(fieldToken).toBe(pageToken);
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(getDocumentIdentity()).toBe(pageToken);
    expect(installDocumentIdentityProbe(browserAPI)).toBe(pageToken);
    await expect(browserAPI.runtime.sendMessage({ action: MessageActions.DOCUMENT_IDENTITY_PROBE }))
      .resolves.toEqual({ documentToken: pageToken });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses randomUUID when available and registers the document probe', async () => {
    const expectedToken = '00000000-0000-4000-8000-000000000001';
    const randomUUID = vi.fn(() => expectedToken);
    const getRandomValues = vi.fn();
    vi.stubGlobal('crypto', { randomUUID, getRandomValues });
    const { browserAPI, addListener, listenerReturns } = createBrowserAPI();

    const token = installDocumentIdentityProbe(browserAPI);

    expect(token).toBe(expectedToken);
    expect(randomUUID).toHaveBeenCalledOnce();
    expect(getRandomValues).not.toHaveBeenCalled();
    expect(installDocumentIdentityProbe(browserAPI)).toBe(token);
    await expect(browserAPI.runtime.sendMessage({ action: MessageActions.DOCUMENT_IDENTITY_PROBE }))
      .resolves.toEqual({ documentToken: token });
    await expect(browserAPI.runtime.sendMessage({ action: 'unrelated' })).resolves.toBeUndefined();
    expect(listenerReturns).toEqual([true, undefined]);
    expect(addListener).toHaveBeenCalledOnce();
  });

  it('uses getRandomValues when randomUUID is unavailable and registers the document probe', async () => {
    const getRandomValues = vi.fn(bytes => {
      bytes.set(Array.from({ length: 16 }, (_, index) => index));
      return bytes;
    });
    vi.stubGlobal('crypto', { getRandomValues });
    const { browserAPI, addListener, listenerReturns } = createBrowserAPI();

    const token = installDocumentIdentityProbe(browserAPI);

    expect(token).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f');
    expect(getRandomValues).toHaveBeenCalledOnce();
    expect(getRandomValues.mock.calls[0][0]).toBeInstanceOf(Uint8Array);
    expect(getRandomValues.mock.calls[0][0]).toHaveLength(16);
    expect(installDocumentIdentityProbe(browserAPI)).toBe(token);
    await expect(browserAPI.runtime.sendMessage({ action: MessageActions.DOCUMENT_IDENTITY_PROBE }))
      .resolves.toEqual({ documentToken: token });
    await expect(browserAPI.runtime.sendMessage({ action: 'unrelated' })).resolves.toBeUndefined();
    expect(listenerReturns).toEqual([true, undefined]);
    expect(addListener).toHaveBeenCalledOnce();
  });

  it('leaves failed probe registration retryable without changing the document identity', async () => {
    const token = getDocumentIdentity();
    const addListener = vi.fn()
      .mockImplementationOnce(() => { throw new Error('listener unavailable'); })
      .mockImplementation(listener => { registeredListener = listener; });
    let registeredListener;
    const browserAPI = { runtime: { onMessage: { addListener } } };

    expect(() => installDocumentIdentityProbe(browserAPI)).toThrow('listener unavailable');
    expect(window.__translateItDocumentIdentityProbeInstalled).toBeUndefined();
    expect(getDocumentIdentity()).toBe(token);

    expect(installDocumentIdentityProbe(browserAPI)).toBe(token);
    expect(window.__translateItDocumentIdentityProbeInstalled).toBe(true);
    expect(addListener).toHaveBeenCalledTimes(2);
    const sendResponse = vi.fn();
    expect(registeredListener({ action: MessageActions.DOCUMENT_IDENTITY_PROBE }, {}, sendResponse)).toBe(true);
    expect(sendResponse).toHaveBeenCalledWith({ documentToken: token });
  });

  it('does not mark the probe installed when the runtime listener API is unavailable', () => {
    const token = installDocumentIdentityProbe({});
    expect(window.__translateItDocumentIdentityProbeInstalled).toBeUndefined();

    const { browserAPI, addListener } = createBrowserAPI();
    expect(installDocumentIdentityProbe(browserAPI)).toBe(token);
    expect(addListener).toHaveBeenCalledOnce();
  });
});
