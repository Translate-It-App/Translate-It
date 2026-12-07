import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import ElementDetectionService from '@/shared/services/ElementDetectionService.js';
import { settingsManager } from '@/shared/managers/SettingsManager.js';
import { SimpleTextSelectionHandler } from './SimpleTextSelectionHandler.js';
import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import { sendMessage } from '@/shared/messaging/core/UnifiedMessaging.js';
import { SelectionManager } from '@/features/text-selection/core/SelectionManager.js';
import { createCrossRootSelection, mockFragmentGeometry, rect } from '@/features/text-selection/core/SelectionManager.testUtils.js';
import { ExtensionContextManager } from '@/core/extensionContext.js';
import { pageEventBus } from '@/core/PageEventBus.js';
import { SELECTION_EVENTS } from '@/features/text-selection/events/SelectionEvents.js';

vi.mock('@/shared/messaging/core/UnifiedMessaging.js', () => ({
  sendMessage: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('@/shared/services/ElementDetectionService.js', () => ({
  default: {
    isUIElement: vi.fn(() => false),
    getClickedUIElement: vi.fn(() => null)
  }
}));

const trustedMouseDown = (options = {}) => ({
  button: 0,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  isTrusted: true,
  composedPath: () => [],
  ...options,
});

describe('editable selection across open shadow roots', () => {
  let handler;
  let fixture;
  let selection;
  let pageSelection;
  let fieldSelection;

  const dispatchToHandler = (target, method, event) => {
    window.addEventListener(event.type, handler[method], { once: true });
    target.dispatchEvent(event);
    expect(event.composedPath()).toEqual([]);
  };

  const keyDown = (target) => dispatchToHandler(target, 'handleKeyDown',
    new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, composed: true }));
  const mouse = (target, method, type, detail = 1) => dispatchToHandler(target, method,
    new MouseEvent(type, {
      detail, button: 0, buttons: type === 'mousedown' || type === 'mousemove' ? 1 : 0,
      clientX: type === 'mousemove' ? 30 : 20, clientY: 20, bubbles: true, composed: true,
    }));

  const createFixture = (depth) => {
    let root = fixture;
    for (let level = 0; level < depth; level++) {
      const host = document.createElement('div');
      root.append(host);
      root = host.attachShadow({ mode: 'open' });
    }
    const field = document.createElement('textarea');
    field.value = 'private field text';
    const page = document.createElement('p');
    page.tabIndex = 0;
    page.textContent = 'ordinary page text';
    root.append(field, page);

    const range = document.createRange();
    range.selectNodeContents(page.firstChild);
    pageSelection = {
      anchorNode: page.firstChild, focusNode: page.firstChild, rangeCount: 1,
      toString: () => page.textContent, getRangeAt: () => range,
    };
    // Native text-control selection can report text but expose no field range.
    fieldSelection = { rangeCount: 0, toString: () => field.value };
    return { field, page };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    SimpleTextSelectionHandler.resetInstance();
    handler = new SimpleTextSelectionHandler();
    handler.isActive = true;
    handler.selectionManager = { processSelection: vi.fn().mockResolvedValue(false), dismissWindow: vi.fn() };
    fixture = document.body.appendChild(document.createElement('div'));
    selection = { rangeCount: 0, toString: () => '' };
    vi.spyOn(window, 'getSelection').mockImplementation(() => selection);
    ElementDetectionService.isUIElement.mockClear();
    ElementDetectionService.getClickedUIElement.mockReturnValue(null);
  });

  afterEach(() => {
    handler._clearAllTimers();
    handler._removeDOMListeners();
    handler.destroy();
    fixture.remove();
    delete window.translateItJustFinishedSelection;
    delete window.translateItSelectionPreservationReason;
    delete window.translateItShiftClickOperation;
    ElementDetectionService.isUIElement.mockClear();
    vi.restoreAllMocks();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it.each([0, 1, 2])('excludes keyboard selection at shadow depth %i even after focus moves before debounce', async (depth) => {
    const { field, page } = createFixture(depth);
    page.focus();
    field.focus();
    expect(field.getRootNode().activeElement).toBe(field);
    if (depth) expect(document.activeElement).not.toBe(field);
    keyDown(field);
    field.setSelectionRange(0, field.value.length);
    selection = fieldSelection;
    handler.handleSelectionChange();
    page.focus();

    await vi.advanceTimersByTimeAsync(handler.debounceDelay);
    expect(handler.selectionManager.processSelection).not.toHaveBeenCalled();
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length]);

    keyDown(page);
    selection = pageSelection;
    handler.handleSelectionChange();
    await vi.advanceTimersByTimeAsync(handler.debounceDelay);
    expect(handler.selectionManager.processSelection).toHaveBeenCalledExactlyOnceWith(
      'ordinary page text', pageSelection, expect.objectContaining({ shiftPressed: true }),
    );
  });

  it('excludes keyboard selection when the reported range does not identify the focused field', async () => {
    const { field } = createFixture(2);
    field.focus();
    const host = document.activeElement;
    const range = document.createRange();
    range.selectNode(host);
    range.collapse(true);
    keyDown(field);
    selection = {
      anchorNode: host, focusNode: host, rangeCount: 1,
      toString: fieldSelection.toString, getRangeAt: () => range,
    };
    handler.handleSelectionChange();

    await vi.advanceTimersByTimeAsync(handler.debounceDelay);
    expect(handler.selectionManager.processSelection).not.toHaveBeenCalled();
  });

  it('keeps email inputs recognized as fields while excluding them from page selection', () => {
    const email = document.createElement('input');
    email.type = 'email';
    fixture.append(email);
    email.focus();

    expect(handler.isSelectionInTextField()).toBe(true);
    email.remove();
  });

  it('does not extract sensitive field selection text', async () => {
    const { field } = createFixture(2);
    field.setAttribute('autocomplete', 'section-login CURRENT-PASSWORD');
    field.focus();
    const toString = vi.fn(() => field.value);
    selection = { rangeCount: 0, toString };

    await handler.processSelection();

    expect(toString).not.toHaveBeenCalled();
    expect(handler.selectionManager.processSelection).not.toHaveBeenCalled();
  });

  it('checks both selection endpoints before extracting selection text', async () => {
    const safe = document.createElement('div');
    safe.setAttribute('contenteditable', 'true');
    safe.textContent = 'safe';
    const sensitive = document.createElement('div');
    sensitive.setAttribute('contenteditable', 'true');
    sensitive.setAttribute('autocomplete', 'cc-number');
    sensitive.textContent = 'private';
    fixture.append(safe, sensitive);
    const toString = vi.fn(() => 'mixed range');
    selection = { anchorNode: safe.firstChild, focusNode: sensitive.firstChild, rangeCount: 0, toString };

    await handler.processSelection();

    expect(toString).not.toHaveBeenCalled();
    expect(handler.selectionManager.processSelection).not.toHaveBeenCalled();
  });

  it('checks an intersected sensitive field before extracting outside-endpoint selection text', async () => {
    const before = document.createTextNode('before');
    const sensitive = document.createElement('div');
    sensitive.setAttribute('contenteditable', 'true');
    sensitive.setAttribute('autocomplete', 'cc-number');
    sensitive.textContent = 'private';
    const after = document.createTextNode('after');
    fixture.append(before, sensitive, after);
    const range = document.createRange();
    range.setStart(before, 0);
    range.setEnd(after, after.length);
    const toString = vi.fn(() => 'before private after');
    selection = {
      anchorNode: before, focusNode: after, rangeCount: 1,
      getRangeAt: () => range, toString,
    };

    await handler.processSelection();

    expect(toString).not.toHaveBeenCalled();
    expect(handler.selectionManager.processSelection).not.toHaveBeenCalled();
  });

  it('passes the field crossed by a page range to delayed actions even after selection moves', async () => {
    fixture.innerHTML = 'before<span contenteditable="true">private</span>after';
    const [before, field, after] = fixture.childNodes;
    const range = document.createRange();
    range.setStart(before, 0);
    range.setEnd(after, after.length);
    selection = {
      anchorNode: before, focusNode: after, rangeCount: 1,
      getRangeAt: () => range, toString: () => 'before private after',
    };
    await handler.processSelection();
    const { canSubmitSelection } = handler.selectionManager.processSelection.mock.calls[0][2];
    expect(canSubmitSelection()).toBe(true);

    selection = null;
    field.setAttribute('autocomplete', 'cc-number');
    expect(canSubmitSelection()).toBe(false);
  });

  it('does not stringify a sensitive press selection when mouseup is outside the field', () => {
    const { field, page } = createFixture(1);
    field.setAttribute('autocomplete', 'one-time-code');
    const toString = vi.fn(() => field.value);
    selection = { rangeCount: 0, toString };
    handler.handleMouseDown({ ...trustedMouseDown(), target: field, clientX: 1, clientY: 1 });
    handler.handleMouseUp({
      target: page, button: 0, isTrusted: false, shiftKey: false, ctrlKey: false, metaKey: false,
      clientX: 2, clientY: 2, composedPath: () => [],
    });

    expect(toString).not.toHaveBeenCalled();
  });

  it('checks selection endpoints before toolbar-release fallback stringification', () => {
    const safe = document.createElement('span');
    safe.setAttribute('contenteditable', 'true');
    safe.textContent = 'safe';
    const sensitive = document.createElement('span');
    sensitive.setAttribute('contenteditable', 'true');
    sensitive.setAttribute('autocomplete', 'cc-number');
    sensitive.textContent = 'private';
    const common = document.createElement('p');
    common.append(safe, sensitive);
    fixture.append(common);
    common.tabIndex = 0;
    common.focus();
    const range = document.createRange();
    range.setStart(safe.firstChild, 0);
    range.setEnd(sensitive.firstChild, sensitive.firstChild.length);
    const toString = vi.fn(() => 'mixed selection');
    selection = {
      anchorNode: safe.firstChild, focusNode: sensitive.firstChild, rangeCount: 1,
      getRangeAt: () => range, toString,
    };
    handler._lastReleasedPrimaryMouseDown = {
      interactionId: 1, textFieldOrigin: true, fieldOrigin: safe,
    };
    handler._toolbarReleaseCandidate = { interactionId: 1, timestamp: Date.now(), rangeAtRelease: null };

    handler.handleSelectionChange();

    expect(toString).not.toHaveBeenCalled();
  });

  it('checks click selection endpoints independently before extraction', () => {
    const safe = document.createElement('span');
    safe.setAttribute('contenteditable', 'true');
    const sensitive = document.createElement('span');
    sensitive.setAttribute('contenteditable', 'true');
    sensitive.setAttribute('autocomplete', 'new-password');
    const range = document.createRange();
    const toString = vi.fn(() => 'private selection');
    selection = {
      anchorNode: safe, focusNode: sensitive, rangeCount: 1,
      getRangeAt: () => range, toString,
    };
    handler._lastMouseUpInteractionId = 1;
    handler.lastMouseUpEvent = { target: safe };

    handler.handleClick({ button: 0, detail: 2, target: safe });

    expect(toString).not.toHaveBeenCalled();
  });

  it('rechecks selection endpoints after asynchronous restore ownership resolves', async () => {
    const paragraph = document.createElement('p');
    paragraph.textContent = 'ordinary';
    const safe = paragraph.firstChild;
    const sensitive = document.createElement('input');
    sensitive.setAttribute('autocomplete', 'one-time-code');
    fixture.append(paragraph, sensitive);
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const toString = vi.fn(() => 'ordinary');
    selection = {
      anchorNode: safe, focusNode: safe, rangeCount: 1,
      getRangeAt: () => range, toString,
    };
    let resolveInvalidation;
    const released = {
      restoreConsumed: false, restoreInProgress: false, selectionInteractionId: 5,
      invalidationResult: new Promise((resolve) => { resolveInvalidation = resolve; }),
    };
    handler._lastReleasedPrimaryMouseDown = released;
    handler._lastSelectionInteractionId = 5;
    handler._lastSelectionText = 'ordinary';
    handler._lastSelectionRange = range.cloneRange();
    const processing = handler.processSelection();
    await Promise.resolve();
    const callsBeforeMutation = toString.mock.calls.length;
    selection.anchorNode = safe;
    selection.focusNode = sensitive;
    resolveInvalidation(null);
    await processing;

    expect(toString).toHaveBeenCalledTimes(callsBeforeMutation);
    expect(handler.selectionManager.processSelection).not.toHaveBeenCalled();
  });

  it('does not capture continuation text for a sensitive click selection', () => {
    const safe = document.createElement('span');
    const sensitive = document.createElement('input');
    sensitive.setAttribute('autocomplete', 'cc-csc');
    const toString = vi.fn(() => 'private continuation');
    selection = { anchorNode: safe, focusNode: sensitive, rangeCount: 0, toString };

    expect(handler.getSelectionContinuationTokenForClick({
      button: 0, detail: 3, target: safe,
    })).toBeNull();
    expect(toString).not.toHaveBeenCalled();
    expect(handler._selectionContinuationText).toBeNull();
  });

  it.each(['password', 'url', 'tel', 'number', 'date'])(
    'suppresses ordinary page selection while a disallowed input[type="%s"] is focused', (type) => {
      const input = document.createElement('input');
      input.type = type;
      fixture.append(input);
      input.focus();

      expect(handler.isSelectionInTextField()).toBe(true);
      input.remove();
    });

  it('keeps search inputs recognized for page selection suppression', () => {
    const search = document.createElement('input');
    search.type = 'search';
    fixture.append(search);
    search.focus();

    expect(handler.isSelectionInTextField()).toBe(true);
    search.remove();
  });

  it.each(['before', 'after'])('excludes a field drag when selectionchange fires %s mouseup', async (order) => {
    const { field, page } = createFixture(2);
    page.focus();
    mouse(field, 'handleMouseDown', 'mousedown');
    mouse(field, 'handleMouseMove', 'mousemove');
    selection = fieldSelection;
    if (order === 'before') handler.handleSelectionChange();
    mouse(fixture, 'handleMouseUp', 'mouseup');
    if (order === 'after') handler.handleSelectionChange();

    await vi.advanceTimersByTimeAsync(200);
    expect(handler.selectionManager.processSelection).not.toHaveBeenCalled();

    selection = pageSelection;
    handler.handleSelectionChange();
    await vi.advanceTimersByTimeAsync(handler.debounceDelay);
    expect(handler.selectionManager.processSelection).toHaveBeenCalledWith(
      'ordinary page text', pageSelection, expect.any(Object),
    );
  });

  it('keeps delayed field ownership through mouseup processing without suppressing a matching page selection', async () => {
    const { field, page } = createFixture(2);
    page.firstChild.data = field.value;
    const pageRange = document.createRange();
    pageRange.selectNodeContents(page.firstChild);
    const matchingPageSelection = {
      anchorNode: page.firstChild, focusNode: page.firstChild, rangeCount: 1,
      toString: () => field.value, getRangeAt: () => pageRange,
    };

    selection = fieldSelection;
    mouse(field, 'handleMouseDown', 'mousedown');
    mouse(fixture, 'handleMouseUp', 'mouseup');
    await vi.advanceTimersByTimeAsync(200); // Run the mouseup timeout before delayed selectionchange.

    selection = fieldSelection;
    handler.handleSelectionChange();
    await vi.advanceTimersByTimeAsync(handler.debounceDelay);
    expect(handler.selectionManager.processSelection).not.toHaveBeenCalled();

    selection = matchingPageSelection;
    handler.handleSelectionChange();
    await vi.advanceTimersByTimeAsync(handler.debounceDelay);

    expect(handler.selectionManager.processSelection).toHaveBeenCalledExactlyOnceWith(
      field.value, matchingPageSelection, expect.any(Object),
    );
  });

  it.each([true, false])('respects inherited editability (%s) inside a shadow root', async (inheritsEditability) => {
    const { page } = createFixture(2);
    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', '');
    if (!inheritsEditability) page.setAttribute('contenteditable', 'false');
    page.replaceWith(editor);
    editor.append(page);
    pageSelection.getRangeAt(0).selectNodeContents(page.firstChild);
    selection = pageSelection;
    handler.handleSelectionChange();

    await vi.advanceTimersByTimeAsync(handler.debounceDelay);
    if (inheritsEditability) {
      expect(handler.selectionManager.processSelection).not.toHaveBeenCalled();
    } else {
      expect(handler.selectionManager.processSelection).toHaveBeenCalledExactlyOnceWith(
        'ordinary page text', pageSelection, expect.any(Object),
      );
    }
  });

  it('preserves the typing grace period for input from a shadow text field', () => {
    const { field } = createFixture(2);
    handler._startSelectionPreservation('regular-drag');
    dispatchToHandler(field, 'handleInput', new Event('input', { bubbles: true, composed: true }));
    expect(window.translateItTextFieldTypingElement).toBe(field);
  });

  it.each([[0, 1], [0, 2], [0, 3], [2, 1], [2, 2], [2, 3]])(
    'allows page selection at shadow depth %i for mouse detail %i', async (depth, detail) => {
      const { page } = createFixture(depth);
      mouse(page, 'handleMouseDown', 'mousedown', detail);
      if (detail === 1) mouse(page, 'handleMouseMove', 'mousemove');
      selection = pageSelection;
      handler.handleSelectionChange();
      mouse(page, 'handleMouseUp', 'mouseup', detail);
      if (detail > 1) mouse(page, 'handleClick', 'click', detail);

      await vi.advanceTimersByTimeAsync(200);
      expect(handler.selectionManager.processSelection).toHaveBeenCalledWith(
        'ordinary page text', pageSelection, detail > 1
          ? expect.objectContaining({ displayInteraction: 'multi-click' }) : expect.any(Object),
      );
    },
  );
});

