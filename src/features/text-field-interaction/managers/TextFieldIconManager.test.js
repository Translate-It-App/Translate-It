import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';

const {
  mockEmit,
  mockSettingsGet,
  mockDetect,
  mockErrorHandler,
  mockIsFieldTranslationRequestError,
  mockGetFieldTranslationErrorPresentation,
  mockSettingsOnChange,
} = vi.hoisted(() => ({
  mockEmit: vi.fn(),
  mockSettingsGet: vi.fn((key, def) => {
    if (key === 'EXTENSION_ENABLED') return true;
    if (key === 'TRANSLATE_ON_TEXT_FIELDS') return true;
    return def;
  }),
  mockDetect: vi.fn(() => Promise.resolve({ shouldShowTextFieldIcon: true })),
  mockErrorHandler: { handle: vi.fn(() => Promise.resolve()) },
  mockIsFieldTranslationRequestError: vi.fn(() => false),
  mockGetFieldTranslationErrorPresentation: vi.fn(),
  mockSettingsOnChange: vi.fn(() => vi.fn()),
}));

// Mock state
vi.mock('@/shared/config/config.js', () => ({
  state: {
    preventTextFieldIconCreation: false,
    activeTranslateIcon: null
  }
}));

// 1. Mock dependencies FIRST
vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      getURL: vi.fn(path => path),
      id: 'test-id'
    },
    storage: {
      local: {
        get: vi.fn(() => Promise.resolve({})),
        set: vi.fn(() => Promise.resolve()),
        remove: vi.fn(() => Promise.resolve()),
        clear: vi.fn(() => Promise.resolve())
      }
    }
  }
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    init: vi.fn(),
    trace: vi.fn()
  }))
}));

vi.mock('@/core/PageEventBus.js', () => ({
  pageEventBus: {
    emit: mockEmit,
    on: vi.fn(),
    off: vi.fn(),
    addEventListener: vi.fn()
  }
}));

vi.mock('@/shared/managers/SettingsManager.js', () => ({
  settingsManager: {
    get: mockSettingsGet,
    onChange: mockSettingsOnChange
  }
}));

vi.mock('@/core/extensionContext.js', () => ({
  ExtensionContextManager: {
    isValidSync: vi.fn(() => true),
    isContextError: vi.fn(() => false)
  },
  default: {
    isValidSync: vi.fn(() => true),
    isContextError: vi.fn(() => false)
  }
}));

const mockExclusionChecker = {
  isFeatureAllowed: vi.fn(() => Promise.resolve(true))
};

vi.mock('@/features/exclusion/core/ExclusionChecker.js', () => ({
  ExclusionChecker: {
    getInstance: vi.fn(() => mockExclusionChecker)
  }
}));

vi.mock('../utils/PositionCalculator.js', () => ({
  PositionCalculator: {
    calculateOptimalPosition: vi.fn(() => ({ top: 100, left: 100, placement: 'top-right' })),
    getDebugInfo: vi.fn(() => ({}))
  }
}));

vi.mock('../utils/ElementAttachment.js', () => ({
  ElementAttachment: class {
    constructor() {
      this.attach = vi.fn();
      this.detach = vi.fn();
      this.getStatus = vi.fn(() => ({}));
      this.forceUpdate = vi.fn();
    }
  }
}));

vi.mock('../utils/TextFieldDetector.js', () => ({
  textFieldDetector: {
    detect: mockDetect
  }
}));

// Mock ResourceTracker
vi.mock('@/core/memory/ResourceTracker.js', () => ({
  default: class ResourceTracker {
    constructor() {}
    addEventListener() {}
    trackResource() {}
    cleanup() {}
    destroy() {}
  }
}));

// Mock smartTranslationIntegration to avoid dynamic import issues
vi.mock('@/handlers/smartTranslationIntegration.js', () => ({
  translateFieldViaSmartHandler: vi.fn()
}));

vi.mock('@/shared/error-management/ErrorHandler.js', () => ({
  ErrorHandler: {
    getInstance: vi.fn(() => mockErrorHandler),
  },
}));

vi.mock('@/handlers/smart-translation/translationErrorOwnership.js', () => ({
  isFieldTranslationRequestError: mockIsFieldTranslationRequestError,
}));

