import { isModalDialog } from '@/utils/ui/uiHost.js';

// A modal makes the rest of the page inert, including fields appended to body.
function copyContainer(active) {
  for (let node = active; node; node = node.assignedSlot || node.parentElement || node.getRootNode().host) {
    if (isModalDialog(node)) return node;
  }
  return document.body;
}

// HTTP content scripts may not have the async Clipboard API. Keep the
// fallback synchronous so the browser can use the original user gesture.
export function copyTextFallback(text) {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  const fieldSelection = active?.selectionStart != null
    ? [active.selectionStart, active.selectionEnd, active.selectionDirection]
    : null;
  const selection = window.getSelection();
  const ranges = [];
  for (let i = 0; i < selection?.rangeCount; i++) {
    ranges.push(selection.getRangeAt(i));
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.readOnly = true;
  textarea.style.cssText = 'position: fixed; opacity: 0; pointer-events: none';
  copyContainer(active).appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    if (textarea.getRootNode().activeElement !== textarea) {
      throw new Error('Clipboard copy failed');
    }
    textarea.select();
    if (!document.execCommand?.('copy')) {
      throw new Error('Clipboard copy failed');
    }
  } finally {
    textarea.remove();
    try {
      if (active?.isConnected) active.focus?.({ preventScroll: true });
      if (fieldSelection) {
        if (active.isConnected) active.setSelectionRange(...fieldSelection);
      } else if (ranges.length && ranges.every(range => range.commonAncestorContainer.isConnected)) {
        selection.removeAllRanges();
        for (const range of ranges) selection.addRange(range);
      }
    } catch {
      // Page handlers can change the DOM during copy. Preserve the original result.
    }
  }
}

export async function writeClipboardText(text) {
  if (navigator.clipboard?.writeText) {
    // A permission denial must reach the caller's error notification.
    await navigator.clipboard.writeText(text);
  } else {
    copyTextFallback(text);
  }
}