/**
 * Focused tests for diagnostic event-path capture in SimpleTextSelectionHandler.
 *
 * In real browsers, event.composedPath() only returns the full path while the
 * event is being dispatched; afterwards it returns an empty array. The handler
 * must classify the path synchronously inside handleMouseUp and store only
 * primitive diagnostic metadata. Classification must be side-effect-free:
 * it uses direct Element.matches() and never touches the cached
 * ElementDetectionService.isUIElement().
 */
describe('SimpleTextSelectionHandler diagnostic capture', () => {
  it('classifies inside-UI composed path during handleMouseUp and reads stored metadata afterwards', () => {
    const handler = new SimpleTextSelectionHandler();
    ElementDetectionService.getClickedUIElement.mockReturnValue(null);

    // First composedPath() call (during dispatch) returns the real path;
    // later calls return empty, simulating post-dispatch behavior.
    const pathDuringDispatch = [
      document.createElement('div'),
      document.createElement('div')
    ];
    pathDuringDispatch[1].classList.add('translation-window'); // matches UI_ELEMENTS
    let composedPathCalls = 0;
    const event = new MouseEvent('mouseup', { bubbles: true });
    event.composedPath = () => {
      composedPathCalls += 1;
      return composedPathCalls === 1 ? pathDuringDispatch : [];
    };

    handler.handleMouseUp(event);

    // Classified synchronously during handleMouseUp, never re-read afterwards.
    expect(composedPathCalls).toBe(1);
    expect(handler._lastMouseUpDiagnostics).toEqual({
      timestamp: handler.lastMouseEventTime,
      composedPathHasUi: true
    });

    // Inside-window detection behavior is unchanged (driven by
    // getClickedUIElement, not by the diagnostic metadata).
    expect(handler.isClickInsideTranslationWindow()).toBe(false);
    expect(composedPathCalls).toBe(1);
  });

  it('classifies outside-UI composed path as false with the same mechanism', () => {
    const handler = new SimpleTextSelectionHandler();
    ElementDetectionService.getClickedUIElement.mockReturnValue(null);

    const event = new MouseEvent('mouseup', { bubbles: true });
    event.composedPath = () => [document.createElement('div'), document.body];

    handler.handleMouseUp(event);

    expect(handler._lastMouseUpDiagnostics).toEqual({
      timestamp: handler.lastMouseEventTime,
      composedPathHasUi: false
    });
  });

  it('keeps inside-window detection true when the service identifies UI and stores no DOM nodes', () => {
    const handler = new SimpleTextSelectionHandler();
    const uiNode = document.createElement('div');
    ElementDetectionService.getClickedUIElement.mockReturnValue({
      type: 'window',
      element: uiNode
    });

    const event = new MouseEvent('mouseup', { bubbles: true });
    event.composedPath = () => [document.createElement('div'), uiNode];
    handler.handleMouseUp(event);

    expect(handler.isClickInsideTranslationWindow()).toBe(true);
    // Metadata holds primitives only, no event path or DOM nodes.
    expect(Object.values(handler._lastMouseUpDiagnostics).every((v) => typeof v !== 'object')).toBe(true);
  });

  it('never invokes the cached ElementDetectionService.isUIElement for diagnostics', () => {
    const handler = new SimpleTextSelectionHandler();

    const insideEvent = new MouseEvent('mouseup', { bubbles: true });
    insideEvent.composedPath = () => [
      document.createElement('div'),
      Object.assign(document.createElement('div'), { className: 'translation-icon' })
    ];
    handler.handleMouseUp(insideEvent);
    handler.isClickInsideTranslationWindow();

    const outsideEvent = new MouseEvent('mouseup', { bubbles: true });
    outsideEvent.composedPath = () => [document.createElement('span')];
    handler.handleMouseUp(outsideEvent);
    handler.isClickInsideTranslationWindow();

    expect(ElementDetectionService.isUIElement).not.toHaveBeenCalled();
  });
});

