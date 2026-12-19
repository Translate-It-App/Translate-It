import browser from 'webextension-polyfill';

export async function handleTextFieldIconSystemTheme(message, sender) {
  if (sender?.id !== browser.runtime.id ||
      !Number.isInteger(sender?.tab?.id) ||
      !Number.isInteger(sender?.frameId)) return { available: false };

  const { type, prefersDark, revision } = message.data || {};
  if (type === 'request' && sender.frameId > 0) {
    try {
      const snapshot = await browser.tabs.sendMessage(sender.tab.id, {
        action: message.action,
        data: { type: 'snapshot-request' },
      }, { frameId: 0 });
      return snapshot?.available === true ? { snapshot } : { available: false };
    } catch {
      return { available: false };
    }
  }

  if (type === 'publish' && sender.frameId === 0 &&
      typeof prefersDark === 'boolean' && Number.isSafeInteger(revision)) {
    try {
      await browser.tabs.sendMessage(sender.tab.id, {
        action: message.action,
        data: { type: 'update', prefersDark, revision },
      });
    } catch {
      // A frame can disappear while a same-tab preference update is being delivered.
    }
  }
  return { available: false };
}