vi.mock('../utils/FieldTranslationErrorPresenter.js', () => ({
  getFieldTranslationErrorPresentation: mockGetFieldTranslationErrorPresentation,
}));

// 2. Import after mocks
import { TextFieldIconManager } from './TextFieldIconManager.js';
import { ExtensionContextManager } from '@/core/extensionContext.js';
import { state } from '@/shared/config/config.js';
import { ErrorTypes } from '@/shared/error-management/ErrorTypes.js';

describe('TextFieldIconManager', () => {
  let manager;

  beforeEach(() => {
    vi.clearAllMocks();
    TextFieldIconManager.resetInstance();
    manager = TextFieldIconManager.getInstance();
    mockIsFieldTranslationRequestError.mockReturnValue(false);
    mockGetFieldTranslationErrorPresentation.mockResolvedValue(null);
    mockExclusionChecker.isFeatureAllowed.mockResolvedValue(true);
    ExtensionContextManager.isContextError.mockReturnValue(false);
    
    // Mock location properly
    vi.stubGlobal('location', { href: 'https://example.com/', protocol: 'https:' });
    vi.stubGlobal('window', { ...global.window, location: { href: 'https://example.com/', protocol: 'https:' } });
    
    // Default mocks
    mockSettingsGet.mockImplementation((key, def) => {
      if (key === 'EXTENSION_ENABLED') return true;
      if (key === 'TRANSLATE_ON_TEXT_FIELDS') return true;
      return def;
    });

    vi.mocked(ExtensionContextManager.isValidSync).mockReturnValue(true);
    state.preventTextFieldIconCreation = false;
    state.activeTranslateIcon = null;
  });

  afterEach(() => {
    TextFieldIconManager.resetInstance();
    vi.unstubAllGlobals();
  });

  it('should implement singleton pattern', () => {
    const instance2 = TextFieldIconManager.getInstance();
    expect(instance2).toBe(manager);
  });

  it('should initialize and setup listeners', () => {
    manager.initialize();
    expect(manager.initialized).toBe(true);
  });

  describe('isEditableElement', () => {
    it('should use TextFieldDetector', async () => {
      const el = document.createElement('textarea');
      const result = await manager.isEditableElement(el);
      
      expect(result).toBe(true);
      expect(mockDetect).toHaveBeenCalledWith(el);
    });

    it.each(['text', 'search'])('allows input[type=%s] but rejects excluded input types', async (type) => {
      const allowed = document.createElement('input');
      allowed.type = type;
      const excluded = document.createElement('input');
      excluded.type = 'password';

      expect(await manager.isEditableElement(allowed)).toBe(true);
      expect(await manager.isEditableElement(excluded)).toBe(false);
      expect(mockDetect).toHaveBeenCalledTimes(1);
    });

    it('allows textarea and plaintext-only contenteditable fields', async () => {
      const textarea = document.createElement('textarea');
      const plaintext = document.createElement('div');
      plaintext.setAttribute('contenteditable', 'plaintext-only');

      expect(await manager.isEditableElement(textarea)).toBe(true);
      expect(await manager.isEditableElement(plaintext)).toBe(true);
    });
  });

  describe('shouldProcessTextField', () => {
    it('should return true when all conditions are met', async () => {
      const el = document.createElement('textarea');
      const result = await manager.shouldProcessTextField(el);
      expect(result).toBe(true);
    });

    it('blocks inline icon processing when autocomplete becomes sensitive', async () => {
      const field = document.createElement('textarea');
      expect(await manager.shouldProcessTextField(field)).toBe(true);
      field.setAttribute('autocomplete', 'cc-csc');
      expect(await manager.shouldProcessTextField(field)).toBe(false);
    });

    it('should return null if extension is disabled', async () => {
      mockSettingsGet.mockImplementation((key) => key === 'EXTENSION_ENABLED' ? false : true);
      
      const el = document.createElement('textarea');
      const result = await manager.shouldProcessTextField(el);
      expect(result).toBeNull();
    });

    it('should return null if context is invalid', async () => {
      vi.mocked(ExtensionContextManager.isValidSync).mockReturnValue(false);
      
      const el = document.createElement('textarea');
      const result = await manager.shouldProcessTextField(el);
      expect(result).toBeNull();
    });

    it('should return null if protocol is invalid', async () => {
      vi.stubGlobal('location', { href: 'chrome-extension://test/page', protocol: 'chrome-extension:' });
      vi.stubGlobal('window', { location: { href: 'chrome-extension://test/page', protocol: 'chrome-extension:' } });
      
      const el = document.createElement('textarea');
      const result = await manager.shouldProcessTextField(el);
      expect(result).toBeNull();
    });

    it.each(['about:blank', 'about:srcdoc'])('allows inherited %s URLs in nested frames', async (inheritedUrl) => {
      const top = { location: { href: 'https://allowed.example/page' } };
      top.parent = top;
      top.top = top;
      const parent = { location: { href: 'about:srcdoc' }, parent: top, top };
      vi.stubGlobal('window', { location: { href: inheritedUrl }, parent, top });

      const result = await manager.shouldProcessTextField(document.createElement('textarea'));

      expect(result).toBe(true);
    });

    it.each(['http://allowed.example/page', 'file:///tmp/allowed.html'])('preserves support for %s', async (url) => {
      vi.stubGlobal('window', { location: { href: url } });

      const result = await manager.shouldProcessTextField(document.createElement('textarea'));

      expect(result).toBe(true);
    });

    it('fails closed when an inherited frame URL cannot be resolved', async () => {
      const top = { location: { href: 'about:blank' } };
      top.parent = top;
      top.top = top;
      vi.stubGlobal('window', { location: { href: 'about:srcdoc' }, parent: top, top });

      const result = await manager.shouldProcessTextField(document.createElement('textarea'));

      expect(result).toBeNull();
      expect(mockExclusionChecker.isFeatureAllowed).not.toHaveBeenCalled();
    });

    it.each(['chrome-extension://test/page', 'data:text/html,test'])('rejects unsupported URL %s', async (url) => {
      vi.stubGlobal('window', { location: { href: url } });

      const result = await manager.shouldProcessTextField(document.createElement('textarea'));

      expect(result).toBeNull();
      expect(mockExclusionChecker.isFeatureAllowed).not.toHaveBeenCalled();
    });

    it('respects exclusions on an inherited parent page', async () => {
      const top = { location: { href: 'https://excluded.example/page' } };
      top.parent = top;
      top.top = top;
      const parent = { location: { href: 'about:blank' }, parent: top, top };
      vi.stubGlobal('window', { location: { href: 'about:srcdoc' }, parent, top });
      mockExclusionChecker.isFeatureAllowed.mockResolvedValue(false);

      const result = await manager.shouldProcessTextField(document.createElement('textarea'));

      expect(result).toBe(false);
      expect(mockExclusionChecker.isFeatureAllowed).toHaveBeenCalledWith('textFieldIcon');
    });

    it('should return false if exclusion checker denies', async () => {
      mockExclusionChecker.isFeatureAllowed.mockResolvedValue(false);
      
      const el = document.createElement('textarea');
      const result = await manager.shouldProcessTextField(el);
      expect(result).toBe(false);
    });

    it('should return false if state prevents creation', async () => {
      state.preventTextFieldIconCreation = true;
      
      const el = document.createElement('textarea');
      const result = await manager.shouldProcessTextField(el);
      expect(result).toBe(false);
    });
  });

  describe('handleEditableFocus', () => {
    it('should call processEditableElement if feature is on', async () => {
      const spy = vi.spyOn(manager, 'processEditableElement');
      manager.featureManager = { isOn: vi.fn(() => true) };
      
      const el = document.createElement('textarea');
      Object.defineProperty(el, 'isConnected', { value: true });
      
      await manager.handleEditableFocus(el);
      expect(spy).toHaveBeenCalledWith(el);
    });

    it('should NOT call processEditableElement if feature is off', async () => {
      const spy = vi.spyOn(manager, 'processEditableElement');
      manager.featureManager = { isOn: vi.fn(() => false) };
      
      const el = document.createElement('textarea');
      Object.defineProperty(el, 'isConnected', { value: true });
      
      await manager.handleEditableFocus(el);
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('processEditableElement operation ownership', () => {
    it('retains and refreshes the existing icon attachment on repeated processing of the focused field', async () => {
      const field = document.createElement('textarea');
      document.body.append(field);
      field.focus();
      const attachment = {
        isAttached: true,
        targetElement: field,
        forceUpdate: vi.fn(),
        detach: vi.fn(),
      };
      const icon = { id: 'existing-field-icon', targetElement: field, position: { top: 5, left: 8 } };
      manager.activeIcons.set(field, icon);
      manager.iconAttachments.set(icon.id, attachment);
      const cleanup = vi.spyOn(manager, 'cleanup');
      const cleanupElement = vi.spyOn(manager, 'cleanupElement');

      const result = await manager.processEditableElement(field);

      expect(result).toEqual({ id: icon.id, element: field, position: icon.position });
      expect(manager.activeIcons.get(field)).toBe(icon);
      expect(manager.iconAttachments.get(icon.id)).toBe(attachment);
      expect(attachment.forceUpdate).toHaveBeenCalledOnce();
      expect(attachment.detach).not.toHaveBeenCalled();
      expect(cleanup).not.toHaveBeenCalled();
      expect(cleanupElement).not.toHaveBeenCalled();
      expect(mockEmit.mock.calls.some(([event]) => event === 'add-field-icon')).toBe(false);
      document.body.removeChild(field);
    });

    it('awaits platform filtering once and denies icon creation when filtering rejects the field', async () => {
      const element = document.createElement('textarea');
      document.body.append(element);
      element.focus();
      let resolveFilter;
      const filter = vi.spyOn(manager, 'applyPlatformFiltering').mockReturnValue(
        new Promise((resolve) => { resolveFilter = resolve; }),
      );
      vi.spyOn(manager, 'isEditableElement').mockResolvedValue(true);
      const shouldProcess = vi.spyOn(manager, 'shouldProcessTextField');

      const processing = manager.processEditableElement(element);
      expect(shouldProcess).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(filter).toHaveBeenCalledTimes(1));
      expect(filter).toHaveBeenCalledTimes(1);
      resolveFilter(false);

      expect(await processing).toBeNull();
      expect(mockEmit.mock.calls.some(([event]) => event === 'add-field-icon')).toBe(false);
      expect(filter).toHaveBeenCalledTimes(1);
      document.body.removeChild(element);
    });

    it('does not let a stale focus operation create or remove a newer icon', async () => {
      const first = document.createElement('textarea');
      const second = document.createElement('textarea');
      document.body.append(first, second);
      const pending = [];
      vi.spyOn(manager, 'shouldProcessTextField').mockImplementation(() =>
        new Promise((resolve) => pending.push(resolve)));

      first.focus();
      const firstOperation = manager.processEditableElement(first);
      second.focus();
      const secondOperation = manager.processEditableElement(second);
      pending[1](true);
      const icon = await secondOperation;
      pending[0](true);

      expect(await firstOperation).toBeNull();
      expect(icon.element).toBe(second);
      expect(manager.activeIcons.has(second)).toBe(true);
      expect(manager.activeIcons.has(first)).toBe(false);
      expect(mockEmit.mock.calls
        .filter(([event]) => event === 'add-field-icon')
        .map(([, detail]) => detail.targetElement)).toEqual([second]);
      document.body.replaceChildren();
    });

    it('does not replace an existing icon when a field becomes a password during validation', async () => {
      const element = document.createElement('input');
      element.type = 'text';
      document.body.append(element);
      element.focus();
      manager.activeIcons.set(element, { id: 'existing-icon', targetElement: element });
      let resolveValidation;
      vi.spyOn(manager, 'shouldProcessTextField').mockReturnValue(
        new Promise((resolve) => { resolveValidation = resolve; }),
      );

      const processing = manager.processEditableElement(element);
      element.type = 'password';
      resolveValidation(true);

      expect(await processing).toBeNull();
      expect(manager.activeIcons.get(element).id).toBe('existing-icon');
      expect(mockEmit).not.toHaveBeenCalledWith('remove-all-field-icons');
      expect(mockEmit.mock.calls.some(([event]) => event === 'add-field-icon')).toBe(false);
      document.body.removeChild(element);
    });
  });

  describe('handleEditableBlur', () => {
    it('keeps the icon and attachment when focus returns from the icon to its eligible field', async () => {
      const field = document.createElement('textarea');
      const icon = document.createElement('button');
      icon.id = 'return-focus-icon';
      icon.dataset.translateUi = 'true';
      document.body.append(field, icon);
      const attachment = { detach: vi.fn() };
      manager.activeIcons.set(field, { id: icon.id, targetElement: field });
      manager.iconAttachments.set(icon.id, attachment);
      const cleanup = vi.spyOn(manager, 'cleanupElement');

      icon.focus();
      field.focus();
      manager.handleIconFocusChange({ id: icon.id, type: 'blur' });
      await flushPromises();

      expect(cleanup).not.toHaveBeenCalled();
      expect(manager.activeIcons.has(field)).toBe(true);
      expect(manager.iconAttachments.get(icon.id)).toBe(attachment);
      expect(attachment.detach).not.toHaveBeenCalled();
      document.body.replaceChildren();
    });

    it('should clean up only the blurred field after focus leaves it', async () => {
      const spy = vi.spyOn(manager, 'cleanupElement');
      
      const el = document.createElement('textarea');
      Object.defineProperty(el, 'isConnected', { value: true });
      
      manager.handleEditableBlur(el);
      
      await flushPromises();
      expect(spy).toHaveBeenCalledWith(el);
    });
  });

  describe('icon focus lifecycle', () => {
    it('routes icon blur to field cleanup while preserving field-to-icon and translation-UI focus', async () => {
      const field = document.createElement('textarea');
      const icon = document.createElement('button');
      icon.id = 'focus-icon';
      icon.dataset.translateUi = 'true';
      const otherUi = document.createElement('button');
      otherUi.dataset.translateUi = 'true';
      const outside = document.createElement('button');
      document.body.append(field, icon, otherUi, outside);
      manager.activeIcons.set(field, { id: icon.id, targetElement: field });
      const cleanup = vi.spyOn(manager, 'cleanupElement');

      icon.focus();
      manager.handleIconFocusChange({ id: icon.id, type: 'blur' });
      await flushPromises();
      expect(cleanup).not.toHaveBeenCalled();

      otherUi.focus();
      manager.handleIconFocusChange({ id: icon.id, type: 'blur' });
      await flushPromises();
      expect(cleanup).not.toHaveBeenCalled();

      outside.focus();
      manager.handleIconFocusChange({ id: icon.id, type: 'blur' });
      await flushPromises();
      expect(cleanup).toHaveBeenCalledWith(field);
      document.body.replaceChildren();
    });
  });

  describe('attachment visibility ownership', () => {
    it('only restores a hidden icon for its focused eligible field and ignores stale IDs', () => {
      const field = document.createElement('textarea');
      const other = document.createElement('textarea');
      document.body.append(field, other);
      field.focus();
      manager.activeIcons.set(field, {
        id: 'visibility-icon',
        targetElement: field,
        position: { placement: 'hidden' },
        visible: false
      });

      manager.handleIconUpdate({ iconId: 'stale-icon', position: { top: 1, left: 1 }, visible: true });
      expect(mockEmit).not.toHaveBeenCalled();

      manager.handleIconUpdate({ iconId: 'visibility-icon', position: { top: 1, left: 1 }, visible: true });
      expect(mockEmit).toHaveBeenLastCalledWith('update-field-icon-position', expect.objectContaining({ visible: true }));
      expect(manager.activeIcons.get(field).visible).toBe(true);

      other.focus();
      manager.handleIconUpdate({ iconId: 'visibility-icon', position: { top: 2, left: 2 }, visible: true });
      expect(mockEmit).toHaveBeenLastCalledWith('update-field-icon-position', expect.objectContaining({ visible: false }));
      expect(manager.activeIcons.get(field).visible).toBe(false);
      document.body.replaceChildren();
    });

    it('keeps the existing visible icon while focus is on translation UI', () => {
      const field = document.createElement('textarea');
      const icon = document.createElement('button');
      icon.id = 'visibility-icon';
      icon.dataset.translateUi = 'true';
      document.body.append(field, icon);
      manager.activeIcons.set(field, {
        id: icon.id,
        targetElement: field,
        position: { placement: 'inside-right' },
        visible: true
      });
      icon.focus();

      manager.handleIconUpdate({ iconId: icon.id, position: { top: 2, left: 2 }, visible: true });

      expect(mockEmit).toHaveBeenLastCalledWith('update-field-icon-position', expect.objectContaining({ visible: true }));
      document.body.replaceChildren();
    });
  });

  describe('executeTranslation', () => {
    it('does not execute an existing icon action after its field becomes a password', async () => {
      const { translateFieldViaSmartHandler } = await import('@/handlers/smartTranslationIntegration.js');
      const element = document.createElement('input');
      element.type = 'text';
      manager.activeIcons.set(element, { id: 'existing-icon', targetElement: element });
      element.type = 'password';

      manager.executeTranslationFromEvent({ id: 'existing-icon' });
      await flushPromises();

      expect(translateFieldViaSmartHandler).not.toHaveBeenCalled();
    });

    it('should call translateFieldViaSmartHandler and cleanup', async () => {
      const { translateFieldViaSmartHandler } = await import('@/handlers/smartTranslationIntegration.js');
      const spy = vi.spyOn(manager, 'cleanupElement');
      
      const el = document.createElement('textarea');
      el.value = 'hello';
      const iconData = { targetElement: el };
      
      await manager.executeTranslation(iconData);
      
      expect(translateFieldViaSmartHandler).toHaveBeenCalledWith({
        text: 'hello',
        target: el,
        selectionRange: null,
        sourceSnapshot: { scope: 'full', targetKind: 'native', expectedSourceText: 'hello' },
      });
      expect(spy).toHaveBeenCalledWith(el);
    });

    it('does not add top-frame presentation for returned Field failures', async () => {
      const { translateFieldViaSmartHandler } = await import('@/handlers/smartTranslationIntegration.js');
      translateFieldViaSmartHandler.mockResolvedValue({ success: false, error: 'No valid target element found' });

      await manager.executeTranslation({
        targetElement: Object.assign(document.createElement('textarea'), { value: 'hello' }),
      });

      expect(mockErrorHandler.handle).not.toHaveBeenCalled();
    });

    it('keeps returned Field cancellation silent in an iframe', async () => {
      const { translateFieldViaSmartHandler } = await import('@/handlers/smartTranslationIntegration.js');
      const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
      Object.defineProperty(window, 'top', { configurable: true, value: {} });
      translateFieldViaSmartHandler.mockResolvedValue({
        success: false,
        cancelled: true,
        fieldNotificationContext: { documentToken: 'doc', operationId: 'op' },
      });

      try {
        await manager.executeTranslation({
          targetElement: Object.assign(document.createElement('textarea'), { value: 'hello' }),
        });
        expect(mockErrorHandler.handle).not.toHaveBeenCalled();
      } finally {
        if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
      }
    });

    it('sends only the selected substring with its request-time range (selection scope)', async () => {
      const { translateFieldViaSmartHandler } = await import('@/handlers/smartTranslationIntegration.js');

      const el = document.createElement('textarea');
      el.value = 'Hello سلام world';
      el.setSelectionRange(6, 10);

      await manager.executeTranslation({ targetElement: el });

      expect(translateFieldViaSmartHandler).toHaveBeenCalledWith({
        text: 'سلام',
        target: el,
        selectionRange: { start: 6, end: 10 },
        sourceSnapshot: { scope: 'selection', targetKind: 'native', expectedSourceText: 'سلام' },
      });
    });

    it('sends the full value with an explicit full scope when nothing is selected (full-field)', async () => {
      const { translateFieldViaSmartHandler } = await import('@/handlers/smartTranslationIntegration.js');

      const el = document.createElement('textarea');
      el.value = 'Hello سلام world';
      el.setSelectionRange(0, 0);

      await manager.executeTranslation({ targetElement: el });

      expect(translateFieldViaSmartHandler).toHaveBeenCalledWith({
        text: 'Hello سلام world',
        target: el,
        selectionRange: null,
        sourceSnapshot: { scope: 'full', targetKind: 'native', expectedSourceText: 'Hello سلام world' },
      });
    });

    it('sends only the contained contentEditable selection with a bookmarked CE scope', async () => {
      const { translateFieldViaSmartHandler } = await import('@/handlers/smartTranslationIntegration.js');

      // This file stubs window with a spread that drops getSelection;
      // bridge the real document selection for this CE test only.
      const hadOwnGetSelection = Object.prototype.hasOwnProperty.call(window, 'getSelection');
      window.getSelection = () => document.getSelection();

      const el = document.createElement('div');
      el.setAttribute('contenteditable', 'true');
      // jsdom does not reflect contenteditable IDL attributes; stub the flag
      // the way real browsers expose it.
      Object.defineProperty(el, 'isContentEditable', { value: true, configurable: true });
      el.innerHTML = '<p>Hello <b>سلام</b> world</p>';
      document.body.appendChild(el);

      const boldText = el.querySelector('b').firstChild;
      const range = document.createRange();
      range.setStart(boldText, 0);
      range.setEnd(boldText, 4);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);

      await manager.executeTranslation({ targetElement: el });

      expect(translateFieldViaSmartHandler).toHaveBeenCalledWith({
        text: 'سلام',
        target: el,
        selectionRange: null,
        sourceSnapshot: expect.objectContaining({
          scope: 'selection',
          targetKind: 'contenteditable',
          expectedSourceText: 'سلام',
        }),
      });
      const sentSnapshot = translateFieldViaSmartHandler.mock.calls.at(-1)[0].sourceSnapshot;
      expect(sentSnapshot.bookmark).toMatchObject({
        startPath: expect.any(Array),
        endPath: expect.any(Array),
      });
      expect(JSON.parse(JSON.stringify(sentSnapshot))).toEqual(sentSnapshot);

      window.getSelection().removeAllRanges();
      if (!hadOwnGetSelection) delete window.getSelection;
      document.body.removeChild(el);
    });

    it('presents only marked request failures with adapted Error and canonical type metadata', async () => {
      const { translateFieldViaSmartHandler } = await import('@/handlers/smartTranslationIntegration.js');
      const requestError = Object.assign(new Error('raw provider setup detail'), {
        type: 'API_CONFIG_INVALID',
        providerName: 'Private Provider',
      });
      const displayError = Object.assign(new Error('safe localized error'), {
        type: 'API_CONFIG_INVALID',
      });
      mockIsFieldTranslationRequestError.mockReturnValue(true);
      mockGetFieldTranslationErrorPresentation.mockResolvedValue({
        canonicalError: requestError,
        displayError,
        publicError: { type: 'API_FAILURE' },
        canonicalType: 'API_CONFIG_INVALID',
      });
      translateFieldViaSmartHandler.mockRejectedValue(requestError);

      await manager.executeTranslation({ targetElement: Object.assign(document.createElement('textarea'), { value: 'hello' }) });

      expect(mockGetFieldTranslationErrorPresentation).toHaveBeenCalledTimes(1);
      expect(mockGetFieldTranslationErrorPresentation).toHaveBeenCalledWith(requestError);
      expect(mockErrorHandler.handle).toHaveBeenCalledTimes(1);
      expect(mockErrorHandler.handle).toHaveBeenCalledWith(displayError, {
        context: 'text-field-icon-execution',
        showToast: true,
        type: 'API_CONFIG_INVALID',
      });
      expect(mockErrorHandler.handle.mock.calls[0][0]).not.toBe(requestError);
      expect(mockErrorHandler.handle.mock.calls[0][0].message).not.toContain('raw provider setup detail');
    });

    it('keeps unmarked Field-owned failures on existing ErrorHandler path', async () => {
      const { translateFieldViaSmartHandler } = await import('@/handlers/smartTranslationIntegration.js');
      const fieldError = new Error('clipboard write failed');
      translateFieldViaSmartHandler.mockRejectedValue(fieldError);

      await manager.executeTranslation({ targetElement: Object.assign(document.createElement('textarea'), { value: 'hello' }) });

      expect(mockIsFieldTranslationRequestError).toHaveBeenCalledWith(fieldError);
      expect(mockGetFieldTranslationErrorPresentation).not.toHaveBeenCalled();
      expect(mockErrorHandler.handle).toHaveBeenCalledTimes(1);
      expect(mockErrorHandler.handle).toHaveBeenCalledWith(fieldError, {
        context: 'text-field-icon-execution',
        showToast: true,
      });
    });

    it.each([
      ['USER_CANCELLED', Object.assign(new Error('cancelled'), { type: ErrorTypes.USER_CANCELLED }), false],
      ['TRANSLATION_CANCELLED', Object.assign(new Error('translation cancelled'), { type: ErrorTypes.TRANSLATION_CANCELLED }), false],
      ['CONTEXT', Object.assign(new Error('context'), { type: ErrorTypes.CONTEXT }), false],
      ['EXTENSION_CONTEXT_INVALIDATED', Object.assign(new Error('extension context invalidated'), { type: ErrorTypes.EXTENSION_CONTEXT_INVALIDATED }), false],
      ['recognized context error', new Error('message channel closed'), true],
    ])('silences %s without presentation or cleanup', async (_name, error, recognizedContextError) => {
      const { translateFieldViaSmartHandler } = await import('@/handlers/smartTranslationIntegration.js');
      const cleanup = vi.spyOn(manager, 'cleanupElement');
      ExtensionContextManager.isContextError.mockReturnValue(recognizedContextError);
      translateFieldViaSmartHandler.mockRejectedValue(error);

      await expect(manager.executeTranslation({
        targetElement: Object.assign(document.createElement('textarea'), { value: 'hello' }),
      })).resolves.toBeUndefined();

      expect(mockGetFieldTranslationErrorPresentation).not.toHaveBeenCalled();
      expect(mockErrorHandler.handle).not.toHaveBeenCalled();
      expect(cleanup).not.toHaveBeenCalled();
    });

    it('does not present when marked error has no presentation', async () => {
      const { translateFieldViaSmartHandler } = await import('@/handlers/smartTranslationIntegration.js');
      const requestError = Object.assign(new Error('request failed'), { type: 'API_CONFIG_INVALID' });
      mockIsFieldTranslationRequestError.mockReturnValue(true);
      mockGetFieldTranslationErrorPresentation.mockResolvedValue(null);
      translateFieldViaSmartHandler.mockRejectedValue(requestError);

      await manager.executeTranslation({ targetElement: Object.assign(document.createElement('textarea'), { value: 'hello' }) });

      expect(mockGetFieldTranslationErrorPresentation).toHaveBeenCalledWith(requestError);
      expect(mockErrorHandler.handle).not.toHaveBeenCalled();
    });

    it('keeps successful translation cleanup unchanged', async () => {
      const { translateFieldViaSmartHandler } = await import('@/handlers/smartTranslationIntegration.js');
      const cleanup = vi.spyOn(manager, 'cleanupElement');
      const element = Object.assign(document.createElement('textarea'), { value: 'hello' });
      translateFieldViaSmartHandler.mockResolvedValue(undefined);

      await manager.executeTranslation({ targetElement: element });

      expect(cleanup).toHaveBeenCalledWith(element);
      expect(mockErrorHandler.handle).not.toHaveBeenCalled();
    });
  });

  describe('cleanup', () => {
    it('should remove all icons and attachments', async () => {
      const el = document.createElement('textarea');
      Object.defineProperty(el, 'isConnected', { value: true });
      document.body.appendChild(el);
      
      // Manually add an icon and attachment to test cleanup
      const iconId = 'test-icon';
      manager.activeIcons.set(el, { id: iconId });
      const { ElementAttachment } = await import('../utils/ElementAttachment.js');
      const attachment = new ElementAttachment();
      manager.iconAttachments.set(iconId, attachment);
      
      manager.cleanup();
      
      expect(manager.activeIcons.size).toBe(0);
      expect(manager.iconAttachments.size).toBe(0);
      expect(attachment.detach).toHaveBeenCalled();
      expect(mockEmit).toHaveBeenCalledWith('remove-all-field-icons');
      
      document.body.removeChild(el);
    });
  });

  it.each(['TRANSLATE_ON_TEXT_SELECTION', 'TRANSLATE_ON_TEXT_FIELDS'])('cleans active icons when %s is disabled', (setting) => {
    manager.activeIcons.set(document.createElement('textarea'), { id: 'setting-icon' });
    manager.setupSettingsListeners();
    const changeHandler = mockSettingsOnChange.mock.calls.find(([key]) => key === setting)[1];

    changeHandler(false);

    expect(manager.activeIcons.size).toBe(0);
    expect(mockEmit).toHaveBeenCalledWith('remove-all-field-icons');
  });

  describe('destroy', () => {
    it('should fully cleanup and reset singleton', () => {
      const spy = vi.spyOn(manager, 'cleanup');
      manager.destroy();
      
      expect(spy).toHaveBeenCalled();
      expect(TextFieldIconManager.getInstance()).not.toBe(manager);
    });
  });
});
