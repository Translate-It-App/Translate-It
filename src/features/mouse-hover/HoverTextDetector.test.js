import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { HoverTextDetector } from './HoverTextDetector.js';

// Mock logger
vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: vi.fn(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }))
}));

const originalDescriptors = [
  [document, ['elementFromPoint', 'elementsFromPoint', 'caretRangeFromPoint', 'caretPositionFromPoint']],
  [Range.prototype, ['getBoundingClientRect', 'getClientRects']]
].flatMap(([object, names]) => names.map((name) => [object, name, Object.getOwnPropertyDescriptor(object, name)]));

describe('HoverTextDetector', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
    
    // Mock caretRangeFromPoint
    document.caretRangeFromPoint = vi.fn();
    
    // Mock Range.getBoundingClientRect
    if (!Range.prototype.getBoundingClientRect) {
      Range.prototype.getBoundingClientRect = vi.fn(() => ({
        top: 0,
        left: 0,
        bottom: 10,
        right: 100,
        width: 100,
        height: 10
      }));
    }
    if (!Range.prototype.getClientRects) {
      Range.prototype.getClientRects = vi.fn(() => []);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const [object, name, descriptor] of originalDescriptors) {
      if (descriptor) Object.defineProperty(object, name, descriptor);
      else delete object[name];
    }
  });

  it('should return null if no range is found at point', () => {
    document.caretRangeFromPoint.mockReturnValue(null);
    const result = HoverTextDetector.detect(10, 10);
    expect(result).toBeNull();
  });

  it('does not repeat hit testing when the caller supplies an empty hit', () => {
    document.elementFromPoint = vi.fn();

    expect(HoverTextDetector.detect(10, 10, 'sentence', null)).toBeNull();
    expect(document.elementFromPoint).not.toHaveBeenCalled();
  });

  it('should return null if node is not a text node', () => {
    const div = document.createElement('div');
    document.caretRangeFromPoint.mockReturnValue({
      startContainer: div,
      startOffset: 0
    });
    
    const result = HoverTextDetector.detect(10, 10);
    expect(result).toBeNull();
  });

  describe('restricted transparent overlay fallback', () => {
    const style = (overrides = {}) => ({
      opacity: '1', visibility: 'visible', contentVisibility: 'visible',
      mixBlendMode: 'normal', clip: 'auto', willChange: 'auto', contain: 'none', isolation: 'auto',
      filter: 'none', backdropFilter: 'none', clipPath: 'none', maskImage: 'none',
      perspective: 'none', transform: 'none', translate: 'none', rotate: 'none', scale: 'none',
      backgroundColor: 'rgba(0, 0, 0, 0)', outlineStyle: 'none', appearance: 'none',
      backgroundImage: 'none', borderImageSource: 'none', boxShadow: 'none', textShadow: 'none',
      borderTopWidth: '0px', borderRightWidth: '0px', borderBottomWidth: '0px', borderLeftWidth: '0px',
      overflowX: 'visible', overflowY: 'visible', position: 'static', zIndex: 'auto',
      writingMode: 'horizontal-tb', letterSpacing: 'normal', wordSpacing: 'normal',
      content: 'none', display: 'block', pointerEvents: 'auto',
      top: '0px', right: '0px', bottom: '0px', left: '0px',
      marginTop: '0px', marginRight: '0px', marginBottom: '0px', marginLeft: '0px',
      ...overrides
    });

    function prepareFallback({ candidateText = 'Alpha bravo.', wrapperCount = 0 } = {}) {
      const parent = document.createElement('li');
      const owner = document.createElement('a');
      owner.href = '#';
      const candidate = document.createElement('div');
      const text = document.createTextNode(candidateText);
      candidate.appendChild(text);
      parent.append(owner, candidate);
      let outer = parent;
      for (let index = 0; index < wrapperCount; index++) {
        const wrapper = document.createElement('div');
        wrapper.append(outer);
        outer = wrapper;
      }
      document.body.append(outer);
      const pointRect = { top: 5, left: 5, right: 15, bottom: 15, width: 10, height: 10 };
      vi.spyOn(owner, 'getClientRects').mockReturnValue([]);
      vi.spyOn(candidate, 'getBoundingClientRect').mockReturnValue(pointRect);
      vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue(pointRect);
      document.elementsFromPoint = vi.fn(() => [owner, candidate]);
      document.caretRangeFromPoint.mockReturnValue({ startContainer: owner, startOffset: 0 });
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === text && this.startOffset === 6
          ? [pointRect]
          : [];
      });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(pointRect);
      return { parent, owner, candidate, text, pointRect };
    }

    function mockProxyStyles({
      after = 'inert', before = 'active', isolatedElements = [], pointerNoneElements = []
    } = {}) {
      const pseudoStyles = {
        '::before': before === 'active'
          ? style({ content: '""', position: 'absolute', pointerEvents: 'auto', zIndex: '1' })
          : style({ content: 'none' }),
        '::after': after === 'inert'
          ? style({ content: '""', position: 'absolute', pointerEvents: 'none', zIndex: '-1' })
          : style({ content: after })
      };
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudoElement) => {
        if (pseudoElement) return element.localName === 'a'
          ? pseudoStyles[pseudoElement] : style({ content: 'none' });
        const overrides = element.localName === 'li' ? { position: 'relative' } : {};
        if (isolatedElements.includes(element)) overrides.isolation = 'isolate';
        if (pointerNoneElements.includes(element)) overrides.pointerEvents = 'none';
        return style(overrides);
      });
    }

    function prepareElementCaret({ ownerTag = 'div', nested = false, wrapped = false } = {}) {
      const owner = document.createElement(ownerTag);
      const text = document.createTextNode('Alpha bravo.');
      const textElement = nested ? document.createElement('span') : owner;
      textElement.append(text);
      if (nested) owner.append(textElement);
      const wrapper = wrapped ? document.createElement('section') : null;
      wrapper?.append(owner);
      document.body.append(wrapper || owner);
      const pointRect = { top: 5, left: 5, right: 15, bottom: 15, width: 10, height: 10 };
      vi.spyOn(owner, 'getClientRects').mockReturnValue([pointRect]);
      vi.spyOn(owner, 'getBoundingClientRect').mockReturnValue(pointRect);
      if (wrapper) vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue(pointRect);
      document.elementsFromPoint = vi.fn(() => [owner, document.body]);
      document.caretRangeFromPoint.mockReturnValue({ startContainer: owner, startOffset: 0 });
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
        pseudo ? style({ content: 'none' }) : style());
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === text && this.startOffset === 6 ? [pointRect] : [];
      });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(pointRect);
      return { owner, wrapper, text, pointRect, hit: { element: owner, elements: [owner], roots: [], shadowHit: false } };
    }

    function prepareNestedUnderlay() {
      const parent = document.createElement('li');
      const owner = document.createElement('a');
      const content = document.createElement('section');
      const candidate = document.createElement('span');
      const nested = document.createElement('em');
      const text = document.createTextNode('Alpha bravo.');
      owner.href = '#';
      nested.append(text);
      candidate.append(nested);
      content.append(candidate);
      parent.append(owner, content);
      document.body.append(parent);
      const pointRect = { top: 5, left: 5, right: 15, bottom: 15, width: 10, height: 10 };
      for (const element of [owner, candidate, nested, parent, content]) {
        vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(pointRect);
      }
      vi.spyOn(owner, 'getClientRects').mockReturnValue([pointRect]);
      document.elementsFromPoint = vi.fn(() => [owner, candidate]);
      document.caretRangeFromPoint.mockReturnValue({ startContainer: owner, startOffset: 0 });
      mockProxyStyles();
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === text && this.startOffset === 6 ? [pointRect] : [];
      });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(pointRect);
      return { parent, owner, content, candidate, nested, text, pointRect,
        hit: { element: owner, elements: [owner], roots: [], shadowHit: false } };
    }

    it.each(['word', 'sentence', 'container'])('recovers %s from the exact hit-tested grapheme', (scope) => {
      const { owner, candidate, text } = prepareFallback();
      mockProxyStyles();

      const result = HoverTextDetector.detect(10, 10, scope, {
        element: owner, elements: [owner], roots: [], shadowHit: false
      });

      expect(result?.sourceNode).toBe(text);
      expect(result?.text).toBe(scope === 'word' ? 'bravo' :
        scope === 'sentence' ? 'Alpha bravo' : 'Alpha bravo.');
      expect(candidate).toBe(result?.element);
      expect(result?.proxyOwner).toBe(owner);
    });

    it.each(['word', 'sentence', 'container'])('recovers %s from direct anchor text', (scope) => {
      const parent = document.createElement('li');
      const owner = document.createElement('a');
      owner.href = '#';
      const text = document.createTextNode('Alpha bravo.');
      owner.append(text);
      parent.append(owner);
      document.body.append(parent);
      const pointRect = { top: 5, left: 5, right: 15, bottom: 15, width: 10, height: 10 };
      vi.spyOn(owner, 'getClientRects').mockReturnValue([pointRect]);
      vi.spyOn(owner, 'getBoundingClientRect').mockReturnValue(pointRect);
      vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue(pointRect);
      document.elementsFromPoint = vi.fn(() => [owner, parent]);
      document.caretRangeFromPoint.mockReturnValue({ startContainer: owner, startOffset: 0 });
      mockProxyStyles();
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === text && this.startOffset === 6 ? [pointRect] : [];
      });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(pointRect);

      const result = HoverTextDetector.detect(10, 10, scope, {
        element: owner, elements: [owner], roots: [], shadowHit: false
      });

      expect(result?.sourceNode).toBe(text);
      expect(result?.text).toBe(scope === 'word' ? 'bravo' :
        scope === 'sentence' ? 'Alpha bravo' : 'Alpha bravo.');
    });

    it('allows isolation on the containing block and body in the stretched-link fallback', () => {
      const { parent, owner, candidate, text } = prepareFallback();
      mockProxyStyles({ isolatedElements: [parent, document.body] });

      const result = HoverTextDetector.detect(10, 10, 'word', {
        element: owner, elements: [owner], roots: [], shadowHit: false
      });

      expect(result?.sourceNode).toBe(text);
      expect(result?.text).toBe('bravo');
      expect(result?.element).toBe(candidate);
      expect(result?.proxyOwner).toBe(owner);
    });

    it.each(['word', 'sentence', 'container'])('recovers %s from nested anchor text', (scope) => {
      const parent = document.createElement('li');
      const owner = document.createElement('a');
      const span = document.createElement('span');
      owner.href = '#';
      const text = document.createTextNode('Alpha bravo.');
      span.append(text);
      owner.append(span);
      parent.append(owner);
      document.body.append(parent);
      const pointRect = { top: 5, left: 5, right: 15, bottom: 15, width: 10, height: 10 };
      vi.spyOn(owner, 'getClientRects').mockReturnValue([pointRect]);
      vi.spyOn(owner, 'getBoundingClientRect').mockReturnValue(pointRect);
      vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue(pointRect);
      document.elementsFromPoint = vi.fn(() => [owner, span]);
      document.caretRangeFromPoint.mockReturnValue({ startContainer: owner, startOffset: 0 });
      mockProxyStyles();
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === text && this.startOffset === 6 ? [pointRect] : [];
      });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(pointRect);

      const result = HoverTextDetector.detect(10, 10, scope, {
        element: owner, elements: [owner], roots: [], shadowHit: false
      });

      expect(result?.sourceNode).toBe(text);
      expect(result?.text).toBe(scope === 'word' ? 'bravo' :
        scope === 'sentence' ? 'Alpha bravo' : 'Alpha bravo.');
    });

    it('keeps recovered nested anchor text inside the anchor when the hit ancestor is returned', () => {
      const parent = document.createElement('li');
      const candidate = document.createElement('div');
      const owner = document.createElement('a');
      const span = document.createElement('span');
      const text = document.createTextNode('Alpha bravo.');
      owner.href = '#';
      span.append(text);
      owner.append(span);
      candidate.append(owner);
      parent.append(candidate);
      document.body.append(parent);
      const pointRect = { top: 5, left: 5, right: 15, bottom: 15, width: 10, height: 10 };
      for (const element of [owner, candidate, parent]) {
        vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(pointRect);
      }
      vi.spyOn(owner, 'getClientRects').mockReturnValue([pointRect]);
      document.elementsFromPoint = vi.fn(() => [owner, candidate]);
      document.caretRangeFromPoint.mockReturnValue({ startContainer: owner, startOffset: 0 });
      mockProxyStyles({ pointerNoneElements: [span] });
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === text && this.startOffset === 6 ? [pointRect] : [];
      });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(pointRect);

      const result = HoverTextDetector.detect(10, 10, 'word', {
        element: owner, elements: [owner], roots: [], shadowHit: false
      });

      expect(result?.text).toBe('bravo');
      expect(result?.sourceNode).toBe(text);
      expect(owner.contains(result?.sourceNode)).toBe(true);
    });

    it('does not recover unrelated text for an anchor nested inside the hit ancestor', () => {
      const parent = document.createElement('li');
      const candidate = document.createElement('div');
      const owner = document.createElement('a');
      const anchorText = document.createTextNode('Anchor text.');
      const unrelated = document.createTextNode('Unrelated text.');
      owner.href = '#';
      owner.append(anchorText);
      candidate.append(owner, unrelated);
      parent.append(candidate);
      document.body.append(parent);
      const pointRect = { top: 5, left: 5, right: 15, bottom: 15, width: 10, height: 10 };
      for (const element of [owner, candidate, parent]) {
        vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(pointRect);
      }
      vi.spyOn(owner, 'getClientRects').mockReturnValue([pointRect]);
      document.elementsFromPoint = vi.fn(() => [owner, candidate]);
      document.caretRangeFromPoint.mockReturnValue({ startContainer: owner, startOffset: 0 });
      mockProxyStyles();
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === unrelated && this.startOffset === 0 ? [pointRect] : [];
      });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(pointRect);

      expect(HoverTextDetector.detect(10, 10, 'word', {
        element: owner, elements: [owner], roots: [], shadowHit: false
      })).toBeNull();
    });

    it.each(['word', 'sentence'])(
      'uses the restricted stretched-link fallback after %s extraction fails at terminal punctuation', (scope) => {
        const parent = document.createElement('li');
        const owner = document.createElement('a');
        const caretText = document.createTextNode('End.');
        const candidate = document.createElement('div');
        const text = document.createTextNode('Alpha bravo.');
        owner.href = '#';
        owner.append(caretText);
        candidate.append(text);
        parent.append(owner, candidate);
        document.body.append(parent);
        const ownerRect = { top: 5, left: 30, right: 40, bottom: 15, width: 10, height: 10 };
        const pointRect = { top: 5, left: 5, right: 15, bottom: 15, width: 10, height: 10 };
        vi.spyOn(owner, 'getClientRects').mockReturnValue([ownerRect]);
        vi.spyOn(owner, 'getBoundingClientRect').mockReturnValue(ownerRect);
        vi.spyOn(candidate, 'getBoundingClientRect').mockReturnValue(pointRect);
        vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue(pointRect);
        document.elementsFromPoint = vi.fn(() => [owner, candidate]);
        document.caretRangeFromPoint.mockReturnValue({ startContainer: caretText, startOffset: 4 });
        mockProxyStyles();
        vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
          return this.startContainer === text && this.startOffset === 6 ? [pointRect] : [];
        });
        vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(pointRect);

        const result = HoverTextDetector.detect(10, 10, scope, {
          element: owner, elements: [owner], roots: [], shadowHit: false
        });

        expect(result?.sourceNode).toBe(text);
        expect(result?.text).toBe(scope === 'word' ? 'bravo' : 'Alpha bravo');
      }
    );

    it.each(['word', 'sentence'])(
      'does not extend %s extraction past terminal punctuation when fallback geometry is outside its range', (scope) => {
        const parent = document.createElement('li');
        const owner = document.createElement('a');
        const caretText = document.createTextNode('End.');
        const candidate = document.createElement('div');
        const text = document.createTextNode('Alpha bravo.');
        owner.href = '#';
        owner.append(caretText);
        candidate.append(text);
        parent.append(owner, candidate);
        document.body.append(parent);
        const ownerRect = { top: 5, left: 30, right: 40, bottom: 15, width: 10, height: 10 };
        const wordRect = { top: 5, left: 5, right: 15, bottom: 15, width: 10, height: 10 };
        const punctuationRect = { top: 5, left: 20, right: 25, bottom: 15, width: 5, height: 10 };
        vi.spyOn(owner, 'getClientRects').mockReturnValue([ownerRect]);
        vi.spyOn(owner, 'getBoundingClientRect').mockReturnValue(ownerRect);
        vi.spyOn(candidate, 'getBoundingClientRect').mockReturnValue(punctuationRect);
        vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue(punctuationRect);
        document.elementsFromPoint = vi.fn(() => [owner, candidate]);
        document.caretRangeFromPoint.mockReturnValue({ startContainer: caretText, startOffset: 4 });
        mockProxyStyles();
        vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
          return this.startContainer === text && this.startOffset === 11 ? [punctuationRect] : [];
        });
        vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function() {
          return scope === 'sentence' && this.startContainer === text &&
            this.startOffset === 0 && this.endOffset === 11 ? wordRect : punctuationRect;
        });

        expect(HoverTextDetector.detect(20, 10, scope, {
          element: owner, elements: [owner], roots: [], shadowHit: false
        })).toBeNull();
      }
    );

    it.each(['word', 'sentence', 'container'])('recovers %s when the caret is the ordinary hit element', (scope) => {
      const { owner, text, hit } = prepareElementCaret({ nested: true });

      const result = HoverTextDetector.detect(10, 10, scope, hit);

      expect(result?.sourceNode).toBe(text);
      expect(result?.text).toBe(scope === 'word' ? 'bravo' :
        scope === 'sentence' ? 'Alpha bravo' : 'Alpha bravo.');
      expect(result?.proxyOwner).toBe(owner);
    });

    it('preserves Container scope for an inline hit inside its containing block', () => {
      const { owner, wrapper, text, pointRect, hit } = prepareElementCaret({
        ownerTag: 'span', nested: true, wrapped: true
      });
      const sibling = document.createTextNode(' Additional sibling text.');
      wrapper.append(sibling);
      const containerRect = { top: 0, left: 0, right: 40, bottom: 30, width: 40, height: 30 };
      vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue(containerRect);
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(pointRect);

      const result = HoverTextDetector.detect(10, 10, 'container', hit);

      expect(result?.text).toBe('Alpha bravo. Additional sibling text.');
      expect(result?.element).toBe(wrapper);
      expect(result?.rect).toBe(containerRect);
      expect(result?.sourceNode).toBe(text);
      expect(result?.proxyOwner).toBe(owner);
    });

    it('does not search outside an ordinary hit element or recover editable/UI elements', () => {
      const { owner, hit, pointRect } = prepareElementCaret();
      const outside = document.createTextNode('unrelated text');
      document.body.append(outside);
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === outside ? [pointRect] : [];
      });
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();

      const editable = prepareElementCaret();
      editable.owner.setAttribute('contenteditable', 'true');
      expect(HoverTextDetector.detect(10, 10, 'word', editable.hit)).toBeNull();
      const button = prepareElementCaret({ ownerTag: 'button' });
      expect(HoverTextDetector.detect(10, 10, 'word', button.hit)).toBeNull();
      expect(owner.isConnected).toBe(true);
    });

    it('rejects painted generic-element pseudos and Shadow DOM hits', () => {
      const { owner, hit } = prepareElementCaret();
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
        pseudo
          ? style({ content: '""', position: 'absolute', zIndex: '2', backgroundColor: 'rgb(255, 0, 0)' })
          : style());

      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();
      expect(HoverTextDetector.detect(10, 10, 'word', { ...hit, shadowHit: true })).toBeNull();
      expect(owner.isConnected).toBe(true);
    });

    it.each([
      ['opacity', { opacity: '0.5' }],
      ['clipping', { overflowX: 'hidden' }],
      ['stacking', { zIndex: '2' }],
      ['isolation', { isolation: 'isolate' }]
    ])('rejects unsafe generic-element ancestor %s', (_name, unsafeStyle) => {
      const { wrapper, hit, pointRect } = prepareElementCaret({ nested: true, wrapped: true });
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).not.toBeNull();
      Object.defineProperties(wrapper, {
        clientWidth: { value: unsafeStyle.overflowX ? 4 : 20 },
        clientHeight: { value: 20 },
        clientLeft: { value: 0 },
        clientTop: { value: 0 }
      });
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element) =>
        style(element === wrapper ? unsafeStyle : {}));
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();
      expect(pointRect.right).toBe(15);
    });

    it('rejects an opaque or replaced descendant that overlaps generic source text', () => {
      const { owner, hit, pointRect } = prepareElementCaret({ nested: true });
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).not.toBeNull();
      const blocker = document.createElement('div');
      owner.append(blocker);
      vi.spyOn(blocker, 'getBoundingClientRect').mockReturnValue(pointRect);
      document.elementsFromPoint.mockReturnValue([owner]);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
        pseudo ? style({ content: 'none' }) : style(element === blocker
          ? { backgroundColor: 'rgb(0, 0, 0)' } : {}));
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();

      const replaced = prepareElementCaret({ nested: true });
      expect(HoverTextDetector.detect(10, 10, 'word', replaced.hit)).not.toBeNull();
      const image = document.createElement('img');
      replaced.owner.append(image);
      vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(replaced.pointRect);
      document.elementsFromPoint.mockReturnValue([replaced.owner]);
      expect(HoverTextDetector.detect(10, 10, 'word', replaced.hit)).toBeNull();
    });

    it('allows painted descendants on the selected text lineage', () => {
      const { owner, hit, pointRect } = prepareElementCaret({ nested: true });
      vi.spyOn(owner.firstElementChild, 'getBoundingClientRect').mockReturnValue(pointRect);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
        pseudo ? style({ content: 'none' }) : style(element === owner.firstElementChild
          ? { backgroundColor: 'rgb(0, 0, 0)' } : {}));

      expect(HoverTextDetector.detect(10, 10, 'word', hit)).not.toBeNull();
    });

    it.each(['word', 'sentence', 'container'])(
      'recovers %s from nested text under only the immediate underlying hit entry', (scope) => {
        const { owner, candidate, nested, text, hit } = prepareNestedUnderlay();

        const result = HoverTextDetector.detect(10, 10, scope, hit);

        expect(result?.sourceNode).toBe(text);
        expect(result?.text).toBe(scope === 'word' ? 'bravo' :
          scope === 'sentence' ? 'Alpha bravo' : 'Alpha bravo.');
        expect(result?.proxyOwner).toBe(owner);
        expect(candidate.contains(nested)).toBe(true);
      }
    );

    it('does not skip an intervening hit entry or traverse unsafe nested text', () => {
      const { owner, candidate, text, hit, pointRect } = prepareNestedUnderlay();
      const blocker = document.createElement('span');
      vi.spyOn(blocker, 'getBoundingClientRect').mockReturnValue(pointRect);
      candidate.parentElement.insertBefore(blocker, candidate);
      document.elementsFromPoint.mockReturnValue([owner, blocker, candidate]);
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();

      document.elementsFromPoint.mockReturnValue([owner, candidate]);
      const editable = document.createElement('span');
      editable.setAttribute('contenteditable', 'true');
      editable.append(text);
      candidate.replaceChildren(editable);
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();
    });

    it('does not search an immediate hit entry outside the link containing block', () => {
      const { candidate, hit } = prepareNestedUnderlay();
      const unrelated = document.createElement('section');
      unrelated.append(candidate);
      document.body.append(unrelated);

      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();
    });

    it.each([
      ['opacity', { opacity: '0.5' }],
      ['clipping', { overflowX: 'hidden' }],
      ['stacking', { zIndex: '2' }],
      ['isolation', { isolation: 'isolate' }]
    ])('rejects unsafe nested-underlay intermediate ancestor %s', (_name, unsafeStyle) => {
      const { owner, content, hit, pointRect } = prepareNestedUnderlay();
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).not.toBeNull();
      const proxyBefore = style({ content: '""', position: 'absolute', pointerEvents: 'auto', zIndex: '1' });
      const proxyAfter = style({ content: '""', position: 'absolute', pointerEvents: 'none', zIndex: '-1' });
      Object.defineProperties(content, {
        clientWidth: { value: unsafeStyle.overflowX ? 4 : 20 },
        clientHeight: { value: 20 },
        clientLeft: { value: 0 },
        clientTop: { value: 0 }
      });
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
        pseudo
          ? element === owner
            ? pseudo === '::before' ? proxyBefore : proxyAfter
            : style({ content: 'none' })
          : style(element === content
            ? { ...unsafeStyle, position: 'static' } : element.localName === 'li'
              ? { position: 'relative' } : {}));
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();
      expect(pointRect.right).toBe(15);
    });

    it('shares the traversal budget between empty-owner proof and nested-underlay search', () => {
      const { owner, candidate, hit } = prepareNestedUnderlay();
      let parent = document.createElement('span');
      const root = parent;
      for (let index = 0; index < 5; index++) {
        const wrapper = document.createElement('span');
        parent.append(wrapper);
        parent = wrapper;
      }
      parent.append(document.createTextNode('   '));
      owner.append(root);
      const rangeRects = vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([
        { top: 5, left: 5, right: 15, bottom: 15, width: 10, height: 10 }
      ]);
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();
      expect(rangeRects).not.toHaveBeenCalled();
      expect(candidate.textContent).toBe('Alpha bravo.');
    });

    it('keeps nested underlay traversal and clipping bounded', () => {
      const { candidate, hit, pointRect } = prepareNestedUnderlay();
      const textNodes = Array.from({ length: 9 }, (_, index) => {
        const span = document.createElement('span');
        const text = document.createTextNode(`Alpha ${index}`);
        span.append(text);
        return { span, text };
      });
      candidate.replaceChildren(...textNodes.map(({ span }) => span));
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === textNodes[0].text && this.startOffset === 6 ? [pointRect] : [];
      });
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();

      const clipped = prepareNestedUnderlay();
      const candidateRect = { top: 0, left: 0, right: 30, bottom: 20, width: 30, height: 20 };
      const glyphRect = { top: 5, left: 18, right: 24, bottom: 15, width: 6, height: 10 };
      vi.spyOn(clipped.candidate, 'getBoundingClientRect').mockReturnValue(candidateRect);
      vi.spyOn(clipped.parent, 'getBoundingClientRect').mockReturnValue(candidateRect);
      Object.defineProperties(clipped.candidate, {
        clientWidth: { value: 10 },
        clientHeight: { value: 10 },
        clientLeft: { value: 0 },
        clientTop: { value: 0 },
        scrollWidth: { value: 10 },
        scrollHeight: { value: 10 }
      });
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === clipped.text && this.startOffset === 6 ? [glyphRect] : [];
      });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(glyphRect);
      expect(HoverTextDetector.detect(20, 10, 'word', clipped.hit)).not.toBeNull();
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
        pseudo ? (element === clipped.owner && pseudo === '::before'
          ? style({ content: '""', position: 'absolute', zIndex: '1' }) : style({ content: 'none' }))
          : style(element === clipped.parent ? { position: 'relative' } :
            element === clipped.candidate
              ? { overflowX: 'hidden', overflowY: 'hidden', textOverflow: 'clip' } : {}));
      expect(HoverTextDetector.detect(20, 10, 'word', clipped.hit)).toBeNull();
    });

    it('rejects whitespace, ambiguous positions, and anchor traversals beyond the node limit', () => {
      const parent = document.createElement('li');
      const owner = document.createElement('a');
      const span = document.createElement('span');
      const text = document.createTextNode('Alpha bravo');
      owner.href = '#';
      span.append(text);
      owner.append(span);
      parent.append(owner);
      document.body.append(parent);
      const pointRect = { top: 5, left: 5, right: 15, bottom: 15, width: 10, height: 10 };
      vi.spyOn(owner, 'getClientRects').mockReturnValue([pointRect]);
      vi.spyOn(owner, 'getBoundingClientRect').mockReturnValue(pointRect);
      vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue(pointRect);
      document.elementsFromPoint = vi.fn(() => [owner, span]);
      document.caretRangeFromPoint.mockReturnValue({ startContainer: owner, startOffset: 0 });
      mockProxyStyles();
      const hit = { element: owner, elements: [owner], roots: [], shadowHit: false };
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === text && this.startOffset === 6 ? [pointRect] : [];
      });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(pointRect);
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).not.toBeNull();

      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === text && this.startOffset === 5 ? [pointRect] : [];
      });
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();
      vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([]);
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();
      vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([pointRect]);
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();

      const extra = document.createElement('span');
      extra.append(document.createTextNode('extra'));
      owner.append(extra, document.createElement('i'), document.createElement('b'),
        document.createElement('em'), document.createElement('strong'), document.createElement('u'));
      document.elementsFromPoint.mockReturnValue([owner, span]);
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === text && this.startOffset === 6 ? [pointRect] : [];
      });
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();
    });

    it('accepts hidden clipped nested text only within its client box and rejects truncation', () => {
      const parent = document.createElement('li');
      const owner = document.createElement('a');
      const span = document.createElement('span');
      const text = document.createTextNode('Alpha bravo');
      owner.href = '#';
      span.append(text);
      owner.append(span);
      parent.append(owner);
      document.body.append(parent);
      const ownerRect = { top: 0, left: 0, right: 30, bottom: 20, width: 30, height: 20 };
      const glyphRect = { top: 5, left: 15, right: 25, bottom: 15, width: 10, height: 10 };
      vi.spyOn(owner, 'getClientRects').mockReturnValue([ownerRect]);
      vi.spyOn(owner, 'getBoundingClientRect').mockReturnValue(ownerRect);
      vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue(ownerRect);
      vi.spyOn(span, 'getBoundingClientRect').mockReturnValue({
        top: 0, left: 0, right: 20, bottom: 20, width: 20, height: 20
      });
      Object.defineProperties(span, {
        clientWidth: { value: 20 },
        clientHeight: { value: 20 },
        clientLeft: { value: 0 },
        clientTop: { value: 0 },
        scrollWidth: { value: 20, configurable: true },
        scrollHeight: { value: 21 }
      });
      document.elementsFromPoint = vi.fn(() => [owner, span]);
      document.caretRangeFromPoint.mockReturnValue({ startContainer: owner, startOffset: 0 });
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
        if (pseudo) return element === owner && pseudo === '::before'
          ? style({ content: '""', position: 'absolute', pointerEvents: 'auto', zIndex: '1' })
          : style({ content: 'none' });
        return style({
          ...(element === parent ? { position: 'relative' } : {}),
          ...(element === span ? { overflowX: 'hidden', overflowY: 'hidden', textOverflow: 'ellipsis' } : {})
        });
      });
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === text && this.startOffset === 6 ? [glyphRect] : [];
      });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(glyphRect);
      const hit = { element: owner, elements: [owner], roots: [], shadowHit: false };

      expect(HoverTextDetector.detect(17, 10, 'word', hit)?.text).toBe('bravo');
      expect(HoverTextDetector.detect(20, 10, 'word', hit)).toBeNull();
      Object.defineProperty(span, 'scrollWidth', { value: 21, configurable: true });
      expect(HoverTextDetector.detect(17, 10, 'word', hit)).toBeNull();
    });

    it('enforces the 64-grapheme probe budget on anchor text', () => {
      const parent = document.createElement('li');
      const owner = document.createElement('a');
      const text = document.createTextNode('a'.repeat(64));
      owner.href = '#';
      owner.append(text);
      parent.append(owner);
      document.body.append(parent);
      const pointRect = { top: 5, left: 5, right: 15, bottom: 15, width: 10, height: 10 };
      vi.spyOn(owner, 'getClientRects').mockReturnValue([pointRect]);
      vi.spyOn(owner, 'getBoundingClientRect').mockReturnValue(pointRect);
      vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue(pointRect);
      document.elementsFromPoint = vi.fn(() => [owner, parent]);
      document.caretRangeFromPoint.mockReturnValue({ startContainer: owner, startOffset: 0 });
      mockProxyStyles();
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        if (this.endOffset - this.startOffset > 1) return [pointRect];
        return this.startContainer === text && this.startOffset === 63 ? [pointRect] : [];
      });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(pointRect);
      const hit = { element: owner, elements: [owner], roots: [], shadowHit: false };

      expect(HoverTextDetector.detect(10, 10, 'word', hit)).not.toBeNull();
      text.appendData('a');
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();
    });

    it('narrows over-budget grapheme chunks on block geometry for early and late lines', () => {
      const candidate = document.createElement('a');
      const text = document.createTextNode('a'.repeat(96));
      candidate.append(text);
      const firstLine = { top: 0, left: 0, right: 100, bottom: 10, width: 100, height: 10 };
      const lastLine = { top: 20, left: 0, right: 100, bottom: 30, width: 100, height: 10 };
      const calls = [];
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        const start = this.startOffset;
        const end = this.endOffset;
        calls.push([start, end]);
        if (end - start > 1) return start < 16 ? [firstLine] : start >= 80 ? [lastLine] : [{
          top: 40, left: 0, right: 100, bottom: 50, width: 100, height: 10
        }];
        if (start === 3) return [firstLine];
        if (start === 91) return [lastLine];
        return [];
      });

      const early = HoverTextDetector._findUniqueTextPosition(candidate, 50, 5, false, () => true, candidate);
      expect(early).toMatchObject({ complete: true, found: { index: 3 } });
      expect(calls.filter(([start, end]) => end - start === 1)).toHaveLength(16);
      expect(calls).toHaveLength(22);
      calls.length = 0;
      expect(HoverTextDetector._findUniqueTextPosition(candidate, 50, 25, false, () => true, candidate)
        ?.found?.index).toBe(91);
      expect(calls.filter(([start, end]) => end - start === 1)).toHaveLength(16);
      expect(calls).toHaveLength(22);
    });

    it('narrows the confirmed 131-code-unit GitHub title on both rendered lines', () => {
      const title = 'v0.12.0/v0.12.1 Linux release binaries SIGSEGV at startup on glibc 2.44 — bundled free() dereferences its segment table before init';
      const candidate = document.createElement('a');
      const text = document.createTextNode(title);
      candidate.append(text);
      const graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(title)]
        .filter(({ segment }) => segment.trim());
      expect(title.length).toBe(131);
      expect(graphemes).toHaveLength(113);
      const renderedLine = (items, line) => {
        const lineItems = items.filter((item) =>
          (graphemes.indexOf(item) < 44 ? 0 : 1) === line);
        if (!lineItems.length) return null;
        const positions = lineItems.map((item) => (graphemes.indexOf(item) - line * 44) * 10);
        return {
          top: line * 20, bottom: line * 20 + 10, left: Math.min(...positions),
          right: Math.max(...positions) + 10, width: Math.max(...positions) - Math.min(...positions) + 10,
          height: 10
        };
      };
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        const items = graphemes.filter(({ index, segment }) =>
          index >= this.startOffset && index + segment.length <= this.endOffset);
        const rects = [renderedLine(items, 0), renderedLine(items, 1)].filter(Boolean);
        return rects;
      });

      const early = HoverTextDetector._findUniqueTextPosition(
        candidate, 35, 5, false, () => true, candidate
      );
      expect(early).toMatchObject({ complete: true, found: { index: graphemes[3].index } });

      const lateIndex = 112;
      const lateX = (lateIndex - 44) * 10 + 5;
      const late = HoverTextDetector._findUniqueTextPosition(
        candidate, lateX, 25, false, () => true, candidate
      );
      expect(late).toMatchObject({ complete: true, found: { index: graphemes[lateIndex].index } });
    });

    it('finds the pointer in mixed-direction RTL fragments without visual-order assumptions', () => {
      const candidate = document.createElement('a');
      const text = document.createTextNode(`${'a'.repeat(32)}שלום${'a'.repeat(29)}`);
      candidate.append(text);
      vi.spyOn(window, 'getComputedStyle').mockImplementation(() =>
        style({ direction: 'rtl', writingMode: 'horizontal-tb', letterSpacing: 'normal' }));
      const pointerRect = { top: 0, left: 0, right: 10, bottom: 10, width: 10, height: 10 };
      const disjointRect = { top: 0, left: 40, right: 50, bottom: 10, width: 10, height: 10 };
      const otherLine = { top: 20, left: 0, right: 50, bottom: 30, width: 50, height: 10 };
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        if (this.endOffset - this.startOffset > 1 || this.startOffset === 64) {
          return this.startOffset === 32 ? [disjointRect, pointerRect] : [otherLine];
        }
        return this.startOffset === 35 ? [pointerRect] : [];
      });

      expect(HoverTextDetector._findUniqueTextPosition(candidate, 5, 5, false, () => true, candidate))
        .toMatchObject({ complete: true, found: { index: 35 } });
    });

    it.each(['letterSpacing', 'wordSpacing'])(
      'does not prune horizontally disjoint coarse geometry with negative %s', (spacingProperty) => {
        const candidate = document.createElement('a');
        const text = document.createTextNode('a'.repeat(65));
        candidate.append(text);
        vi.spyOn(window, 'getComputedStyle').mockImplementation((element) =>
          style({ [spacingProperty]: element === candidate ? '-2px' : 'normal' }));
        const coarseRect = { top: 0, left: 0, right: 10, bottom: 10, width: 10, height: 10 };
        const glyphRect = { top: 0, left: 45, right: 55, bottom: 10, width: 10, height: 10 };
        const calls = [];
        vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
          calls.push([this.startOffset, this.endOffset]);
          if (this.endOffset - this.startOffset > 1) return [coarseRect];
          return this.startOffset === 3 ? [glyphRect] : [];
        });

        expect(HoverTextDetector._findUniqueTextPosition(candidate, 50, 5, false, () => true, candidate))
          .toMatchObject({ complete: false, found: null });
        expect(calls).toHaveLength(69);
        expect(calls.at(-1)).toEqual([64, 65]);
      }
    );

    it('rejects exact hits from distinct overlapping coarse chunks as ambiguous', () => {
      const candidate = document.createElement('a');
      const text = document.createTextNode('a'.repeat(65));
      candidate.append(text);
      const overlappingRect = { top: 0, left: 0, right: 100, bottom: 10, width: 100, height: 10 };
      const exactCalls = [];
      const coarseCalls = [];
      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        const { startOffset, endOffset } = this;
        if (endOffset - startOffset > 1) {
          coarseCalls.push(startOffset);
          return [overlappingRect];
        }
        exactCalls.push(startOffset);
        return [3, 63].includes(startOffset) ? [overlappingRect] : [];
      });

      expect(HoverTextDetector._findUniqueTextPosition(candidate, 50, 5, false, () => true, candidate))
        .toMatchObject({ complete: false, found: null });
      expect(coarseCalls).toEqual([0, 16, 32, 48]);
      expect(exactCalls).toHaveLength(64);
      expect(exactCalls.at(-1)).toBe(63);
    });

    it('does not enumerate the hit stack on a successful normal caret', () => {
      const { owner } = prepareFallback();
      const text = document.createTextNode('Normal success');
      owner.appendChild(text);
      document.caretRangeFromPoint.mockReturnValue({ startContainer: text, startOffset: 2 });

      const result = HoverTextDetector.detect(10, 10, 'word', {
        element: owner, elements: [owner], roots: [], shadowHit: false
      });

      expect(result?.text).toBe('Normal');
      expect(result).not.toHaveProperty('proxyOwner');
      expect(document.elementsFromPoint).not.toHaveBeenCalled();
    });

    it('only retries a text caret in the original hit branch after geometry misses', () => {
      const { owner, pointRect } = prepareFallback();
      const titleText = document.createTextNode('link title');
      owner.appendChild(titleText);
      mockProxyStyles();
      document.caretRangeFromPoint.mockReturnValue({ startContainer: titleText, startOffset: 2 });
      vi.spyOn(Range.prototype, 'getBoundingClientRect').mockImplementation(function() {
        return this.startContainer === titleText
          ? { top: 100, left: 100, right: 110, bottom: 110, width: 10, height: 10 }
          : pointRect;
      });
      expect(HoverTextDetector.detect(10, 10, 'word', {
        element: owner, elements: [owner], roots: [], shadowHit: false
      })?.text).toBe('bravo');
    });

    it('checks the root after 20 non-root ancestors, but does not scan a 21st non-root ancestor', () => {
      const hit = (owner) => ({ element: owner, elements: [owner], roots: [], shadowHit: false });
      const atLimit = prepareFallback({ wrapperCount: 18 });
      mockProxyStyles();
      expect(HoverTextDetector.detect(10, 10, 'word', hit(atLimit.owner))?.text).toBe('bravo');

      const beyondLimit = prepareFallback({ wrapperCount: 19 });
      expect(HoverTextDetector.detect(10, 10, 'word', hit(beyondLimit.owner))).toBeNull();
    });

    it('rejects a painted proxy and a hit-testable opaque blocker', () => {
      const fixture = prepareFallback();
      mockProxyStyles();
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudoElement) => {
        if (pseudoElement === '::before') return style({
          content: '""', position: 'absolute', pointerEvents: 'auto', zIndex: '1',
          backgroundColor: 'rgb(255, 255, 255)'
        });
        if (pseudoElement === '::after') return style({ content: 'none' });
        return style(element === fixture.parent ? { position: 'relative' } : {});
      });
      const hit = { element: fixture.owner, elements: [fixture.owner], roots: [], shadowHit: false };
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();

      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudoElement) => {
        if (pseudoElement === '::before') return style({
          content: '""', display: 'list-item', position: 'absolute',
          pointerEvents: 'auto', zIndex: '1'
        });
        if (pseudoElement === '::after') return style({ content: 'none' });
        return style(element === fixture.parent ? { position: 'relative' } : {});
      });
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();

      mockProxyStyles();
      expect(HoverTextDetector.detect(10, 10, 'word', hit)?.text).toBe('bravo');

      document.elementsFromPoint.mockReturnValue([fixture.owner, document.createElement('div'), fixture.candidate]);
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();
    });

    it('rejects ambiguous graphemes and does not recover through an open shadow hit', () => {
      const { owner, pointRect } = prepareFallback();
      mockProxyStyles();
      vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([pointRect]);
      const hit = { element: owner, elements: [owner], roots: [], shadowHit: false };
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();
      expect(HoverTextDetector.detect(10, 10, 'word', { ...hit, shadowHit: true })).toBeNull();
    });

    it('does not select whitespace or gaps and rejects grapheme ranges with excessive fragments', () => {
      const { owner, text } = prepareFallback({ candidateText: 'Alpha   bravo' });
      mockProxyStyles();
      vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([]);
      const hit = { element: owner, elements: [owner], roots: [], shadowHit: false };
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();

      vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function() {
        return this.startContainer === text && this.startOffset === 8
          ? Array(5).fill({ top: 5, left: 5, right: 15, bottom: 15, width: 10, height: 10 })
          : [];
      });
      expect(HoverTextDetector.detect(10, 10, 'word', hit)).toBeNull();
    });

    it('documents the accepted pointer-inactive occlusion limitation', () => {
      const { owner, text } = prepareFallback();
      mockProxyStyles();
      const opaqueLayer = document.createElement('div');
      opaqueLayer.style.cssText = 'position:fixed;inset:0;background:#f00;pointer-events:none';
      document.body.append(opaqueLayer);
      // The opaque pointer-inactive layer is in the DOM but intentionally omitted from this hit stack.
      document.elementsFromPoint.mockReturnValue([owner, text.parentElement]);

      expect(HoverTextDetector.detect(10, 10, 'word', {
        element: owner, elements: [owner], roots: [], shadowHit: false
      })?.text).toBe('bravo');
      expect(opaqueLayer.isConnected).toBe(true);
    });
  });

  it('should detect a word correctly', () => {
    const p = document.createElement('p');
    const textNode = document.createTextNode('Hello world testing');
    p.appendChild(textNode);
    document.body.appendChild(p);

    // Mock caretRangeFromPoint to return the word "world"
    // "world" starts at index 6, ends at 11
    document.caretRangeFromPoint.mockReturnValue({
      startContainer: textNode,
      startOffset: 8 // Middle of "world"
    });

    // Mock getBoundingClientRect for the word range
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 5,
      left: 5,
      bottom: 15,
      right: 15,
      width: 10,
      height: 10
    });

    const result = HoverTextDetector.detect(10, 10, 'word');
    
    expect(result).not.toBeNull();
    expect(result.text).toBe('world');
    expect(result.element).toBe(p);
  });

  it('should detect a sentence correctly', () => {
    const p = document.createElement('p');
    const textNode = document.createTextNode('First sentence. Second sentence! Third?');
    p.appendChild(textNode);
    document.body.appendChild(p);

    document.caretRangeFromPoint.mockReturnValue({
      startContainer: textNode,
      startOffset: 20 // Middle of "Second sentence"
    });

    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 5,
      left: 5,
      bottom: 15,
      right: 15,
      width: 10,
      height: 10
    });

    const result = HoverTextDetector.detect(10, 10, 'sentence');
    
    expect(result).not.toBeNull();
    expect(result.text).toBe('Second sentence');
  });

  it('should detect a container correctly', () => {
    const container = document.createElement('div');
    const p = document.createElement('p');
    const textNode = document.createTextNode('Some text inside a paragraph.');
    p.appendChild(textNode);
    container.appendChild(p);
    document.body.appendChild(container);

    document.caretRangeFromPoint.mockReturnValue({
      startContainer: textNode,
      startOffset: 5
    });

    // Mock element.getBoundingClientRect
    vi.spyOn(p, 'getBoundingClientRect').mockReturnValue({
      top: 5,
      left: 5,
      bottom: 15,
      right: 15,
      width: 10,
      height: 10
    });

    const result = HoverTextDetector.detect(10, 10, 'container');
    
    expect(result).not.toBeNull();
    expect(result.text).toBe('Some text inside a paragraph.');
    expect(result.element).toBe(p);
  });

  it('should fail hit-test if mouse is too far from text', () => {
    const p = document.createElement('p');
    const textNode = document.createTextNode('Testing hit test');
    p.appendChild(textNode);
    document.body.appendChild(p);

    document.caretRangeFromPoint.mockReturnValue({
      startContainer: textNode,
      startOffset: 5
    });

    // Text is at (100, 100)
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      left: 100,
      bottom: 110,
      right: 200,
      width: 100,
      height: 10
    });

    // Mouse is at (50, 50) -> far away
    const result = HoverTextDetector.detect(50, 50, 'word');
    
    expect(result).toBeNull();
  });

  it('should pass hit-test if mouse is within tolerance', () => {
    const p = document.createElement('p');
    const textNode = document.createTextNode('Testing tolerance');
    p.appendChild(textNode);
    document.body.appendChild(p);

    document.caretRangeFromPoint.mockReturnValue({
      startContainer: textNode,
      startOffset: 5
    });

    // Text is at (100, 100)
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      left: 100,
      bottom: 110,
      right: 200,
      width: 100,
      height: 10
    });

    // Mouse is at (97, 97) -> within 5px tolerance
    const result = HoverTextDetector.detect(97, 97, 'word');
    
    expect(result).not.toBeNull();
    expect(result.text).toBe('Testing');
  });

  it.each(['word', 'sentence', 'container'])('detects %s text in an open shadow root', (scope) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    const paragraph = document.createElement('p');
    const text = document.createTextNode('First sentence. Second word');
    paragraph.appendChild(text);
    root.appendChild(paragraph);
    document.elementFromPoint = vi.fn(() => host);
    root.elementFromPoint = vi.fn(() => paragraph);
    document.caretPositionFromPoint = vi.fn(() => ({ offsetNode: text, offset: 24 }));
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 5, left: 5, right: 100, bottom: 15, width: 95, height: 10
    });
    vi.spyOn(paragraph, 'getBoundingClientRect').mockReturnValue({
      top: 5, left: 5, right: 100, bottom: 15, width: 95, height: 10
    });

    const result = HoverTextDetector.detect(10, 10, scope);

    expect(result).not.toBeNull();
    expect(result.element).toBe(paragraph);
    expect(document.caretPositionFromPoint).toHaveBeenCalledWith(10, 10, { shadowRoots: [root] });
    if (scope === 'word') expect(result.text).toBe('word');
    if (scope === 'sentence') expect(result.text).toBe('Second word');
    if (scope === 'container') expect(result.text).toBe('First sentence. Second word');
  });

  it('passes nested open roots outside-in to caretPositionFromPoint', () => {
    const outerHost = document.createElement('div');
    document.body.appendChild(outerHost);
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('div');
    outerRoot.appendChild(innerHost);
    const innerRoot = innerHost.attachShadow({ mode: 'open' });
    const paragraph = document.createElement('p');
    const text = document.createTextNode('nested text');
    paragraph.appendChild(text);
    innerRoot.appendChild(paragraph);
    document.elementFromPoint = vi.fn(() => outerHost);
    outerRoot.elementFromPoint = vi.fn(() => innerHost);
    innerRoot.elementFromPoint = vi.fn(() => paragraph);
    document.caretPositionFromPoint = vi.fn(() => ({ offsetNode: text, offset: 2 }));
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 100, bottom: 10, width: 100, height: 10
    });

    expect(HoverTextDetector.detect(10, 5, 'word')?.text).toBe('nested');
    expect(document.caretPositionFromPoint).toHaveBeenCalledWith(10, 5, {
      shadowRoots: [outerRoot, innerRoot]
    });
  });

  it('rejects a caret in an unrelated shadow sibling behind the current overlay', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    const overlay = document.createElement('div');
    const paragraph = document.createElement('p');
    const text = document.createTextNode('covered text');
    paragraph.appendChild(text);
    root.append(overlay, paragraph);
    document.elementFromPoint = vi.fn(() => host);
    root.elementFromPoint = vi.fn(() => overlay);
    document.caretPositionFromPoint = vi.fn(() => ({ offsetNode: text, offset: 2 }));
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 100, bottom: 10, width: 100, height: 10
    });

    expect(HoverTextDetector.detect(10, 5, 'word')).toBeNull();
    expect(document.caretPositionFromPoint).toHaveBeenCalledWith(10, 5, { shadowRoots: [root] });
  });

  it.each([
    ['ignored options', (text) => ({ offsetNode: text, offset: 2 })],
    ['unsupported options', null]
  ])('fails safely when caretPositionFromPoint has %s', (_case, position) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    const paragraph = document.createElement('p');
    const innerText = document.createTextNode('inner branch');
    paragraph.appendChild(innerText);
    root.appendChild(paragraph);
    const unrelated = document.createTextNode('unrelated document text');
    document.body.appendChild(unrelated);
    document.elementFromPoint = vi.fn(() => host);
    root.elementFromPoint = vi.fn(() => paragraph);
    document.caretPositionFromPoint = vi.fn(() => position ? position(unrelated) : null);
    document.caretRangeFromPoint.mockReturnValue({
      startContainer: unrelated, startOffset: 2
    });
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 100, bottom: 10, width: 100, height: 10
    });

    expect(HoverTextDetector.detect(10, 5, 'word')).toBeNull();
    expect(document.caretRangeFromPoint).not.toHaveBeenCalled();
  });

  it('skips open-root detection when caretPositionFromPoint is unavailable', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    const paragraph = document.createElement('p');
    root.appendChild(paragraph);
    document.elementFromPoint = vi.fn(() => host);
    root.elementFromPoint = vi.fn(() => paragraph);
    document.caretPositionFromPoint = undefined;
    document.caretRangeFromPoint.mockReturnValue({
      startContainer: document.createTextNode('legacy fallback'), startOffset: 2
    });

    expect(HoverTextDetector.detect(10, 5, 'word')).toBeNull();
    expect(document.caretRangeFromPoint).not.toHaveBeenCalled();
  });

  it('uses a validated legacy caret for a slotted Light DOM hit without caretPositionFromPoint', () => {
    const host = document.createElement('div');
    const text = document.createTextNode('legacy slotted text');
    host.appendChild(text);
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    const slot = document.createElement('slot');
    root.appendChild(slot);
    document.elementFromPoint = vi.fn(() => host);
    root.elementFromPoint = vi.fn(() => slot);
    document.caretPositionFromPoint = undefined;
    document.caretRangeFromPoint.mockReturnValue({
      startContainer: text, startOffset: 3
    });
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 100, bottom: 10, width: 100, height: 10
    });

    expect(text.assignedSlot).toBe(slot);
    expect(HoverTextDetector.detect(10, 5, 'word')?.text).toBe('legacy');
    expect(document.caretRangeFromPoint).toHaveBeenCalledWith(10, 5);
  });

  it.each([
    ['slotted', true, 'legacy'],
    ['unrelated', false, null]
  ])('validates legacy fallback after ignored shadowRoots options (%s caret)', (_label, useSlotText, expected) => {
    const host = document.createElement('div');
    const slottedText = document.createTextNode('legacy slotted word');
    host.appendChild(slottedText);
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    const slot = document.createElement('slot');
    const unrelated = document.createElement('p');
    const unrelatedText = document.createTextNode('unrelated shadow word');
    unrelated.appendChild(unrelatedText);
    root.append(slot, unrelated);
    document.elementFromPoint = vi.fn(() => host);
    root.elementFromPoint = vi.fn(() => slot);
    document.caretPositionFromPoint = vi.fn(() => ({
      offsetNode: unrelatedText, offset: 2
    }));
    document.caretRangeFromPoint.mockImplementation(() => ({
      startContainer: useSlotText ? slottedText : unrelatedText,
      startOffset: 2
    }));
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 100, bottom: 10, width: 100, height: 10
    });

    const result = HoverTextDetector.detect(10, 5, 'word');

    expect(document.caretPositionFromPoint).toHaveBeenCalledWith(10, 5, { shadowRoots: [root] });
    expect(document.caretRangeFromPoint).toHaveBeenCalledWith(10, 5);
    expect(result?.text ?? null).toBe(expected);
  });

  it('fails safely if open-root hit testing returns an already visited element', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    document.elementFromPoint = vi.fn(() => host);
    root.elementFromPoint = vi.fn(() => host);
    document.caretPositionFromPoint = vi.fn();

    expect(HoverTextDetector.detect(10, 5, 'word')).toBeNull();
    expect(document.caretPositionFromPoint).not.toHaveBeenCalled();
  });

  it('retains Light DOM text assigned to a shadow slot', () => {
    const host = document.createElement('div');
    const slotted = document.createElement('p');
    slotted.slot = 'content';
    const text = document.createTextNode('slotted text');
    slotted.appendChild(text);
    host.appendChild(slotted);
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    const slot = document.createElement('slot');
    slot.name = 'content';
    root.appendChild(slot);
    document.elementFromPoint = vi.fn(() => host);
    root.elementFromPoint = vi.fn(() => slot);
    document.caretPositionFromPoint = vi.fn()
      .mockImplementationOnce(() => { throw new TypeError('shadowRoots unsupported'); })
      .mockReturnValue({ offsetNode: text, offset: 2 });
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 0, left: 0, right: 100, bottom: 10, width: 100, height: 10
    });

    expect(HoverTextDetector.detect(10, 5, 'word')?.text).toBe('slotted');
    expect(document.caretPositionFromPoint).toHaveBeenNthCalledWith(2, 10, 5);
  });
});
