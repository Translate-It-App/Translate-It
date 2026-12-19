import { afterEach, describe, expect, it, vi } from 'vitest';
import { SelectionManager } from './SelectionManager.js';
import { UI_HOST_IDS } from '@/shared/constants/ui.js';
import { ExtensionContextManager } from '@/core/extensionContext.js';
import { pageEventBus } from '@/core/PageEventBus.js';
import { SELECTION_EVENTS } from '@/features/text-selection/events/SelectionEvents.js';
import settingsManager from '@/shared/managers/SettingsManager.js';
import { SelectionTranslationMode } from '@/shared/config/config.js';
import { createCrossRootSelection, mockFragmentGeometry, rect } from './SelectionManager.testUtils.js';

const createCollapsedShadowSelection = () => {
  const container = document.createElement('div');
  container.append(document.createElement('i'), document.createElement('i'));
  const host = document.createElement('shreddit-subreddit-header');
  container.append(host);
  document.body.append(container);
  const root = host.attachShadow({ mode: 'open' });
  const startText = document.createTextNode(`${'x'.repeat(3)}${'a'.repeat(100)}${' '.repeat(6)}`);
  const span = document.createElement('span');
  span.textContent = 'b'.repeat(126);
  const nestedHost = document.createElement('div');
  const nestedRoot = nestedHost.attachShadow({ mode: 'open' });
  nestedRoot.append(document.createTextNode('outside range'));
  root.append(startText, span, nestedHost);

  const nativeRange = document.createRange();
  nativeRange.setStart(container, 2);
  nativeRange.collapse(true);
  nativeRange.getBoundingClientRect = () => rect(0, 0, 0, 0);
  const composedRange = { startContainer: startText, startOffset: 3, endContainer: span, endOffset: 1, collapsed: false };
  const selection = {
    rangeCount: 1, anchorNode: container, anchorOffset: 2, focusNode: container, focusOffset: 2,
    getRangeAt: () => nativeRange,
    getComposedRanges: vi.fn(({ shadowRoots }) => shadowRoots.includes(root) ? [composedRange] : []),
    toString: () => `${'a'.repeat(100)} ${'b'.repeat(126)}`
  };
  return { container, host, root, startText, span, nestedHost, nestedRoot, nativeRange, composedRange, selection };
};

const mockComposedRangeGeometry = (geometry = rect(30, 50, 20, 8)) => {
  const measuredRanges = [];
  const createRange = document.createRange.bind(document);
  vi.spyOn(document, 'createRange').mockImplementation(() => {
    const range = createRange();
    range.getBoundingClientRect = () => {
      measuredRanges.push({
        startContainer: range.startContainer,
        startOffset: range.startOffset,
        endContainer: range.endContainer,
        endOffset: range.endOffset
      });
      return geometry;
    };
    return range;
  });
  return measuredRanges;
};

