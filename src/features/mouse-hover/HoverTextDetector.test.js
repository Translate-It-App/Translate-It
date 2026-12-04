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
  [document, ['elementFromPoint', 'caretRangeFromPoint', 'caretPositionFromPoint']],
  [Range.prototype, ['getBoundingClientRect']]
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
