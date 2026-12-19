// src/utils/ui/uiHost.js
// Lookup helpers for the frame's shared UI host. The host may be moved into a
// native modal dialog (possibly inside an open shadow root), where
// document.getElementById cannot find it.

import { UI_HOST_IDS } from '@/shared/constants/ui.js';

let registeredHost = null;

/** Registers the mounted UI host of this frame; pass null to clear it. */
export function setUiHostElement(host) {
  registeredHost = host;
}

export function getUiHostElement() {
  return registeredHost || document.getElementById(UI_HOST_IDS.MAIN) || document.getElementById(UI_HOST_IDS.IFRAME);
}

/** True when the event passed through the UI host, including retargeted events from inside a page shadow root. */
export function isEventInsideUiHost(event, host = getUiHostElement()) {
  return !!host && (event.composedPath?.().includes(host) || host.contains(event.target));
}

export function isModalDialog(element) {
  if (element?.localName !== 'dialog') return false;
  try {
    return element.matches(':modal');
  } catch {
    return false;
  }
}

export function isUiHostInModalDialog(host = getUiHostElement()) {
  return isModalDialog(host?.parentElement);
}