describe('verified cross-root drag fallback authorization', () => {
  const resetHandlerSingleton = () => {
    const handler = SimpleTextSelectionHandler.getInstance();
    handler._clearAllTimers();
    SimpleTextSelectionHandler.resetInstance();
  };

  beforeEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.activeElement?.blur?.();
    delete window.translateItNewSelectManager;
    delete window.selectElementManagerInstance;
    ElementDetectionService.isUIElement.mockReset().mockReturnValue(false);
    ElementDetectionService.getClickedUIElement.mockReset().mockReturnValue(null);
    resetHandlerSingleton();
  });
  afterEach(() => {
    resetHandlerSingleton();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const pointerEvent = (type, values = {}) => ({
    type, button: 0, buttons: 1, clientX: 10, clientY: 10, isTrusted: true,
    composedPath: () => [document.body], ...values
  });

  it.each([0, 1300])('authorizes only a changed, trusted drag range regardless of %s ms duration', (duration) => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    const node = document.createTextNode('selected text');
    document.body.append(node);
    const range = document.createRange();
    range.selectNodeContents(node);
    let text = '';
    vi.spyOn(window, 'getSelection').mockImplementation(() => ({
      rangeCount: 1, getRangeAt: () => range, toString: () => text
    }));
    handler.handleMouseDown(pointerEvent('mousedown'));
    if (duration) vi.advanceTimersByTime(duration);
    handler.handleMouseMove(pointerEvent('mousemove', { clientX: 20 }));
    text = 'selected text';
    handler._selectionChangeVersion += 1;
    handler.handleMouseUp(pointerEvent('mouseup', { buttons: 0, clientX: 20 }));
    expect(handler._consumeToolbarReleasePosition(text, null, range)?.verifiedDrag).toBe(true);
    expect(handler._toolbarReleaseCandidate).toBeNull();
    node.remove();
    handler.cleanup();
    vi.useRealTimers();
  });

  it('passes verified drag authorization separately from display interaction', async () => {
    const handler = new SimpleTextSelectionHandler();
    const node = document.createTextNode('selected text');
    document.body.append(node);
    const range = document.createRange();
    range.selectNodeContents(node);
    let text = '';
    const selection = { rangeCount: 1, anchorNode: node, focusNode: node, getRangeAt: () => range, toString: () => text };
    vi.spyOn(window, 'getSelection').mockReturnValue(selection);
    const manager = { processSelection: vi.fn().mockResolvedValue(false) };
    handler.isActive = true;
    handler.selectionManager = manager;
    handler.isSelectionInTextField = () => false;
    handler.isSelectionInsideUI = () => false;
    handler.isSelectElementModeActive = () => false;
    handler._detectSelectionType = () => 'regular-drag';
    handler._startSelectionPreservation = vi.fn();
    handler.handleMouseDown(pointerEvent('mousedown'));
    handler.handleMouseMove(pointerEvent('mousemove', { clientX: 20 }));
    text = 'selected text';
    handler._selectionChangeVersion += 1;
    handler.handleMouseUp(pointerEvent('mouseup', { buttons: 0, clientX: 20 }));
    await handler.processSelection();
    expect(manager.processSelection).toHaveBeenCalledWith(text, selection, expect.objectContaining({
      verifiedDragFragmentFallback: true
    }));
    expect(manager.processSelection.mock.calls[0][2]).not.toHaveProperty('displayInteraction', 'multi-click');
    node.remove();
    handler.cleanup();
  });

  it.each([
    ['positive geometry', 8, rect(100, 135, 1008, 35), true],
    ['invalid geometry', 21, rect(100, 135, 0, 0), false]
  ])('runs the complete cross-root drag pipeline with %s', async (_label, endOffset, geometry, shouldDisplay) => {
    vi.useFakeTimers();
    const fixture = createCrossRootSelection({ textEndpoint: true, endOffset, fragmentLength: 260 });
    const handler = new SimpleTextSelectionHandler();
    const manager = new SelectionManager();
    const eventListener = vi.fn();
    let selectedText = '';
    fixture.selection.toString = () => selectedText;
    vi.spyOn(window, 'getSelection').mockReturnValue(fixture.selection);
    vi.spyOn(ExtensionContextManager, 'isValidSync').mockReturnValue(true);
    vi.stubGlobal('requestAnimationFrame', (callback) => { callback(Date.now()); return 0; });
    vi.spyOn(settingsManager, 'get').mockImplementation((_key, fallback) => fallback);
    vi.spyOn(manager, 'checkExclusion').mockResolvedValue(false);
    vi.spyOn(manager, 'isWindowVisible').mockReturnValue(false);
    mockFragmentGeometry(geometry);
    handler.isActive = true;
    handler.selectionManager = manager;
    pageEventBus.on(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, eventListener);

    const trustedPointer = (type, overrides = {}) => ({
      type,
      target: fixture.container,
      button: 0,
      buttons: 1,
      clientX: 70,
      clientY: 70,
      isTrusted: true,
      composedPath: () => [fixture.container, document.body, document, window],
      ...overrides
    });
    try {
      handler.handleMouseDown(trustedPointer('mousedown'));
      handler.handleMouseMove(trustedPointer('mousemove', { clientX: 90 }));
      selectedText = fixture.selectedText;
      handler.handleSelectionChange();
      expect(handler._selectionChangeVersion).toBe(1);
      clearTimeout(handler.selectionTimeout);
      handler.selectionTimeout = null;
      handler.handleMouseUp(trustedPointer('mouseup', { buttons: 0, clientX: 70, clientY: 70 }));
      expect(handler._toolbarReleaseCandidate).toEqual(expect.objectContaining({ verifiedDrag: true, selectedTextAtRelease: fixture.selectedText }));
      expect(handler.isSelectElementModeActive()).toBeFalsy();
      expect(handler.isSelectionInTextField()).toBe(false);
      expect(handler.isSelectionInsideUI(fixture.selection)).toBe(false);
      await vi.advanceTimersByTimeAsync(50);
      expect(handler._mouseUpTimeout).toBeNull();
      expect(handler._toolbarReleaseCandidate).toBeNull();

      if (shouldDisplay) {
        expect(fixture.selectedText).toHaveLength(268);
        expect(eventListener).toHaveBeenCalledOnce();
        const payload = eventListener.mock.calls[0][0];
        expect(payload).toEqual(expect.objectContaining({
          text: fixture.selectedText,
          position: null,
          toolbarPosition: { x: 70, y: 80, _isViewportRelative: false }
        }));
        expect(payload).not.toHaveProperty('verifiedDragFragmentFallback');
        expect(payload.options).not.toHaveProperty('verifiedDragFragmentFallback');
      } else {
        expect(eventListener).not.toHaveBeenCalled();
      }
    } finally {
      pageEventBus.off(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, eventListener);
      handler._clearAllTimers();
      handler.cleanup();
      manager.cleanup();
      fixture.container.remove();
    }
  });

  it.each([
    ['synthetic press', { down: { isTrusted: false } }],
    ['synthetic move', { move: { isTrusted: false } }],
    ['synthetic release', { up: { isTrusted: false } }],
    ['missing held primary button', { move: { buttons: 0 } }],
    ['zero movement', { move: { clientX: 10 } }],
    ['UI path', { move: { composedPath: () => [Object.assign(document.createElement('div'), { className: 'translation-window' })] } }],
    ['unknown move path', { move: { composedPath: undefined } }],
    ['UI press path', { down: { composedPath: () => [Object.assign(document.createElement('div'), { className: 'translation-window' })] } }],
    ['unknown press path', { down: { composedPath: undefined } }],
    ['UI release path', { up: { composedPath: () => [Object.assign(document.createElement('div'), { className: 'translation-window' })] } }],
    ['unknown release path', { up: { composedPath: undefined } }]
  ])('does not authorize %s', (_label, overrides) => {
    const handler = new SimpleTextSelectionHandler();
    const node = document.createTextNode('selected text');
    document.body.append(node);
    const range = document.createRange();
    range.selectNodeContents(node);
    let text = '';
    vi.spyOn(window, 'getSelection').mockImplementation(() => ({ rangeCount: 1, getRangeAt: () => range, toString: () => text }));
    handler.handleMouseDown(pointerEvent('mousedown', overrides.down));
    handler.handleMouseMove(pointerEvent('mousemove', { clientX: 20, ...overrides.move }));
    text = 'selected text';
    handler._selectionChangeVersion += 1;
    handler.handleMouseUp(pointerEvent('mouseup', { buttons: 0, clientX: 20, ...overrides.up }));
    expect(handler._consumeToolbarReleasePosition(text, null, range)?.verifiedDrag).not.toBe(true);
    node.remove();
    handler.cleanup();
  });

  it('does not authorize when selectionchange version did not advance', () => {
    const handler = new SimpleTextSelectionHandler();
    const node = document.createTextNode('selected text');
    document.body.append(node);
    const range = document.createRange();
    range.selectNodeContents(node);
    vi.spyOn(window, 'getSelection').mockReturnValue({ rangeCount: 1, getRangeAt: () => range, toString: () => 'selected text' });
    handler.handleMouseDown(pointerEvent('mousedown'));
    handler.handleMouseMove(pointerEvent('mousemove', { clientX: 20 }));
    handler.handleMouseUp(pointerEvent('mouseup', { buttons: 0, clientX: 20 }));
    expect(handler._consumeToolbarReleasePosition('selected text', null, range)?.verifiedDrag).not.toBe(true);
    node.remove();
    handler.cleanup();
  });

  it.each(['text', 'range'])('rejects a %s changed after trusted release', (change) => {
    const handler = new SimpleTextSelectionHandler();
    const node = document.createTextNode('selected text');
    document.body.append(node);
    const range = document.createRange();
    range.selectNodeContents(node);
    const replacementRange = range.cloneRange();
    replacementRange.setStart(node, 1);
    let text = 'selected text';
    let currentRange = range;
    vi.spyOn(window, 'getSelection').mockImplementation(() => ({ rangeCount: 1, getRangeAt: () => currentRange, toString: () => text }));
    handler.handleMouseDown(pointerEvent('mousedown'));
    handler.handleMouseMove(pointerEvent('mousemove', { clientX: 20 }));
    handler._selectionChangeVersion += 1;
    handler.handleMouseUp(pointerEvent('mouseup', { buttons: 0, clientX: 20 }));
    if (change === 'text') text = 'replaced text';
    else currentRange = replacementRange;
    expect(handler._consumeToolbarReleasePosition(text, null, currentRange)?.verifiedDrag).not.toBe(true);
    node.remove();
    handler.cleanup();
  });

  it('invalidates an earlier drag candidate when a newer press replaces it', () => {
    const handler = new SimpleTextSelectionHandler();
    const node = document.createTextNode('selected text');
    document.body.append(node);
    const range = document.createRange();
    range.selectNodeContents(node);
    vi.spyOn(window, 'getSelection').mockReturnValue({ rangeCount: 1, getRangeAt: () => range, toString: () => 'selected text' });
    handler.handleMouseDown(pointerEvent('mousedown'));
    handler.handleMouseMove(pointerEvent('mousemove', { clientX: 20 }));
    handler._selectionChangeVersion += 1;
    handler.handleMouseUp(pointerEvent('mouseup', { buttons: 0, clientX: 20 }));
    handler.handleMouseDown(pointerEvent('mousedown', { clientX: 30 }));
    expect(handler._toolbarReleaseCandidate).toBeNull();
    expect(handler._consumeToolbarReleasePosition('selected text', null, range)).toBeNull();
    node.remove();
    handler.cleanup();
  });

  it('clears drag authorization on keyboard interaction and cleanup', () => {
    const handler = new SimpleTextSelectionHandler();
    handler._toolbarReleaseCandidate = { verifiedDrag: true };
    handler._primaryMouseDown = { verifiedDragMovement: true };
    handler.handleKeyDown({ key: 'a', ctrlKey: false, metaKey: false, shiftKey: false, target: document.body });
    expect(handler._toolbarReleaseCandidate).toBeNull();
    expect(handler._primaryMouseDown).toBeNull();
    handler._toolbarReleaseCandidate = { verifiedDrag: true };
    handler._primaryMouseDown = { verifiedDragMovement: true };
    handler.cleanup();
    expect(handler._toolbarReleaseCandidate).toBeNull();
    expect(handler._primaryMouseDown).toBeNull();
  });

  it('rejects a release range whose boundaries mutate with the DOM after release', () => {
    const handler = new SimpleTextSelectionHandler();
    const node = document.createTextNode('selected text');
    document.body.append(node);
    const range = document.createRange();
    range.selectNodeContents(node);
    vi.spyOn(window, 'getSelection').mockReturnValue({ rangeCount: 1, getRangeAt: () => range, toString: () => 'selected text' });
    handler.handleMouseDown(pointerEvent('mousedown'));
    handler.handleMouseMove(pointerEvent('mousemove', { clientX: 20 }));
    handler._selectionChangeVersion += 1;
    handler.handleMouseUp(pointerEvent('mouseup', { buttons: 0, clientX: 20 }));
    expect(handler._toolbarReleaseCandidate.rangeAtRelease).toEqual({
      startContainer: node, startOffset: 0, endContainer: node, endOffset: 'selected text'.length
    });
    node.data = 's';
    expect(handler._consumeToolbarReleasePosition('selected text', null, range)?.verifiedDrag).not.toBe(true);
    node.remove();
    handler.cleanup();
  });
});

