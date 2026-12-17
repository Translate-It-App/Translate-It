import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TextFieldHandler } from './TextFieldHandler.js';
import { TextFieldIconManager } from '../managers/TextFieldIconManager.js';

// Mock dependencies
vi.mock('../managers/TextFieldIconManager.js', () => ({
  TextFieldIconManager: {
    getInstance: vi.fn(() => ({
      initialize: vi.fn(),
      processEditableElement: vi.fn(() => Promise.resolve({ id: 'test-icon' })),
      cleanupElement: vi.fn(),
      cancelPendingOperations: vi.fn(),
      cleanup: vi.fn(),
      reregisterIconForUI: vi.fn(),
      forceUpdateAllPositions: vi.fn(),
      activeIcons: new Map()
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

  it('waits for iframe UI readiness before initializing the icon manager', async () => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    let resolveReady;
    const ready = new Promise(resolve => { resolveReady = () => resolve(true); });
    const ensureTextFieldIconUI = vi.fn(() => ready);
    window.translateItContentCore = { ensureTextFieldIconUI };
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    try {
      const activation = handler.activate();
      await vi.waitFor(() => expect(ensureTextFieldIconUI).toHaveBeenCalledOnce());
      expect(handler.textFieldIconManager).toBeNull();
      resolveReady();
      expect(await activation).toBe(true);
      expect(handler.textFieldIconManager).not.toBeNull();
      expect(handler.isActive).toBe(true);
    } finally {
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
      delete window.translateItContentCore;
    }
  });

  it('does not activate or create icon state when iframe UI readiness fails', async () => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    const ensureTextFieldIconUI = vi.fn().mockResolvedValue(false);
    window.translateItContentCore = { ensureTextFieldIconUI };
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    try {
      expect(await handler.activate()).toBe(false);
      expect(handler.isActive).toBe(false);
      expect(handler.textFieldIconManager).toBeNull();
      expect(TextFieldIconManager.getInstance).not.toHaveBeenCalled();
    } finally {
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
      delete window.translateItContentCore;
    }
  });

  it('can retry activation after an earlier readiness failure', async () => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    const ensureTextFieldIconUI = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    window.translateItContentCore = { ensureTextFieldIconUI };
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    try {
      expect(await handler.activate()).toBe(false);
      expect(handler.textFieldIconManager).toBeNull();
      expect(await handler.activate()).toBe(true);
      expect(ensureTextFieldIconUI).toHaveBeenCalledTimes(2);
      expect(handler.textFieldIconManager).not.toBeNull();
    } finally {
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
      delete window.translateItContentCore;
    }
  });

  it('reconciles only the current field if focus changes while iframe readiness is pending', async () => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    let resolveReady;
    const ensureTextFieldIconUI = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { resolveReady = () => resolve(true); }))
      .mockResolvedValue(true);
    window.translateItContentCore = { ensureTextFieldIconUI };
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    const first = document.body.appendChild(document.createElement('textarea'));
    const second = document.body.appendChild(document.createElement('textarea'));
    try {
      first.focus();
      const activation = handler.activate();
      await vi.waitFor(() => expect(ensureTextFieldIconUI).toHaveBeenCalledOnce());
      expect(document.activeElement).toBe(first);
      second.focus();
      expect(document.activeElement).toBe(second);
      resolveReady();
      expect(await activation).toBe(true);
      await vi.advanceTimersByTimeAsync(100);
      expect(handler.textFieldIconManager.processEditableElement).toHaveBeenCalledTimes(1);
      expect(handler.textFieldIconManager.processEditableElement.mock.calls[0][0]).toBe(second);
    } finally {
      first.remove();
      second.remove();
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
      delete window.translateItContentCore;
    }
  });

  it('does not process a field blurred while iframe readiness is pending', async () => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    let resolveReady;
    const ensureTextFieldIconUI = vi.fn(() => new Promise(resolve => { resolveReady = () => resolve(true); }));
    window.translateItContentCore = { ensureTextFieldIconUI };
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    const field = document.body.appendChild(document.createElement('textarea'));
    try {
      field.focus();
      const activation = handler.activate();
      await vi.waitFor(() => expect(ensureTextFieldIconUI).toHaveBeenCalledOnce());
      field.blur();
      resolveReady();
      expect(await activation).toBe(true);
      await vi.advanceTimersByTimeAsync(100);
      expect(handler.textFieldIconManager.processEditableElement).not.toHaveBeenCalled();
    } finally {
      field.remove();
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
      delete window.translateItContentCore;
    }
  });

  it('reconciles the icon against the mount current after processing', async () => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    const mount = {};
    const core = {
      ensureTextFieldIconUI: vi.fn().mockResolvedValue(true),
      getTextFieldIconUIMount: vi.fn().mockResolvedValue(mount)
    };
    window.translateItContentCore = core;
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    const field = document.body.appendChild(document.createElement('textarea'));
    try {
      field.focus();
      await handler.activate();
      handler.textFieldIconManager.processEditableElement.mockImplementation(async () => {
        handler.textFieldIconManager.activeIcons.set(field, { id: 'new-icon' });
        return { id: 'new-icon' };
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(handler.textFieldIconManager.processEditableElement.mock.calls[0][1]).toEqual(expect.any(Function));
      expect(handler.textFieldIconManager.reregisterIconForUI).toHaveBeenCalledOnce();
      expect(handler.textFieldIconManager.reregisterIconForUI).toHaveBeenCalledWith(field, mount);
    } finally {
      field.remove();
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
      delete window.translateItContentCore;
    }
  });

  it.each([null, new Error('processing failed')])('does not restore an icon after failed processing (%s)', async result => {
    const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
    const mount = {};
    window.translateItContentCore = {
      ensureTextFieldIconUI: vi.fn().mockResolvedValue(true),
      getTextFieldIconUIMount: vi.fn().mockResolvedValue(mount)
    };
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    const field = document.body.appendChild(document.createElement('textarea'));
    try {
      field.focus();
      await handler.activate();
      const manager = handler.textFieldIconManager;
      manager.activeIcons.set(field, { id: 'existing-icon' });
      manager.processEditableElement.mockImplementationOnce(() => result instanceof Error
        ? Promise.reject(result) : Promise.resolve(result));
      await vi.advanceTimersByTimeAsync(100);
      expect(manager.reregisterIconForUI).not.toHaveBeenCalled();
    } finally {
      field.remove();
      if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      else delete window.top;
      delete window.translateItContentCore;
    }
  });

  it('should deactivate and cleanup', async () => {
    await handler.activate();
    await handler.deactivate();
    
    expect(handler.isActive).toBe(false);
    expect(handler.textFieldIconManager).toBeNull();
    expect(handler.doubleClickHandler).toBeNull();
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

    it('waits for top-frame Vue readiness before processing an already-focused field', async () => {
      const core = new EventTarget();
      core.vueLoaded = false;
      window.translateItContentCore = core;
      const field = document.body.appendChild(document.createElement('textarea'));
      try {
        field.focus();
        await handler.activate();
        await vi.advanceTimersByTimeAsync(100);
        expect(handler.textFieldIconManager.processEditableElement).not.toHaveBeenCalled();

        core.vueLoaded = true;
        core.dispatchEvent(new Event('vue-loaded'));
        await Promise.resolve();
        expect(handler.textFieldIconManager.processEditableElement).toHaveBeenCalledOnce();
        expect(handler.textFieldIconManager.processEditableElement).toHaveBeenCalledWith(field);
      } finally {
        field.remove();
        delete window.translateItContentCore;
      }
    });

    it.each(['focus', 'eligibility', 'settings'])('does not process stale top-frame focus after %s changes while Vue is loading', async change => {
      const core = new EventTarget();
      core.vueLoaded = false;
      window.translateItContentCore = core;
      let featureRevision = 1;
      if (change === 'settings') mockFeatureManager._getFeatureRevision = () => featureRevision;
      const field = document.body.appendChild(document.createElement('input'));
      field.type = 'text';
      try {
        if (change === 'settings') {
          await handler.deactivate();
          await handler.activate();
        }
        field.focus();
        await vi.advanceTimersByTimeAsync(100);
        if (change === 'focus') {
          const otherField = document.body.appendChild(document.createElement('textarea'));
          otherField.focus();
        } else {
          if (change === 'eligibility') field.type = 'password';
          else featureRevision++;
        }

        core.vueLoaded = true;
        core.dispatchEvent(new Event('vue-loaded'));
        await Promise.resolve();
        expect(handler.textFieldIconManager.processEditableElement).not.toHaveBeenCalled();
      } finally {
        field.remove();
        delete window.translateItContentCore;
      }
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

    it('repositions on shadow-root input without keyboard-driven cleanup', async () => {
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
      await vi.advanceTimersByTimeAsync(150);
      expect(handler.textFieldIconManager.cleanupElement).not.toHaveBeenCalled();
      host.remove();
    });

    it('preserves a contenteditable icon through Enter, clearing, and subsequent typing', async () => {
      const field = document.body.appendChild(document.createElement('div'));
      field.contentEditable = 'true';
      field.tabIndex = 0;
      field.textContent = 'message';
      field.focus();
      await vi.advanceTimersByTimeAsync(100);
      expect(handler.textFieldIconManager.processEditableElement).toHaveBeenCalledTimes(1);
      handler.textFieldIconManager.processEditableElement.mockClear();

      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      field.textContent = '';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(350);
      expect(handler.textFieldIconManager.cleanupElement).not.toHaveBeenCalled();
      field.textContent = 'next';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(200);
      expect(handler.textFieldIconManager.cleanupElement).not.toHaveBeenCalled();
      expect(handler.textFieldIconManager.processEditableElement).not.toHaveBeenCalled();

      field.blur();
      await Promise.resolve();
      expect(handler.textFieldIconManager.cleanupElement).toHaveBeenCalledWith(field);
      field.remove();
    });

    it('keeps an empty focused textarea through repeated Enter without recreating its icon', async () => {
      const field = document.body.appendChild(document.createElement('textarea'));
      field.focus();
      await vi.advanceTimersByTimeAsync(100);
      expect(handler.textFieldIconManager.processEditableElement).toHaveBeenCalledTimes(1);
      handler.textFieldIconManager.processEditableElement.mockClear();

      for (let i = 0; i < 3; i++) {
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      }
      await vi.advanceTimersByTimeAsync(300);
      expect(handler.textFieldIconManager.cleanupElement).not.toHaveBeenCalled();
      expect(handler.textFieldIconManager.processEditableElement).not.toHaveBeenCalled();
      field.remove();
    });

    it('does not process a pending focus operation after the editor is detached', async () => {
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
