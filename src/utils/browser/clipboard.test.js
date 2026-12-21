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

  it('copies inside a modal even when the source field is in a shadow root', async () => {
    const dialog = document.body.appendChild(document.createElement('dialog'));
    dialog.open = true;
    vi.spyOn(dialog, 'matches').mockImplementation(selector => selector === ':modal');
    const host = dialog.appendChild(document.createElement('div'));
    const field = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('input'));
    field.focus();
    document.execCommand = vi.fn(() => {
      expect(document.activeElement.parentElement).toBe(dialog);
      expect(document.activeElement.value).toBe('translated');
      return true;
    });

    await writeClipboardText('translated');
    expect(host.shadowRoot.activeElement).toBe(field);
    expect(dialog.querySelector('textarea')).toBeNull();
  });

  it('does not copy the previous selection when the temporary field cannot take focus', async () => {
    const focus = vi.spyOn(HTMLTextAreaElement.prototype, 'focus').mockImplementation(() => {});
    document.execCommand = vi.fn().mockReturnValue(true);
    try {
      await expect(writeClipboardText('hello')).rejects.toThrow('Clipboard copy failed');
      expect(document.execCommand).not.toHaveBeenCalled();
      expect(document.querySelector('textarea')).toBeNull();
    } finally {
      focus.mockRestore();
    }
  });

  it('restores focus and selection inside nested shadow roots', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    const inner = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('div'));
    const field = inner.attachShadow({ mode: 'open' }).appendChild(document.createElement('input'));
    field.value = 'original';
    field.focus();
    field.setSelectionRange(1, 5, 'backward');
    document.execCommand = vi.fn(() => {
      field.setSelectionRange(0, 0);
      return true;
    });

    await writeClipboardText('hello');
    expect(inner.shadowRoot.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([1, 5, 'backward']);
  });

  it('leaves a replacement field focused when the original is detached during copy', async () => {
    const field = document.body.appendChild(document.createElement('input'));
    const replacement = document.body.appendChild(document.createElement('input'));
    field.focus();
    const focus = vi.spyOn(field, 'focus');
    document.execCommand = vi.fn(() => {
      field.remove();
      replacement.focus();
      return true;
    });

    await writeClipboardText('hello');
    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(replacement);
    expect(document.querySelector('textarea')).toBeNull();
  });

  it.each([true, false])('keeps the copy result when restoring the selection throws (copied: %s)', async (copied) => {
    const field = document.body.appendChild(document.createElement('input'));
    field.focus();
    vi.spyOn(field, 'setSelectionRange').mockImplementation(() => { throw new Error('selection unavailable'); });
    const blocked = new Error('copy blocked');
    document.execCommand = vi.fn(() => {
      if (!copied) throw blocked;
      return true;
    });

    const result = writeClipboardText('hello');
    if (copied) await expect(result).resolves.toBeUndefined();
    else await expect(result).rejects.toBe(blocked);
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