describe('SelectionManager selection geometry', () => {
  const manager = new SelectionManager();
  afterEach(() => vi.restoreAllMocks());

  it('preserves valid getRangeAt geometry and top-frame scroll offsets', () => {
    vi.spyOn(window, 'scrollX', 'get').mockReturnValue(7);
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(11);
    const selection = {
      rangeCount: 1,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(20, 40, 10, 5) }),
      toString: () => 'selected'
    };

    expect(manager.calculateSelectionPosition(selection)).toEqual({ x: 20, y: 54, _isViewportRelative: false });
  });

  it('uses a noncollapsed composed StaticRange when the ordinary range is collapsed', () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    const text = document.createTextNode('selected');
    root.append(text);
    const staticRange = { startContainer: text, startOffset: 0, endContainer: text, endOffset: 8, collapsed: false };
    const composedSpy = vi.fn(({ shadowRoots }) => {
      expect(shadowRoots).toContain(root);
      return [staticRange];
    });
    const selection = {
      rangeCount: 1,
      anchorNode: text,
      anchorOffset: 0,
      focusNode: text,
      focusOffset: 8,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }),
      getComposedRanges: composedSpy,
      toString: () => 'selected'
    };
    const createRange = vi.spyOn(document, 'createRange').mockImplementation(() => ({
      setStart: vi.fn(),
      setEnd: vi.fn(),
      toString: () => 'selected',
      getBoundingClientRect: () => rect(30, 50, 20, 8)
    }));

    expect(manager.calculateSelectionPosition(selection)).toEqual({ x: 28, y: 53, _isViewportRelative: false });
    expect(composedSpy).toHaveBeenCalledOnce();
    expect(createRange).toHaveBeenCalledOnce();
    expect(selection.getRangeAt(0).collapsed).toBeUndefined();
  });

  it.each([
    ['top frame', false, { x: 161, y: 184, _isViewportRelative: false }],
    ['iframe', true, { x: 154, y: 173, _isViewportRelative: true }]
  ])('recovers a mixed composed range owned by the collapsed boundary shadow host in a %s', (_label, isIframe, expected) => {
    const fixture = createCollapsedShadowSelection();
    vi.spyOn(window, 'scrollX', 'get').mockReturnValue(7);
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(11);
    if (isIframe) vi.spyOn(window, 'top', 'get').mockReturnValue({});
    const measuredRanges = mockComposedRangeGeometry(rect(30, 170, 272, 120));
    try {
      expect(fixture.selection.toString()).toHaveLength(227);
      expect(fixture.startText.textContent.slice(fixture.composedRange.startOffset) + fixture.span.textContent).toHaveLength(232);
      expect(manager.calculateSelectionPosition(fixture.selection)).toEqual(expected);
      expect(measuredRanges).toEqual([{
        startContainer: fixture.startText,
        startOffset: 3,
        endContainer: fixture.span,
        endOffset: 1
      }]);
      expect(fixture.selection.getComposedRanges).toHaveBeenNthCalledWith(1, { shadowRoots: [] });
      expect(fixture.selection.getComposedRanges).toHaveBeenNthCalledWith(2, { shadowRoots: [fixture.root, fixture.nestedRoot] });
    } finally {
      fixture.container.remove();
    }
  });

  it.each([
    ['an unrelated shadow host', (fixture) => {
      const unrelatedHost = document.createElement('div');
      fixture.container.append(unrelatedHost);
      const unrelatedRoot = unrelatedHost.attachShadow({ mode: 'open' });
      const text = document.createTextNode(fixture.startText.textContent);
      const span = document.createElement('span');
      span.textContent = fixture.span.textContent;
      unrelatedRoot.append(text, span);
      fixture.selection.getComposedRanges.mockImplementation(({ shadowRoots }) => shadowRoots.includes(unrelatedRoot)
        ? [{ startContainer: text, startOffset: 3, endContainer: span, endOffset: 1, collapsed: false }]
        : []);
    }],
    ['a different native boundary child', (fixture) => {
      fixture.nativeRange.setStart(fixture.container, 1);
      fixture.nativeRange.collapse(true);
    }],
    ['a non-collapsed native range', (fixture) => { fixture.nativeRange.setEnd(fixture.container, 3); }],
    ['an anchor node mismatch', (fixture) => { fixture.selection.anchorNode = fixture.container.childNodes[0]; }],
    ['a focus node mismatch', (fixture) => { fixture.selection.focusNode = fixture.container.childNodes[0]; }],
    ['an anchor offset mismatch', (fixture) => { fixture.selection.anchorOffset += 1; }],
    ['a focus offset mismatch', (fixture) => { fixture.selection.focusOffset += 1; }],
    ['additional nonwhitespace text', (fixture) => { fixture.selection.toString = () => 'not the same selection'; }],
    ['additional nonwhitespace content inside the candidate', (fixture) => { fixture.span.textContent += 'extra'; }],
    ['different nonwhitespace spacing', (fixture) => {
      fixture.startText.textContent = 'xxx a b';
      fixture.span.textContent = '';
      fixture.selection.toString = () => 'ab';
    }],
    ['an intersecting nested open ShadowRoot', (fixture) => {
      fixture.span.append(fixture.nestedHost);
      fixture.composedRange.endOffset = 2;
    }],
    ['an intersecting extension UI sibling', (fixture) => {
      const uiHost = document.createElement('div');
      uiHost.id = UI_HOST_IDS.MAIN;
      fixture.span.append(uiHost);
      fixture.composedRange.endOffset = 2;
    }],
    ['an extension UI ancestor', (fixture) => { fixture.host.id = UI_HOST_IDS.MAIN; }],
    ['an invalid endpoint offset', (fixture) => { fixture.composedRange.endOffset = 99; }],
    ['reversed endpoints', (fixture) => {
      fixture.composedRange.startContainer = fixture.span;
      fixture.composedRange.startOffset = 1;
      fixture.composedRange.endContainer = fixture.startText;
      fixture.composedRange.endOffset = 0;
    }],
    ['a collapsed candidate', (fixture) => { fixture.composedRange.collapsed = true; }]
  ])('rejects the collapsed-boundary recovery for %s', (_label, alter) => {
    const fixture = createCollapsedShadowSelection();
    alter(fixture);
    mockComposedRangeGeometry();
    try {
      expect(manager.calculateSelectionPosition(fixture.selection)).toBeNull();
    } finally {
      fixture.container.remove();
    }
  });

  it.each([
    ['zero geometry', rect(30, 50, 0, 0)],
    ['nonfinite geometry', rect(Number.NaN, 50, 20, 8)]
  ])('rejects a valid mixed range with %s', (_label, geometry) => {
    const fixture = createCollapsedShadowSelection();
    mockComposedRangeGeometry(geometry);
    try {
      expect(manager.calculateSelectionPosition(fixture.selection)).toBeNull();
    } finally {
      fixture.container.remove();
    }
  });

  it('does not retry the document fallback after unsuccessful descendant-root recovery', () => {
    const fixture = createCollapsedShadowSelection();
    fixture.selection.getComposedRanges.mockReturnValue([]);
    try {
      expect(manager.calculateSelectionPosition(fixture.selection)).toBeNull();
      expect(fixture.selection.getComposedRanges).toHaveBeenCalledTimes(2);
      expect(fixture.selection.getComposedRanges).toHaveBeenLastCalledWith({ shadowRoots: [fixture.root, fixture.nestedRoot] });
    } finally {
      fixture.container.remove();
    }
  });

  it('does not accept a mismatched one-child range in the document fallback', () => {
    const container = document.createElement('div');
    container.append(document.createElement('i'), document.createElement('i'));
    const selected = document.createElement('span');
    selected.textContent = 'selected';
    container.append(selected);
    document.body.append(container);
    try {
      const nativeRange = document.createRange();
      nativeRange.setStart(container, 2);
      nativeRange.collapse(true);
      nativeRange.getBoundingClientRect = () => rect(0, 0, 0, 0);
      const selection = {
        rangeCount: 1, anchorNode: container, anchorOffset: 2, focusNode: container, focusOffset: 2,
        getRangeAt: () => nativeRange,
        getComposedRanges: () => [{ startContainer: container, startOffset: 2, endContainer: container, endOffset: 3, collapsed: false }],
        toString: () => 'selected'
      };
      mockComposedRangeGeometry();
      expect(manager.calculateSelectionPosition(selection)).toBeNull();
    } finally {
      container.remove();
    }
  });

  it('skips descendant discovery when a directly supplied root provides usable geometry', () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    const text = document.createTextNode('selected');
    root.append(text);
    const range = { startContainer: text, startOffset: 0, endContainer: text, endOffset: 8, collapsed: false };
    const selection = {
      rangeCount: 1, anchorNode: text, anchorOffset: 0, focusNode: text, focusOffset: 8,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }),
      getComposedRanges: vi.fn(({ shadowRoots }) => shadowRoots.includes(root) ? [range] : []),
      toString: () => 'selected'
    };
    vi.spyOn(document, 'createRange').mockImplementation(() => ({
      setStart: vi.fn(), setEnd: vi.fn(), toString: () => 'selected',
      getBoundingClientRect: () => rect(30, 50, 20, 8)
    }));
    const discoverDescendants = vi.spyOn(manager, 'getDescendantSelectionShadowRoots');

    expect(manager.calculateSelectionPosition(selection)).toEqual({ x: 28, y: 53, _isViewportRelative: false });
    expect(selection.getComposedRanges).toHaveBeenCalledOnce();
    expect(discoverDescendants).not.toHaveBeenCalled();
  });

  it('accepts matching same-root element boundaries without descendant discovery', () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    const caption = document.createElement('section');
    const paragraph = document.createElement('p');
    paragraph.textContent = 'whole caption';
    caption.append(paragraph);
    root.append(caption);

    const nativeRange = document.createRange();
    nativeRange.selectNodeContents(caption);
    const composedRange = {
      startContainer: nativeRange.startContainer,
      startOffset: nativeRange.startOffset,
      endContainer: nativeRange.endContainer,
      endOffset: nativeRange.endOffset,
      collapsed: nativeRange.collapsed
    };
    const selection = {
      rangeCount: 1,
      anchorNode: caption,
      anchorOffset: nativeRange.startOffset,
      focusNode: caption,
      focusOffset: nativeRange.endOffset,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }),
      getComposedRanges: vi.fn(({ shadowRoots }) => {
        expect(shadowRoots).toContain(root);
        return [composedRange];
      }),
      toString: () => 'whole caption'
    };
    const measure = vi.fn(() => rect(30, 50, 20, 8));
    vi.spyOn(document, 'createRange').mockImplementation(() => ({
      setStart: vi.fn(),
      setEnd: vi.fn(),
      getBoundingClientRect: measure
    }));
    const discoverDescendants = vi.spyOn(manager, 'getDescendantSelectionShadowRoots');

    expect(manager.calculateSelectionPosition(selection)).toEqual({ x: 28, y: 53, _isViewportRelative: false });
    expect(selection.getComposedRanges).toHaveBeenCalledOnce();
    expect(measure).toHaveBeenCalledOnce();
    expect(discoverDescendants).not.toHaveBeenCalled();
  });

  it('accepts a whole-caption range with endpoints retargeted outside its ShadowRoot', () => {
    const host = document.createElement('div');
    host.tabIndex = 0;
    document.body.append(host);
    host.focus();
    const root = host.attachShadow({ mode: 'open' });
    const caption = document.createElement('section');
    const paragraph = document.createElement('p');
    paragraph.textContent = 'whole caption';
    caption.append(paragraph);
    root.append(caption);

    const nativeRange = document.createRange();
    nativeRange.selectNodeContents(caption);
    const composedRange = {
      startContainer: nativeRange.startContainer,
      startOffset: nativeRange.startOffset,
      endContainer: nativeRange.endContainer,
      endOffset: nativeRange.endOffset,
      collapsed: nativeRange.collapsed
    };
    const selection = {
      rangeCount: 1,
      anchorNode: host,
      anchorOffset: 0,
      focusNode: host,
      focusOffset: 1,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }),
      getComposedRanges: vi.fn(() => [composedRange]),
      toString: () => 'whole caption'
    };
    const measure = vi.fn(() => rect(30, 50, 20, 8));
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      const range = createRange();
      range.getBoundingClientRect = measure;
      return range;
    });
    const discoverDescendants = vi.spyOn(manager, 'getDescendantSelectionShadowRoots');

    try {
      expect(document.activeElement).toBe(host);
      expect(manager.calculateSelectionPosition(selection)).toEqual({ x: 28, y: 53, _isViewportRelative: false });
      expect(measure).toHaveBeenCalledOnce();
      expect(discoverDescendants).toHaveBeenCalledOnce();
      expect(selection.getComposedRanges).toHaveBeenCalledTimes(2);
    } finally {
      host.remove();
    }
  });

  it('retries when a supplied outer root yields a range around a nested ShadowRoot host', () => {
    const outerHost = document.createElement('div');
    outerHost.tabIndex = 0;
    document.body.append(outerHost);
    outerHost.focus();
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('gallery-caption');
    const innerRoot = innerHost.attachShadow({ mode: 'open' });
    const selectedText = document.createTextNode('selected');
    innerRoot.append(selectedText);

    const container = document.createElement('div');
    container.append(innerHost);
    outerRoot.append(container);

    const nativeHostRange = document.createRange();
    nativeHostRange.selectNodeContents(container);
    const hostRange = {
      startContainer: nativeHostRange.startContainer,
      startOffset: nativeHostRange.startOffset,
      endContainer: nativeHostRange.endContainer,
      endOffset: nativeHostRange.endOffset,
      collapsed: nativeHostRange.collapsed
    };
    const innerRange = { startContainer: selectedText, startOffset: 0, endContainer: selectedText, endOffset: 8, collapsed: false };
    const selection = {
      rangeCount: 1, anchorNode: outerHost, anchorOffset: 0, focusNode: outerHost, focusOffset: 1,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }),
      getComposedRanges: vi.fn(({ shadowRoots }) => [shadowRoots.includes(innerRoot) ? innerRange : hostRange]),
      toString: () => 'selected'
    };
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      const range = createRange();
      range.getBoundingClientRect = () => range.startContainer === container
        ? rect(1, 20, 200, 80)
        : rect(30, 50, 20, 8);
      return range;
    });

    try {
      expect(document.activeElement).toBe(outerHost);
      expect(manager.calculateSelectionPosition(selection)).toEqual({ x: 28, y: 53, _isViewportRelative: false });
      expect(selection.getComposedRanges).toHaveBeenNthCalledWith(1, { shadowRoots: [outerRoot] });
      expect(selection.getComposedRanges).toHaveBeenNthCalledWith(2, { shadowRoots: [outerRoot, innerRoot] });
    } finally {
      outerHost.remove();
    }
  });

  it('accepts a matching mixed-content range around a nested ShadowRoot after descendant discovery', () => {
    const outerHost = document.createElement('div');
    outerHost.tabIndex = 0;
    document.body.append(outerHost);
    outerHost.focus();
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('gallery-caption');
    const innerRoot = innerHost.attachShadow({ mode: 'open' });
    innerRoot.append(document.createTextNode('nested text'));
    const container = document.createElement('div');
    container.append(document.createTextNode('before'), innerHost, document.createTextNode('after'));
    outerRoot.append(container);

    const nativeRange = document.createRange();
    nativeRange.selectNodeContents(container);
    const asStaticRange = () => ({
      startContainer: nativeRange.startContainer,
      startOffset: nativeRange.startOffset,
      endContainer: nativeRange.endContainer,
      endOffset: nativeRange.endOffset,
      collapsed: nativeRange.collapsed
    });
    const hostFallback = asStaticRange();
    const matchingRange = asStaticRange();
    const selection = {
      rangeCount: 1,
      anchorNode: container,
      anchorOffset: nativeRange.startOffset,
      focusNode: container,
      focusOffset: nativeRange.endOffset,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }),
      getComposedRanges: vi.fn(({ shadowRoots }) => [shadowRoots.includes(innerRoot) ? matchingRange : hostFallback]),
      toString: () => 'before nested text after'
    };
    const createRangeFromStaticRange = manager.createRangeFromStaticRange.bind(manager);
    vi.spyOn(manager, 'createRangeFromStaticRange').mockImplementation((staticRange) => {
      const range = createRangeFromStaticRange(staticRange);
      range.getBoundingClientRect = () => rect(30, 50, 20, 8);
      return range;
    });

    try {
      expect(document.activeElement).toBe(outerHost);
      expect(manager.calculateSelectionPosition(selection)).toEqual({ x: 28, y: 53, _isViewportRelative: false });
      expect(selection.getComposedRanges).toHaveBeenNthCalledWith(1, { shadowRoots: [outerRoot] });
      expect(selection.getComposedRanges).toHaveBeenNthCalledWith(2, { shadowRoots: [outerRoot, innerRoot] });
    } finally {
      outerHost.remove();
    }
  });

  it('rejects a nested-host-only range despite unselected light-DOM text outside its boundaries', () => {
    const outerHost = document.createElement('div');
    outerHost.tabIndex = 0;
    document.body.append(outerHost);
    outerHost.focus();
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('gallery-caption');
    const innerRoot = innerHost.attachShadow({ mode: 'open' });
    innerRoot.append(document.createTextNode('nested text'));
    const container = document.createElement('div');
    container.append(document.createTextNode('unselected before'), innerHost, document.createTextNode('unselected after'));
    outerRoot.append(container);
    const hostOnlyRange = { startContainer: container, startOffset: 1, endContainer: container, endOffset: 2, collapsed: false };
    const selection = {
      rangeCount: 1,
      anchorNode: container, anchorOffset: 1,
      focusNode: container, focusOffset: 2,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }),
      getComposedRanges: vi.fn(() => [hostOnlyRange]),
      toString: () => 'nested text'
    };
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      const range = createRange();
      range.getBoundingClientRect = () => rect(1, 20, 200, 80);
      return range;
    });

    try {
      expect(manager.calculateSelectionPosition(selection)).toBeNull();
      expect(selection.getComposedRanges).toHaveBeenNthCalledWith(1, { shadowRoots: [outerRoot] });
      expect(selection.getComposedRanges).toHaveBeenNthCalledWith(2, { shadowRoots: [outerRoot, innerRoot] });
    } finally {
      outerHost.remove();
    }
  });

  it('accepts a partial mixed-content range containing a nested ShadowRoot host', () => {
    const outerHost = document.createElement('div');
    outerHost.tabIndex = 0;
    document.body.append(outerHost);
    outerHost.focus();
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('gallery-caption');
    const innerRoot = innerHost.attachShadow({ mode: 'open' });
    innerRoot.append(document.createTextNode('nested text'));
    const container = document.createElement('div');
    container.append(document.createTextNode('selected before'), innerHost, document.createTextNode('unselected after'));
    outerRoot.append(container);
    const partialRange = { startContainer: container, startOffset: 0, endContainer: container, endOffset: 2, collapsed: false };
    const selection = {
      rangeCount: 1,
      anchorNode: container, anchorOffset: 0,
      focusNode: container, focusOffset: 2,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }),
      getComposedRanges: vi.fn(() => [partialRange]),
      toString: () => 'selected before nested text'
    };
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      const range = createRange();
      range.getBoundingClientRect = () => rect(30, 50, 20, 8);
      return range;
    });

    try {
      expect(manager.calculateSelectionPosition(selection)).toEqual({ x: 28, y: 53, _isViewportRelative: false });
      expect(selection.getComposedRanges).toHaveBeenNthCalledWith(1, { shadowRoots: [outerRoot] });
      expect(selection.getComposedRanges).toHaveBeenNthCalledWith(2, { shadowRoots: [outerRoot, innerRoot] });
    } finally {
      outerHost.remove();
    }
  });

  it('rejects a host-level range when the nested ShadowRoot host is below the range children', () => {
    const outerHost = document.createElement('div');
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('gallery-caption');
    const innerRoot = innerHost.attachShadow({ mode: 'open' });
    const selectedText = document.createTextNode('selected');
    innerRoot.append(selectedText);

    const container = document.createElement('section');
    const firstLevel = document.createElement('div');
    const secondLevel = document.createElement('div');
    secondLevel.append(innerHost);
    firstLevel.append(secondLevel);
    container.append(firstLevel);
    outerRoot.append(container);

    const nativeHostRange = document.createRange();
    nativeHostRange.selectNodeContents(container);
    const hostRange = {
      startContainer: nativeHostRange.startContainer,
      startOffset: nativeHostRange.startOffset,
      endContainer: nativeHostRange.endContainer,
      endOffset: nativeHostRange.endOffset,
      collapsed: nativeHostRange.collapsed
    };
    const innerRange = { startContainer: selectedText, startOffset: 0, endContainer: selectedText, endOffset: 8, collapsed: false };
    const selection = {
      rangeCount: 1,
      anchorNode: container,
      anchorOffset: nativeHostRange.startOffset,
      focusNode: container,
      focusOffset: nativeHostRange.endOffset,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }),
      getComposedRanges: vi.fn(({ shadowRoots }) => [shadowRoots.includes(innerRoot) ? innerRange : hostRange]),
      toString: () => 'selected'
    };
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      const range = createRange();
      range.getBoundingClientRect = () => range.startContainer === container
        ? rect(1, 20, 200, 80)
        : rect(30, 50, 20, 8);
      return range;
    });

    expect(manager.calculateSelectionPosition(selection)).toEqual({ x: 28, y: 53, _isViewportRelative: false });
    expect(selection.getComposedRanges).toHaveBeenNthCalledWith(1, { shadowRoots: [outerRoot] });
    expect(selection.getComposedRanges).toHaveBeenNthCalledWith(2, { shadowRoots: [outerRoot, innerRoot] });
  });

  it('accepts a valid multiline BR range when Selection and Range text serialization differ', () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    const paragraph = document.createElement('p');
    const first = document.createTextNode('first');
    const second = document.createTextNode('second');
    paragraph.append(first, document.createElement('br'), second);
    root.append(paragraph);
    const composedRange = { startContainer: first, startOffset: 0, endContainer: second, endOffset: 6, collapsed: false };
    const selection = {
      rangeCount: 1, anchorNode: first, anchorOffset: 0, focusNode: second, focusOffset: 6,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }),
      getComposedRanges: () => [composedRange], toString: () => 'first\nsecond'
    };
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      const range = createRange();
      range.getBoundingClientRect = () => rect(30, 50, 20, 8);
      return range;
    });

    try {
      expect(manager.calculateSelectionPosition(selection)).toEqual({ x: 28, y: 53, _isViewportRelative: false });
      const nativeRange = createRange();
      nativeRange.setStart(first, 0);
      nativeRange.setEnd(second, 6);
      expect(selection.toString()).not.toBe(nativeRange.toString());
    } finally {
      host.remove();
    }
  });

  it('accepts a range spanning block elements independent of text serialization', () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    const container = document.createElement('div');
    const first = document.createElement('p');
    const second = document.createElement('p');
    first.append(document.createTextNode('first'));
    second.append(document.createTextNode('second'));
    container.append(first, second);
    root.append(container);
    const firstText = first.firstChild;
    const secondText = second.firstChild;
    const composedRange = { startContainer: firstText, startOffset: 0, endContainer: secondText, endOffset: 6, collapsed: false };
    const selection = {
      rangeCount: 1, anchorNode: firstText, anchorOffset: 0, focusNode: secondText, focusOffset: 6,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }),
      getComposedRanges: () => [composedRange], toString: () => 'first\nsecond'
    };
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      const range = createRange();
      range.getBoundingClientRect = () => rect(30, 50, 20, 8);
      return range;
    });

    try {
      expect(manager.calculateSelectionPosition(selection)).toEqual({ x: 28, y: 53, _isViewportRelative: false });
      const nativeRange = createRange();
      nativeRange.setStart(firstText, 0);
      nativeRange.setEnd(secondText, 6);
      expect(selection.toString()).not.toBe(nativeRange.toString());
    } finally {
      host.remove();
    }
  });

  it('discovers a descendant ShadowRoot when selection endpoints are retargeted to an ancestor', () => {
    const figure = document.createElement('figure');
    const caption = document.createElement('gallery-caption');
    const root = caption.attachShadow({ mode: 'open' });
    const text = document.createTextNode('selected');
    root.append(text);
    figure.append(caption);
    document.body.append(figure);

    const activeElement = document.createElement('div');
    activeElement.tabIndex = 0;
    document.body.append(activeElement);
    activeElement.focus();

    const staticRange = { startContainer: text, startOffset: 0, endContainer: text, endOffset: 8, collapsed: false };
    const hostRange = { startContainer: figure, startOffset: 0, endContainer: figure, endOffset: 1, collapsed: false };
    const selection = {
      rangeCount: 1,
      anchorNode: figure,
      anchorOffset: 0,
      focusNode: figure,
      focusOffset: 1,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }),
      getComposedRanges: vi.fn(({ shadowRoots }) => [shadowRoots.includes(root) ? staticRange : hostRange]),
      toString: () => 'selected'
    };
    const createRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      const range = createRange();
      range.getBoundingClientRect = () => range.startContainer === figure
        ? rect(1, 20, 200, 80)
        : rect(30, 50, 20, 8);
      return range;
    });

    try {
      expect(document.activeElement).toBe(activeElement);
      expect(manager.calculateSelectionPosition(selection)).toEqual({ x: 28, y: 53, _isViewportRelative: false });
      expect(selection.getComposedRanges).toHaveBeenNthCalledWith(1, { shadowRoots: [] });
      expect(selection.getComposedRanges).toHaveBeenNthCalledWith(2, { shadowRoots: [root] });
    } finally {
      figure.remove();
      activeElement.remove();
    }
  });

  it('does not attempt composed ranges when unsupported or text is empty', () => {
    const emptyGeometry = { rangeCount: 1, getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }), toString: () => 'text' };
    expect(manager.calculateSelectionPosition(emptyGeometry)).toBeNull();
    const emptySelection = { ...emptyGeometry, getComposedRanges: vi.fn(), toString: () => '' };
    expect(manager.calculateSelectionPosition(emptySelection)).toBeNull();
    expect(emptySelection.getComposedRanges).not.toHaveBeenCalled();
  });

  it.each([
    ['a mismatched native boundary', (fixture) => {
      fixture.nativeRange.setStart(fixture.container, 1);
      fixture.nativeRange.collapse(true);
    }],
    ['a non-collapsed native range', (fixture) => { fixture.nativeRange.setEnd(fixture.container, 3); }],
    ['a mismatched anchor node', (fixture) => { fixture.selection.anchorNode = fixture.container.childNodes[0]; }],
    ['a mismatched focus node', (fixture) => { fixture.selection.focusNode = fixture.container.childNodes[0]; }],
    ['a mismatched anchor boundary', (fixture) => { fixture.selection.anchorOffset += 1; }],
    ['a mismatched focus boundary', (fixture) => { fixture.selection.focusOffset += 1; }],
    ['an end outside the native host', (fixture) => {
      fixture.endContainer = document.createElement('div');
      fixture.container.append(fixture.endContainer);
      fixture.composedRange.endContainer = fixture.endContainer;
    }],
    ['a wrong end root', (fixture) => {
      const otherHost = document.createElement('div');
      fixture.host.append(otherHost);
      const otherRoot = otherHost.attachShadow({ mode: 'open' });
      const end = document.createElement('div');
      otherRoot.append(end);
      fixture.composedRange.endContainer = end;
    }],
    ['an end offset other than zero', (fixture) => { fixture.composedRange.endOffset = 1; }],
    ['the host itself as the end container', (fixture) => {
      fixture.composedRange.endContainer = fixture.host;
      fixture.composedRange.endOffset = 0;
    }],
    ['a nested start root', (fixture) => {
      const nestedHost = document.createElement('div');
      const nestedRoot = nestedHost.attachShadow({ mode: 'open' });
      const nestedText = document.createTextNode(fixture.fragment);
      nestedRoot.append(nestedText);
      fixture.root.append(nestedHost);
      fixture.composedRange.startContainer = nestedText;
    }],
    ['an invalid start offset', (fixture) => { fixture.composedRange.startOffset = fixture.text.length; }],
    ['a negative start offset', (fixture) => { fixture.composedRange.startOffset = -1; }],
    ['a noninteger start offset', (fixture) => { fixture.composedRange.startOffset = 0.5; }],
    ['a wrong selected prefix', (fixture) => { fixture.selection.toString = () => `prefix ${fixture.fragment}${fixture.endingPhrase}`; }],
    ['a colliding text prefix', (fixture) => { fixture.selection.toString = () => `${fixture.fragment.trimEnd()}suffix`; }],
    ['a whitespace-only fragment and selection', (fixture) => {
      fixture.text.textContent = ' \n\t';
      fixture.selection.toString = () => ' \n\t';
    }],
    ['a collapsed composed candidate', (fixture) => { fixture.composedRange.collapsed = true; }],
    ['a non-immediate start UI ancestor', (fixture) => {
      const ancestor = document.createElement('section');
      ancestor.id = UI_HOST_IDS.MAIN;
      fixture.root.replaceChild(ancestor, fixture.text);
      const wrapper = document.createElement('span');
      wrapper.append(fixture.text);
      ancestor.append(wrapper);
    }],
    ['a non-immediate end UI ancestor', (fixture) => {
      const ancestor = document.createElement('section');
      ancestor.id = UI_HOST_IDS.MAIN;
      fixture.host.replaceChild(ancestor, fixture.tooltip);
      ancestor.append(fixture.tooltip);
    }],
    ['a UI native boundary ancestor', (fixture) => { fixture.container.id = UI_HOST_IDS.MAIN; }],
    ['a slot on the measured start path', (fixture) => {
      const slot = document.createElement('slot');
      fixture.root.replaceChild(slot, fixture.text);
      slot.append(fixture.text);
    }],
    ['a shadow host on the measured start path', (fixture) => {
      const nestedHost = document.createElement('div');
      nestedHost.attachShadow({ mode: 'open' });
      const wrapper = document.createElement('span');
      wrapper.append(fixture.text);
      nestedHost.append(wrapper);
      fixture.root.append(nestedHost);
    }],
    ['an assigned start node', (fixture) => {
      Object.defineProperty(fixture.text, 'assignedSlot', { configurable: true, value: document.createElement('slot') });
    }]
  ])('rejects a cross-root icon fragment for %s', (_label, alter) => {
    const fixture = createCrossRootSelection();
    alter(fixture);
    mockFragmentGeometry();
    try {
      expect(manager.calculateSelectionPosition(fixture.selection)).toBeNull();
      expect(manager.calculateSelectionIconFragmentPosition(fixture.selection)).toBeNull();
    } finally {
      fixture.container.remove();
    }
  });

  it.each([
    ['zero width', rect(100, 135, 0, 35)],
    ['zero height', rect(100, 135, 1008, 0)],
    ['nonfinite left', rect(Number.NaN, 135, 1008, 35)],
    ['nonfinite bottom', rect(100, Number.NaN, 1008, 35)],
    ['nonfinite width', rect(100, 135, Number.NaN, 35)],
    ['nonfinite height', rect(100, 135, 1008, Number.NaN)]
  ])('rejects cross-root icon fragment with %s', (_label, geometry) => {
    const fixture = createCrossRootSelection();
    mockFragmentGeometry(geometry);
    try {
      expect(manager.calculateSelectionIconFragmentPosition(fixture.selection)).toBeNull();
    } finally {
      fixture.container.remove();
    }
  });

  it('measures only the selected suffix when its composed start offset is nonzero', () => {
    const fixture = createCrossRootSelection();
    const prefix = 'prefix123';
    fixture.text.textContent = `${prefix}${fixture.fragment}`;
    fixture.composedRange.startOffset = prefix.length;
    const measured = mockFragmentGeometry();
    try {
      expect(manager.calculateSelectionIconFragmentPosition(fixture.selection)).not.toBeNull();
      expect(measured).toEqual([{
        startContainer: fixture.text,
        startOffset: prefix.length,
        endContainer: fixture.text,
        endOffset: fixture.text.length
      }]);
    } finally {
      fixture.container.remove();
    }
  });

  it('accepts the host-root fragment with unrelated roots present without scanning descendants', () => {
    const fixture = createCrossRootSelection();
    const unrelatedHost = document.createElement('section');
    const unrelatedRoot = unrelatedHost.attachShadow({ mode: 'open' });
    unrelatedRoot.append(document.createTextNode('unrelated selection'));
    fixture.container.append(unrelatedHost);
    const scanDescendants = vi.spyOn(manager, 'getDescendantSelectionShadowRoots');
    mockFragmentGeometry();
    try {
      expect(manager.calculateSelectionIconFragmentPosition(fixture.selection)).not.toBeNull();
      expect(fixture.selection.getComposedRanges).toHaveBeenCalledWith({ shadowRoots: [fixture.root] });
      expect(scanDescendants).not.toHaveBeenCalled();
    } finally {
      fixture.container.remove();
    }
  });

  it('keeps a Light DOM endpoint inside the host when its ancestor has a nested ShadowRoot', () => {
    const fixture = createCrossRootSelection();
    fixture.tooltip.attachShadow({ mode: 'open' }).append(document.createTextNode('tooltip shadow content'));
    mockFragmentGeometry();
    try {
      expect(manager.calculateSelectionIconFragmentPosition(fixture.selection)).not.toBeNull();
      expect(fixture.selection.getComposedRanges).toHaveBeenCalledWith({ shadowRoots: [fixture.root] });
    } finally {
      fixture.container.remove();
    }
  });

  it.each([
    ['top frame', false, { x: 599, y: 149, _isViewportRelative: false }],
    ['iframe', true, { x: 592, y: 138, _isViewportRelative: true }]
  ])('measures only the selected text suffix for the cross-root icon in a %s', (_label, isIframe, expected) => {
    const fixture = createCrossRootSelection();
    vi.spyOn(window, 'scrollX', 'get').mockReturnValue(7);
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(11);
    if (isIframe) vi.spyOn(window, 'top', 'get').mockReturnValue({});
    const measured = mockFragmentGeometry();
    try {
      expect(fixture.selectedText).toHaveLength(269);
      expect(fixture.fragment).toHaveLength(227);
      expect(manager.calculateSelectionPosition(fixture.selection)).toBeNull();
      expect(manager.calculateSelectionIconFragmentPosition(fixture.selection)).toEqual(expected);
      expect(measured).toEqual([{
        startContainer: fixture.text,
        startOffset: 0,
        endContainer: fixture.text,
        endOffset: fixture.text.length
      }]);
    } finally {
      fixture.container.remove();
    }
  });

  it('rejects collapsed and zero-geometry composed ranges', () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    const text = document.createTextNode('selected');
    root.append(text);
    const selection = {
      rangeCount: 1, anchorNode: text, anchorOffset: 0, focusNode: text, focusOffset: 8,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }),
      getComposedRanges: vi.fn(() => [
        { startContainer: text, startOffset: 0, endContainer: text, endOffset: 0, collapsed: true },
        { startContainer: text, startOffset: 0, endContainer: text, endOffset: 8, collapsed: false }
      ]), toString: () => 'selected'
    };
    const setStart = vi.fn();
    const setEnd = vi.fn();
    const measure = vi.fn(() => rect(0, 0, 0, 0));
    vi.spyOn(document, 'createRange').mockImplementation(() => ({ setStart, setEnd, getBoundingClientRect: measure }));
    expect(manager.calculateSelectionPosition(selection)).toBeNull();
    expect(selection.getComposedRanges).toHaveBeenCalledOnce();
    expect(setStart).toHaveBeenCalledWith(text, 0);
    expect(setEnd).toHaveBeenCalledWith(text, 8);
    expect(measure).toHaveBeenCalledOnce();
  });

  it('rejects composed ranges inside an extension UI host', () => {
    const host = document.createElement('div');
    host.id = UI_HOST_IDS.MAIN;
    const root = host.attachShadow({ mode: 'open' });
    const text = document.createTextNode('selected');
    root.append(text);
    const selection = {
      rangeCount: 1, anchorNode: text, focusNode: text,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(0, 0, 0, 0) }),
      getComposedRanges: () => [{ startContainer: text, collapsed: false }], toString: () => 'selected'
    };
    expect(manager.calculateSelectionPosition(selection)).toBeNull();
  });

  it('keeps iframe coordinates viewport-relative without scroll offsets', () => {
    vi.spyOn(window, 'top', 'get').mockReturnValue({});
    vi.spyOn(window, 'scrollX', 'get').mockReturnValue(7);
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(11);
    const selection = {
      rangeCount: 1,
      getRangeAt: () => ({ getBoundingClientRect: () => rect(20, 40, 10, 5) }),
      toString: () => 'selected'
    };
    expect(manager.calculateSelectionPosition(selection)).toEqual({ x: 13, y: 43, _isViewportRelative: true });
  });

  it('relays iframe toolbarPosition separately from the selection position and options', () => {
    const postMessage = vi.fn();
    vi.spyOn(window, 'top', 'get').mockReturnValue({});
    vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage });
    const position = { x: 10, y: 20, _isViewportRelative: true };
    const toolbarPosition = { x: 30, y: 40, _isViewportRelative: true };

    manager.requestWindowCreationInMainFrame('selected', position, {
      ctrlPressed: false,
      displayInteraction: 'multi-click',
    }, toolbarPosition);

    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
      position,
      toolbarPosition,
      options: { ctrlPressed: false, displayInteraction: 'multi-click' }
    }), '*');
  });
});