describe('SimpleTextSelectionHandler toolbar release position', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('uses a recent primary release after delayed selectionchange, including frame coordinates', () => {
    const handler = new SimpleTextSelectionHandler();
    let selectedText = '';
    vi.spyOn(window, 'getSelection').mockImplementation(() => ({ toString: () => selectedText }));
    vi.spyOn(window, 'top', 'get').mockReturnValue({});
    vi.spyOn(window, 'scrollX', 'get').mockReturnValue(40);
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(70);

    handler.handleMouseDown(new MouseEvent('mousedown', { button: 0 }));
    handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 25, clientY: 35 }));
    selectedText = 'selected';
    handler.isActive = true;
    handler.selectionManager = {};
    handler.handleSelectionChange();
    clearTimeout(handler.selectionTimeout);

    expect(handler._consumeToolbarReleasePosition(selectedText)).toEqual({ position: {
      x: 25,
      y: 45,
      _isViewportRelative: true
    }, verifiedDrag: false });
    expect(handler._toolbarReleaseCandidate).toBeNull();
  });

  it('restores an unchanged range once only when its matching press canceled a pending display', async () => {
    const handler = new SimpleTextSelectionHandler();
    const textNode = document.createTextNode('same selection');
    document.body.append(textNode);
    const range = document.createRange();
    range.selectNodeContents(textNode);
    const selection = {
      anchorNode: textNode,
      rangeCount: 1,
      toString: () => 'same selection',
      getRangeAt: () => range,
    };
    const result = { valid: true, cancelledPendingDisplay: true, canRestore: true, requestVersion: 9 };
    const processSelection = vi.fn().mockResolvedValue(false);
    handler.isActive = true;
    handler.selectionManager = { processSelection };
    handler._lastSelectionRange = range.cloneRange();
    handler._lastSelectionText = 'same selection';
    vi.spyOn(window, 'getSelection').mockReturnValue(selection);
    vi.spyOn(handler, 'getWindowsManager').mockReturnValue({
      invalidatePendingShows: vi.fn(() => result),
    });
    vi.spyOn(handler, 'isSelectElementModeActive').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInTextField').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInsideUI').mockReturnValue(false);
    vi.spyOn(handler, '_detectSelectionType').mockReturnValue('default');
    vi.spyOn(handler, '_startSelectionPreservation').mockImplementation(() => {});

    try {
      handler.handleMouseDown(trustedMouseDown());
      handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 25, clientY: 35 }));
      await handler.processSelection();

      expect(processSelection.mock.calls[0][2]).toMatchObject({
        selectionInteractionId: handler._lastSelectionInteractionId,
        pendingDisplayRestore: {
          canRestore: true,
          requestVersion: 9,
          selectionInteractionId: handler._lastSelectionInteractionId,
        },
        toolbarPosition: { x: 25, y: 45, _isViewportRelative: false },
      });

      await handler.processSelection();
      expect(processSelection.mock.calls[1][2]).not.toHaveProperty('pendingDisplayRestore');
      expect(processSelection.mock.calls[1][2]).not.toHaveProperty('selectionInteractionId');
    } finally {
      handler._clearAllTimers();
      textNode.remove();
    }
  });

  it('rejects a late restore reply if the live selection range changes while waiting', async () => {
    const handler = new SimpleTextSelectionHandler();
    const textNode = document.createTextNode('same selection');
    document.body.append(textNode);
    const range = document.createRange();
    range.selectNodeContents(textNode);
    const selection = {
      anchorNode: textNode,
      rangeCount: 1,
      toString: () => 'same selection',
      getRangeAt: () => range,
    };
    let resolveInvalidation;
    const invalidationResult = new Promise((resolve) => { resolveInvalidation = resolve; });
    const processSelection = vi.fn();
    handler.isActive = true;
    handler.selectionManager = { processSelection };
    handler._lastSelectionRange = range.cloneRange();
    handler._lastSelectionText = 'same selection';
    vi.spyOn(window, 'getSelection').mockReturnValue(selection);
    vi.spyOn(handler, 'getWindowsManager').mockReturnValue({
      invalidatePendingShows: vi.fn(() => invalidationResult),
    });
    vi.spyOn(handler, 'isSelectElementModeActive').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInTextField').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInsideUI').mockReturnValue(false);
    vi.spyOn(handler, '_detectSelectionType').mockReturnValue('default');
    vi.spyOn(handler, '_startSelectionPreservation').mockImplementation(() => {});

    try {
      handler.handleMouseDown(trustedMouseDown());
      handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 25, clientY: 35 }));
      const pendingSelection = handler.processSelection();
      range.setEnd(textNode, 5);
      resolveInvalidation({ valid: true, cancelledPendingDisplay: true, canRestore: true, requestVersion: 9 });
      await pendingSelection;

      expect(processSelection).not.toHaveBeenCalled();
    } finally {
      handler._clearAllTimers();
      textNode.remove();
    }
  });

  it('keeps the release candidate owned by the pending restore while duplicate processing arrives', async () => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    const span = document.createElement('span');
    const textNode = document.createTextNode('same selection');
    span.append(textNode);
    document.body.append(span);
    const range = document.createRange();
    range.selectNodeContents(textNode);
    const selection = {
      anchorNode: textNode,
      rangeCount: 1,
      toString: () => 'same selection',
      getRangeAt: () => range,
    };
    let resolveInvalidation;
    const invalidationResult = new Promise((resolve) => { resolveInvalidation = resolve; });
    const processSelection = vi.fn().mockResolvedValue(false);
    handler.isActive = true;
    handler.selectionManager = { processSelection };
    handler._lastSelectionRange = range.cloneRange();
    handler._lastSelectionText = 'same selection';
    handler._lastSelectionTarget = span;
    vi.spyOn(window, 'getSelection').mockReturnValue(selection);
    vi.spyOn(handler, 'getWindowsManager').mockReturnValue({
      invalidatePendingShows: vi.fn(() => invalidationResult),
    });
    vi.spyOn(handler, 'isSelectElementModeActive').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInTextField').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInsideUI').mockReturnValue(false);
    vi.spyOn(handler, '_detectSelectionType').mockReturnValue('default');
    vi.spyOn(handler, '_startSelectionPreservation').mockImplementation(() => {});

    try {
      handler.handleMouseDown(trustedMouseDown());
      const mouseUp = new MouseEvent('mouseup', { button: 0, clientX: 25, clientY: 35 });
      Object.defineProperty(mouseUp, 'target', { value: span });
      handler.handleMouseUp(mouseUp);
      const releaseCandidate = handler._toolbarReleaseCandidate;
      const owningSelection = handler.processSelection();

      expect(handler._lastReleasedPrimaryMouseDown.restoreConsumed).toBe(true);
      expect(handler._lastReleasedPrimaryMouseDown.restoreInProgress).toBe(true);
      expect(releaseCandidate).not.toBeNull();

      await handler.processSelection();
      expect(processSelection).not.toHaveBeenCalled();
      expect(handler._toolbarReleaseCandidate).toBe(releaseCandidate);

      resolveInvalidation({
        valid: true, cancelledPendingDisplay: true, canRestore: true, requestVersion: 27,
      });
      await owningSelection;

      expect(processSelection).toHaveBeenCalledTimes(1);
      expect(processSelection.mock.calls[0][2]).toMatchObject({
        pendingDisplayRestore: {
          canRestore: true,
          requestVersion: 27,
          selectionInteractionId: handler._lastSelectionInteractionId,
        },
        toolbarPosition: { x: 25, y: 45, _isViewportRelative: false },
      });
      expect(handler._toolbarReleaseCandidate).toBeNull();
      expect(handler._lastReleasedPrimaryMouseDown.restoreInProgress).toBe(false);

      await handler.processSelection();
      expect(processSelection).toHaveBeenCalledTimes(2);
      expect(processSelection.mock.calls[1][2]).not.toHaveProperty('pendingDisplayRestore');
      expect(processSelection.mock.calls[1][2]).not.toHaveProperty('toolbarPosition');
    } finally {
      handler._clearAllTimers();
      vi.clearAllTimers();
      span.remove();
    }
  });

  it('allows a new interaction while an older restore is pending and rejects the old reply', async () => {
    const handler = new SimpleTextSelectionHandler();
    const oldNode = document.createTextNode('old selection');
    const newNode = document.createTextNode('new selection');
    document.body.append(oldNode, newNode);
    const oldRange = document.createRange();
    oldRange.selectNodeContents(oldNode);
    const newRange = document.createRange();
    newRange.selectNodeContents(newNode);
    let range = oldRange;
    let text = 'old selection';
    const selection = {
      get anchorNode() { return range.startContainer; },
      get rangeCount() { return 1; },
      toString: () => text,
      getRangeAt: () => range,
    };
    let resolveOldInvalidation;
    const oldInvalidation = new Promise((resolve) => { resolveOldInvalidation = resolve; });
    const successfulInvalidation = Promise.resolve({
      valid: true, cancelledPendingDisplay: true, canRestore: true, requestVersion: 28,
    });
    const processSelection = vi.fn().mockResolvedValue(false);
    handler.isActive = true;
    handler.selectionManager = { processSelection };
    handler._lastSelectionRange = oldRange.cloneRange();
    handler._lastSelectionText = 'old selection';
    vi.spyOn(window, 'getSelection').mockReturnValue(selection);
    vi.spyOn(handler, 'getWindowsManager').mockReturnValue({
      invalidatePendingShows: vi.fn()
        .mockReturnValueOnce(oldInvalidation)
        .mockReturnValueOnce(successfulInvalidation),
    });
    vi.spyOn(handler, 'isSelectElementModeActive').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInTextField').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInsideUI').mockReturnValue(false);
    vi.spyOn(handler, '_detectSelectionType').mockReturnValue('default');
    vi.spyOn(handler, '_startSelectionPreservation').mockImplementation(() => {});

    try {
      handler.handleMouseDown(trustedMouseDown());
      handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 15, clientY: 25 }));
      const oldRestore = handler.processSelection();

      range = newRange;
      text = 'new selection';
      handler._lastSelectionRange = oldRange.cloneRange();
      handler._lastSelectionText = 'old selection';
      handler.handleMouseDown(trustedMouseDown());
      handler._selectionChangeVersion += 1;
      handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 45, clientY: 55 }));
      await handler.processSelection();

      expect(processSelection).toHaveBeenCalledTimes(1);
      expect(processSelection.mock.calls[0][0]).toBe('new selection');
      expect(processSelection.mock.calls[0][2]).toMatchObject({
        toolbarPosition: { x: 45, y: 65, _isViewportRelative: false },
      });
      expect(processSelection.mock.calls[0][2]).not.toHaveProperty('pendingDisplayRestore');

      resolveOldInvalidation({
        valid: true, cancelledPendingDisplay: true, canRestore: true, requestVersion: 27,
      });
      await oldRestore;
      expect(processSelection).toHaveBeenCalledTimes(1);
      expect(handler._toolbarReleaseCandidate).toBeNull();
    } finally {
      handler._clearAllTimers();
      oldNode.remove();
      newNode.remove();
    }
  });

  it.each([
    ['selectionchange-before-mouseup', true],
    ['selectionchange-before-mouseup', false],
    ['selectionchange-after-mouseup', true],
    ['selectionchange-after-mouseup', false],
  ])('uses the verified triple-click release for an expanded selection (%s, topFrame=%s)', async (order, isTopFrame) => {
    vi.useFakeTimers();
    SimpleTextSelectionHandler.resetInstance();
    const handler = new SimpleTextSelectionHandler();
    const paragraph = document.createElement('p');
    const span = document.createElement('span');
    const textNode = document.createTextNode('word then rest');
    span.append(textNode);
    paragraph.append(span);
    document.body.append(paragraph);

    const wordRange = document.createRange();
    wordRange.setStart(textNode, 0);
    wordRange.setEnd(textNode, 4);
    const paragraphRange = document.createRange();
    paragraphRange.selectNodeContents(paragraph);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(wordRange);
    vi.spyOn(window, 'getSelection').mockReturnValue(selection);
    vi.spyOn(window, 'top', 'get').mockReturnValue(isTopFrame ? window : {});
    vi.spyOn(window, 'scrollX', 'get').mockReturnValue(40);
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(70);

    const token = { originFrameId: 'release-frame', sequence: 31 };
    const processSelection = vi.fn().mockResolvedValue(false);
    handler.isActive = true;
    handler.isDragging = false;
    handler.shiftKeyPressed = false;
    handler.selectionManager = { processSelection };
    handler._selectionChangeVersion = 0;
    handler._activeSelectionToken = token;
    handler._lastSelectionText = 'word';
    handler._lastSelectionRange = wordRange.cloneRange();
    handler._lastSelectionTarget = span;
    handler._lastMouseUpEvent = { target: span };
    window.iframeClickManager = { crossFrameManager: { frameId: token.originFrameId } };
    vi.spyOn(handler, 'isSelectElementModeActive').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInTextField').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInsideUI').mockReturnValue(false);
    vi.spyOn(handler, '_detectSelectionType').mockReturnValue('default');
    vi.spyOn(handler, '_startSelectionPreservation').mockImplementation(() => {});

    const mouseDown = new MouseEvent('mousedown', { button: 0, detail: 3 });
    Object.defineProperty(mouseDown, 'target', { value: paragraph });
    handler.handleMouseDown(mouseDown);

    if (order === 'selectionchange-before-mouseup') {
      selection.removeAllRanges();
      selection.addRange(paragraphRange);
      handler.handleSelectionChange();
    }

    const mouseUp = new MouseEvent('mouseup', {
      button: 0, clientX: 25, clientY: 35,
      detail: order === 'selectionchange-before-mouseup' ? 3 : 0,
    });
    Object.defineProperty(mouseUp, 'target', { value: paragraph });
    handler.handleMouseUp(mouseUp);

    if (order === 'selectionchange-after-mouseup') {
      selection.removeAllRanges();
      selection.addRange(paragraphRange);
    }
    const click = new MouseEvent('click', { button: 0, detail: 3 });
    Object.defineProperty(click, 'target', { value: paragraph });
    handler.handleClick(click);
    expect(handler.getSelectionContinuationTokenForClick(click)).toBe(token);
    if (order === 'selectionchange-after-mouseup') handler.handleSelectionChange();
    if (handler.selectionTimeout) clearTimeout(handler.selectionTimeout);

    try {
      await handler.processSelection();
      expect(processSelection).toHaveBeenCalledWith('word then rest', selection, expect.objectContaining({
        toolbarPosition: isTopFrame
          ? { x: 65, y: 115, _isViewportRelative: false }
          : { x: 25, y: 45, _isViewportRelative: true },
        selectionContinuationToken: token,
      }));
      expect(handler._toolbarReleaseCandidate).toBeNull();
    } finally {
      handler._clearAllTimers();
      handler.destroy();
      delete window.iframeClickManager;
      paragraph.remove();
    }
  });

  it('adds page scroll only for top-frame cursor coordinates', () => {
    const handler = new SimpleTextSelectionHandler();
    vi.spyOn(window, 'top', 'get').mockReturnValue(window);
    vi.spyOn(window, 'scrollX', 'get').mockReturnValue(40);
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(70);
    handler._toolbarReleaseCandidate = {
      interactionId: 1,
      x: 25, y: 35, timestamp: Date.now(), selectionChangeVersion: 1,
      selectedTextAtRelease: 'selected', selectedTextAtPress: ''
    };
    handler._selectionChangeVersion = 2;
    handler._lastMouseUpInteractionId = 1;

    expect(handler._consumeToolbarReleasePosition('selected')).toEqual({ position: {
      x: 65,
      y: 115,
      _isViewportRelative: false
    }, verifiedDrag: false });
  });

  it.each([2, 3])('accepts a current selection release from a %s-click sequence', (clickCount) => {
    const handler = new SimpleTextSelectionHandler();
    let selectedText = '';
    vi.spyOn(window, 'getSelection').mockImplementation(() => ({ toString: () => selectedText }));
    handler.handleMouseDown(new MouseEvent('mousedown', { button: 0, detail: clickCount }));
    selectedText = 'selected';
    handler._selectionChangeVersion += 1;
    handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, detail: clickCount, clientX: 8, clientY: 9 }));

    expect(handler._consumeToolbarReleasePosition(selectedText)).toEqual({ position: {
      x: 8,
      y: 19,
      _isViewportRelative: false
    }, verifiedDrag: false });
  });

  it('uses release coordinates after a primary drag lasting longer than 1200ms', () => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    let selectedText = '';
    vi.spyOn(window, 'getSelection').mockImplementation(() => ({ toString: () => selectedText }));

    handler.handleMouseDown(new MouseEvent('mousedown', { button: 0 }));
    vi.advanceTimersByTime(1201);
    selectedText = 'long drag selection';
    handler._selectionChangeVersion += 1;
    handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 18, clientY: 24 }));

    expect(handler._consumeToolbarReleasePosition(selectedText)).toEqual({ position: {
      x: 18,
      y: 34,
      _isViewportRelative: false
    }, verifiedDrag: false });
  });

  it('expires a release candidate before delayed processing', () => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    let selectedText = '';
    vi.spyOn(window, 'getSelection').mockImplementation(() => ({ toString: () => selectedText }));

    handler.handleMouseDown(new MouseEvent('mousedown', { button: 0 }));
    selectedText = 'selection';
    handler._selectionChangeVersion += 1;
    handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 18, clientY: 24 }));
    vi.advanceTimersByTime(1201);

    expect(handler._consumeToolbarReleasePosition(selectedText)).toBeNull();
  });

  it('invalidates a release candidate after keyboard interaction', () => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    let selectedText = '';
    vi.spyOn(window, 'getSelection').mockImplementation(() => ({ toString: () => selectedText }));

    handler.handleMouseDown(new MouseEvent('mousedown', { button: 0 }));
    selectedText = 'selection';
    handler._selectionChangeVersion += 1;
    handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 18, clientY: 24 }));
    handler.handleKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));

    expect(handler._consumeToolbarReleasePosition(selectedText)).toBeNull();
  });

  it('rejects unchanged selections, stale releases, secondary clicks, and candidates after key interaction', () => {
    const handler = new SimpleTextSelectionHandler();
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'same' });
    handler.handleMouseDown(new MouseEvent('mousedown', { button: 0 }));
    handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 1, clientY: 2 }));
    handler._selectionChangeVersion += 1;
    expect(handler._consumeToolbarReleasePosition('same')).toBeNull();

    handler.handleMouseDown(new MouseEvent('mousedown', { button: 2 }));
    handler.handleMouseUp(new MouseEvent('mouseup', { button: 2, clientX: 3, clientY: 4 }));
    expect(handler._toolbarReleaseCandidate).toBeNull();

    handler.handleMouseDown(new MouseEvent('mousedown', { button: 0 }));
    handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 5, clientY: 6 }));
    handler._selectionChangeVersion += 1;
    handler._toolbarReleaseCandidate.timestamp -= 1201;
    expect(handler._consumeToolbarReleasePosition('new selection')).toBeNull();

    handler.handleMouseDown(new MouseEvent('mousedown', { button: 0 }));
    handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 5, clientY: 6 }));
    handler.handleKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(handler._consumeToolbarReleasePosition('new selection')).toBeNull();
  });

  it('only passes a new interaction ID for a changed range or verified continuation', async () => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    const text = document.createTextNode('same text same text');
    const oldRange = document.createRange();
    oldRange.setStart(text, 0);
    oldRange.setEnd(text, 9);
    let currentRange = oldRange;
    const selection = {
      anchorNode: text,
      rangeCount: 1,
      toString: () => 'same text',
      getRangeAt: () => currentRange,
    };
    const processSelection = vi.fn().mockResolvedValue(true);
    handler.isActive = true;
    handler.isDragging = false;
    handler.shiftKeyPressed = false;
    handler.selectionManager = { processSelection };
    handler._lastSelectionRange = oldRange.cloneRange();
    handler._lastSelectionText = 'same text';
    vi.spyOn(window, 'getSelection').mockReturnValue(selection);
    vi.spyOn(handler, 'isSelectElementModeActive').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInTextField').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInsideUI').mockReturnValue(false);
    vi.spyOn(handler, '_detectSelectionType').mockReturnValue('default');
    vi.spyOn(handler, '_startSelectionPreservation').mockImplementation(() => {});

    try {
      handler.handleMouseDown(trustedMouseDown());
      const newRange = document.createRange();
      newRange.setStart(text, 10);
      newRange.setEnd(text, 19);
      currentRange = newRange;
      handler._selectionChangeVersion += 1;
      handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 20, clientY: 30 }));
      const firstInteractionId = handler._lastSelectionInteractionId;
      await handler.processSelection();

      expect(processSelection.mock.calls[0][2]).toMatchObject({
        selectionInteractionId: firstInteractionId,
        toolbarPosition: { x: 20, y: 40, _isViewportRelative: false },
      });

      handler.handleMouseDown(trustedMouseDown());
      handler._selectionChangeVersion += 1;
      handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 50, clientY: 60 }));
      await handler.processSelection();
      expect(processSelection.mock.calls[1][2]).not.toHaveProperty('selectionInteractionId');
      expect(processSelection.mock.calls[1][2]).not.toHaveProperty('toolbarPosition');

      handler.handleMouseDown(trustedMouseDown());
      const nextRange = document.createRange();
      nextRange.setStart(text, 0);
      nextRange.setEnd(text, 9);
      currentRange = nextRange;
      handler._selectionChangeVersion += 1;
      handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 70, clientY: 80 }));
      await handler.processSelection();
      expect(processSelection.mock.calls[2][2]).toMatchObject({
        selectionInteractionId: handler._lastSelectionInteractionId,
        toolbarPosition: { x: 70, y: 90, _isViewportRelative: false },
      });
    } finally {
      handler._clearAllTimers();
      vi.clearAllTimers();
      text.remove();
    }
  });

  it('preserves duplicate range identity across an unrelated target without preserving its continuation token', async () => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    const text = document.createTextNode('same text same text');
    const acceptedRange = document.createRange();
    acceptedRange.setStart(text, 0);
    acceptedRange.setEnd(text, 9);
    let currentRange = acceptedRange;
    const selection = {
      anchorNode: text,
      rangeCount: 1,
      toString: () => 'same text',
      getRangeAt: () => currentRange,
    };
    const priorTarget = document.createElement('span');
    const unrelatedTarget = document.createElement('button');
    const activeToken = { originFrameId: 'frame-1', sequence: 44 };
    const processSelection = vi.fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    handler.isActive = true;
    handler.isDragging = false;
    handler.shiftKeyPressed = false;
    handler.selectionManager = { processSelection };
    handler._lastSelectionRange = acceptedRange.cloneRange();
    handler._lastSelectionText = 'same text';
    handler._lastSelectionTarget = priorTarget;
    handler._activeSelectionToken = activeToken;
    handler._continuationClickIssued = true;
    vi.spyOn(window, 'getSelection').mockReturnValue(selection);
    vi.spyOn(handler, 'isSelectElementModeActive').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInTextField').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInsideUI').mockReturnValue(false);
    vi.spyOn(handler, '_detectSelectionType').mockReturnValue('default');
    vi.spyOn(handler, '_startSelectionPreservation').mockImplementation(() => {});

    try {
      handler.handleMouseDown(trustedMouseDown());
      handler._selectionChangeVersion += 1;
      const duplicateMouseUp = new MouseEvent('mouseup', { button: 0 });
      Object.defineProperty(duplicateMouseUp, 'target', { value: unrelatedTarget });
      handler.handleMouseUp(duplicateMouseUp);
      await handler.processSelection();

      const duplicateOptions = processSelection.mock.calls[0][2];
      expect(duplicateOptions).not.toHaveProperty('selectionInteractionId');
      expect(handler._lastSelectionRange).not.toBeNull();
      expect(handler._isSameRange(handler._lastSelectionRange, acceptedRange)).toBe(true);
      expect(handler._lastSelectionText).toBe('same text');
      expect(handler._lastSelectionTarget).toBeNull();
      expect(handler._activeSelectionToken).toBeNull();
      expect(handler._continuationClickIssued).toBe(false);

      handler.handleMouseDown(trustedMouseDown());
      const changedRange = document.createRange();
      changedRange.setStart(text, 10);
      changedRange.setEnd(text, 19);
      currentRange = changedRange;
      handler._selectionChangeVersion += 1;
      handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, clientX: 40, clientY: 50 }));
      await handler.processSelection();

      expect(processSelection.mock.calls[1][2]).toMatchObject({
        selectionInteractionId: handler._lastSelectionInteractionId,
        toolbarPosition: { x: 40, y: 60, _isViewportRelative: false },
      });
    } finally {
      handler._clearAllTimers();
      vi.clearAllTimers();
      text.remove();
    }
  });

  it('hands cursor coordinates to the manager while preserving the selected text', async () => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    const selection = { toString: () => 'selected text', rangeCount: 1 };
    const processSelection = vi.fn().mockResolvedValue();
    handler.isActive = true;
    handler.isDragging = false;
    handler.shiftKeyPressed = false;
    handler.lastMouseUpEvent = null;
    handler.selectionManager = { processSelection };
    handler._toolbarReleaseCandidate = {
      interactionId: 1,
      x: 10, y: 20, timestamp: Date.now(), selectionChangeVersion: 0,
      selectedTextAtRelease: 'selected text', selectedTextAtPress: ''
    };
    handler._lastMouseUpInteractionId = 1;
    handler._lastSelectionInteractionId = null;
    handler._selectionChangeVersion = 1;
    vi.spyOn(window, 'getSelection').mockReturnValue(selection);
    vi.spyOn(handler, 'isSelectElementModeActive').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInTextField').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInsideUI').mockReturnValue(false);

    try {
      await handler.processSelection();

      expect(handler._preservationState.active).toBe(true);
      expect(processSelection).toHaveBeenCalledWith('selected text', selection, {
        ctrlPressed: false,
        shiftPressed: false,
        toolbarPosition: { x: 10, y: 30, _isViewportRelative: false }
      });
    } finally {
      handler._clearPreservationTimer();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('SimpleTextSelectionHandler pending display invalidation', () => {
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    sendMessage.mockClear();
  });

  it('cancels a pending display on a new outside primary selection press while dragging', () => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    const showToolbar = vi.fn();
    const pendingShow = setTimeout(showToolbar, 100);
    const invalidatePendingShows = vi.fn(() => clearTimeout(pendingShow));
    vi.spyOn(handler, 'getWindowsManager').mockReturnValue({ invalidatePendingShows });
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '' });

    handler.handleMouseDown(trustedMouseDown());
    vi.advanceTimersByTime(101);

    expect(handler.isDragging).toBe(true);
    expect(invalidatePendingShows).toHaveBeenCalledOnce();
    expect(showToolbar).not.toHaveBeenCalled();
  });

  it('does not invalidate pending displays for Shift-primary or extension-UI presses', () => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    const invalidatePendingShows = vi.fn();
    vi.spyOn(handler, 'getWindowsManager').mockReturnValue({ invalidatePendingShows });
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '' });

    handler.handleMouseDown(trustedMouseDown({ shiftKey: true }));
    const uiPress = trustedMouseDown({
      composedPath: () => [Object.assign(document.createElement('div'), { className: 'translation-window' })],
    });
    handler.handleMouseDown(uiPress);

    expect(invalidatePendingShows).not.toHaveBeenCalled();
  });

  it('passes stable interaction identity to delayed selection processing and refreshes it on a new press', async () => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    const selection = { toString: () => 'same text', rangeCount: 0 };
    const processSelection = vi.fn().mockResolvedValue(true);
    handler.isActive = true;
    handler.isDragging = false;
    handler.selectionManager = { processSelection };
    vi.spyOn(window, 'getSelection').mockReturnValue(selection);
    vi.spyOn(handler, 'isSelectElementModeActive').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInTextField').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInsideUI').mockReturnValue(false);
    vi.spyOn(handler, '_detectSelectionType').mockReturnValue('default');
    vi.spyOn(handler, '_startSelectionPreservation').mockImplementation(() => {});

    try {
      handler.handleMouseDown(trustedMouseDown());
      handler.handleMouseUp(new MouseEvent('mouseup', { button: 0 }));
      const firstInteractionId = handler._lastSelectionInteractionId;
      await handler.processSelection();
      await handler.processSelection();

      expect(Number.isInteger(firstInteractionId)).toBe(true);
      expect(processSelection.mock.calls[0][2].selectionInteractionId).toBe(firstInteractionId);
      expect(processSelection.mock.calls[1][2].selectionInteractionId).toBe(firstInteractionId);

      handler.handleMouseDown(trustedMouseDown());
      handler.handleMouseUp(new MouseEvent('mouseup', { button: 0 }));
      await handler.processSelection();
      const nextInteractionId = processSelection.mock.calls[2][2].selectionInteractionId;
      expect(nextInteractionId).toBeGreaterThan(firstInteractionId);
    } finally {
      handler._clearAllTimers();
      vi.clearAllTimers();
    }
  });

  it('does not assign fresh selection identity to Shift, UI, or secondary presses', () => {
    const handler = new SimpleTextSelectionHandler();
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '' });

    handler.handleMouseDown(new MouseEvent('mousedown', { button: 0, shiftKey: true }));
    handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, shiftKey: true }));
    expect(handler._lastSelectionInteractionId).toBeNull();

    const uiPress = new MouseEvent('mousedown', { button: 0 });
    uiPress.composedPath = () => [Object.assign(document.createElement('div'), { className: 'translation-window' })];
    handler.handleMouseDown(uiPress);
    handler.handleMouseUp(new MouseEvent('mouseup', { button: 0 }));
    expect(handler._lastSelectionInteractionId).toBeNull();

    handler.handleMouseDown(new MouseEvent('mousedown', { button: 2 }));
    handler.handleMouseUp(new MouseEvent('mouseup', { button: 2 }));
    expect(handler._lastSelectionInteractionId).toBeNull();
  });

  it('clears mouse interaction identity before keyboard selection changes', () => {
    const handler = new SimpleTextSelectionHandler();
    handler._lastSelectionInteractionId = 12;

    handler.handleKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));

    expect(handler._lastSelectionInteractionId).toBeNull();
  });

  it('does not invalidate pending displays from page-dispatched synthetic mousedown events', () => {
    const handler = new SimpleTextSelectionHandler();
    const invalidatePendingShows = vi.fn();
    vi.spyOn(handler, 'getWindowsManager').mockReturnValue({ invalidatePendingShows });
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '' });
    sendMessage.mockClear();

    handler.handleMouseDown(new MouseEvent('mousedown', { button: 0 }));

    expect(invalidatePendingShows).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('uses the top-frame manager from a same-origin child when no local manager exists', () => {
    const handler = new SimpleTextSelectionHandler();
    const invalidatePendingShows = vi.fn();
    const topManager = { invalidatePendingShows, dismiss: vi.fn() };
    vi.spyOn(window, 'top', 'get').mockReturnValue({ windowsManagerInstance: topManager });
    vi.spyOn(handler, 'getWindowsManager').mockReturnValue(null);
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '' });
    const postMessage = vi.spyOn(window, 'postMessage');

    handler.handleMouseDown(trustedMouseDown());

    expect(invalidatePendingShows).toHaveBeenCalledOnce();
    expect(topManager.dismiss).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('invalidates locally and sends a trusted runtime request when top access is cross-origin', async () => {
    const handler = new SimpleTextSelectionHandler();
    const localInvalidate = vi.fn();
    vi.spyOn(window, 'top', 'get').mockImplementation(() => { throw new Error('cross-origin'); });
    vi.spyOn(handler, 'getWindowsManager').mockReturnValue({ invalidatePendingShows: localInvalidate });
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '' });
    const postMessage = vi.spyOn(window, 'postMessage');
    sendMessage.mockClear();

    expect(() => handler.handleMouseDown(trustedMouseDown())).not.toThrow();
    expect(localInvalidate).toHaveBeenCalledOnce();
    const timestamp = localInvalidate.mock.calls[0][0];
    expect(timestamp).toBeTypeOf('number');
    expect(sendMessage).toHaveBeenCalledWith({
      action: MessageActions.INVALIDATE_PENDING_DISPLAY,
      data: { timestamp },
    }, { silent: true });
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('swallows failures from the best-effort runtime invalidation request', () => {
    const handler = new SimpleTextSelectionHandler();
    vi.spyOn(window, 'top', 'get').mockImplementation(() => { throw new Error('cross-origin'); });
    vi.spyOn(handler, 'getWindowsManager').mockReturnValue(null);
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '' });
    sendMessage.mockRejectedValueOnce(new Error('runtime unavailable'));

    expect(() => handler.handleMouseDown(trustedMouseDown())).not.toThrow();
    expect(sendMessage).toHaveBeenCalledOnce();
  });

  it('invalidates both distinct accessible managers without broadcasting', () => {
    const handler = new SimpleTextSelectionHandler();
    const localInvalidate = vi.fn();
    const topInvalidate = vi.fn();
    vi.spyOn(window, 'top', 'get').mockReturnValue({ windowsManagerInstance: { invalidatePendingShows: topInvalidate } });
    vi.spyOn(handler, 'getWindowsManager').mockReturnValue({ invalidatePendingShows: localInvalidate });
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '' });
    const postMessage = vi.spyOn(window, 'postMessage');

    handler.handleMouseDown(trustedMouseDown());

    expect(localInvalidate).toHaveBeenCalledOnce();
    expect(topInvalidate).toHaveBeenCalledOnce();
    expect(topInvalidate).toHaveBeenCalledWith(localInvalidate.mock.calls[0][0]);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('keeps Shift and UI guards when running inside a child frame', () => {
    const handler = new SimpleTextSelectionHandler();
    const invalidatePendingShows = vi.fn();
    vi.spyOn(window, 'top', 'get').mockReturnValue({ windowsManagerInstance: { invalidatePendingShows } });
    vi.spyOn(handler, 'getWindowsManager').mockReturnValue(null);
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '' });
    const postMessage = vi.spyOn(window, 'postMessage');

    handler.handleMouseDown(trustedMouseDown({ shiftKey: true }));
    const uiPress = trustedMouseDown({
      composedPath: () => [Object.assign(document.createElement('div'), { className: 'translation-window' })],
    });
    handler.handleMouseDown(uiPress);
    handler.handleMouseDown(trustedMouseDown({ button: 2 }));

    expect(invalidatePendingShows).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });
});

