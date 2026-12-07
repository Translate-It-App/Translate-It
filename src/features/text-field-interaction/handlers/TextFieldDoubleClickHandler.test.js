import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// 1. Mock dependencies FIRST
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

vi.mock('../utils/IframePositionCalculator.js', () => ({
  default: class {
    constructor() {}
    setupMouseTracking = vi.fn();
    cleanup = vi.fn();
    handleIframePositionRequest = vi.fn();
    handlePositionCalculationResponse = vi.fn();
  }
}));

vi.mock('@/core/PageEventBus.js', () => ({
  pageEventBus: {
    emit: vi.fn(),
    on: vi.fn(),
    off: vi.fn()
  },
  SELECTION_EVENTS: {
    GLOBAL_SELECTION_CHANGE: 'global-selection-change',
    GLOBAL_SELECTION_CLEAR: 'global-selection-clear'
  }
}));

vi.mock('@/shared/config/config.js', () => ({
  SelectionTranslationMode: { ON_CLICK: 'onclick' },
  getActiveSelectionIconOnTextfieldsAsync: vi.fn(() => Promise.resolve(true)),
  getExtensionEnabledAsync: vi.fn(() => Promise.resolve(true)),
  getTranslateOnTextSelectionAsync: vi.fn(() => Promise.resolve(true))
}));

vi.mock('@/shared/managers/SettingsManager.js', () => ({
  settingsManager: {
    get: vi.fn(() => 'onclick')
  }
}));

// Mock ResourceTracker to avoid complex MemoryManager dependencies
vi.mock('@/core/memory/ResourceTracker.js', () => ({
  default: class ResourceTracker {
    constructor(id) {
      this.id = id;
      this.listeners = [];
      this.resources = new Set();
    }
    addEventListener(target, event, handler, options) {
      this.listeners.push({ target, event, handler, options });
      target.addEventListener(event, handler, options);
    }
    removeEventListener(target, event, handler, options) {
      target.removeEventListener(event, handler, options);
    }
    trackResource(id, cleanup) {
      this.resources.add({ id, cleanup });
    }
    cleanup() {
      this.listeners.forEach(({ target, event, handler, options }) => {
        target.removeEventListener(event, handler, options);
      });
      this.listeners = [];
      this.resources.forEach(r => r.cleanup());
      this.resources.clear();
    }
  }
}));

// 2. Import after mocks
import { TextFieldDoubleClickHandler } from './TextFieldDoubleClickHandler.js';
import { pageEventBus } from '@/core/PageEventBus.js';
import { getActiveSelectionIconOnTextfieldsAsync } from '@/shared/config/config.js';
import { UI_HOST_IDS } from '@/shared/constants/ui.js';
import { ErrorHandler } from '@/shared/error-management/ErrorHandler.js';
import { findTextField, isTextFieldIconEligible } from '@/utils/dom/textFieldSelection.js';

