import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeClipboardText } from './clipboard.js';

describe('writeClipboardText', () => {
  const originalCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');

  beforeEach(() => {
    vi.stubGlobal('navigator', {});
    Object.defineProperty(document, 'execCommand', { configurable: true, writable: true, value: undefined });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalCommand) Object.defineProperty(document, 'execCommand', originalCommand);
    else delete document.execCommand;
    document.body.replaceChildren();
  });

  it('does not retry a denied Clipboard API write through execCommand', async () => {
    const denied = new DOMException('Denied', 'NotAllowedError');
    navigator.clipboard = { writeText: vi.fn().mockRejectedValue(denied) };
    document.execCommand = vi.fn();

    await expect(writeClipboardText('hello')).rejects.toBe(denied);
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  it('fails cleanly if neither copy API is available', async () => {
    await expect(writeClipboardText('hello')).rejects.toThrow('Clipboard copy failed');
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('restores the page selection and removes the temporary field even if copy throws', async () => {
    const text = document.createTextNode('original text');
    document.body.appendChild(text);
    window.getSelection().setBaseAndExtent(text, 0, text, 8);
    document.execCommand = vi.fn(() => { throw new Error('blocked'); });

    await expect(writeClipboardText('hello')).rejects.toThrow('blocked');
    expect(document.execCommand).toHaveBeenCalledTimes(1);
    expect(window.getSelection().toString()).toBe('original');
    expect(document.querySelector('textarea')).toBeNull();
  });
});
