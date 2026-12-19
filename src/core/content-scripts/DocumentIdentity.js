import { MessageActions } from '@/shared/messaging/core/MessageActions.js';

function createDocumentToken() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function getDocumentIdentity() {
  return window.__translateItDocumentIdentityToken ||= createDocumentToken();
}

export function installDocumentIdentityProbe(browserAPI) {
  const documentToken = getDocumentIdentity();
  if (window.__translateItDocumentIdentityProbeInstalled) return documentToken;
  const onMessage = browserAPI?.runtime?.onMessage;
  if (typeof onMessage?.addListener !== 'function') return documentToken;
  onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.action !== MessageActions.DOCUMENT_IDENTITY_PROBE) return undefined;
    sendResponse({ documentToken });
    return true;
  });
  window.__translateItDocumentIdentityProbeInstalled = true;
  return documentToken;
}