describe('TextFieldDoubleClickHandler', () => {
  let handler;
  let mockFeatureManager;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockFeatureManager = {};
    handler = new TextFieldDoubleClickHandler({ featureManager: mockFeatureManager });
    
    // Mock getSelection
    vi.stubGlobal('getSelection', vi.fn(() => ({
      toString: () => 'selected text'
    })));
    
    // Mock scrollX/Y
    vi.stubGlobal('scrollX', 0);
    vi.stubGlobal('scrollY', 0);
  });

  afterEach(() => {
    handler.deactivate();
    vi.useRealTimers();
  });

  it('should activate and setup listeners', async () => {
    const addSpy = vi.spyOn(document, 'addEventListener');
    await handler.activate();
    
    expect(handler.isActive).toBe(true);
    expect(addSpy).toHaveBeenCalledWith('dblclick', expect.any(Function), expect.any(Object));
    expect(handler.positionCalculator.setupMouseTracking).toHaveBeenCalled();
  });

  it('should deactivate and cleanup', async () => {
    await handler.activate();
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    
    await handler.deactivate();
    
    expect(handler.isActive).toBe(false);
    expect(removeSpy).toHaveBeenCalledWith('dblclick', expect.any(Function), expect.any(Object));
    expect(handler.positionCalculator.cleanup).toHaveBeenCalled();
  });

  it('removes interaction capture listeners over repeated activation cycles', async () => {
    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    await handler.activate();
    await handler.deactivate();
    await handler.activate();
    await handler.deactivate();

    for (const event of ['pointerdown', 'focusin']) {
      expect(addSpy.mock.calls.filter(([name]) => name === event)).toHaveLength(2);
      expect(removeSpy.mock.calls.filter(([name, , options]) => name === event && options?.capture)).toHaveLength(4);
    }
  });

  it('removes interaction capture listeners when activation fails after registering them', async () => {
    vi.spyOn(ErrorHandler, 'getInstance').mockReturnValue({ handle: vi.fn() });
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    handler.positionCalculator.setupMouseTracking.mockImplementation(() => {
      throw new Error('setup failed');
    });

    await expect(handler.activate()).resolves.toBe(false);
    expect(removeSpy).toHaveBeenCalledWith('pointerdown', handler.handleInteractionStart, { capture: true });
    expect(removeSpy).toHaveBeenCalledWith('focusin', handler.handleInteractionStart, { capture: true });
  });

  describe('isTextField', () => {
    it('should identify textarea as text field', () => {
      const el = document.createElement('textarea');
      expect(handler.isTextField(el)).toBe(true);
    });

    it('should identify contenteditable as text field', () => {
      const el = document.createElement('div');
      el.contentEditable = 'true';
      expect(handler.isTextField(el)).toBe(true);
    });

    it('should identify child of contenteditable as text field', () => {
      const parent = document.createElement('div');
      parent.contentEditable = 'true';
      const child = document.createElement('span');
      parent.appendChild(child);
      expect(handler.isTextField(child)).toBe(true);
    });

    it.each(['text', 'search', 'email', 'password', 'url', 'tel', 'number', 'date'])(
      'keeps input[type="%s"] recognized while applying the icon allowlist', (type) => {
        const field = document.createElement('input');
        field.type = type;
        expect(handler.isTextField(field)).toBe(true);
        expect(isTextFieldIconEligible(field)).toBe(['text', 'search'].includes(type));
      });

    it.each(['light DOM', 'nested open Shadow DOM'])('applies icon eligibility in %s', (scope) => {
      const host = document.body.appendChild(document.createElement('div'));
      let root = host;
      if (scope === 'nested open Shadow DOM') {
        root = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('div'))
          .attachShadow({ mode: 'open' });
      }
      const fields = ['text', 'search', 'email', 'password', 'url', 'tel', 'number', 'date'].map((type) => {
        const input = document.createElement('input');
        input.type = type;
        root.append(input);
        return input;
      });
      const textarea = root.appendChild(document.createElement('textarea'));
      const plaintext = root.appendChild(document.createElement('div'));
      plaintext.setAttribute('contenteditable', 'plaintext-only');

      try {
        expect(fields.every((field) => handler.isTextField(field))).toBe(true);
        expect(fields.map(isTextFieldIconEligible)).toEqual([
          true, true, false, false, false, false, false, false,
        ]);
        expect(isTextFieldIconEligible(textarea)).toBe(true);
        expect(isTextFieldIconEligible(plaintext)).toBe(true);
      } finally {
        host.remove();
      }
    });

    it.each(['light DOM', 'nested open Shadow DOM'])(
      'rejects a checkbox nested in contenteditable in %s while recognizing its ancestor', (scope) => {
        const host = document.body.appendChild(document.createElement('div'));
        let root = host;
        if (scope === 'nested open Shadow DOM') {
          root = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('div'))
            .attachShadow({ mode: 'open' });
        }
        const editor = root.appendChild(document.createElement('div'));
        editor.setAttribute('contenteditable', 'true');
        const input = editor.appendChild(document.createElement('input'));
        input.type = 'checkbox';

        try {
          expect(findTextField(input)).toBe(editor);
          expect(handler.isTextField(input)).toBe(true);
          expect(isTextFieldIconEligible(input)).toBe(false);
        } finally {
          host.remove();
        }
      });
  });

  describe('Double Click Processing', () => {
    beforeEach(async () => {
      await handler.activate();
    });

    it('does not extract during typing grace when the field became sensitive', () => {
      const field = document.createElement('input');
      field.type = 'text';
      field.setAttribute('autocomplete', 'cc-number');
      document.body.append(field);
      handler.pendingDoubleClickOwner = {};
      handler.doubleClickProcessing = true;
      handler.typingDetection.isActive = true;
      const toString = vi.fn(() => 'private value');
      vi.stubGlobal('getSelection', vi.fn(() => ({ toString })));

      handler.handleTextInputStart({ target: field, key: 'x' });

      expect(toString).not.toHaveBeenCalled();
      expect(handler.pendingDoubleClickOwner).toBeNull();
      expect(handler.doubleClickProcessing).toBe(false);
      expect(handler.typingDetection.isActive).toBe(false);
      expect(pageEventBus.emit).not.toHaveBeenCalled();
      field.remove();
    });

    it('revalidates after async selected-text capture before publication', async () => {
      const field = document.createElement('textarea');
      field.value = 'private value';
      document.body.append(field);
      field.focus();
      const owner = { selection: null };
      handler.pendingDoubleClickOwner = owner;
      handler.getSelectedTextFromField = vi.fn(async () => {
        field.setAttribute('autocomplete', 'one-time-code');
        return 'private value';
      });
      handler.calculateTextFieldPosition = vi.fn(() => ({ x: 1, y: 2 }));

      await handler.processTextFieldDoubleClick(
        field, field, { clientX: 1, clientY: 1 }, true, owner,
      );

      expect(pageEventBus.emit).not.toHaveBeenCalled();
      field.remove();
    });

    it('blocks field event and iframe publication when the source field is sensitive', async () => {
      const field = document.createElement('textarea');
      field.setAttribute('autocomplete', 'cc-number');
      const postMessage = vi.spyOn(window, 'postMessage');

      await handler.showTranslationUI('private value', { x: 1, y: 2 }, field);
      handler.requestWindowCreationInMainFrame('private value', { x: 1, y: 2 }, field);

      expect(pageEventBus.emit).not.toHaveBeenCalled();
      expect(postMessage).not.toHaveBeenCalled();
    });

    it('keeps the original field in the published action after focus moves', async () => {
      const field = document.createElement('textarea');
      document.body.append(field);
      try {
        field.focus();
        await handler.showTranslationUI('private value', { x: 1, y: 2 }, field);
        const { options } = pageEventBus.emit.mock.calls[0][1];
        expect(options.canSubmitSelection()).toBe(true);

        field.blur();
        field.setAttribute('autocomplete', 'cc-number');
        expect(options.canSubmitSelection()).toBe(false);
      } finally {
        field.remove();
      }
    });

    it.each([
      ['enabled', true, false],
      ['disabled', false, false],
      ['field removed during delay', true, true],
    ])('handles a composed double-click with %s', async (_label, enabled, removeDuringDelay) => {
      getActiveSelectionIconOnTextfieldsAsync.mockResolvedValueOnce(enabled);
      const host = document.body.appendChild(document.createElement('div'));
      const innerHost = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('div'));
      const field = innerHost.attachShadow({ mode: 'open' }).appendChild(document.createElement('textarea'));
      field.value = 'field selection';
      field.focus();
      field.setSelectionRange(0, 5);
      const event = new MouseEvent('dblclick', { bubbles: true, composed: true, clientX: 100, clientY: 200 });

      try {
        field.dispatchEvent(event);
        expect(event.composedPath()).toEqual([]);
        if (removeDuringDelay) {
          await vi.advanceTimersByTimeAsync(100);
          field.remove();
        }
        await vi.advanceTimersByTimeAsync(200);

        expect(getActiveSelectionIconOnTextfieldsAsync).toHaveBeenCalledOnce();
        if (enabled && !removeDuringDelay) {
          expect(pageEventBus.emit).toHaveBeenCalledExactlyOnceWith('global-selection-change', expect.objectContaining({
            text: 'field',
            position: expect.objectContaining({ x: 84, y: 210 }),
            options: expect.objectContaining({ isTextField: true }),
          }));
        } else {
          expect(pageEventBus.emit).not.toHaveBeenCalled();
        }
      } finally {
        host.remove();
      }
    });

    it.each(['extension editor', 'password input', 'email input'])('ignores double-clicks on a shadow %s', async (kind) => {
      const host = document.createElement('div');
      if (kind === 'extension editor') host.id = UI_HOST_IDS.MAIN;
      document.body.append(host);
      const field = document.createElement(kind === 'extension editor' ? 'textarea' : 'input');
      if (kind === 'password input') field.type = 'password';
      if (kind === 'email input') field.type = 'email';
      host.attachShadow({ mode: 'open' }).append(field);
      field.value = 'source draft';
      if (kind !== 'email input') field.setSelectionRange(0, 6);
      try {
        field.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true, clientX: 100, clientY: 200 }));
        await vi.advanceTimersByTimeAsync(200);

        expect(pageEventBus.emit).not.toHaveBeenCalled();
      } finally {
        host.remove();
      }
    });

    it('continues recognizing email inputs as text fields without enabling their icon', async () => {
      const field = document.body.appendChild(document.createElement('input'));
      field.type = 'email';
      field.value = 'person@example.com';
      field.focus();
      const event = new MouseEvent('dblclick', { bubbles: true, clientX: 100, clientY: 200 });
      Object.defineProperty(event, 'target', { value: field });

      try {
        expect(handler.isTextField(field)).toBe(true);
        await handler.handleDoubleClick(event);
        await vi.advanceTimersByTimeAsync(200);
        expect(getActiveSelectionIconOnTextfieldsAsync).not.toHaveBeenCalled();
        expect(pageEventBus.emit).not.toHaveBeenCalled();
      } finally {
        field.remove();
      }
    });

    it.each(['email', 'password', 'url', 'tel', 'number', 'date'])(
      'does not request icon settings or emit translation for input[type="%s"]', async (type) => {
        const field = document.body.appendChild(document.createElement('input'));
        field.type = type;
        field.focus();
        const event = new MouseEvent('dblclick', { bubbles: true });
        Object.defineProperty(event, 'target', { value: field });

        try {
          expect(handler.isTextField(field)).toBe(true);
          await handler.handleDoubleClick(event);
          expect(getActiveSelectionIconOnTextfieldsAsync).not.toHaveBeenCalled();
          expect(pageEventBus.emit).not.toHaveBeenCalled();
        } finally {
          field.remove();
        }
      });

    it('should process double click on textarea', async () => {
      const el = document.body.appendChild(document.createElement('textarea'));
      el.value = 'hello world';
      el.focus();
      el.setSelectionRange(0, 5);

      const event = new MouseEvent('dblclick', { bubbles: true, clientX: 100, clientY: 200 });
      Object.defineProperty(event, 'target', { value: el });
      
      try {
        await handler.handleDoubleClick(event);
        await vi.advanceTimersByTimeAsync(200);

        expect(pageEventBus.emit).toHaveBeenCalledWith('global-selection-change', expect.objectContaining({
          text: 'hello',
          position: expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }),
          options: expect.objectContaining({ ctrlPressed: true, isTextField: true })
        }));
      } finally {
        el.remove();
      }
    });

    it('should ignore double click if typing is active', async () => {
      window.translateItTextFieldTypingActive = true;
      const el = document.body.appendChild(document.createElement('textarea'));
      const event = new MouseEvent('dblclick', { bubbles: true });
      Object.defineProperty(event, 'target', { value: el });

      try {
        await handler.handleDoubleClick(event);
        await vi.advanceTimersByTimeAsync(200);
        expect(pageEventBus.emit).not.toHaveBeenCalled();
      } finally {
        el.remove();
        window.translateItTextFieldTypingActive = false;
      }
    });

    it('does not show a delayed icon after focus moves to another field', async () => {
      const field = document.body.appendChild(document.createElement('textarea'));
      const otherField = document.body.appendChild(document.createElement('textarea'));
      field.value = 'hello';
      field.focus();
      field.setSelectionRange(0, 5);
      const event = new MouseEvent('dblclick', { bubbles: true, clientX: 100, clientY: 200 });
      Object.defineProperty(event, 'target', { value: field });

      try {
        await handler.handleDoubleClick(event);
        otherField.focus();
        await vi.advanceTimersByTimeAsync(200);

        expect(pageEventBus.emit).not.toHaveBeenCalled();
      } finally {
        field.remove();
        otherField.remove();
      }
    });

    it.each(['light DOM', 'the same shadow root'])('does not reuse input offsets after page text selection in %s', async (scope) => {
      const host = document.body.appendChild(document.createElement('div'));
      const root = scope === 'light DOM' ? host : host.attachShadow({ mode: 'open' });
      const field = root.appendChild(document.createElement('textarea'));
      const pageText = root.appendChild(document.createElement('p'));
      pageText.textContent = 'ordinary page text';
      field.value = 'hello';
      field.focus();
      field.setSelectionRange(0, 5);
      const event = new MouseEvent('dblclick', { bubbles: true, clientX: 100, clientY: 200 });
      Object.defineProperty(event, 'target', { value: field });

      try {
        await handler.handleDoubleClick(event);
        const range = document.createRange();
        range.selectNodeContents(pageText);
        vi.stubGlobal('getSelection', () => ({
          isCollapsed: false,
          rangeCount: 1,
          getRangeAt: () => range,
          toString: () => 'ordinary page text'
        }));
        await vi.advanceTimersByTimeAsync(200);

        expect(pageEventBus.emit).not.toHaveBeenCalled();
      } finally {
        host.remove();
      }
    });

    it('allows native selection text when its range belongs to the focused field', async () => {
      const field = document.body.appendChild(document.createElement('textarea'));
      field.value = 'hello';
      field.focus();
      field.setSelectionRange(0, 5);
      const range = document.createRange();
      range.setStart(field, 0);
      range.setEnd(field, 0);
      vi.stubGlobal('getSelection', () => ({
        isCollapsed: false,
        rangeCount: 1,
        getRangeAt: () => range,
        toString: () => 'hello'
      }));
      const event = new MouseEvent('dblclick', { bubbles: true, clientX: 100, clientY: 200 });
      Object.defineProperty(event, 'target', { value: field });

      try {
        await handler.handleDoubleClick(event);
        await vi.advanceTimersByTimeAsync(200);

        expect(pageEventBus.emit).toHaveBeenCalledWith('global-selection-change', expect.objectContaining({
          text: 'hello',
          options: expect.objectContaining({ isTextField: true })
        }));
      } finally {
        field.remove();
      }
    });

    it('accepts composed ranges despite retargeted endpoints and rejects unrelated siblings', () => {
      const host = document.body.appendChild(document.createElement('div'));
      const root = host.attachShadow({ mode: 'open' });
      const field = root.appendChild(document.createElement('div'));
      field.contentEditable = 'true';
      const fieldText = field.appendChild(document.createTextNode('editable text'));
      const sibling = root.appendChild(document.createElement('p'));
      const siblingText = sibling.appendChild(document.createTextNode('page text'));
      const range = document.createRange();
      range.selectNodeContents(fieldText);
      const selection = {
        anchorNode: host, focusNode: host, isCollapsed: false, rangeCount: 1,
        getRangeAt: () => ({ startContainer: host, endContainer: host }), toString: () => 'editable',
        getComposedRanges: vi.fn(() => [{ startContainer: fieldText, endContainer: fieldText }]),
      };

      try {
        expect(handler.isSelectionOwnedByField(selection, field)).toBe(true);
        expect(selection.getComposedRanges).toHaveBeenCalledWith({ shadowRoots: [root] });
        selection.getComposedRanges.mockReturnValue([
          { startContainer: fieldText, endContainer: fieldText },
          { startContainer: siblingText, endContainer: siblingText },
        ]);
        expect(handler.isSelectionOwnedByField(selection, field)).toBe(false);
      } finally {
        host.remove();
      }
    });

    it('accepts native-field ownership without a range or getComposedRanges', () => {
      const field = document.createElement('input');
      field.type = 'text';
      const selection = { rangeCount: 0, toString: () => 'native selection' };

      expect(handler.isSelectionOwnedByField(selection, field)).toBe(true);
    });

    it('uses visible editable endpoints when composed ranges are unavailable', () => {
      const host = document.body.appendChild(document.createElement('div'));
      const root = host.attachShadow({ mode: 'open' });
      const field = root.appendChild(document.createElement('div'));
      field.contentEditable = 'true';
      const fieldText = field.appendChild(document.createTextNode('editable text'));
      const sibling = root.appendChild(document.createElement('p'));
      const siblingText = sibling.appendChild(document.createTextNode('page text'));
      const range = document.createRange();
      range.selectNodeContents(fieldText);
      const selection = {
        isCollapsed: false, rangeCount: 1, getRangeAt: () => range, toString: () => 'editable',
      };

      try {
        expect(handler.isSelectionOwnedByField(selection, field)).toBe(true);
        range.selectNodeContents(siblingText);
        expect(handler.isSelectionOwnedByField(selection, field)).toBe(false);
      } finally {
        host.remove();
      }
    });

    it('does not translate changed input offsets under the original double-click', async () => {
      const field = document.body.appendChild(document.createElement('textarea'));
      field.value = 'hello world';
      field.focus();
      field.setSelectionRange(0, 5);
      const event = new MouseEvent('dblclick', { bubbles: true, clientX: 100, clientY: 200 });
      Object.defineProperty(event, 'target', { value: field });

      try {
        await handler.handleDoubleClick(event);
        field.setSelectionRange(6, 11);
        await vi.advanceTimersByTimeAsync(200);

        expect(pageEventBus.emit).not.toHaveBeenCalled();
      } finally {
        field.remove();
      }
    });

    it('does not translate when an eligible input becomes ineligible while pending', async () => {
      const field = document.body.appendChild(document.createElement('input'));
      field.type = 'text';
      field.value = 'hello world';
      field.focus();
      field.setSelectionRange(0, 5);
      const event = new MouseEvent('dblclick', { bubbles: true, clientX: 100, clientY: 200 });
      Object.defineProperty(event, 'target', { value: field });

      try {
        await handler.handleDoubleClick(event);
        field.type = 'password';
        await vi.advanceTimersByTimeAsync(200);

        expect(pageEventBus.emit).not.toHaveBeenCalled();
      } finally {
        field.remove();
      }
    });

    it.each(['settings check', 'selection delay'])('invalidates a null-snapshot double-click during the %s', async (phase) => {
      const field = document.body.appendChild(document.createElement('textarea'));
      field.value = 'hello';
      field.focus();
      field.setSelectionRange(0, 0);
      const event = new MouseEvent('dblclick', { bubbles: true, clientX: 100, clientY: 200 });
      Object.defineProperty(event, 'target', { value: field });

      try {
        const pending = handler.handleDoubleClick(event);
        if (phase === 'selection delay') await pending;
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
        // Simulate the native selection change after keydown.
        field.setSelectionRange(0, 1);
        await pending;
        await vi.advanceTimersByTimeAsync(200);

        expect(pageEventBus.emit).not.toHaveBeenCalled();
      } finally {
        field.remove();
      }
    });

    it.each(['light DOM', 'Shadow DOM'])('allows a clicked nested editable with its outer host focused in %s', async (scope) => {
      const host = document.body.appendChild(document.createElement('div'));
      const root = scope === 'light DOM' ? host : host.attachShadow({ mode: 'open' });
      const outer = root.appendChild(document.createElement('div'));
      outer.contentEditable = 'true';
      outer.tabIndex = 0;
      const inner = outer.appendChild(document.createElement('div'));
      inner.contentEditable = 'true';
      const text = inner.appendChild(document.createTextNode('nested selection'));
      outer.focus();
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 7);
      vi.stubGlobal('getSelection', () => ({
        anchorNode: text,
        anchorOffset: 0,
        focusNode: text,
        focusOffset: 7,
        isCollapsed: false,
        rangeCount: 1,
        getRangeAt: () => range,
        toString: () => 'nested'
      }));
      const event = new MouseEvent('dblclick', { bubbles: true, composed: true, clientX: 100, clientY: 200 });

      try {
        inner.dispatchEvent(event);
        await vi.advanceTimersByTimeAsync(200);

        expect(outer.getRootNode().activeElement).toBe(outer);
        expect(pageEventBus.emit).toHaveBeenCalledWith('global-selection-change', expect.objectContaining({
          text: 'nested',
          options: expect.objectContaining({ isTextField: true })
        }));
      } finally {
        host.remove();
      }
    });

    it('does not fall back to document selection when native input offsets are collapsed', async () => {
      const field = document.createElement('textarea');
      field.value = 'draft';
      field.setSelectionRange(0, 0);

      await expect(handler.getSelectedTextFromField(field)).resolves.toBeNull();
    });

    it('does not let a pending settings check supersede a newer interaction', async () => {
      let resolveSetting;
      getActiveSelectionIconOnTextfieldsAsync.mockImplementationOnce(() =>
        new Promise(resolve => { resolveSetting = resolve; }));
      const field = document.body.appendChild(document.createElement('textarea'));
      const pageText = document.body.appendChild(document.createElement('p'));
      field.value = 'hello';
      field.focus();
      field.setSelectionRange(0, 5);
      const event = new MouseEvent('dblclick', { bubbles: true, clientX: 100, clientY: 200 });
      Object.defineProperty(event, 'target', { value: field });

      try {
        const pending = handler.handleDoubleClick(event);
        pageText.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
        resolveSetting(true);
        await pending;
        await vi.advanceTimersByTimeAsync(200);

        expect(pageEventBus.emit).not.toHaveBeenCalled();
      } finally {
        field.remove();
        pageText.remove();
      }
    });
  });

  describe('Typing Detection', () => {
    beforeEach(async () => {
      await handler.activate();
    });

    it('should start grace period on keydown', () => {
      const el = document.createElement('textarea');
      handler.doubleClickProcessing = true;
      handler.lastDoubleClickTime = Date.now() - 200; // 200ms ago

      const event = new KeyboardEvent('keydown', { key: 'a' });
      Object.defineProperty(event, 'target', { value: el });
      
      handler.handleTextInputStart(event);
      
      expect(handler.typingDetection.isActive).toBe(true);
      expect(window.translateItTextFieldTypingActive).toBe(true);
    });

    it('should extend grace period on input', () => {
      handler.typingDetection.isActive = true;
      handler.typingDetection.startTime = Date.now();
      
      const el = document.createElement('textarea');
      const event = new Event('input');
      Object.defineProperty(event, 'target', { value: el });
      
      handler.handleTextInput(event);
      
      expect(handler.typingDetection.timeout).toBeDefined();
    });
  });

  describe('calculateTextFieldPosition', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const makeMouseEvent = () => {
      const el = document.createElement('textarea');
      const event = new MouseEvent('dblclick', { bubbles: true, clientX: 100, clientY: 200 });
      Object.defineProperty(event, 'target', { value: el });
      return { event, el };
    };

    it('top frame + no scroll preserves viewport coordinates and marks document-relative', () => {
      vi.stubGlobal('scrollX', 0);
      vi.stubGlobal('scrollY', 0);
      const { event, el } = makeMouseEvent();

      const position = handler.calculateTextFieldPosition(event, el);

      expect(position.x).toBe(100 - 16); // center cursor, half icon
      expect(position.y).toBe(200 + 10); // below cursor, small offset
      expect(position._isViewportRelative).toBe(false);
    });

    it('top frame + scroll adds scrollX/scrollY exactly once and marks document-relative', () => {
      vi.stubGlobal('scrollX', 50);
      vi.stubGlobal('scrollY', 60);
      const { event, el } = makeMouseEvent();

      const position = handler.calculateTextFieldPosition(event, el);

      expect(position.x).toBe(100 + 50 - 16); // scroll added exactly once
      expect(position.y).toBe(200 + 60 + 10);
      expect(position._isViewportRelative).toBe(false);
    });

    it('iframe + no internal scroll emits viewport coordinates and marks viewport-relative', () => {
      vi.stubGlobal('top', {});
      vi.stubGlobal('scrollX', 0);
      vi.stubGlobal('scrollY', 0);
      const { event, el } = makeMouseEvent();

      const position = handler.calculateTextFieldPosition(event, el);

      expect(position.x).toBe(100 - 16);
      expect(position.y).toBe(200 + 10);
      expect(position._isViewportRelative).toBe(true);
    });

    it('iframe + internal scroll does NOT add iframe scroll; coordinates match viewport geometry', () => {
      vi.stubGlobal('top', {});
      vi.stubGlobal('scrollX', 50);
      vi.stubGlobal('scrollY', 60);
      const { event, el } = makeMouseEvent();

      const position = handler.calculateTextFieldPosition(event, el);

      // Regression: iframe scroll must not change the emitted coordinates.
      expect(position.x).toBe(100 - 16);
      expect(position.y).toBe(200 + 10);
      expect(position._isViewportRelative).toBe(true);
    });
  });
});
