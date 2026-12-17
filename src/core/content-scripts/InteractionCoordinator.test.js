import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  loadFeature: vi.fn(),
  featureAllowed: true,
  extensionEnabled: true,
  textFieldShortcutEnabled: true,
  urlExcluded: false,
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ debug: vi.fn(), info: vi.fn(), error: vi.fn() }),
}));
vi.mock('@/shared/managers/SettingsManager.js', () => ({
  settingsManager: {
    isExtensionEnabled: () => mocks.extensionEnabled,
    onChange: vi.fn(),
    get: vi.fn((key, fallback) => key === 'ENABLE_SHORTCUT_FOR_TEXT_FIELDS'
      ? mocks.textFieldShortcutEnabled
      : fallback),
  },
}));
vi.mock('@/core/PageEventBus.js', () => ({
  pageEventBus: { on: vi.fn(), emit: vi.fn() },
}));
vi.mock('@/features/exclusion/core/ExclusionChecker.js', () => ({
  ExclusionChecker: { getInstance: () => ({ isFeatureAllowed: () => mocks.featureAllowed }) },
}));
vi.mock('@/features/exclusion/utils/exclusion-utils.js', () => ({
  checkUrlExclusionAsync: async () => mocks.urlExcluded,
}));
vi.mock('@/core/managers/content/shortcuts/ShortcutManager.js', () => ({
  shortcutManager: { initialized: true, handleKeyboardEvent: vi.fn() },
}));
vi.mock('@/core/managers/content/shortcuts/shortcutKeys.js', () => ({
  matchesShortcutEvent: vi.fn(),
  parseShortcut: vi.fn(),
}));
vi.mock('./chunks/lazy-features.js', () => ({
  loadFeature: (...args) => mocks.loadFeature(...args),
}));
import interactionCoordinator from './InteractionCoordinator.js';
import { shortcutManager } from '@/core/managers/content/shortcuts/ShortcutManager.js';
import { matchesShortcutEvent, parseShortcut } from '@/core/managers/content/shortcuts/shortcutKeys.js';
import { UI_HOST_IDS } from '@/shared/constants/ui.js';

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('InteractionCoordinator shadow-root text field activation', () => {
  beforeEach(() => {
    mocks.featureAllowed = true;
    mocks.extensionEnabled = true;
    mocks.textFieldShortcutEnabled = true;
    mocks.urlExcluded = false;
    mocks.loadFeature.mockReset().mockResolvedValue(undefined);
    vi.mocked(parseShortcut).mockReturnValue({});
    vi.mocked(matchesShortcutEvent).mockReturnValue(true);
    vi.mocked(shortcutManager.handleKeyboardEvent).mockClear();
    shortcutManager.initialized = true;
    interactionCoordinator.cleanup();
    interactionCoordinator._manageListener(
      'textFieldIcon', 'focusin', interactionCoordinator.handlers.textFieldIcon, true
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    interactionCoordinator.cleanup();
    document.body.replaceChildren();
  });

  it.each([
    ['light DOM', false],
    ['open Shadow DOM', true],
    ['nested open Shadow DOM', true, true],
  ])('activates from %s focus', async (_label, shadow, nested) => {
    let field = document.createElement('textarea');
    if (shadow) {
      const host = document.createElement('div');
      document.body.append(host);
      let root = host.attachShadow({ mode: 'open' });
      if (nested) {
        const nestedHost = document.createElement('div');
        root.append(nestedHost);
        root = nestedHost.attachShadow({ mode: 'open' });
      }
      root.append(field);
    } else {
      document.body.append(field);
    }

    field.focus();
    await nextTask();
    expect(mocks.loadFeature).toHaveBeenCalledWith('textFieldIcon');
  });

  it('reconciles an eligible field already focused before listener initialization', async () => {
    interactionCoordinator.cleanup();
    const field = document.createElement('textarea');
    document.body.append(field);
    field.focus();

    await interactionCoordinator.sync();
    await nextTask();

    expect(mocks.loadFeature).toHaveBeenCalledTimes(1);
    expect(mocks.loadFeature).toHaveBeenCalledWith('textFieldIcon');
    expect(document.activeElement).toBe(field);
  });

  it('reconciles an already-focused field in nested open Shadow DOM', async () => {
    interactionCoordinator.cleanup();
    const outerHost = document.createElement('div');
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('section');
    const innerRoot = innerHost.attachShadow({ mode: 'open' });
    const field = document.createElement('textarea');
    innerRoot.append(field);
    outerRoot.append(innerHost);
    document.body.append(outerHost);
    field.focus();

    await interactionCoordinator.sync();
    await nextTask();

    expect(mocks.loadFeature).toHaveBeenCalledTimes(1);
    expect(interactionCoordinator.textFieldShadowRoots.has(outerRoot)).toBe(true);
    expect(interactionCoordinator.textFieldShadowRoots.has(innerRoot)).toBe(true);
  });

  it.each([
    ['extension disabled', () => { mocks.extensionEnabled = false; }, () => document.createElement('textarea')],
    ['feature excluded', () => { mocks.featureAllowed = false; }, () => document.createElement('textarea')],
    ['page excluded', () => { mocks.urlExcluded = true; }, () => document.createElement('textarea')],
    ['sensitive field', () => {}, () => {
      const field = document.createElement('input');
      field.type = 'password';
      return field;
    }],
  ])('does not reconcile an already-focused field when %s', async (_label, configure, createField) => {
    interactionCoordinator.cleanup();
    configure();
    const field = createField();
    document.body.append(field);
    field.focus();

    await interactionCoordinator.sync();
    await nextTask();

    expect(mocks.loadFeature).not.toHaveBeenCalled();
  });

  it('does not reconcile an already-focused extension UI field', async () => {
    interactionCoordinator.cleanup();
    const host = document.createElement('div');
    host.id = UI_HOST_IDS.MAIN;
    const root = host.attachShadow({ mode: 'open' });
    const field = root.appendChild(document.createElement('textarea'));
    document.body.append(host);
    field.focus();

    await interactionCoordinator.sync();
    await nextTask();

    expect(mocks.loadFeature).not.toHaveBeenCalled();
  });

  it('does not register nested shadow roots inside extension UI', async () => {
    interactionCoordinator.cleanup();
    const uiHost = document.createElement('div');
    uiHost.id = UI_HOST_IDS.MAIN;
    const uiRoot = uiHost.attachShadow({ mode: 'open' });
    const nestedHost = document.createElement('section');
    const nestedRoot = nestedHost.attachShadow({ mode: 'open' });
    const field = nestedRoot.appendChild(document.createElement('textarea'));
    uiRoot.append(nestedHost);
    document.body.append(uiHost);
    field.focus();

    await interactionCoordinator.sync();
    await nextTask();

    expect(interactionCoordinator.textFieldShadowRoots.size).toBe(0);
    expect(mocks.loadFeature).not.toHaveBeenCalled();
  });

  it('handles lazy-load failure during focused-field reconciliation', async () => {
    interactionCoordinator.cleanup();
    const field = document.createElement('textarea');
    document.body.append(field);
    field.focus();
    mocks.loadFeature.mockRejectedValueOnce(new Error('lazy load failed'));

    await expect(interactionCoordinator._syncFocusedTextField()).resolves.toBeUndefined();
  });

  it('does not duplicate reconciliation across repeated sync calls', async () => {
    interactionCoordinator.cleanup();
    const field = document.createElement('textarea');
    document.body.append(field);
    field.focus();

    await Promise.all([
      interactionCoordinator.sync(),
      interactionCoordinator.sync(),
    ]);
    await nextTask();

    expect(mocks.loadFeature).toHaveBeenCalledTimes(1);
  });

  it('discovers a root from a noneditable focus and handles same-root focus transitions', async () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    const button = document.createElement('button');
    const field = document.createElement('input');
    field.type = 'text';
    root.append(button, field);
    document.body.append(host);

    button.focus();
    field.focus();
    await nextTask();
    expect(mocks.loadFeature).toHaveBeenCalledTimes(1);
  });

  it.each(['email', 'url', 'tel', 'password', 'number'])('does not activate for input type=%s', async (type) => {
    const field = document.createElement('input');
    field.type = type;
    document.body.append(field);
    field.focus();
    await nextTask();
    expect(mocks.loadFeature).not.toHaveBeenCalled();
  });

  it('does not inherit editable eligibility for a disallowed input in an open shadow root', async () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    editable.append(checkbox);
    root.append(editable);
    document.body.append(host);

    checkbox.focus();
    await nextTask();
    expect(mocks.loadFeature).not.toHaveBeenCalled();
  });

  it('does not stringify or activate an ordinary page selection originating in a sensitive field', async () => {
    const field = document.createElement('input');
    field.type = 'text';
    field.setAttribute('autocomplete', 'current-password');
    document.body.append(field);
    field.focus();
    const toString = vi.fn(() => 'private value');
    vi.spyOn(window, 'getSelection').mockReturnValue({
      anchorNode: field, focusNode: field, toString,
    });

    await interactionCoordinator._handleTextSelection();

    expect(toString).not.toHaveBeenCalled();
    expect(mocks.loadFeature).not.toHaveBeenCalled();
    field.remove();
  });

  it('rejects an intersected sensitive field before stringifying outside endpoints', async () => {
    const before = document.createTextNode('before');
    const field = document.createElement('div');
    field.setAttribute('contenteditable', 'true');
    field.setAttribute('autocomplete', 'cc-number');
    field.textContent = 'private';
    const after = document.createTextNode('after');
    document.body.append(before, field, after);
    const range = document.createRange();
    range.setStart(before, 0);
    range.setEnd(after, after.length);
    const toString = vi.fn(() => 'before private after');
    vi.spyOn(window, 'getSelection').mockReturnValue({
      anchorNode: before, focusNode: after, rangeCount: 1,
      getRangeAt: () => range, toString,
    });

    await interactionCoordinator._handleTextSelection();

    expect(toString).not.toHaveBeenCalled();
    expect(mocks.loadFeature).not.toHaveBeenCalled();
    before.remove();
    field.remove();
    after.remove();
  });

  it('retains ordinary page-selection activation for non-field text', async () => {
    const paragraph = document.createElement('p');
    paragraph.textContent = 'ordinary text';
    document.body.append(paragraph);
    vi.spyOn(window, 'getSelection').mockReturnValue({
      anchorNode: paragraph.firstChild,
      focusNode: paragraph.firstChild,
      toString: () => 'ordinary text',
    });

    await interactionCoordinator._handleTextSelection();

    expect(mocks.loadFeature).toHaveBeenCalledWith('textSelection');
    paragraph.remove();
  });

  it('activates for search and plaintext-only editable fields', async () => {
    const search = document.createElement('input');
    search.type = 'search';
    document.body.append(search);
    search.focus();
    await nextTask();
    expect(mocks.loadFeature).toHaveBeenCalledTimes(1);

    mocks.loadFeature.mockClear();
    search.blur();
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'plaintext-only');
    document.body.append(editable);
    editable.focus();
    await nextTask();
    expect(mocks.loadFeature).toHaveBeenCalledWith('textFieldIcon');
  });

  it('excludes extension UI and disabled feature policy', async () => {
    const uiHost = document.createElement('div');
    uiHost.id = UI_HOST_IDS.MAIN;
    const uiRoot = uiHost.attachShadow({ mode: 'open' });
    const uiField = document.createElement('textarea');
    uiRoot.append(uiField);
    document.body.append(uiHost);
    uiField.focus();
    await nextTask();
    expect(mocks.loadFeature).not.toHaveBeenCalled();

    interactionCoordinator.cleanup();
    mocks.featureAllowed = false;
    await interactionCoordinator.sync();
    const field = document.createElement('textarea');
    document.body.append(field);
    field.focus();
    await nextTask();
    expect(mocks.loadFeature).not.toHaveBeenCalled();
  });

  it('captures the keyboard origin before lazy loading and carries it to dispatch', async () => {
    const first = document.createElement('textarea');
    first.value = 'original source';
    first.setSelectionRange(0, 8);
    const second = document.createElement('textarea');
    document.body.append(first, second);
    first.focus();
    const event = new KeyboardEvent('keydown', { key: '/' });
    const composedPath = vi.spyOn(event, 'composedPath').mockReturnValue([first]);
    shortcutManager.initialized = false;
    vi.spyOn(interactionCoordinator, '_loadShortcutFeature').mockImplementation(async () => {
      first.value = 'changed source';
      first.setSelectionRange(8, 14);
      second.focus();
      composedPath.mockReturnValue([]);
      shortcutManager.initialized = true;
    });

    await interactionCoordinator._handleKeyboardInteraction(event);

    expect(document.activeElement).toBe(second);
    expect(shortcutManager.handleKeyboardEvent).toHaveBeenCalledWith(event);
    expect(event[Symbol.for('translate-it.shortcut-event-context')]).toMatchObject({
      origin: first,
      hasUsablePath: true,
      originatedInExtensionUi: false,
      coldActivation: true,
      target: first,
      snapshot: {
        text: 'original',
        selectionRange: { start: 0, end: 8 },
        sourceSnapshot: { scope: 'selection', targetKind: 'native', expectedSourceText: 'original' },
      },
    });
  });

  it.each([
    ['extension disabled', () => { mocks.extensionEnabled = false; }],
    ['text-field shortcut disabled', () => { mocks.textFieldShortcutEnabled = false; }],
  ])('does not read field content for cold capture when %s', async (_label, disableSetting) => {
    disableSetting();
    const field = document.createElement('textarea');
    const readValue = vi.fn(() => 'must not read');
    Object.defineProperty(field, 'value', { configurable: true, get: readValue });
    document.body.append(field);
    const event = new KeyboardEvent('keydown', { key: '/' });
    vi.spyOn(event, 'composedPath').mockReturnValue([field]);
    shortcutManager.initialized = false;

    await interactionCoordinator._handleKeyboardInteraction(event);

    expect(readValue).not.toHaveBeenCalled();
    expect(event[Symbol.for('translate-it.shortcut-event-context')]).not.toHaveProperty('snapshot');
  });

  it('keeps an uncaptured cold event marked when the text-field shortcut becomes enabled during loading', async () => {
    mocks.textFieldShortcutEnabled = false;
    const field = document.createElement('textarea');
    const readValue = vi.fn(() => 'must not read');
    Object.defineProperty(field, 'value', { configurable: true, get: readValue });
    document.body.append(field);
    const event = new KeyboardEvent('keydown', { key: '/' });
    vi.spyOn(event, 'composedPath').mockReturnValue([field]);
    shortcutManager.initialized = false;
    vi.spyOn(interactionCoordinator, '_loadShortcutFeature').mockImplementation(async () => {
      mocks.textFieldShortcutEnabled = true;
      shortcutManager.initialized = true;
    });

    await interactionCoordinator._handleKeyboardInteraction(event);

    expect(readValue).not.toHaveBeenCalled();
    expect(event[Symbol.for('translate-it.shortcut-event-context')]).toMatchObject({
      coldActivation: true,
    });
    expect(event[Symbol.for('translate-it.shortcut-event-context')]).not.toHaveProperty('snapshot');
    expect(shortcutManager.handleKeyboardEvent).toHaveBeenCalledWith(event);
  });

  it('does not capture context for unrelated key events', async () => {
    vi.mocked(matchesShortcutEvent).mockReturnValue(false);
    const event = new KeyboardEvent('keydown', { key: 'a' });
    const composedPath = vi.spyOn(event, 'composedPath');

    await interactionCoordinator._handleKeyboardInteraction(event);

    expect(composedPath).not.toHaveBeenCalled();
    expect(event[Symbol.for('translate-it.shortcut-event-context')]).toBeUndefined();
    expect(mocks.loadFeature).not.toHaveBeenCalled();
  });

  it('carries extension UI exclusion after the event composed path expires', async () => {
    const field = document.createElement('textarea');
    const uiHost = document.createElement('div');
    uiHost.id = UI_HOST_IDS.MAIN;
    const uiOrigin = document.createElement('button');
    document.body.append(field, uiHost);
    field.focus();
    const event = new KeyboardEvent('keydown', { key: '/' });
    const composedPath = vi.spyOn(event, 'composedPath').mockReturnValue([uiOrigin, uiHost]);
    shortcutManager.initialized = false;
    vi.spyOn(interactionCoordinator, '_loadShortcutFeature').mockImplementation(async () => {
      composedPath.mockReturnValue([]);
      shortcutManager.initialized = true;
    });

    await interactionCoordinator._handleKeyboardInteraction(event);

    expect(event[Symbol.for('translate-it.shortcut-event-context')]).toMatchObject({
      origin: uiOrigin,
      hasUsablePath: true,
      originatedInExtensionUi: true,
    });
    expect(event[Symbol.for('translate-it.shortcut-event-context')]).not.toHaveProperty('snapshot');
    expect(shortcutManager.handleKeyboardEvent).toHaveBeenCalledWith(event);
  });

  it('removes discovered root listeners during cleanup', () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    const button = document.createElement('button');
    root.append(button);
    document.body.append(host);
    button.focus();
    expect(interactionCoordinator.textFieldShadowRoots.size).toBe(1);
    const observer = interactionCoordinator.textFieldShadowRootObserver;
    const disconnect = vi.spyOn(observer, 'disconnect');

    interactionCoordinator.cleanup();
    expect(interactionCoordinator.textFieldShadowRoots.size).toBe(0);
    expect(disconnect).toHaveBeenCalled();
    expect(interactionCoordinator.textFieldShadowRootObserver).toBeNull();
    const field = document.createElement('textarea');
    root.append(field);
    button.blur();
    field.focus();
    expect(mocks.loadFeature).not.toHaveBeenCalled();
  });

  it('prunes detached shadow roots and disconnects its observer when none remain', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = host.attachShadow({ mode: 'open' });
    const button = root.appendChild(document.createElement('button'));
    const field = root.appendChild(document.createElement('textarea'));
    const removeListener = vi.spyOn(root, 'removeEventListener');
    button.focus();
    expect(interactionCoordinator.textFieldShadowRoots.has(root)).toBe(true);

    host.remove();
    await nextTask();

    expect(interactionCoordinator.textFieldShadowRoots.has(root)).toBe(false);
    expect(removeListener).toHaveBeenCalledWith('focusin', expect.any(Function));
    expect(interactionCoordinator.textFieldShadowRootObserver).toBeNull();
    field.focus();
    await nextTask();
    expect(mocks.loadFeature).not.toHaveBeenCalled();
  });

  it('prunes a removed nested root host while its outer shadow root remains connected', async () => {
    const outerHost = document.body.appendChild(document.createElement('div'));
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const innerHost = outerRoot.appendChild(document.createElement('section'));
    const innerRoot = innerHost.attachShadow({ mode: 'open' });
    const field = innerRoot.appendChild(document.createElement('textarea'));
    field.focus();
    expect(interactionCoordinator.textFieldShadowRoots.has(outerRoot)).toBe(true);
    expect(interactionCoordinator.textFieldShadowRoots.has(innerRoot)).toBe(true);
    const removeInnerListener = vi.spyOn(innerRoot, 'removeEventListener');

    innerHost.remove();
    await nextTask();

    expect(outerHost.isConnected).toBe(true);
    expect(interactionCoordinator.textFieldShadowRoots.has(outerRoot)).toBe(true);
    expect(interactionCoordinator.textFieldShadowRoots.has(innerRoot)).toBe(false);
    expect(removeInnerListener).toHaveBeenCalledWith('focusin', expect.any(Function));

    outerHost.remove();
    await nextTask();
    expect(interactionCoordinator.textFieldShadowRoots.size).toBe(0);
    expect(interactionCoordinator.textFieldShadowRootObserver).toBeNull();
  });
});