describe('SimpleTextSelectionHandler enhanced triple-click waiting state', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('processes the final paragraph selection after a three-click drag and clears waiting state', async () => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    let selectedText = 'word';
    const selection = { toString: () => selectedText, rangeCount: 1 };
    const processSelection = vi.fn().mockResolvedValue();
    handler.isActive = true;
    handler.isDragging = false;
    handler.shiftKeyPressed = false;
    handler.selectionManager = { processSelection };
    vi.spyOn(window, 'getSelection').mockReturnValue(selection);
    vi.spyOn(handler, 'isSelectElementModeActive').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInTextField').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInsideUI').mockReturnValue(false);

    handler.handleMouseDown(new MouseEvent('mousedown', { button: 0, detail: 1 }));
    selectedText = 'paragraph one';
    handler.handleSelectionChange();
    vi.advanceTimersByTime(20);
    handler.handleMouseDown(new MouseEvent('mousedown', { button: 0, detail: 2 }));
    expect(handler.isWaitingForDragEnd).toBe(true);
    selectedText = 'paragraph one\nparagraph two';
    handler.handleSelectionChange();
    expect(handler.selectionTimeout).toBeNull();
    vi.advanceTimersByTime(10);
    handler.handleMouseDown(new MouseEvent('mousedown', { button: 0, detail: 3 }));
    selectedText = 'paragraph one\nparagraph two\nparagraph three';
    handler.handleSelectionChange();
    expect(processSelection).not.toHaveBeenCalled();

    handler.handleMouseUp(new MouseEvent('mouseup', { button: 0, detail: 3, clientX: 25, clientY: 35 }));
    await vi.runAllTimersAsync();
    expect(handler.isWaitingForDragEnd).toBe(false);
    expect(processSelection).toHaveBeenCalledTimes(1);
    expect(processSelection).toHaveBeenCalledWith(
      'paragraph one\nparagraph two\nparagraph three', selection,
      expect.objectContaining({ toolbarPosition: { x: 25, y: 45, _isViewportRelative: false } }),
    );
    handler._clearPreservationTimer();
  });

  it('clears stale waiting state before independent mouse or keyboard selection', () => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    handler.lastTripleClickTime = Date.now() - 500;
    handler.isWaitingForDragEnd = true;
    handler.handleMouseDown(new MouseEvent('mousedown', { button: 0 }));
    expect(handler.isWaitingForDragEnd).toBe(false);

    handler.isWaitingForDragEnd = true;
    handler.isDragging = false;
    handler.handleKeyDown(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(handler.isWaitingForDragEnd).toBe(false);
  });

  it.each([true, false])('ignores legacy persisted enhanced-triple-click setting=%s on activation', async (legacyValue) => {
    vi.useFakeTimers();
    SimpleTextSelectionHandler.resetInstance();
    const getSetting = vi.spyOn(settingsManager, 'get').mockImplementation((key, fallback) =>
      key === 'ENHANCED_TRIPLE_CLICK_DRAG' ? legacyValue : fallback,
    );
    const handler = SimpleTextSelectionHandler.getInstance();
    try {
      expect(await handler.activate()).toBe(true);
      expect(getSetting.mock.calls.some(([key]) => key === 'ENHANCED_TRIPLE_CLICK_DRAG')).toBe(false);

      vi.advanceTimersByTime(1);
      handler.handleMouseDown(new MouseEvent('mousedown', { button: 0, detail: 1 }));
      vi.advanceTimersByTime(10);
      handler.handleMouseDown(new MouseEvent('mousedown', { button: 0, detail: 2 }));
      expect(handler.isWaitingForDragEnd).toBe(true);

      await handler.deactivate();
      expect(handler.isWaitingForDragEnd).toBe(false);
    } finally {
      SimpleTextSelectionHandler.resetInstance();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('creates a continuation only from a primary native third-click expansion', () => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    const paragraph = document.createElement('p');
    const span = document.createElement('span');
    const textNode = document.createTextNode('word then rest');
    span.append(textNode);
    paragraph.append(span);
    document.body.append(paragraph);
    const oldRange = document.createRange();
    oldRange.setStart(textNode, 0);
    oldRange.setEnd(textNode, 4);
    handler._lastSelectionRange = oldRange.cloneRange();
    handler._lastSelectionTarget = span;
    handler._activeSelectionToken = { originFrameId: 'stable-frame', sequence: 12 };
    window.iframeClickManager = { crossFrameManager: { frameId: 'stable-frame' } };
    const expanded = document.createRange();
    expanded.selectNodeContents(paragraph);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(expanded);

    const click = new MouseEvent('click', { button: 0, detail: 3 });
    Object.defineProperty(click, 'target', { value: paragraph });

    expect(handler.getSelectionContinuationTokenForClick(click)).toEqual(handler._activeSelectionToken);
    expect(window.__translateItPendingSelectionContinuationToken).toEqual(handler._activeSelectionToken);
    expect(handler.getSelectionContinuationTokenForClick(click)).toBeNull();
    expect(window.__translateItPendingSelectionContinuationToken).toBeNull();
    handler._clearAllTimers();
    delete window.iframeClickManager;
    paragraph.remove();
  });

  it.each([
    ['selectionchange-before-click', 2],
    ['selectionchange-before-click', 3],
    ['click-before-selectionchange', 2],
    ['click-before-selectionchange', 3],
  ])('routes multi-click stabilization through debounced processing (%s, detail %i)', async (order, detail) => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    const target = document.createElement('p');
    document.body.append(target);
    const text = document.createTextNode('selected text');
    target.append(text);
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, text.length);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    handler.lastMouseUpEvent = { target };
    handler._lastMouseUpInteractionId = 12;
    handler.isActive = true;
    handler.isDragging = false;
    handler.isWaitingForDragEnd = false;
    handler.shiftKeyPressed = false;
    const selectionProcessing = vi.fn().mockResolvedValue(false);
    handler.selectionManager = { processSelection: selectionProcessing };
    handler._selectionChangeVersion = 4;
    vi.spyOn(handler, 'isSelectElementModeActive').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInTextField').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInsideUI').mockReturnValue(false);
    vi.spyOn(handler, '_detectSelectionType').mockReturnValue('default');
    const click = new MouseEvent('click', { button: 0, detail });
    Object.defineProperty(click, 'target', { value: target });

    try {
      if (order === 'selectionchange-before-click') handler.handleSelectionChange();
      handler.handleClick(click);
      if (order === 'click-before-selectionchange') handler.handleSelectionChange();

      await vi.advanceTimersByTimeAsync(handler.debounceDelay);

      expect(selectionProcessing).toHaveBeenCalledWith(
        'selected text',
        selection,
        expect.objectContaining({ displayInteraction: 'multi-click' }),
      );
      expect(handler._lastNativeClickContext).toBeNull();
    } finally {
      handler._clearPreservationTimer();
      vi.clearAllTimers();
      target.remove();
      vi.useRealTimers();
    }
  });

  it('fails closed for stale versions, mismatched selections, targets, or mouse interactions', () => {
    const handler = new SimpleTextSelectionHandler();
    const firstTarget = document.createElement('p');
    const secondTarget = document.createElement('p');
    const firstText = document.createTextNode('first');
    const secondText = document.createTextNode('second');
    firstTarget.append(firstText);
    secondTarget.append(secondText);
    document.body.append(firstTarget, secondTarget);
    const firstRange = document.createRange();
    firstRange.selectNodeContents(firstTarget);
    const secondRange = document.createRange();
    secondRange.selectNodeContents(secondTarget);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(firstRange);
    handler.lastMouseUpEvent = { target: firstTarget };
    handler._lastMouseUpInteractionId = 9;
    handler._selectionChangeVersion = 3;
    const click = new MouseEvent('click', { button: 0, detail: 2 });
    Object.defineProperty(click, 'target', { value: firstTarget });
    handler.handleClick(click);

    selection.removeAllRanges();
    selection.addRange(secondRange);
    handler._selectionChangeVersion += 2;
    handler.lastMouseEventTime = Date.now();
    expect(handler._getDisplayInteraction('post-drag-selection', selection)).toBeNull();

    handler.lastMouseUpEvent = { target: secondTarget };
    handler._lastMouseUpInteractionId = 10;
    handler.handleClick(click);
    expect(handler._lastNativeClickContext).toBeNull();
    expect(handler._getDisplayInteraction('regular-drag', selection)).toBe('regular-drag');
    expect(handler._getDisplayInteraction('shift-click', selection)).toBe('shift-click');
    expect(handler._getDisplayInteraction('keyboard-selection')).toBe('keyboard-selection');
    firstTarget.remove();
    secondTarget.remove();
  });

  it('retains the active icon token and range when duplicate selection processing does not display a new icon', async () => {
    const handler = new SimpleTextSelectionHandler();
    const token = { originFrameId: 'stable-frame', sequence: 22 };
    const target = document.createElement('p');
    const textNode = document.createTextNode('word then rest');
    target.append(textNode);
    document.body.append(target);
    const priorRange = document.createRange();
    priorRange.setStart(textNode, 0);
    priorRange.setEnd(textNode, 4);
    handler._activeSelectionToken = token;
    handler._lastSelectionText = 'word';
    handler._lastSelectionRange = priorRange.cloneRange();
    handler._lastSelectionTarget = target;
    handler.lastMouseUpEvent = { target };
    handler._lastMouseUpInteractionId = 5;
    handler._lastNativeClickContext = {
      detail: 2, target, range: priorRange.cloneRange(), text: 'word', timestamp: Date.now(),
      interactionId: 5, selectionChangeVersion: handler._selectionChangeVersion,
    };
    handler.isActive = true;
    handler.isDragging = false;
    handler.shiftKeyPressed = false;
    handler.lastKeyEventTime = 0;
    handler.lastMouseEventTime = Date.now();
    handler.selectionManager = { processSelection: vi.fn().mockResolvedValue(false) };
    window.iframeClickManager = { crossFrameManager: { frameId: 'stable-frame' } };
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(priorRange);
    vi.spyOn(window, 'getSelection').mockReturnValue(selection);
    vi.spyOn(handler, 'isSelectElementModeActive').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInTextField').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInsideUI').mockReturnValue(false);
    vi.spyOn(handler, '_detectSelectionType').mockReturnValue('default');
    vi.spyOn(handler, '_startSelectionPreservation').mockImplementation(() => {});

    await handler.processSelection();

    expect(handler._activeSelectionToken).toEqual(token);
    expect(handler._lastSelectionRange.toString()).toBe('word');
    expect(handler.selectionManager.processSelection).toHaveBeenCalledWith(
      'word', selection, expect.objectContaining({ displayInteraction: 'multi-click' }),
    );
    const expanded = document.createRange();
    expanded.selectNodeContents(target);
    selection.removeAllRanges();
    selection.addRange(expanded);
    const click = new MouseEvent('click', { button: 0, detail: 3 });
    Object.defineProperty(click, 'target', { value: target });
    expect(handler.getSelectionContinuationTokenForClick(click)).toEqual(token);
    target.remove();
    delete window.iframeClickManager;
    handler._clearPreservationTimer();
  });

  it('clears waiting state when mouseup processing rejects and on deactivation', async () => {
    vi.useFakeTimers();
    const handler = new SimpleTextSelectionHandler();
    handler.isWaitingForDragEnd = true;
    handler.isDragging = false;
    handler.selectionManager = {};
    handler.isActive = true;
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'selected' });
    vi.spyOn(handler, '_detectSelectionType').mockReturnValue('default');
    vi.spyOn(handler, '_startSelectionPreservation').mockImplementation(() => {});
    vi.spyOn(handler, 'processSelection').mockRejectedValue(new Error('failed'));
    vi.spyOn(handler, 'isSelectElementModeActive').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInTextField').mockReturnValue(false);
    vi.spyOn(handler, 'isSelectionInsideUI').mockReturnValue(false);

    handler.handleMouseUp(new MouseEvent('mouseup', { button: 0 }));
    await vi.runAllTimersAsync();
    expect(handler.isWaitingForDragEnd).toBe(false);

    handler.isWaitingForDragEnd = true;
    handler._activeSelectionToken = { originFrameId: 'frame', sequence: 1 };
    handler._lastSelectionTarget = document.body;
    handler.selectionManager = { dismissWindow: vi.fn(), cleanup: vi.fn() };
    await handler.deactivate();
    expect(handler.isWaitingForDragEnd).toBe(false);
    expect(handler._activeSelectionToken).toBeNull();
    expect(handler._lastSelectionTarget).toBeNull();
  });
});

