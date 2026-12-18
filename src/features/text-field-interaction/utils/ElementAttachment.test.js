import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('@/core/memory/ResourceTracker.js', () => ({
  default: class {
    resources = new Map();
    addEventListener(target, type, handler, options) {
      target.addEventListener(type, handler, options);
    }
    trackResource(key, cleanup) { this.resources.set(key, cleanup); }
    cleanup() {
      for (const dispose of this.resources.values()) dispose();
      this.resources.clear();
    }
  },
}));
vi.mock('./PositionCalculator.js', () => ({
  PositionCalculator: {
    calculateOptimalPosition: vi.fn(() => ({ top: 0, left: 0, placement: 'top-right' })),
    getViewportInfo: () => ({}),
  },
}));

import { ElementAttachment } from './ElementAttachment.js';
import { PositionCalculator } from './PositionCalculator.js';

describe('ElementAttachment shadow-root scroll dismissal', () => {
  const attachments = [];
  afterEach(() => {
    attachments.splice(0).forEach((attachment) => attachment.detach());
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('tracks nested shadow-internal scrolling and removes listeners on detach', () => {
    const outerHost = document.createElement('div');
    document.body.append(outerHost);
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('div');
    outerRoot.append(innerHost);
    const innerRoot = innerHost.attachShadow({ mode: 'open' });
    const target = document.createElement('textarea');
    innerRoot.append(target);

    const onUpdate = vi.fn();
    const previousRaf = window.requestAnimationFrame;
    window.requestAnimationFrame = (callback) => { callback(); return 1; };
    const attachment = new ElementAttachment('nested', target, onUpdate);
    attachments.push(attachment);
    attachment.attach();

    target.dispatchEvent(new Event('scroll'));
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
      iconId: 'nested',
      reason: 'position-update',
    }));
    expect(attachment._scrollHandler).not.toBeNull();

    const updateCount = onUpdate.mock.calls.length;
    attachment.detach();
    outerRoot.dispatchEvent(new Event('scroll'));
    expect(onUpdate).toHaveBeenCalledTimes(updateCount);
    window.requestAnimationFrame = previousRaf;
  });

  it('registers only discovered roots and tracks repeated scroll events', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    const target = document.createElement('input');
    root.append(target);
    const onUpdate = vi.fn();
    const attachment = new ElementAttachment('once', target, onUpdate);
    attachments.push(attachment);
    attachment.attach();

    target.dispatchEvent(new Event('scroll'));
    target.dispatchEvent(new Event('scroll'));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    attachment.detach();
    expect(attachment._shadowScrollRoots).toEqual([]);
  });

  it('uses intersection as authoritative across scrolls and restores only on a later enter', () => {
    const target = document.createElement('textarea');
    document.body.append(target);
    const updates = [];
    const attachment = new ElementAttachment('clipped', target, (data) => updates.push(data));
    attachments.push(attachment);
    const frames = new Map();
    let nextId = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      const id = ++nextId;
      frames.set(id, callback);
      return id;
    });
    const flush = () => {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach(callback => callback());
    };
    attachment.attach();
    updates.length = 0;

    attachment.handleVisibilityChange(false, 1);
    flush();
    expect(updates.at(-1)).toMatchObject({ visible: false });

    attachment.throttledUpdatePosition();
    flush();
    expect(updates).toHaveLength(1);

    attachment.handleVisibilityChange(true, 2);
    flush();
    expect(updates.at(-1)).toMatchObject({ visible: true, reason: 'position-update' });
  });

  it('coalesces forced updates and cancels a pending frame on detach', () => {
    const target = document.createElement('textarea');
    document.body.append(target);
    const updates = vi.fn();
    const frames = new Map();
    let nextId = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      const id = ++nextId;
      frames.set(id, callback);
      return id;
    });
    const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => frames.delete(id));
    const attachment = new ElementAttachment('raf', target, updates);
    attachments.push(attachment);
    attachment.attach();
    updates.mockClear();

    attachment.forceUpdate();
    attachment.forceUpdate();
    expect(frames.size).toBe(1);
    const [id, callback] = [...frames.entries()][0];
    attachment.detach();
    expect(cancel).toHaveBeenCalledWith(id);
    callback();
    expect(updates).not.toHaveBeenCalled();
  });

  it('dismisses a field removed while already intersection-hidden', async () => {
    const parent = document.createElement('div');
    const target = document.createElement('textarea');
    parent.append(target);
    document.body.append(parent);
    const onUpdate = vi.fn();
    const attachment = new ElementAttachment('removed', target, onUpdate);
    attachments.push(attachment);
    attachment.attach();
    attachment.handleVisibilityChange(false, 1);
    target.remove();

    await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
      dismiss: true,
      reason: 'target-detached'
    })));
  });

  it('updates after field and ancestor resize', () => {
    const target = document.createElement('textarea');
    document.body.append(target);
    let resize;
    class ResizeObserverMock {
      constructor(callback) { resize = callback; }
      observe = vi.fn();
      disconnect = vi.fn();
    }
    const oldResizeObserver = window.ResizeObserver;
    window.ResizeObserver = ResizeObserverMock;
    const attachment = new ElementAttachment('resize', target, vi.fn());
    attachments.push(attachment);
    attachment.attach();
    expect(attachment.resizeObserver.observe).toHaveBeenCalledWith(target);
    const schedule = vi.spyOn(attachment, 'throttledUpdatePosition');

    resize([{ target }]);

    expect(schedule).toHaveBeenCalledTimes(1);
    attachment.detach();
    window.ResizeObserver = oldResizeObserver;
  });

  it('coalesces field and viewport resize in one geometry calculation', () => {
    const target = document.createElement('textarea');
    document.body.append(target);
    const frames = new Map();
    let nextId = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      const id = ++nextId;
      frames.set(id, callback);
      return id;
    });
    const attachment = new ElementAttachment('both-resize', target, vi.fn());
    attachments.push(attachment);
    attachment.attach();
    const initialCalls = PositionCalculator.calculateOptimalPosition.mock.calls.length;

    window.dispatchEvent(new Event('resize'));
    attachment.throttledUpdatePosition();
    expect(frames.size).toBe(1);
    [...frames.values()][0]();

    expect(PositionCalculator.calculateOptimalPosition).toHaveBeenCalledTimes(initialCalls + 1);
  });

  it('notifies when the selected icon size changes without a coordinate change', () => {
    const target = document.createElement('input');
    document.body.append(target);
    const updates = vi.fn();
    PositionCalculator.calculateOptimalPosition
      .mockReturnValueOnce({ top: 0, left: 0, placement: 'inside-right', width: 28, height: 28 })
      .mockReturnValueOnce({ top: 0, left: 0, placement: 'inside-right', width: 24, height: 24 });
    const attachment = new ElementAttachment('size-change', target, updates);
    attachments.push(attachment);
    attachment.attach();
    updates.mockClear();

    attachment.updatePosition();

    expect(updates).toHaveBeenCalledWith(expect.objectContaining({
      position: expect.objectContaining({ width: 24, height: 24 }),
      visible: true
    }));
  });

  it('updates presentation on top-level resize with unchanged iframe dimensions and cleans up on detach', async () => {
    const { PositionCalculator: ActualPositionCalculator } = await vi.importActual('./PositionCalculator.js');
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const target = frame.contentDocument.createElement('input');
    frame.contentDocument.body.append(target);
    Object.defineProperties(frame.contentWindow, {
      innerWidth: { configurable: true, value: 400 },
      innerHeight: { configurable: true, value: 200 }
    });
    Object.defineProperties(frame.contentDocument.documentElement, {
      clientWidth: { configurable: true, value: 400 },
      clientHeight: { configurable: true, value: 200 }
    });
    frame.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200 });
    Object.defineProperties(frame, {
      clientWidth: { value: 400 }, clientHeight: { value: 200 },
      offsetWidth: { value: 400 }, offsetHeight: { value: 200 }
    });
    target.getBoundingClientRect = () => ({ left: 20, top: 20, right: 380, bottom: 60, width: 360, height: 40 });
    const localWidth = frame.contentWindow.innerWidth;
    const topWindow = frame.contentWindow.top;
    const topWidth = Object.getOwnPropertyDescriptor(topWindow, 'innerWidth');
    Object.defineProperty(topWindow, 'innerWidth', { configurable: true, value: 900 });
    PositionCalculator.calculateOptimalPosition.mockImplementation((...args) =>
      ActualPositionCalculator.calculateOptimalPosition(...args));

    const frames = new Map();
    let nextId = 0;
    frame.contentWindow.requestAnimationFrame = (callback) => {
      const id = ++nextId;
      frames.set(id, callback);
      return id;
    };
    frame.contentWindow.cancelAnimationFrame = (id) => frames.delete(id);
    const flush = () => {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach(callback => callback());
    };
    const updates = vi.fn();
    const attachment = new ElementAttachment('iframe-responsive', target, updates);
    attachments.push(attachment);
    attachment.attach();
    expect(updates).toHaveBeenCalledWith(expect.objectContaining({
      position: expect.objectContaining({ width: 28, height: 28 }),
      visible: true
    }));
    updates.mockClear();
    PositionCalculator.calculateOptimalPosition.mockClear();

    Object.defineProperty(topWindow, 'innerWidth', { configurable: true, value: 700 });
    topWindow.dispatchEvent(new Event('resize'));
    expect(frames.size).toBe(1);
    flush();

    expect(frame.contentWindow.innerWidth).toBe(localWidth);
    expect(PositionCalculator.calculateOptimalPosition).toHaveBeenCalledOnce();
    expect(updates).toHaveBeenCalledOnce();
    expect(updates).toHaveBeenCalledWith(expect.objectContaining({
      position: expect.objectContaining({ width: 32, height: 32 }),
      visible: true
    }));

    attachment.detach();
    const callsAfterDetach = updates.mock.calls.length;
    const calculationsAfterDetach = PositionCalculator.calculateOptimalPosition.mock.calls.length;
    topWindow.dispatchEvent(new Event('resize'));
    flush();
    expect(updates).toHaveBeenCalledTimes(callsAfterDetach);
    expect(PositionCalculator.calculateOptimalPosition).toHaveBeenCalledTimes(calculationsAfterDetach);
    Object.defineProperty(topWindow, 'innerWidth', topWidth);
    frame.remove();
  });

  it('reads layout-shift entries through PerformanceObserverEntryList', () => {
    let callback;
    class Observer {
      constructor(fn) { callback = fn; }
      observe = vi.fn();
      disconnect = vi.fn();
    }
    const original = window.PerformanceObserver;
    window.PerformanceObserver = Observer;
    Observer.supportedEntryTypes = ['layout-shift'];
    const target = document.createElement('input');
    document.body.append(target);
    const attachment = new ElementAttachment('layout-list', target, vi.fn());
    attachments.push(attachment);
    attachment.attach();
    const update = vi.spyOn(attachment, 'throttledUpdatePosition');
    callback({ getEntries: () => [{}] });
    expect(update).toHaveBeenCalledOnce();
    attachment.detach();
    window.PerformanceObserver = original;
  });

  it('tracks position-only shifts with the anchored observer and ignores stale callbacks', () => {
    let notify;
    class PositionObserver {
      constructor(callback) { notify = callback; }
      observe = vi.fn();
      disconnect = vi.fn();
    }
    const original = window.IntersectionObserver;
    window.IntersectionObserver = PositionObserver;
    const target = document.createElement('input');
    document.body.append(target);
    const attachment = new ElementAttachment('position-only', target, vi.fn());
    attachments.push(attachment);
    attachment.attach();
    const update = vi.spyOn(attachment, 'throttledUpdatePosition');
    notify([{ target, intersectionRatio: 0.5 }]);
    const staleCallback = notify;
    notify([{ target, intersectionRatio: 0.6 }]);
    expect(update).toHaveBeenCalledOnce();
    staleCallback([{ target, intersectionRatio: 0.7 }]);
    expect(update).toHaveBeenCalledOnce();
    attachment.detach();
    notify([{ target, intersectionRatio: 0.7 }]);
    expect(update).toHaveBeenCalledOnce();
    window.IntersectionObserver = original;
  });

  it('tracks scrolls from nested same-origin embedding documents and cleans them up', () => {
    const outer = document.createElement('iframe');
    document.body.append(outer);
    const inner = outer.contentDocument.createElement('iframe');
    outer.contentDocument.body.append(inner);
    const target = inner.contentDocument.createElement('input');
    inner.contentDocument.body.append(target);
    const attachment = new ElementAttachment('iframe-scroll', target, vi.fn());
    attachments.push(attachment);
    const update = vi.spyOn(attachment, 'throttledUpdatePosition');
    attachment.attach();
    window.dispatchEvent(new Event('scroll'));
    expect(update).toHaveBeenCalledOnce();
    outer.contentWindow.dispatchEvent(new Event('resize'));
    expect(update).toHaveBeenCalledTimes(2);
    const calls = update.mock.calls.length;
    attachment.detach();
    window.dispatchEvent(new Event('scroll'));
    outer.contentWindow.dispatchEvent(new Event('resize'));
    expect(update).toHaveBeenCalledTimes(calls);
    outer.remove();
  });

  it('tracks layout shifts in both ancestor documents and disconnects both observers', () => {
    const clip = document.createElement('div');
    const outer = document.createElement('iframe');
    clip.style.overflowX = 'hidden';
    document.body.append(clip);
    clip.append(outer);
    const middle = outer.contentWindow;
    const inner = middle.document.createElement('iframe');
    middle.document.body.append(inner);
    const target = inner.contentDocument.createElement('input');
    inner.contentDocument.body.append(target);
    const originalIntersection = window.IntersectionObserver;
    const originalPerformance = window.PerformanceObserver;
    const fallback = [];
    const native = [];
    class AnchoredObserver {
      constructor(callback, options) { fallback.push({ callback, options, observer: this }); }
      observe = vi.fn();
      disconnect = vi.fn();
    }
    class LayoutObserver {
      static supportedEntryTypes = ['layout-shift'];
      constructor(callback) { native.push({ callback, observer: this }); }
      observe = vi.fn();
      disconnect = vi.fn();
    }
    window.PerformanceObserver = undefined;
    window.IntersectionObserver = AnchoredObserver;
    middle.PerformanceObserver = LayoutObserver;
    const attachment = new ElementAttachment('iframe-layout-shift', target, vi.fn());
    try {
      attachment.attach();
      const update = vi.spyOn(attachment, 'throttledUpdatePosition');
      expect(native).toHaveLength(1);
      expect(fallback).toHaveLength(2);
      expect(fallback[0].options.root).toBe(document);
      expect(fallback[1].options.root).toBe(clip);
      expect(fallback[0].observer.observe).toHaveBeenCalledWith(outer);
      expect(fallback[1].observer.observe).toHaveBeenCalledWith(outer);

      native[0].callback({ getEntries: () => [{}] });
      fallback[0].callback([{ target: outer, intersectionRatio: 0.5 }]);
      fallback[1].callback([{ target: outer, intersectionRatio: 0.5 }]);
      fallback[1].callback([{ target: outer, intersectionRatio: 0.6 }]);
      expect(update).toHaveBeenCalledTimes(2);
      expect(fallback).toHaveLength(3);
      expect(fallback[1].observer.disconnect).toHaveBeenCalledOnce();

      attachment.detach();
      expect(native[0].observer.disconnect).toHaveBeenCalledOnce();
      for (const { observer } of fallback) expect(observer.disconnect).toHaveBeenCalledOnce();
      native[0].callback({ getEntries: () => [{}] });
      fallback[2].callback([{ target: outer, intersectionRatio: 0.7 }]);
      expect(update).toHaveBeenCalledTimes(2);
    } finally {
      attachment.detach();
      window.IntersectionObserver = originalIntersection;
      window.PerformanceObserver = originalPerformance;
      clip.remove();
    }
  });

  it('refreshes only relevant visibility transitions across accessible documents', () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const ancestor = frame.contentDocument.createElement('div');
    frame.contentDocument.body.append(ancestor);
    const target = frame.contentDocument.createElement('input');
    ancestor.append(target);
    const pageUi = frame.contentDocument.createElement('div');
    const extensionUi = frame.contentDocument.createElement('div');
    frame.contentDocument.body.append(pageUi, extensionUi);
    const updates = vi.fn();
    const attachment = new ElementAttachment('frame-style', target, updates);
    attachments.push(attachment);
    const update = vi.spyOn(attachment, 'throttledUpdatePosition');
    const removeParentListener = vi.spyOn(frame.ownerDocument, 'removeEventListener');
    const removeFrameListener = vi.spyOn(frame.contentDocument, 'removeEventListener');
    const transition = (element, type, propertyName, extra = {}) => {
      const event = new Event(type, { bubbles: true, composed: true });
      Object.defineProperty(event, 'propertyName', { value: propertyName });
      if (extra.pseudoElement) Object.defineProperty(event, 'pseudoElement', { value: extra.pseudoElement });
      element.dispatchEvent(event);
    };

    try {
      attachment.attach();
      for (const [element, property, type] of [
        [target, 'opacity', 'transitionend'],
        [ancestor, 'visibility', 'transitioncancel'],
        [frame, 'opacity', 'transitionend'],
      ]) {
        const count = update.mock.calls.length;
        transition(element, type, property);
        expect(update).toHaveBeenCalledTimes(count + 1);
      }
      const count = update.mock.calls.length;
      transition(pageUi, 'transitionend', 'opacity');
      transition(extensionUi, 'transitionend', 'opacity');
      transition(target, 'transitionend', 'transform');
      transition(target, 'transitionend', 'opacity', { pseudoElement: '::before' });
      expect(update).toHaveBeenCalledTimes(count);

      const observer = attachment.mutationObserver;
      const disconnect = vi.spyOn(observer, 'disconnect');
      const transitionHandler = attachment._visibilityTransitionHandler;
      attachment.detach();
      expect(observer).toBeTruthy();
      expect(disconnect).toHaveBeenCalledOnce();
      for (const removeListener of [removeFrameListener, removeParentListener]) {
        expect(removeListener).toHaveBeenCalledWith('transitionend', transitionHandler, true);
        expect(removeListener).toHaveBeenCalledWith('transitioncancel', transitionHandler, true);
      }
      expect(attachment._visibilityTransitionRoots).toEqual([]);
    } finally {
      frame.remove();
    }
  });

  it('observes open shadow-root visibility transitions once and removes root listeners', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    const ancestor = document.createElement('section');
    const target = document.createElement('input');
    ancestor.append(target);
    root.append(ancestor);
    const removeRoot = vi.spyOn(root, 'removeEventListener');
    const attachment = new ElementAttachment('shadow-transition', target, vi.fn());
    attachments.push(attachment);
    const update = vi.spyOn(attachment, 'throttledUpdatePosition');
    const event = new Event('transitionend', { bubbles: true, composed: true });
    Object.defineProperty(event, 'propertyName', { value: 'opacity' });

    attachment.attach();
    target.dispatchEvent(event);
    expect(update).toHaveBeenCalledOnce();
    const handler = attachment._visibilityTransitionHandler;
    attachment.detach();
    expect(removeRoot).toHaveBeenCalledWith('transitionend', handler, true);
    expect(removeRoot).toHaveBeenCalledWith('transitioncancel', handler, true);
    const calls = update.mock.calls.length;
    root.dispatchEvent(new Event('transitionend', { bubbles: true, composed: true }));
    expect(update).toHaveBeenCalledTimes(calls);
  });

  it('removes listeners from every nested root when detached before any scroll', () => {
    const outerHost = document.createElement('div');
    document.body.append(outerHost);
    const outerRoot = outerHost.attachShadow({ mode: 'open' });
    const innerHost = document.createElement('div');
    outerRoot.append(innerHost);
    const innerRoot = innerHost.attachShadow({ mode: 'open' });
    const target = document.createElement('textarea');
    innerRoot.append(target);
    const removeOuter = vi.spyOn(outerRoot, 'removeEventListener');
    const removeInner = vi.spyOn(innerRoot, 'removeEventListener');
    const onUpdate = vi.fn();
    const attachment = new ElementAttachment('detach', target, onUpdate);
    attachments.push(attachment);
    attachment.attach();

    const scrollHandler = attachment._scrollHandler;
    onUpdate.mockClear();
    attachment.detach();

    expect(removeOuter).toHaveBeenCalledWith('scroll', scrollHandler, { capture: true, passive: true });
    expect(removeInner).toHaveBeenCalledWith('scroll', scrollHandler, { capture: true, passive: true });
    outerRoot.dispatchEvent(new Event('scroll'));
    innerRoot.dispatchEvent(new Event('scroll'));
    expect(onUpdate).not.toHaveBeenCalled();
  });
});
