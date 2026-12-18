import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TextFieldHandler } from './TextFieldHandler.js';

// Mock dependencies
vi.mock('../managers/TextFieldIconManager.js', () => ({
  TextFieldIconManager: {
    getInstance: vi.fn(() => ({
      initialize: vi.fn(),
      processEditableElement: vi.fn(),
      cleanupElement: vi.fn(),
      cancelPendingOperations: vi.fn(),
      cleanup: vi.fn(),
      forceUpdateAllPositions: vi.fn(),
      activeIcons: new Set()
    }))
  }
}));

vi.mock('./TextFieldDoubleClickHandler.js', () => ({
  TextFieldDoubleClickHandler: class {
    constructor() { this.isActive = false; }
    activate = vi.fn(() => { this.isActive = true; });
    deactivate = vi.fn(() => { this.isActive = false; });
    getStatus = vi.fn(() => ({}));
  }
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    trace: vi.fn()
  }))
}));

vi.mock('@/shared/error-management/ErrorHandler.js');

vi.mock('@/shared/services/ElementDetectionService.js', () => ({
  default: {
    isUIElement: vi.fn(() => false)
  }
}));

describe('TextFieldHandler', () => {
  let handler;
  let mockFeatureManager;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockFeatureManager = {};
    handler = new TextFieldHandler({ featureManager: mockFeatureManager });
  });

  afterEach(async () => {
    await handler.deactivate();
    vi.useRealTimers();
  });

  it('should activate and initialize sub-handlers', async () => {
    const result = await handler.activate();
    
    expect(result).toBe(true);
    expect(handler.isActive).toBe(true);
    expect(handler.textFieldIconManager).toBeDefined();
    expect(handler.doubleClickHandler).toBeDefined();
    expect(handler.doubleClickHandler.activate).toHaveBeenCalled();
  });

  it('should deactivate and cleanup', async () => {
    await handler.activate();
    await handler.deactivate();
    
    expect(handler.isActive).toBe(false);
    expect(handler.textFieldIconManager).toBeNull();
    expect(handler.doubleClickHandler).toBeNull();
  });

  it('waits for iframe UI before initialization and reconciles the already-focused editor', async () => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    const previousCore = window.translateItContentCore;
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    const field = document.body.appendChild(document.createElement('textarea'));
    field.focus();
    let finishReadiness;
    window.translateItContentCore = {
      ensureTextFieldIconUI: vi.fn(() => new Promise(resolve => { finishReadiness = resolve; })),
    };
    const activating = handler.activate();
    try {
      await Promise.resolve();
      expect(handler.textFieldIconManager).toBeNull();
      finishReadiness(true);
      expect(await activating).toBe(true);
      await vi.advanceTimersByTimeAsync(100);
      expect(handler.textFieldIconManager.processEditableElement).toHaveBeenCalledWith(field);
    } finally {
      field.remove();
      if (previousCore === undefined) delete window.translateItContentCore;
      else window.translateItContentCore = previousCore;
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
    }
  });

  it('fails closed on missing or failed iframe readiness and permits retry', async () => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    const previousCore = window.translateItContentCore;
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    try {
      expect(await handler.activate()).toBe(false);
      expect(handler.textFieldIconManager).toBeNull();
      window.translateItContentCore = { ensureTextFieldIconUI: vi.fn().mockResolvedValue(false) };
      expect(await handler.activate()).toBe(false);
      expect(handler.textFieldIconManager).toBeNull();
      window.translateItContentCore.ensureTextFieldIconUI.mockResolvedValue(true);
      expect(await handler.activate()).toBe(true);
    } finally {
      if (previousCore === undefined) delete window.translateItContentCore;
      else window.translateItContentCore = previousCore;
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
    }
  });

  describe('Event Handling', () => {
    beforeEach(async () => {
      await handler.activate();
    });

    it('should process element on focusin', async () => {
      const el = document.createElement('textarea');
      document.body.appendChild(el);
      el.focus();

      await vi.advanceTimersByTimeAsync(100);

      expect(handler.textFieldIconManager.processEditableElement).toHaveBeenCalledWith(el);
      
      document.body.removeChild(el);
    });

    it.each([1, 2])('processes native focus from shadow depth %i', async (depth) => {
      const host = document.body.appendChild(document.createElement('div'));
      let container = host;
      for (let i = 1; i < depth; i++) {
        const root = container.attachShadow({ mode: 'open' });
        const nestedHost = document.createElement('section');
        root.append(nestedHost);
        container = nestedHost;
      }
      const root = container.attachShadow({ mode: 'open' });
      const field = root.appendChild(document.createElement('textarea'));
      field.focus();

      expect(document.activeElement).not.toBe(field);
      expect(handler.isEditableElement(field)).toBe(true);
      await vi.advanceTimersByTimeAsync(100);

      expect(handler.textFieldIconManager.processEditableElement).toHaveBeenCalledTimes(1);
      expect(handler.textFieldIconManager.processEditableElement).toHaveBeenCalledWith(field);
      host.remove();
    });

    it('reconciles a field already focused during cold activation', async () => {
      await handler.deactivate();
      const host = document.body.appendChild(document.createElement('div'));
      const root = host.attachShadow({ mode: 'open' });
      const field = root.appendChild(document.createElement('textarea'));
      field.focus();

      await handler.activate();
      await vi.advanceTimersByTimeAsync(100);

      expect(handler.textFieldIconManager.processEditableElement).toHaveBeenCalledWith(field);
      host.remove();
    });

    it('handles same-root focus transitions exactly once and cleans up the prior field', async () => {
      const host = document.body.appendChild(document.createElement('div'));
      const root = host.attachShadow({ mode: 'open' });
      const first = root.appendChild(document.createElement('textarea'));
      const second = root.appendChild(document.createElement('input'));
      second.type = 'search';
      first.focus();
      await vi.advanceTimersByTimeAsync(100);
      handler.textFieldIconManager.processEditableElement.mockClear();

      second.focus();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(100);

      expect(handler.textFieldIconManager.processEditableElement).toHaveBeenCalledTimes(1);
      expect(handler.textFieldIconManager.processEditableElement).toHaveBeenCalledWith(second);
      expect(handler.textFieldIconManager.cleanupElement).toHaveBeenCalledWith(first);
      host.remove();
    });

    it('does not process a stale pending focus after focus moves to another field', async () => {
      const first = document.body.appendChild(document.createElement('textarea'));
      const second = document.body.appendChild(document.createElement('textarea'));
      first.focus();
      second.focus();

      await vi.advanceTimersByTimeAsync(100);

      expect(handler.textFieldIconManager.processEditableElement).toHaveBeenCalledTimes(1);
      expect(handler.textFieldIconManager.processEditableElement.mock.calls[0][0]).toBe(second);
      expect(handler.textFieldIconManager.processEditableElement.mock.calls.some(([field]) => field === first)).toBe(false);
      first.remove();
      second.remove();
    });

    it('does not process extension-owned shadow UI', async () => {
      const host = document.createElement('div');
      host.id = 'translate-it-host-main';
      document.body.append(host);
      const root = host.attachShadow({ mode: 'open' });
      const field = root.appendChild(document.createElement('textarea'));
      field.focus();
      await vi.advanceTimersByTimeAsync(150);

      expect(handler.textFieldIconManager.processEditableElement).not.toHaveBeenCalled();
      host.remove();
    });

    it('repositions on shadow-root input without removing the icon after Enter', async () => {
      const host = document.body.appendChild(document.createElement('div'));
      const root = host.attachShadow({ mode: 'open' });
      const field = root.appendChild(document.createElement('textarea'));
      field.value = 'hello';
      field.focus();
      await vi.advanceTimersByTimeAsync(100);

      field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      await vi.advanceTimersByTimeAsync(200);
      expect(handler.textFieldIconManager.forceUpdateAllPositions).toHaveBeenCalledTimes(1);

      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
      field.value = '';
      field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      await vi.advanceTimersByTimeAsync(200);
      expect(handler.textFieldIconManager.cleanupElement).not.toHaveBeenCalledWith(field);
      expect(handler.textFieldIconManager.forceUpdateAllPositions).toHaveBeenCalledTimes(2);
      host.remove();
    });

    it('keeps a focused contenteditable icon through Enter, clearing, and subsequent typing', async () => {
      const field = document.body.appendChild(document.createElement('div'));
      field.setAttribute('contenteditable', 'true');
      field.textContent = 'hello';
      field.focus();
      await vi.advanceTimersByTimeAsync(100);
      expect(handler.textFieldIconManager.processEditableElement).toHaveBeenCalledWith(field);

      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      field.textContent = '';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(200);
      field.textContent = 'typed again';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(200);

      expect(handler.textFieldIconManager.cleanupElement).not.toHaveBeenCalledWith(field);
      expect(handler.textFieldIconManager.forceUpdateAllPositions).toHaveBeenCalledTimes(2);
      field.remove();
    });

    it('does not process a field detached before its pending focus operation', async () => {
      const field = document.body.appendChild(document.createElement('textarea'));
      field.focus();
      field.remove();

      await vi.advanceTimersByTimeAsync(100);

      expect(handler.textFieldIconManager.processEditableElement).not.toHaveBeenCalled();
    });

    it('debounces input position updates into one trailing update', async () => {
      const field = document.body.appendChild(document.createElement('textarea'));
      field.focus();
      await vi.advanceTimersByTimeAsync(100);
      handler.textFieldIconManager.forceUpdateAllPositions.mockClear();

      field.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(100);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(199);
      expect(handler.textFieldIconManager.forceUpdateAllPositions).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(handler.textFieldIconManager.forceUpdateAllPositions).toHaveBeenCalledTimes(1);
      field.remove();
    });

    it('prunes detached shadow roots and disconnects its observer when none remain', async () => {
      const host = document.body.appendChild(document.createElement('div'));
      const root = host.attachShadow({ mode: 'open' });
      const field = root.appendChild(document.createElement('textarea'));
      field.focus();
      expect(handler.shadowRootListeners.has(root)).toBe(true);

      host.remove();
      await Promise.resolve();
      await Promise.resolve();

      expect(handler.shadowRootListeners.has(root)).toBe(false);
      expect(handler.shadowRootObserver).toBeNull();
      const update = handler.textFieldIconManager.forceUpdateAllPositions;
      field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      await vi.advanceTimersByTimeAsync(200);
      expect(update).not.toHaveBeenCalled();
    });

    it('prunes a removed nested root host while its outer shadow root remains connected', async () => {
      const outerHost = document.body.appendChild(document.createElement('div'));
      const outerRoot = outerHost.attachShadow({ mode: 'open' });
      const innerHost = outerRoot.appendChild(document.createElement('section'));
      const innerRoot = innerHost.attachShadow({ mode: 'open' });
      const field = innerRoot.appendChild(document.createElement('textarea'));
      field.focus();
      expect(handler.shadowRootListeners.has(outerRoot)).toBe(true);
      expect(handler.shadowRootListeners.has(innerRoot)).toBe(true);
      const removeInnerListener = vi.spyOn(innerRoot, 'removeEventListener');

      innerHost.remove();
      await Promise.resolve();
      await Promise.resolve();

      expect(outerHost.isConnected).toBe(true);
      expect(handler.shadowRootListeners.has(outerRoot)).toBe(true);
      expect(handler.shadowRootListeners.has(innerRoot)).toBe(false);
      expect(removeInnerListener).toHaveBeenCalledWith('focusin', handler.focusHandler, true);

      outerHost.remove();
      await Promise.resolve();
      await Promise.resolve();
      expect(handler.shadowRootListeners.size).toBe(0);
      expect(handler.shadowRootObserver).toBeNull();
    });

    it('removes document and discovered-root capture listeners on deactivate', async () => {
      const host = document.body.appendChild(document.createElement('div'));
      const root = host.attachShadow({ mode: 'open' });
      const field = root.appendChild(document.createElement('textarea'));
      field.focus();
      const removeRoot = vi.spyOn(root, 'removeEventListener');
      const removeDocument = vi.spyOn(document, 'removeEventListener');
      const observer = handler.shadowRootObserver;
      const disconnect = vi.spyOn(observer, 'disconnect');

      await handler.deactivate();

      expect(removeRoot).toHaveBeenCalledWith('focusin', handler.focusHandler, true);
      expect(removeDocument).toHaveBeenCalledWith('focusin', handler.focusHandler, true);
      expect(disconnect).toHaveBeenCalled();
      expect(handler.shadowRootObserver).toBeNull();
      expect(handler.textFieldIconManager).toBeNull();
      host.remove();
    });

    it('should cleanup element on focusout', async () => {
      const el = document.createElement('textarea');
      document.body.appendChild(el);
      el.focus();
      el.blur();

      // Advance microtasks and timers
      await Promise.resolve();

      expect(handler.textFieldIconManager.cleanupElement).toHaveBeenCalledWith(el);
      
      document.body.removeChild(el);
    });

    it('should force update positions on window resize', () => {
      window.dispatchEvent(new Event('resize'));
      expect(handler.textFieldIconManager.forceUpdateAllPositions).toHaveBeenCalled();
    });
  });

  describe('isEditableElement', () => {
    it('should identify textarea as editable', () => {
      const el = document.createElement('textarea');
      expect(handler.isEditableElement(el)).toBe(true);
    });

    it('should identify text input as editable', () => {
      const el = document.createElement('input');
      el.type = 'text';
      expect(handler.isEditableElement(el)).toBe(true);
    });

    it('should identify contenteditable as editable', () => {
      const el = document.createElement('div');
      el.contentEditable = 'true';
      expect(handler.isEditableElement(el)).toBe(true);
    });

    it('should identify non-text input as not editable', () => {
      const el = document.createElement('input');
      el.type = 'checkbox';
      expect(handler.isEditableElement(el)).toBe(false);
    });

    it.each(['password', 'email', 'number', 'checkbox'])('rejects input type %s for icon interaction', (type) => {
      const el = document.createElement('input');
      el.type = type;
      expect(handler.isEditableElement(el)).toBe(false);
    });

    it('accepts plaintext-only editable content', () => {
      const el = document.createElement('div');
      el.setAttribute('contenteditable', 'plaintext-only');
      expect(handler.isEditableElement(el)).toBe(true);
    });
  });
});