/**
 * Regression tests for the floating Translation Window Body click dismissal bug.
 *
 * An inside-Body click clears the page selection, and the debounced
 * selectionchange processing runs with an empty selection. Dismissal must not
 * happen when the pointer interaction began inside extension UI, even when the
 * mouseup is not yet recorded (or never reaches the bubble-phase listener
 * because it is stopped inside the UI's shadow DOM). A genuine outside
 * interaction must still dismiss immediately.
 */
describe('SimpleTextSelectionHandler body-click dismissal regression', () => {
  let getSelectionSpy;

  const uiBody = Object.assign(document.createElement('div'), { className: 'translation-window' });
  const uiHeader = document.createElement('div');
  uiHeader.setAttribute('data-translation-window', '');

  function makePointerEvent(path) {
    const event = new Event('pointerdown', { bubbles: true, composed: true });
    event.composedPath = () => path;
    return event;
  }

  function setupEmptySelection() {
    handler.isActive = true;
    handler.selectionManager = { dismissWindow: vi.fn() };
    handler.lastMouseUpEvent = null;
    handler.lastMouseEventTime = 0;
    handler.isDragging = false;
    handler.shiftKeyPressed = false;
    getSelectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '' });
  }

  afterEach(() => {
    if (getSelectionSpy) getSelectionSpy.mockRestore();
    handler._lastUiPointerInteraction = null;
  });

  const handler = new SimpleTextSelectionHandler();

  it('does not dismiss on Body-first click with empty-selection processing before mouseup', async () => {
    setupEmptySelection();

    // Pointer interaction begins inside the window Body; the mouseup has not
    // been recorded yet (processing runs first / mouseup never arrives).
    handler.handleUiPointerDownCapture(makePointerEvent([document.createElement('div'), uiBody]));
    await handler.processSelection();

    expect(handler.selectionManager.dismissWindow).not.toHaveBeenCalled();
  });

  it('does not dismiss after header interaction followed by Body click', async () => {
    setupEmptySelection();

    handler.handleUiPointerDownCapture(makePointerEvent([document.createElement('div'), uiHeader]));
    handler.handleUiPointerDownCapture(makePointerEvent([document.createElement('div'), uiBody]));
    await handler.processSelection();

    expect(handler.selectionManager.dismissWindow).not.toHaveBeenCalled();
  });

  it('dismisses immediately on a genuine outside interaction despite a stale inside-UI mouseup', async () => {
    setupEmptySelection();

    // Stale mouseup from an earlier inside-UI interaction (the bug scenario:
    // 3293 ms old at dismissal time).
    const staleMouseUp = new MouseEvent('mouseup', { bubbles: true });
    handler.lastMouseUpEvent = staleMouseUp;
    handler.lastMouseEventTime = Date.now() - 3293;

    // Recent pointerdown clearly outside extension UI refutes the stale record.
    handler.handleUiPointerDownCapture(makePointerEvent([document.createElement('div')]));
    await handler.processSelection();

    expect(handler.selectionManager.dismissWindow).toHaveBeenCalledTimes(1);
  });

  it('still dismisses on keyboard-driven selection clearing with stale interaction context', async () => {
    setupEmptySelection();

    handler.handleUiPointerDownCapture(makePointerEvent([document.createElement('div'), uiBody]));
    // Context has expired (no fresh pointer interaction); keyboard clearing
    // must behave exactly as before.
    handler._lastUiPointerInteraction.timestamp = Date.now() - 5000;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await handler.processSelection();

    expect(handler.selectionManager.dismissWindow).toHaveBeenCalledTimes(1);
  });

  it('ignores interaction context once the bounded window has expired', async () => {
    setupEmptySelection();

    handler.handleUiPointerDownCapture(makePointerEvent([document.createElement('div'), uiBody]));
    handler._lastUiPointerInteraction.timestamp = Date.now() - 1500;
    await handler.processSelection();

    expect(handler.selectionManager.dismissWindow).toHaveBeenCalledTimes(1);
  });

  it('classifies pointerdown originating inside a shadow DOM host via the capture listener', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadowRoot = host.attachShadow({ mode: 'open' });
    const inner = document.createElement('div');
    inner.className = 'translation-window';
    shadowRoot.appendChild(inner);

    handler.setupEventListeners();
    try {
      inner.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
      expect(handler._lastUiPointerInteraction).toEqual({
        insideUi: true,
        timestamp: expect.any(Number)
      });
    } finally {
      handler._removeDOMListeners();
      host.remove();
    }
  });

  it('removes the capture-phase pointerdown listener on cleanup (no leaks)', () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    try {
      handler._removeDOMListeners();
      expect(removeSpy).toHaveBeenCalledWith(
        'pointerdown',
        handler.handleUiPointerDownCapture,
        { capture: true }
      );
    } finally {
      removeSpy.mockRestore();
    }
  });

  function makeKeyEvent(path) {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
    event.composedPath = () => path;
    return event;
  }

  it('dismisses when keyboard interaction outside the UI clears the selection within the window', async () => {
    setupEmptySelection();

    handler.handleUiPointerDownCapture(makePointerEvent([document.createElement('div'), uiBody]));
    // Keyboard interaction originates outside extension UI, inside the 1s window
    handler.handleKeyDown(makeKeyEvent([document.createElement('div'), document.body]));
    await handler.processSelection();

    expect(handler.selectionManager.dismissWindow).toHaveBeenCalledTimes(1);
  });

  it('keeps the window when keyboard interaction originates inside the UI (source textarea editing)', async () => {
    setupEmptySelection();

    handler.handleUiPointerDownCapture(makePointerEvent([document.createElement('div'), uiBody]));
    // Typing in the source textarea inside the window must not invalidate context
    handler.handleKeyDown(makeKeyEvent([document.createElement('textarea'), uiBody]));
    await handler.processSelection();

    expect(handler.selectionManager.dismissWindow).not.toHaveBeenCalled();
  });

  it('clears interaction context on deactivation and reactivation starts fresh', async () => {
    handler.isActive = true;
    handler.selectionManager = { dismissWindow: vi.fn(), cleanup: vi.fn() };
    handler.handleUiPointerDownCapture(makePointerEvent([document.createElement('div'), uiBody]));
    expect(handler._lastUiPointerInteraction).not.toBeNull();

    try {
      await handler.deactivate();
      expect(handler._lastUiPointerInteraction).toBeNull();

      // Stale state while inactive must also be dropped by reactivation
      handler._lastUiPointerInteraction = { insideUi: true, timestamp: Date.now() };
      await handler.activate();
      expect(handler._lastUiPointerInteraction).toBeNull();
    } finally {
      // Real lifecycle cleanup: removes DOM listeners, settings subscriptions
      // and tracked resources registered by activate(). Never substitute
      // manual state resets for deactivate().
      await handler.deactivate();
    }

    // The capture-phase pointerdown listener must be gone after deactivate():
    // a pointerdown from inside UI no longer records interaction context.
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadowRoot = host.attachShadow({ mode: 'open' });
    const inner = document.createElement('div');
    inner.className = 'translation-window';
    shadowRoot.appendChild(inner);

    inner.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
    expect(handler._lastUiPointerInteraction).toBeNull();
    host.remove();
  });
});
