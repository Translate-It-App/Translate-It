import { afterEach, describe, expect, it, vi } from 'vitest';
import { isChildFrame, isDescendantFrame, isParentFrame } from './frameSource.js';

// A page may read only a few properties of a cross-origin window; anything else throws.
const crossOriginWindow = (parent) => new Proxy({}, {
  get(_target, key) {
    if (key === 'parent') return parent;
    throw new DOMException(`Blocked access to ${String(key)}`, 'SecurityError');
  },
});

const child = { parent: window };
const crossOriginChild = crossOriginWindow(window);
const grandchild = crossOriginWindow(child);
const removedFrame = { parent: null };
const otherTab = {};
otherTab.parent = otherTab;
const frameInOtherTab = { parent: otherTab };

describe('frame message senders', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['a same-origin child', child, true, true],
    ['a cross-origin child', crossOriginChild, true, true],
    ['a nested frame', grandchild, false, true],
    ['this window', window, false, false],
    ['a popup or opener', otherTab, false, false],
    ['a frame of another page', frameInOtherTab, false, false],
    ['a removed frame', removedFrame, false, false],
    ['no window', null, false, false],
  ])('places %s', (_name, source, isChild, isDescendant) => {
    expect(isChildFrame(source)).toBe(isChild);
    expect(isDescendantFrame(source)).toBe(isDescendant);
    expect(isParentFrame(source)).toBe(false);
  });

  it('recognizes only the direct parent as the parent', () => {
    const top = {};
    top.parent = top;
    const parent = crossOriginWindow(top);
    vi.stubGlobal('parent', parent);

    expect(isParentFrame(parent)).toBe(true);
    expect(isParentFrame(top)).toBe(false);
    expect(isParentFrame({ parent })).toBe(false);
    expect(isChildFrame(parent)).toBe(false);
    expect(isDescendantFrame(parent)).toBe(false);
  });
});