describe('SelectionManager duplicate selection events', () => {
  afterEach(() => {
    pageEventBus.off(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, onSelectionChange);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const onSelectionChange = vi.fn();

  it('emits both global events and marks only the duplicate as display-suppressed', async () => {
    vi.useFakeTimers();
    const manager = new SelectionManager();
    const position = { x: 20, y: 40, _isViewportRelative: false };
    vi.spyOn(ExtensionContextManager, 'isValidSync').mockReturnValue(true);
    vi.spyOn(settingsManager, 'get').mockImplementation((_key, fallback) => fallback);
    vi.spyOn(manager, 'calculateSelectionPosition').mockReturnValue(position);
    vi.spyOn(manager, 'checkExclusion').mockResolvedValue(false);
    vi.spyOn(manager, 'isWindowVisible').mockReturnValue(false);
    vi.spyOn(manager, 'showTranslationUI').mockResolvedValue(undefined);
    onSelectionChange.mockClear();
    pageEventBus.on(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, onSelectionChange);

    try {
      const selection = {};
      await manager.processSelection('same text', selection, { ctrlPressed: true });
      await vi.advanceTimersByTimeAsync(50);
      expect(await manager.processSelection('same text', selection, { ctrlPressed: true })).toBe(false);

      expect(onSelectionChange).toHaveBeenCalledTimes(2);
      const [first, duplicate] = onSelectionChange.mock.calls.map(([detail]) => detail);
      expect(first).toEqual(expect.objectContaining({
        text: 'same text', position, options: { ctrlPressed: true },
        context: { frameId: manager.frameId, isIframe: false },
      }));
      expect(first).not.toHaveProperty('suppressWindowsManagerDisplay');
      expect(duplicate).toEqual(expect.objectContaining({
        text: 'same text', position, options: { ctrlPressed: true },
        context: { frameId: manager.frameId, isIframe: false },
        suppressWindowsManagerDisplay: true,
      }));
      expect(manager.showTranslationUI).toHaveBeenCalledOnce();
    } finally {
      manager.cleanup();
    }
  });

  it('dedupes the same interaction but accepts the same text from a new primary interaction', async () => {
    vi.useFakeTimers();
    const manager = new SelectionManager();
    const position = { x: 20, y: 40, _isViewportRelative: false };
    const toolbarPosition = { x: 31, y: 42 };
    const selectionGeometry = { range: 'primary-selection' };
    let pendingShow;
    let committedShow;
    vi.spyOn(ExtensionContextManager, 'isValidSync').mockReturnValue(true);
    vi.spyOn(settingsManager, 'get').mockImplementation((_key, fallback) => fallback);
    vi.spyOn(manager, 'calculateSelectionPosition').mockReturnValue(position);
    vi.spyOn(manager, 'checkExclusion').mockResolvedValue(false);
    vi.spyOn(manager, 'isWindowVisible').mockReturnValue(false);
    vi.spyOn(manager, 'showTranslationUI').mockImplementation((...args) => {
      clearTimeout(pendingShow);
      pendingShow = setTimeout(() => { committedShow = args; }, 200);
    });
    onSelectionChange.mockClear();
    pageEventBus.on(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, onSelectionChange);

    try {
      const selection = { rangeCount: 1 };
      const options = { selectionInteractionId: 11, toolbarPosition, geometry: selectionGeometry };
      await manager.processSelection('same text', selection, options);
      await vi.advanceTimersByTimeAsync(50);
      expect(await manager.processSelection('same text', selection, options)).toBe(false);
      expect(onSelectionChange.mock.calls[1][0]).toHaveProperty('suppressWindowsManagerDisplay', true);
      expect(onSelectionChange.mock.calls[0][0].selectionInteractionId).toBe(11);
      expect(onSelectionChange.mock.calls[1][0].selectionInteractionId).toBe(11);
      expect(onSelectionChange.mock.calls[0][0].options).not.toHaveProperty('selectionInteractionId');

      clearTimeout(pendingShow);
      expect(committedShow).toBeUndefined();
      await manager.processSelection('same text', selection, {
        ...options,
        selectionInteractionId: 12,
      });
      await vi.advanceTimersByTimeAsync(200);

      expect(onSelectionChange).toHaveBeenCalledTimes(3);
      expect(onSelectionChange.mock.calls[2][0]).not.toHaveProperty('suppressWindowsManagerDisplay');
      expect(onSelectionChange.mock.calls[2][0].selectionInteractionId).toBe(12);
      expect(manager.showTranslationUI).toHaveBeenCalledTimes(2);
      expect(manager.showTranslationUI.mock.calls[1]).toEqual([
        'same text', position,
        expect.objectContaining({
          geometry: selectionGeometry,
          selectionInteractionId: 12,
        }),
        toolbarPosition,
      ]);
      expect(committedShow).toEqual([
        'same text', position,
        expect.objectContaining({
          geometry: selectionGeometry,
          selectionInteractionId: 12,
        }),
        toolbarPosition,
      ]);
    } finally {
      clearTimeout(pendingShow);
      manager.cleanup();
    }
  });
});

describe('SelectionManager UI visibility (real UI host)', () => {
  const hosts = [];
  const mountHost = (id, [tag, className] = []) => {
    const host = document.createElement('div');
    host.id = id;
    document.documentElement.append(host);
    const root = host.attachShadow({ mode: 'open' });
    if (tag) root.append(Object.assign(document.createElement(tag), { className }));
    hosts.push(host);
    return host;
  };
  const SELECTION_ICON = ['div', 'ti-translation-icon'];
  const FIELD_ICON = ['button', 'ti-field-icon translation-icon'];
  const onSelectionChange = vi.fn();

  afterEach(() => {
    pageEventBus.off(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, onSelectionChange);
    hosts.splice(0).forEach((host) => host.remove());
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    ['selection icon in the main host', UI_HOST_IDS.MAIN, SELECTION_ICON],
    ['selection icon in the iframe host', UI_HOST_IDS.IFRAME, SELECTION_ICON],
    ['translation window', UI_HOST_IDS.MAIN, ['div', 'translation-window']],
    ['FAB pending badge', UI_HOST_IDS.MAIN, ['span', 'fab-translate-badge']],
  ])('isWindowVisible() is true for a %s', (_name, hostId, content) => {
    mountHost(hostId, content);
    expect(new SelectionManager().isWindowVisible()).toBe(true);
  });

  it('isWindowVisible() ignores a text-field icon', () => {
    mountHost(UI_HOST_IDS.MAIN, FIELD_ICON);
    expect(new SelectionManager().isWindowVisible()).toBe(false);
  });

  it('isWindowVisible() is false without a UI host', () => {
    expect(new SelectionManager().isWindowVisible()).toBe(false);
  });

  describe('isDuplicateSelection', () => {
    const createManager = () => {
      const manager = new SelectionManager();
      manager.lastProcessedText = 'same text';
      manager.lastProcessedTime = 1000;
      manager.lastProcessedSelectionInteractionId = 7;
      return manager;
    };
    const afterCooldown = 1000 + 5000;

    it('treats the same text as a duplicate past the cooldown while the selection icon is mounted', () => {
      mountHost(UI_HOST_IDS.MAIN, SELECTION_ICON);
      expect(createManager().isDuplicateSelection('same text', afterCooldown)).toBe(true);
    });

    it('never treats a different selectionInteractionId as a duplicate', () => {
      mountHost(UI_HOST_IDS.MAIN, SELECTION_ICON);
      expect(createManager().isDuplicateSelection('same text', afterCooldown, 8)).toBe(false);
      expect(createManager().isDuplicateSelection('same text', afterCooldown, 7)).toBe(true);
    });

    it('does not treat the same text as a duplicate past the cooldown when only a field icon is mounted', () => {
      mountHost(UI_HOST_IDS.MAIN, FIELD_ICON);
      expect(createManager().isDuplicateSelection('same text', afterCooldown)).toBe(false);
    });

    it('still dedupes within the cooldown when no UI is mounted', () => {
      expect(createManager().isDuplicateSelection('same text', 1500)).toBe(true);
    });
  });

  describe('processSelection', () => {
    const runTwice = async (content) => {
      vi.useFakeTimers();
      const manager = new SelectionManager();
      vi.spyOn(ExtensionContextManager, 'isValidSync').mockReturnValue(true);
      vi.spyOn(settingsManager, 'get').mockImplementation((_key, fallback) => fallback);
      vi.spyOn(manager, 'calculateSelectionPosition').mockReturnValue({ x: 20, y: 40, _isViewportRelative: false });
      vi.spyOn(manager, 'checkExclusion').mockResolvedValue(false);
      vi.spyOn(manager, 'showTranslationUI').mockResolvedValue(undefined);
      onSelectionChange.mockClear();
      pageEventBus.on(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, onSelectionChange);
      try {
        await manager.processSelection('same text', {}, { ctrlPressed: true });
        mountHost(UI_HOST_IDS.MAIN, content);
        await vi.advanceTimersByTimeAsync(5000);
        await manager.processSelection('same text', {}, { ctrlPressed: true });
        return { second: onSelectionChange.mock.calls[1][0], showCalls: manager.showTranslationUI.mock.calls.length };
      } finally {
        manager.cleanup();
      }
    };

    it('suppresses the repeat display while the selection icon is mounted', async () => {
      const { second, showCalls } = await runTwice(SELECTION_ICON);
      expect(second).toHaveProperty('suppressWindowsManagerDisplay', true);
      expect(showCalls).toBe(1);
    });

    it('does not suppress the repeat display when only a field icon is mounted', async () => {
      const { second, showCalls } = await runTwice(FIELD_ICON);
      expect(second).not.toHaveProperty('suppressWindowsManagerDisplay');
      expect(showCalls).toBe(2);
    });
  });
});

describe('SelectionManager cross-root multi-click icon fallback', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([0, 8, 21, 'length'])('accepts a document-root TEXT endpoint at offset %s', (offset) => {
    const manager = new SelectionManager();
    const fixture = createCrossRootSelection({ textEndpoint: true, endOffset: offset === 'length' ? 'Community Guide Insiders Updating their PC'.length : offset });
    mockFragmentGeometry();
    try {
      expect(manager.calculateSelectionIconFragmentPosition(fixture.selection)).toEqual(expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }));
    } finally {
      fixture.container.remove();
      manager.cleanup();
    }
  });

  it.each([-1, 'length+1', 1.5, Number.NaN])('rejects invalid document-root TEXT endpoint offset %s', (offset) => {
    const manager = new SelectionManager();
    const endOffset = offset === 'length+1' ? 'Community Guide Insiders Updating their PC'.length + 1 : offset;
    const fixture = createCrossRootSelection({ textEndpoint: true, endOffset });
    try {
      expect(manager.calculateSelectionIconFragmentPosition(fixture.selection)).toBeNull();
    } finally {
      fixture.container.remove();
      manager.cleanup();
    }
  });

  it.each([
    ['foreign ShadowRoot text', (fixture) => {
      const foreignHost = document.createElement('span');
      fixture.container.append(foreignHost);
      const foreignText = document.createTextNode('foreign');
      foreignHost.attachShadow({ mode: 'open' }).append(foreignText);
      fixture.composedRange.endContainer = foreignText;
      fixture.composedRange.endOffset = 3;
    }],
    ['document text outside host', (fixture) => {
      const outside = document.createTextNode('outside');
      fixture.container.append(outside);
      fixture.composedRange.endContainer = outside;
      fixture.composedRange.endOffset = 3;
    }],
    ['text beneath extension UI', (fixture) => {
      const ui = document.createElement('div');
      ui.id = Object.values(UI_HOST_IDS)[0];
      const uiText = document.createTextNode('ui text');
      ui.append(uiText);
      fixture.host.append(ui);
      fixture.composedRange.endContainer = uiText;
      fixture.composedRange.endOffset = 2;
    }],
    ['mismatched selected-text prefix', (fixture) => {
      fixture.selection.toString = () => 'unrelated selected text';
    }],
    ['unmeasurable fragment geometry', (fixture) => {
      fixture.selection.toString = () => `${fixture.fragment}suffix`;
    }]
  ])('rejects TEXT endpoint with %s', (_label, mutate) => {
    const manager = new SelectionManager();
    const fixture = createCrossRootSelection({ textEndpoint: true, endOffset: 8 });
    mutate(fixture);
    if (_label === 'unmeasurable fragment geometry') mockFragmentGeometry(rect(1, 2, 0, 0));
    else mockFragmentGeometry();
    try {
      expect(manager.calculateSelectionIconFragmentPosition(fixture.selection)).toBeNull();
    } finally {
      fixture.container.remove();
      manager.cleanup();
    }
  });

  it('prefers the verified mouse position after verifying fragment geometry and preserves complete text', async () => {
    const manager = new SelectionManager();
    const fixture = createCrossRootSelection();
    const events = vi.fn();
    const normalPosition = { x: 9, y: 55, _isViewportRelative: false };
    const mouseToolbarPosition = { x: 500, y: 500 };
    const scanDescendants = vi.spyOn(manager, 'getDescendantSelectionShadowRoots');
    vi.spyOn(ExtensionContextManager, 'isValidSync').mockReturnValue(true);
    vi.spyOn(settingsManager, 'get').mockImplementation((_key, fallback) => fallback);
    vi.spyOn(manager, 'calculateSelectionPosition')
      .mockReturnValueOnce(normalPosition)
      .mockImplementationOnce((selection) => SelectionManager.prototype.calculateSelectionPosition.call(manager, selection));
    vi.spyOn(manager, 'calculateSelectionIconFragmentPosition');
    vi.spyOn(manager, 'checkExclusion').mockResolvedValue(false);
    vi.spyOn(manager, 'isWindowVisible').mockReturnValue(false);
    vi.spyOn(manager, 'showTranslationUI').mockResolvedValue(undefined);
    mockFragmentGeometry();
    pageEventBus.on(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, events);

    try {
      await manager.processSelection(fixture.selectedText, {}, {
        displayInteraction: 'multi-click', selectionInteractionId: 1
      });
      await manager.processSelection(fixture.selectedText, fixture.selection, {
        displayInteraction: 'multi-click', selectionInteractionId: 2,
        toolbarPosition: mouseToolbarPosition
      });

      const first = events.mock.calls[0][0];
      const second = events.mock.calls[1][0];
      expect(first).toEqual(expect.objectContaining({ text: fixture.selectedText, position: normalPosition }));
      expect(second).toEqual(expect.objectContaining({
        text: fixture.selectedText,
        position: null,
        toolbarPosition: mouseToolbarPosition
      }));
      expect(manager.calculateSelectionIconFragmentPosition).toHaveBeenCalledWith(fixture.selection);
      expect(scanDescendants).toHaveBeenCalledOnce();
      expect(manager.showTranslationUI).toHaveBeenNthCalledWith(2, fixture.selectedText, null,
        expect.objectContaining({ displayInteraction: 'multi-click', selectionInteractionId: 2 }), mouseToolbarPosition);
    } finally {
      pageEventBus.off(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, events);
      fixture.container.remove();
      manager.cleanup();
    }
  });

  it.each([
    ['a missing mouse position', undefined],
    ['an invalid mouse position', { x: Number.NaN, y: 60 }],
  ])('uses verified fragment geometry for %s', async (_label, toolbarPosition) => {
    const manager = new SelectionManager();
    const fixture = createCrossRootSelection();
    const events = vi.fn();
    const fragmentPosition = { x: 592, y: 138, _isViewportRelative: false };
    vi.spyOn(ExtensionContextManager, 'isValidSync').mockReturnValue(true);
    vi.spyOn(settingsManager, 'get').mockImplementation((_key, fallback) => fallback);
    vi.spyOn(manager, 'calculateSelectionPosition').mockReturnValue(null);
    const verifyFragment = vi.spyOn(manager, 'calculateSelectionIconFragmentPosition').mockReturnValue(fragmentPosition);
    vi.spyOn(manager, 'checkExclusion').mockResolvedValue(false);
    vi.spyOn(manager, 'isWindowVisible').mockReturnValue(false);
    vi.spyOn(manager, 'showTranslationUI').mockResolvedValue(undefined);
    pageEventBus.on(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, events);

    try {
      await manager.processSelection(fixture.selectedText, fixture.selection, {
        displayInteraction: 'multi-click', selectionInteractionId: 3, toolbarPosition
      });

      expect(verifyFragment).toHaveBeenCalledWith(fixture.selection);
      expect(events.mock.calls[0][0]).toEqual(expect.objectContaining({
        text: fixture.selectedText,
        position: null,
        toolbarPosition: fragmentPosition
      }));
      expect(manager.showTranslationUI).toHaveBeenCalledWith(fixture.selectedText, null,
        expect.objectContaining({ selectionInteractionId: 3 }), fragmentPosition);
    } finally {
      pageEventBus.off(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, events);
      fixture.container.remove();
      manager.cleanup();
    }
  });

  it.each([
    [SelectionTranslationMode.IMMEDIATE, 'multi-click'],
    [SelectionTranslationMode.ON_CLICK, 'keyboard'],
    [SelectionTranslationMode.ON_CLICK, 'single-click']
  ])('does not use the icon fallback for mode %s and interaction %s', async (mode, displayInteraction) => {
    const manager = new SelectionManager();
    const events = vi.fn();
    vi.spyOn(ExtensionContextManager, 'isValidSync').mockReturnValue(true);
    vi.spyOn(settingsManager, 'get').mockImplementation((key, fallback) =>
      key === 'selectionTranslationMode' ? mode : fallback
    );
    vi.spyOn(manager, 'calculateSelectionPosition').mockReturnValue(null);
    const fragmentFallback = vi.spyOn(manager, 'calculateSelectionIconFragmentPosition').mockReturnValue({ x: 1, y: 2 });
    pageEventBus.on(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, events);

    try {
      await manager.processSelection('selection', {}, { displayInteraction, toolbarPosition: { x: 9, y: 9 } });
      expect(fragmentFallback).not.toHaveBeenCalled();
      expect(events).not.toHaveBeenCalled();
    } finally {
      pageEventBus.off(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, events);
      manager.cleanup();
    }
  });

  it('allows only an explicitly verified drag to use the ON_CLICK fragment fallback without emitting its authorization flag', async () => {
    const manager = new SelectionManager();
    const fixture = createCrossRootSelection();
    const events = vi.fn();
    const fragmentPosition = { x: 12, y: 34 };
    vi.spyOn(ExtensionContextManager, 'isValidSync').mockReturnValue(true);
    vi.spyOn(settingsManager, 'get').mockImplementation((_key, fallback) => fallback);
    vi.spyOn(manager, 'calculateSelectionPosition').mockReturnValue(null);
    vi.spyOn(manager, 'calculateSelectionIconFragmentPosition').mockReturnValue(fragmentPosition);
    vi.spyOn(manager, 'checkExclusion').mockResolvedValue(false);
    vi.spyOn(manager, 'isWindowVisible').mockReturnValue(false);
    vi.spyOn(manager, 'showTranslationUI').mockResolvedValue(undefined);
    pageEventBus.on(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, events);
    try {
      await manager.processSelection(fixture.selectedText, fixture.selection, { verifiedDragFragmentFallback: true });
      expect(events.mock.calls[0][0]).toEqual(expect.objectContaining({
        text: fixture.selectedText, position: null, toolbarPosition: fragmentPosition
      }));
      expect(events.mock.calls[0][0].options).not.toHaveProperty('verifiedDragFragmentFallback');
      expect(manager.showTranslationUI).toHaveBeenCalledWith(fixture.selectedText, null, {}, fragmentPosition);
    } finally {
      pageEventBus.off(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, events);
      fixture.container.remove();
      manager.cleanup();
    }
  });

  it.each([SelectionTranslationMode.IMMEDIATE, SelectionTranslationMode.ON_FAB_CLICK])(
    'does not use verified drag fragment fallback in mode %s', async (mode) => {
      const manager = new SelectionManager();
      const fixture = createCrossRootSelection({ textEndpoint: true, endOffset: 8 });
      const events = vi.fn();
      vi.spyOn(ExtensionContextManager, 'isValidSync').mockReturnValue(true);
      vi.spyOn(settingsManager, 'get').mockImplementation((key, fallback) =>
        key === 'selectionTranslationMode' ? mode : fallback
      );
      vi.spyOn(manager, 'calculateSelectionPosition').mockReturnValue(null);
      const fragment = vi.spyOn(manager, 'calculateSelectionIconFragmentPosition');
      pageEventBus.on(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, events);
      try {
        await manager.processSelection(fixture.selectedText, fixture.selection, { verifiedDragFragmentFallback: true });
        expect(fragment).not.toHaveBeenCalled();
        expect(events).not.toHaveBeenCalled();
      } finally {
        pageEventBus.off(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, events);
        fixture.container.remove();
        manager.cleanup();
      }
    }
  );

  it('does not let finite drag toolbar coordinates rescue invalid TEXT fragment geometry', async () => {
    const manager = new SelectionManager();
    const fixture = createCrossRootSelection({ textEndpoint: true, endOffset: 8 });
    const events = vi.fn();
    vi.spyOn(ExtensionContextManager, 'isValidSync').mockReturnValue(true);
    vi.spyOn(settingsManager, 'get').mockImplementation((_key, fallback) => fallback);
    vi.spyOn(manager, 'calculateSelectionPosition').mockReturnValue(null);
    const verifyFragment = vi.spyOn(manager, 'calculateSelectionIconFragmentPosition');
    vi.spyOn(manager, 'showTranslationUI');
    mockFragmentGeometry(rect(10, 20, 0, 0));
    pageEventBus.on(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, events);
    try {
      await manager.processSelection(fixture.selectedText, fixture.selection, {
        verifiedDragFragmentFallback: true, toolbarPosition: { x: 50, y: 60 }
      });
      expect(verifyFragment).toHaveBeenCalledWith(fixture.selection);
      expect(events).not.toHaveBeenCalled();
      expect(manager.showTranslationUI).not.toHaveBeenCalled();
    } finally {
      pageEventBus.off(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, events);
      fixture.container.remove();
      manager.cleanup();
    }
  });

  it('does not fall back to the incoming mouse toolbar when fragment geometry fails', async () => {
    const manager = new SelectionManager();
    const events = vi.fn();
    vi.spyOn(ExtensionContextManager, 'isValidSync').mockReturnValue(true);
    vi.spyOn(settingsManager, 'get').mockImplementation((_key, fallback) => fallback);
    vi.spyOn(manager, 'calculateSelectionPosition').mockReturnValue(null);
    const fragmentFallback = vi.spyOn(manager, 'calculateSelectionIconFragmentPosition').mockReturnValue(null);
    pageEventBus.on(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, events);
    try {
      await manager.processSelection('selection', {}, {
        displayInteraction: 'multi-click', toolbarPosition: { x: 50, y: 60 }
      });
      expect(fragmentFallback).toHaveBeenCalledOnce();
      expect(events).not.toHaveBeenCalled();
    } finally {
      pageEventBus.off(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, events);
      manager.cleanup();
    }
  });
});
